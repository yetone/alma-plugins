import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAlmaSourceScanner } from '../src/alma-source.mjs';
import { openReadOnlySqlite } from '../src/sqlite-compat.mjs';
import { createPriceBook } from '../src/pricing.mjs';
import { createScanner } from '../src/scanner.mjs';
import { evaluateContextWater } from '../src/context-water.mjs';
import { INKSTONE_THEMES } from '../src/inkstone-themes.mjs';
import { TEXZI_ORIGAMI_THEMES } from '../src/texzi-origami-themes.mjs';
import {
  ALL_THEMES,
  MANIFEST_SEMANTIC_KEYS,
  THEME_COLLECTIONS,
  auditThemeContrast,
  contrastRatio,
  deriveSemanticColors,
  findThemeByName,
  toManifestTheme,
  toPanelThemeItem,
} from '../src/themes.mjs';
import { buildPanelHtml, computeBudgetStatus, createLatestWinsQueue, mergeThemeStylesPatch } from '../main.ts';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function createTempAlmaFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-alma-test-'));
  const dbPath = join(dir, 'chat_threads.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE workspaces (
      id TEXT PRIMARY KEY,
      name TEXT,
      path TEXT,
      worktree_branch TEXT
    );
    CREATE TABLE chat_threads (
      id TEXT PRIMARY KEY,
      title TEXT,
      model TEXT,
      workspace_id TEXT,
      is_generating INTEGER DEFAULT 0,
      updated_at TEXT
    );
    CREATE TABLE usage_records (
      id TEXT PRIMARY KEY,
      message_id TEXT,
      thread_id TEXT,
      model TEXT,
      provider_id TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cached_input_tokens INTEGER,
      cache_write_input_tokens INTEGER,
      reasoning_tokens INTEGER,
      total_tokens INTEGER,
      timestamp TEXT,
      created_at TEXT
    );
    CREATE TABLE aux_usage_records (
      id TEXT PRIMARY KEY,
      purpose TEXT,
      model TEXT,
      provider_id TEXT,
      thread_id TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cached_input_tokens INTEGER,
      cache_write_input_tokens INTEGER,
      reasoning_tokens INTEGER,
      total_tokens INTEGER,
      timestamp TEXT,
      created_at TEXT
    );
    CREATE TABLE providers (
      id TEXT PRIMARY KEY,
      name TEXT,
      type TEXT,
      api_key TEXT,
      acp_command TEXT,
      available_models TEXT,
      enabled INTEGER DEFAULT 1
    );
    CREATE TABLE model_capabilities_cache (
      id TEXT PRIMARY KEY,
      capabilities TEXT
    );
    CREATE TABLE provider_models_cache (
      id TEXT PRIMARY KEY,
      provider_id TEXT,
      models TEXT
    );
  `);

  db.prepare('INSERT INTO workspaces VALUES (?, ?, ?, ?)').run('ws-1', 'demo-proj', '/tmp/demo-proj', 'main');
  db.prepare('INSERT INTO chat_threads VALUES (?, ?, ?, ?, ?, ?)').run('th-1', '主线程', 'armor/auto-deepseek-v4.1-flash', 'ws-1', 1, '2026-12-28T03:00:00Z');
  db.prepare('INSERT INTO chat_threads VALUES (?, ?, ?, ?, ?, ?)').run('th-2', '辅助线程', 'opencode/deepseek-r1', 'ws-1', 0, '2026-12-28T02:00:00Z');

  // 自定义 provider ID 但 type=acp + acp_command=agy，用于验证动态 ACP 防重（绝不读取 api_key）
  db.prepare('INSERT INTO providers VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'my-agy-bridge', 'My AGY', 'acp', 'SECRET-SHOULD-NEVER-BE-READ', 'agy', '[]', 1
  );
  // magpie 带真实 1M contextWindow + pricing
  db.prepare('INSERT INTO providers VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    'magpie', 'Magpie', 'custom', 'SECRET-SHOULD-NEVER-BE-READ', null,
    JSON.stringify([{
      id: 'armor/auto-deepseek-v4.1-flash',
      capabilities: {
        contextWindow: 1048576,
        pricing: { input: 0.3, output: 1.2, cacheRead: 0.01 },
      },
    }]),
    1
  );
  db.prepare('INSERT INTO model_capabilities_cache VALUES (?, ?)').run(
    'trustedrouter:llama-4-maverick',
    JSON.stringify({ contextWindow: 524288, pricing: { input: 0.5, output: 1.5, cacheRead: 0.1 } })
  );

  const nowIsoStart = '2026-12-28T03:00:00.000Z';
  const nowIsoEnd = '2026-12-28T03:00:05.000Z';

  // 1. 主记录：input 包含 cached + cacheWrite，output 包含 reasoning（5000 + 1000 == 6000）
  db.prepare('INSERT INTO usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'u-1', 'm-1', 'th-1', 'armor/auto-deepseek-v4.1-flash', 'magpie',
    5000, 1000, 3000, 500, 400, 6000, nowIsoStart, nowIsoEnd
  );
  // 2. 动态 ACP 记录（应被防重去重）
  db.prepare('INSERT INTO usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'u-2', 'm-2', 'th-1', 'gemini-4-neon', 'my-agy-bridge',
    1000, 200, 0, 0, 0, 1200, nowIsoStart, nowIsoEnd
  );
  // 3. opencode-acp 记录（无本地 OpenCode 扫描器，绝不能被静默丢弃）
  db.prepare('INSERT INTO usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'u-3', 'm-3', 'th-2', 'opencode-acp:deepseek-r1', 'opencode-acp',
    800, 100, 0, 0, 0, 900, nowIsoStart, nowIsoEnd
  );
  // 4. aux 辅助记录
  db.prepare('INSERT INTO aux_usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
    'a-1', 'memory', 'trustedrouter:llama-4-maverick', 'trustedrouter', 'th-1',
    2000, 300, 500, 0, 0, 2300, nowIsoStart, nowIsoEnd
  );

  db.close();
  return { dir, dbPath };
}

test('manifest.json conforms to Alma minimal-permission composite plugin schema', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.id, 'oh-my-alma');
  assert.deepEqual(manifest.type, ['ui', 'theme']);
  assert.equal(manifest.contributes.themes.length, 16);
  assert.equal(manifest.contributes.commands.length, 5);
  assert.equal(manifest.permissions.length, 12, 'permission list must stay at the original 12 entries');
  assert.ok(!manifest.permissions.includes('tools:register'), 'must not register AI tools');
  assert.ok(!manifest.permissions.includes('clipboard:write'), 'unused clipboard:write removed');
  assert.ok(manifest.permissions.includes('chat:read'));
  assert.ok(manifest.permissions.includes('chat:write'));
  assert.ok(manifest.permissions.includes('system:openExternal'));
  assert.ok(manifest.permissions.includes('process:spawn'));
  const props = manifest.contributes.configuration.properties;
  assert.equal('enableOpenCode' in props, false, 'empty shell enableOpenCode removed');
  assert.equal('sshHosts' in props, false, 'empty shell sshHosts removed');
});

test('all 16 themes (6 Inkstone + 10 Texzi Origami) have valid 32 base30 & 16 base16 hex colors without hardcoded local font', () => {
  assert.equal(INKSTONE_THEMES.length, 6);
  assert.equal(TEXZI_ORIGAMI_THEMES.length, 10);
  assert.equal(ALL_THEMES.length, 16);
  const hexRe = /^#[0-9a-f]{6}$/;
  const seen = new Set();
  for (const th of ALL_THEMES) {
    assert.ok(!seen.has(th.name), `duplicate theme name ${th.name}`);
    seen.add(th.name);
    assert.equal(Object.keys(th.base30).length, 32, `${th.name} base30 length`);
    assert.equal(Object.keys(th.base16).length, 16, `${th.name} base16 length`);
    assert.equal(th.style?.font, undefined, `${th.name} must not hardcode local font`);
    assert.ok(th.type === 'light' || th.type === 'dark', `${th.name} type`);
    assert.ok(Array.isArray(th.ribbon) && th.ribbon.length === 3, `${th.name} ribbon must have 3 colors`);
    for (const c of th.ribbon) assert.match(c, hexRe, `${th.name} ribbon color ${c}`);
    assert.equal(th.collection, th.name.startsWith('texzi-') ? 'texzi-origami' : 'inkstone', `${th.name} collection`);
    for (const [k, v] of [...Object.entries(th.base30), ...Object.entries(th.base16)]) {
      assert.match(v, hexRe, `${th.name}.${k}=${v} must be lowercase #rrggbb`);
    }
  }
  // 墨观保持方角、折纸玻璃保持圆角现代感
  for (const th of INKSTONE_THEMES) assert.equal(th.style?.square, true, `${th.name} square`);
  for (const th of TEXZI_ORIGAMI_THEMES) assert.equal(th.style?.square, false, `${th.name} square`);
  // 折纸玻璃 10 套 = 5 色系 × 浅/深
  const palettes = new Map();
  for (const th of TEXZI_ORIGAMI_THEMES) {
    assert.ok(th.paletteId, `${th.name} paletteId`);
    const entry = palettes.get(th.paletteId) || new Set();
    entry.add(th.type);
    palettes.set(th.paletteId, entry);
  }
  assert.equal(palettes.size, 5, 'five palette families');
  for (const [id, types] of palettes) {
    assert.deepEqual([...types].sort(), ['dark', 'light'], `${id} must ship both light & dark`);
  }
  assert.equal(findThemeByName('texzi-soft-ribbon-light')?.collection, 'texzi-origami');
  assert.equal(findThemeByName('nope'), null);
});

test('WCAG 2.1 contrast gate passes for all 16 themes (0 failures)', () => {
  assert.ok(contrastRatio('#ffffff', '#000000') > 20.9, 'contrast ratio sanity check');
  assert.equal(Number.isNaN(contrastRatio('#fff', '#000')), true, 'malformed hex is rejected');
  for (const th of ALL_THEMES) {
    const audit = auditThemeContrast(th);
    assert.equal(audit.fails.length, 0, `${th.name} contrast fails: ${JSON.stringify(audit.fails)}`);
    assert.equal(audit.ok, true, `${th.name} audit.ok`);
    assert.ok(audit.metrics.main >= 7.0, `${th.name} main text >= AAA (${audit.metrics.main})`);
    assert.ok(audit.metrics.muted >= 4.5, `${th.name} muted text >= AA (${audit.metrics.muted})`);
    assert.ok(audit.metrics.btn >= 4.5, `${th.name} button >= AA (${audit.metrics.btn})`);
    assert.ok(audit.metrics.inline >= 4.5, `${th.name} inline code >= AA (${audit.metrics.inline})`);
    assert.ok(audit.metrics.base16 >= 4.5, `${th.name} syntax palette >= AA (${audit.metrics.base16})`);
  }
  // 门禁必须真的能抓出退化：把主文字改成与画布同色应失败
  const broken = JSON.parse(JSON.stringify(ALL_THEMES[0]));
  broken.base30.white = broken.base30.black;
  assert.ok(auditThemeContrast(broken).fails.some(f => f.metric === 'main'), 'audit must catch low-contrast text');
});

test('manifest themes and panel list are derived from the single theme source without drift', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.contributes.themes, ALL_THEMES.map(toManifestTheme), 'manifest themes must equal toManifestTheme()');
  assert.deepEqual(manifest.contributes.themes.map(t => t.id), ALL_THEMES.map(t => t.name));
  assert.equal(THEME_COLLECTIONS.length, 2);
  assert.deepEqual(THEME_COLLECTIONS.map(c => [c.id, c.count]), [['inkstone', 6], ['texzi-origami', 10]]);
  assert.match(THEME_COLLECTIONS[1].credit, /AiurArtanis.*MIT/);
  for (const th of ALL_THEMES) {
    const item = toPanelThemeItem(th);
    assert.equal(item.name, th.name);
    assert.equal(item.type, th.type);
    assert.ok(item.collection === 'inkstone' || item.collection === 'texzi-origami');
    assert.equal(item.ribbon.length, 3);
    assert.equal(item.swatches.length, 5);
    assert.equal(item.displayName, th.displayName);
  }
});

test('plugin-themes 25 semantic slots are complete for all 16 themes (muted fixed, surfaces layered)', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  const hexRe = /^#[0-9a-f]{6}$/;
  assert.equal(MANIFEST_SEMANTIC_KEYS.length, 25);
  assert.equal(new Set(MANIFEST_SEMANTIC_KEYS).size, 25, 'semantic slot keys must be unique');
  for (const th of ALL_THEMES) {
    const b = th.base30;
    const sem = deriveSemanticColors(th);
    assert.deepEqual(Object.keys(sem), MANIFEST_SEMANTIC_KEYS, `${th.name} slot keys`);
    for (const [k, v] of Object.entries(sem)) assert.match(v, hexRe, `${th.name}.semantic.${k}=${v}`);
    if (th.collection === 'inkstone') {
      assert.equal(Object.keys(th.semantic || {}).length, 25, `${th.name} ships explicit 25 slots`);
      assert.deepEqual(sem, th.semantic, `${th.name} explicit semantic passthrough`);
    } else {
      assert.equal(th.semantic, undefined, `${th.name} derives 25 slots from base30`);
      const light = th.type === 'light';
      assert.equal(sem.background, light ? b.black : b.one_bg);
      assert.equal(sem.foreground, b.white);
      assert.equal(sem.card, light ? b.one_bg : b.black2);
      assert.equal(sem.popover, light ? '#ffffff' : b.one_bg2);
      assert.equal(sem.primary, b.blue);
      assert.equal(sem.primaryForeground, b.black);
      assert.equal(sem.secondary, light ? b.darker_black : b.one_bg2);
      assert.equal(sem.muted, light ? b.one_bg2 : b.one_bg3);
      assert.equal(sem.mutedForeground, b.grey_fg2);
      assert.equal(sem.accent, light ? b.black2 : b.one_bg3);
      assert.equal(sem.error, b.red);
      assert.equal(sem.border, b.grey);
      assert.equal(sem.input, light ? b.one_bg : b.black2);
      assert.equal(sem.ring, b.blue);
      assert.equal(sem.sidebar, light ? b.statusline_bg : b.darker_black);
      assert.equal(sem.sidebarAccent, b.black2);
      assert.equal(sem.sidebarBorder, b.line);
      assert.equal(sem.chatUserBg, light ? b.darker_black : b.one_bg2);
    }
    // 修复 muted 误填：muted 必须是表面色，不能复用文字灰 grey_fg2
    assert.notEqual(sem.muted, sem.mutedForeground, `${th.name} muted must be a surface`);
    assert.notEqual(sem.muted, b.grey_fg2, `${th.name} muted must not reuse grey_fg2`);
    // 表面层次：卡片 / 侧栏必须与主画布可区分，边框保持发丝感
    assert.notEqual(sem.card, sem.background, `${th.name} card vs background`);
    assert.notEqual(sem.sidebar, sem.background, `${th.name} sidebar vs background`);
    assert.ok(contrastRatio(sem.card, sem.background) >= 1.01, `${th.name} card lift`);
    assert.ok(contrastRatio(sem.sidebar, sem.background) >= 1.005, `${th.name} sidebar lift`);
    assert.ok(contrastRatio(sem.border, sem.background) >= 1.25, `${th.name} border visibility`);
    // manifest 输出必须与派生 25 槽完全一致
    const mt = manifest.contributes.themes.find(t => t.id === th.name);
    assert.deepEqual(mt.colors, sem, `${th.name} manifest colors`);
  }
  // 语义槽门禁必须能抓出退化
  const broken = JSON.parse(JSON.stringify(INKSTONE_THEMES[0]));
  broken.semantic.foreground = broken.semantic.background;
  assert.ok(auditThemeContrast(broken).fails.some(f => f.metric === 'semMain'), 'audit must catch semantic main text');
  const brokenPrimary = JSON.parse(JSON.stringify(INKSTONE_THEMES[0]));
  brokenPrimary.semantic.primaryForeground = brokenPrimary.semantic.primary;
  assert.ok(auditThemeContrast(brokenPrimary).fails.some(f => f.metric === 'semPrimary'), 'audit must catch primary button contrast');
  const brokenMuted = JSON.parse(JSON.stringify(INKSTONE_THEMES[1]));
  brokenMuted.semantic.mutedForeground = brokenMuted.semantic.muted;
  assert.ok(auditThemeContrast(brokenMuted).fails.some(f => f.metric === 'semMuted'), 'audit must catch muted text contrast');
});

test('Inkstone Base46 stair-step no longer collapses (dark 6 layers, light 3 surfaces, hairline borders)', () => {
  const byName = new Map(INKSTONE_THEMES.map(t => [t.name, t]));
  for (const name of ['inkstone-xuanmo', 'inkstone-xuanmo-dimmed', 'inkstone-canghai']) {
    const b = byName.get(name).base30;
    assert.notEqual(b.black, b.darker_black, `${name} sidebar vs black`);
    assert.notEqual(b.one_bg, b.black, `${name} canvas must lift above black`);
    assert.ok(contrastRatio(b.one_bg, b.darker_black) >= 1.05, `${name} sidebar->canvas step`);
    assert.ok(contrastRatio(b.black2, b.one_bg) >= 1.12, `${name} canvas->card step`);
    assert.ok(contrastRatio(b.grey, b.one_bg) >= 1.25 && contrastRatio(b.grey, b.one_bg) <= 1.7, `${name} hairline border`);
  }
  for (const name of ['inkstone-qingci', 'inkstone-xuanzhi', 'inkstone-xuanzhi-dimmed']) {
    const b = byName.get(name).base30;
    assert.notEqual(b.darker_black, b.one_bg2, `${name} darker_black vs one_bg2`);
    assert.notEqual(b.black2, b.one_bg3, `${name} black2 vs one_bg3`);
    assert.notEqual(b.pink, b.white, `${name} pink must not reuse text gray`);
  }
  // 青瓷 25 槽精确值锚点（浅色多层表面生效）
  const qingci = byName.get('inkstone-qingci').semantic;
  assert.equal(qingci.background, '#e8f0ec');
  assert.equal(qingci.sidebar, '#e1eae4');
  assert.equal(qingci.card, '#f2f8f4');
  assert.equal(qingci.input, '#edf4ef');
  assert.equal(qingci.chatUserBg, '#d7e4de');
  assert.equal(qingci.muted, '#d7e2da');
  assert.equal(qingci.mutedForeground, '#495554');
  // 玄墨「红做记号，青做动作」：error 走红，primary/ring 走交互蓝
  const xuanmo = byName.get('inkstone-xuanmo');
  assert.equal(xuanmo.semantic.primary, xuanmo.base30.blue);
  assert.equal(xuanmo.semantic.ring, xuanmo.base30.blue);
  assert.equal(xuanmo.semantic.error, xuanmo.base30.red);
});

test('third-party attribution and MIT license are preserved across repo files', () => {
  const notices = readFileSync(join(ROOT, 'THIRD-PARTY-NOTICES.md'), 'utf8');
  assert.match(notices, /AiurArtanis/);
  assert.match(notices, /Copyright \(c\) 2026 AiurArtanis \(Texzi\)/);
  assert.match(notices, /MIT License/);
  assert.match(notices, /Permission is hereby granted, free of charge/);
  assert.match(notices, /texzi-origami-orca/);
  assert.match(notices, /Konata9\/inkstone/, 'Konata9/inkstone layering reference must be attributed');
  assert.match(notices, /Copyright \(c\) 2026 Moguan contributors/);

  const texSrc = readFileSync(join(ROOT, 'src', 'texzi-origami-themes.mjs'), 'utf8');
  assert.match(texSrc, /AiurArtanis/);
  assert.match(texSrc, /MIT/);
  assert.match(texSrc, /Copyright \(c\) 2026 AiurArtanis \(Texzi\)/);

  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  assert.match(readme, /AiurArtanis/);
  assert.match(readme, /MIT/);
  assert.match(readme, /THIRD-PARTY-NOTICES\.md/);

  const views = readFileSync(join(ROOT, 'panel', 'views.js'), 'utf8');
  assert.match(views, /AiurArtanis/);
  assert.match(views, /MIT/);

  const rootLicense = readFileSync(join(ROOT, 'LICENSE'), 'utf8');
  assert.match(rootLicense, /Copyright \(c\) 2026 wahaha1024/, 'project LICENSE must stay untouched');
});

test('buildPanelHtml inlines assets with zero Orca shell, private paths, or OhMyToken remnants', () => {
  const html = buildPanelHtml(ROOT);
  assert.ok(html.length > 40_000 && html.length < 1_500_000, `unexpected html size: ${html.length}`);
  assert.ok(!/<link\s+rel="stylesheet"\s+href=/i.test(html), 'external stylesheet link should be inlined');
  assert.ok(!/<script\s+src=/i.test(html), 'external script tags should be inlined');
  assert.ok(html.includes('window.OhMyAlma'), 'native Alma bridge exposed');
  assert.ok(html.includes('inkstoneThemeGrid'), 'inkstone grid inlined');
  assert.ok(html.includes('ink-ribbon'), 'z-ribbon styles inlined');
  assert.ok(html.includes('data-theme-mode'), 'theme mode filter inlined');
  assert.ok(html.includes('prefers-reduced-motion'), 'reduced-motion fallback inlined');
  assert.ok(!html.includes('window.orca'), 'no window.orca compatibility shim');
  assert.ok(!html.includes('OhMyToken'), 'no OhMyToken branding remnants');
  assert.ok(!html.includes('/Users/wahaha'), 'no private local paths leaked');
  assert.ok(!html.includes('setSshHosts'), 'no sshHosts shell control');
});

test('alma-source fixture: 5-dim token split, dynamic ACP dedupe, opencode-acp preservation, catalog & rowid cursor', async () => {
  const { dir, dbPath } = createTempAlmaFixture();
  const alma = createAlmaSourceScanner(dir);
  const sc = createScanner({ home: dir });
  try {
    const settings = {
      almaDbPath: dbPath,
      includeAlmaAux: true,
      dedupeAlmaAcp: true,
      enableAntigravity: true,
    };
    const first = await alma.scan(settings, { force: true });
    assert.equal(first.stats.exists, true);
    assert.ok(first.stats.workerPid > 0 && first.stats.workerPid !== process.pid, 'query must run in separate OS child PID');
    assert.equal(first.stats.acpDeduped, 1, 'my-agy-bridge should be dynamically deduped via acp_command=agy');
    assert.equal(first.stats.mainCount, 2, 'magpie + opencode-acp preserved');
    assert.equal(first.stats.auxCount, 1);

    const u1 = first.records.find(r => r.id === 'alma:u-1');
    assert.ok(u1);
    assert.equal(u1.inputTokens, 1500, '5000 - 3000(cr) - 500(cw)');
    assert.equal(u1.cacheReadTokens, 3000);
    assert.equal(u1.cacheWriteTokens, 500);
    assert.equal(u1.outputTokens, 600, '1000 - 400(reasoning)');
    assert.equal(u1.thinkingTokens, 400);
    assert.equal(u1.durationMs, 5000);
    assert.equal(u1.contextWindow, 1048576, 'should read authoritative 1M window from providers.available_models, not 128k regex');

    const u3 = first.records.find(r => r.id === 'alma:u-3');
    assert.ok(u3, 'opencode-acp must NOT be silently dropped');

    const pricing = alma.getPricingCatalog();
    assert.equal(pricing['armor/auto-deepseek-v4.1-flash']?.input, 0.3);
    assert.equal(pricing['llama-4-maverick']?.input, 0.5);

    // 验证 rowid 游标增量扫描：插入新行后第二次扫描为 incremental=true 且仅返回 1 条 delta
    const db = new DatabaseSync(dbPath);
    db.prepare('INSERT INTO usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      'u-4', 'm-4', 'th-1', 'armor/auto-deepseek-v4.1-flash', 'magpie',
      1000, 500, 0, 0, 0, 1500, '2026-12-28T03:01:00.000Z', '2026-12-28T03:01:02.000Z'
    );
    db.close();

    const second = await alma.scan(settings);
    assert.equal(second.changed, true);
    assert.equal(second.incremental, true);
    assert.equal(second.deltaRecords.length, 1);
    assert.equal(second.deltaRecords[0].id, 'alma:u-4');
    assert.ok(second.stats.workerPid > 0 && second.stats.workerPid !== process.pid, 'incremental scan must run in separate OS child PID');

    // 验证 scanner 集成与版本号递增
    await sc.scan({
      enableAlma: true,
      almaDbPath: dbPath,
      includeAlmaAux: true,
      dedupeAlmaAcp: true,
      enableClaude: false,
      enableCodex: false,
      enableAntigravity: true,
      enableGemini: false,
      enablePi: false,
    });
    const v1 = sc.getVersion();
    assert.ok(v1 > 0);
    assert.equal(sc.resolveContextWindow('armor/auto-deepseek-v4.1-flash', 'magpie'), 1048576);
    assert.equal(sc.getAlmaPricingCatalog()['armor/auto-deepseek-v4.1-flash']?.output, 1.2);
  } finally {
    alma.dispose();
    sc.dispose();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

test('alma-source static isolation guard and antigravity-db sqlite-compat preservation', () => {
  const raw = readFileSync(join(ROOT, 'src', 'alma-source.mjs'), 'utf8');
  const codeOnly = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!codeOnly.includes('openReadOnlySqlite'), 'alma-source must not open sqlite in host process');
  assert.ok(!codeOnly.includes('worker_threads'), 'alma-source must not use worker_threads (shared PID)');
  assert.ok(!codeOnly.includes('execFileSync'), 'alma-source must not use sync execFileSync');
  assert.ok(!codeOnly.includes('spawnSync'), 'alma-source must not use sync spawnSync');
  assert.ok(!codeOnly.includes('immutable=1'), 'alma-source must not use immutable=1');

  const dir = mkdtempSync(join(tmpdir(), 'oh-my-alma-agy-compat-'));
  const agyPath = join(dir, 'conv-123.db');
  const almaDbPath = join(dir, 'chat_threads.db');
  const almaDbUpperPath = join(dir, 'CHAT_THREADS.DB');
  const origArgv = process.argv.slice();
  const origWorkerEnv = process.env.OH_MY_ALMA_SQLITE_WORKER;
  try {
    const db = new DatabaseSync(agyPath);
    db.exec("CREATE TABLE steps (idx INTEGER PRIMARY KEY, val TEXT); INSERT INTO steps VALUES (1, 'ok');");
    db.close();
    const dummyAlma = new DatabaseSync(almaDbPath);
    dummyAlma.exec('CREATE TABLE t (id INTEGER PRIMARY KEY);');
    dummyAlma.close();

    const ro = openReadOnlySqlite(agyPath);
    assert.ok(ro, 'openReadOnlySqlite must still work for non-chat_threads.db (antigravity-db)');
    try {
      const row = ro.get('SELECT val FROM steps WHERE idx = 1');
      assert.equal(row?.val, 'ok');
    } finally {
      ro.close();
    }

    // 模拟 Alma 宿主 server.mjs 进程：chat_threads.db（大小写不敏感）必须被拦截，antigravity-db 仍可用
    process.argv = [...origArgv, '/Applications/Alma.app/Contents/Resources/alma-server/lib/server.mjs'];
    delete process.env.OH_MY_ALMA_SQLITE_WORKER;
    assert.equal(openReadOnlySqlite(almaDbPath), null, 'host server.mjs must block chat_threads.db');
    assert.equal(openReadOnlySqlite(almaDbUpperPath), null, 'host server.mjs must block CHAT_THREADS.DB');

    const hostAgy = openReadOnlySqlite(agyPath);
    assert.ok(hostAgy, 'host server.mjs must preserve openReadOnlySqlite for antigravity-db');
    hostAgy.close();

    // 子进程显式携带 OH_MY_ALMA_SQLITE_WORKER=1 时放行
    process.env.OH_MY_ALMA_SQLITE_WORKER = '1';
    const workerAlma = openReadOnlySqlite(almaDbPath);
    assert.ok(workerAlma, 'isolated worker env must allow read-only open of chat_threads.db');
    workerAlma.close();
  } finally {
    process.argv = origArgv;
    if (origWorkerEnv === undefined) delete process.env.OH_MY_ALMA_SQLITE_WORKER;
    else process.env.OH_MY_ALMA_SQLITE_WORKER = origWorkerEnv;
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

test('gate 2: WAL/SHM inode stays intact across external writes/checkpoints and repeated alma scans', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-alma-wal-'));
  const dbPath = join(dir, 'chat_threads.db');
  let hostDb = null;
  const alma = createAlmaSourceScanner(dir);
  try {
    hostDb = new DatabaseSync(dbPath);
    hostDb.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT, path TEXT, worktree_branch TEXT);
      CREATE TABLE chat_threads (id TEXT PRIMARY KEY, title TEXT, model TEXT, workspace_id TEXT, is_generating INTEGER DEFAULT 0, updated_at TEXT);
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        role TEXT,
        content TEXT,
        FOREIGN KEY (thread_id) REFERENCES chat_threads(id) ON DELETE CASCADE
      );
      CREATE TABLE usage_records (
        id TEXT PRIMARY KEY, message_id TEXT, thread_id TEXT, model TEXT, provider_id TEXT,
        input_tokens INTEGER, output_tokens INTEGER, cached_input_tokens INTEGER,
        cache_write_input_tokens INTEGER, reasoning_tokens INTEGER, total_tokens INTEGER,
        timestamp TEXT, created_at TEXT
      );
      CREATE TABLE aux_usage_records (
        id TEXT PRIMARY KEY, purpose TEXT, model TEXT, provider_id TEXT, thread_id TEXT,
        input_tokens INTEGER, output_tokens INTEGER, cached_input_tokens INTEGER,
        cache_write_input_tokens INTEGER, reasoning_tokens INTEGER, total_tokens INTEGER,
        timestamp TEXT, created_at TEXT
      );
      CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT, type TEXT, acp_command TEXT, available_models TEXT, enabled INTEGER DEFAULT 1);
      CREATE TABLE model_capabilities_cache (id TEXT PRIMARY KEY, capabilities TEXT);
      CREATE TABLE provider_models_cache (id TEXT PRIMARY KEY, provider_id TEXT, models TEXT);
      INSERT INTO workspaces VALUES ('ws-1', 'wal-proj', '/tmp/wal', 'main');
      INSERT INTO chat_threads VALUES ('th-init', 'Init', 'gpt-5', 'ws-1', 0, '2026-12-28T04:00:00Z');
      INSERT INTO usage_records VALUES ('u-init', 'm-init', 'th-init', 'gpt-5', 'openai', 100, 50, 0, 0, 0, 150, '2026-12-28T04:00:00Z', '2026-12-28T04:00:01Z');
    `);

    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    assert.ok(existsSync(walPath) && existsSync(shmPath), 'WAL and SHM files must exist');
    const walIno = statSync(walPath, { bigint: true }).ino;
    const shmIno = statSync(shmPath, { bigint: true }).ino;
    const settings = { almaDbPath: dbPath, includeAlmaAux: true, dedupeAlmaAcp: false };

    const extWriterScript = `
      const { DatabaseSync } = require('node:sqlite');
      const [dbPath, idx, doCkpt] = process.argv.slice(1);
      const db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout = 2000; PRAGMA foreign_keys = ON;');
      const tid = 'th-ext-' + idx;
      const uid = 'u-ext-' + idx;
      const ts = '2026-12-28T04:0' + idx + ':00.000Z';
      db.prepare('INSERT INTO chat_threads VALUES (?, ?, ?, ?, ?, ?)').run(tid, 'Ext ' + idx, 'gpt-5', 'ws-1', 0, ts);
      db.prepare('INSERT INTO usage_records VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(uid, 'm-' + idx, tid, 'gpt-5', 'openai', 200, 80, 0, 0, 0, 280, ts, ts);
      if (doCkpt === '1') {
        db.exec('PRAGMA wal_checkpoint(PASSIVE);');
      }
      db.close();
    `;

    for (let i = 1; i <= 4; i++) {
      execFileSync(process.execPath, ['--no-warnings', '-e', extWriterScript, dbPath, String(i), i % 2 === 0 ? '1' : '0']);
      const res = await alma.scan(settings);
      assert.ok(res.stats.workerPid > 0 && res.stats.workerPid !== process.pid, `round ${i}: worker PID must differ`);
      assert.ok(res.records.some(r => r.id === `alma:u-ext-${i}`), `round ${i}: uncheckpointed WAL row must be visible`);

      // 模拟 Node 宿主对外部 Go 刚写入的 thread_id 插入消息，不得触发 FOREIGN KEY constraint failed
      assert.doesNotThrow(() => {
        hostDb.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run(`msg-${i}`, `th-ext-${i}`, 'assistant', `ok-${i}`);
      }, `round ${i}: hostDb must see external thread_id without FOREIGN KEY error`);

      assert.equal(statSync(walPath, { bigint: true }).ino, walIno, `round ${i}: WAL inode must not split`);
      assert.equal(statSync(shmPath, { bigint: true }).ino, shmIno, `round ${i}: SHM inode must not split`);
    }
  } finally {
    alma.dispose();
    if (hostDb) {
      try { hostDb.close(); } catch {}
    }
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

test('gate 3: single-flight coalescing, non-blocking event loop, timeout/failure cache fallback, and dispose cleanup', async () => {
  const { dir, dbPath } = createTempAlmaFixture();
  const alma = createAlmaSourceScanner(dir);
  const timeoutAlma = createAlmaSourceScanner(dir, {
    workerTimeoutMs: 150,
    workerScript: 'setInterval(() => {}, 1000);',
  });
  const sleepAlma = createAlmaSourceScanner(dir, {
    workerTimeoutMs: 10_000,
    workerScript: 'setTimeout(() => {}, 30000);',
  });
  try {
    const settings = { almaDbPath: dbPath, includeAlmaAux: true, dedupeAlmaAcp: true, enableAntigravity: true };

    // 1. 并发 5 次触发 single-flight，期间主事件循环心跳必须正常推进
    let heartbeatTicks = 0;
    const hb = setInterval(() => { heartbeatTicks++; }, 5);
    const results = await Promise.all([
      alma.scan(settings),
      alma.scan(settings),
      alma.scan(settings),
      alma.scan(settings),
      alma.scan(settings),
    ]);
    clearInterval(hb);

    assert.ok(heartbeatTicks >= 1, 'event loop must stay responsive during async child scan');
    assert.equal(alma.getStats().spawnCount, 1, 'concurrent scans must coalesce into a single child process');
    assert.ok(results[0].records.length >= 3);
    const cachedCount = results[0].records.length;

    // 2. 挂起 worker 超时后快速降级且无残留子进程
    const t0 = Date.now();
    const timedOut = await timeoutAlma.scan(settings, { force: true });
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 2000, `timeout fallback took too long: ${elapsed}ms`);
    assert.equal(timedOut.changed, false);
    assert.match(String(timedOut.stats.lastError || ''), /timeout/i);
    assert.equal(timeoutAlma.getActiveChildCount(), 0);

    // 3. 已有缓存数据时遇到损坏/失败查询保留旧缓存不崩溃
    const failCacheAlma = createAlmaSourceScanner(dir);
    try {
      const okRes = await failCacheAlma.scan(settings, { force: true });
      assert.equal(okRes.records.length, cachedCount);
      const badDb = join(dir, 'corrupt.db');
      const db = new DatabaseSync(badDb);
      db.exec('CREATE TABLE dummy (id INT);');
      db.close();
      // 仅使用会失败的脚本模拟故障保留
      const flaky = createAlmaSourceScanner(dir, {
        workerScript: 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const r=JSON.parse(s);if(r.dbPath.includes("corrupt"))process.exit(2);process.stdout.write(JSON.stringify({ok:true,workerPid:process.pid,isFull:true,catalog:null,mainRows:[{_rowid:1,id:"k1",thread_id:"t1",model:"gpt-5",input_tokens:10,output_tokens:5,cached_input_tokens:0,cache_write_input_tokens:0,reasoning_tokens:0,total_tokens:15,timestamp:"2026-12-28T03:00:00Z",created_at:"2026-12-28T03:00:01Z"}],auxRows:[],activeThreads:[]}));});',
      });
      try {
        const good = await flaky.scan(settings, { force: true });
        assert.equal(good.records.length, 1);
        const fallback = await flaky.scan({ ...settings, almaDbPath: badDb }, { force: true });
        assert.equal(fallback.changed, false);
        assert.equal(fallback.records.length, 1, 'cached records must be preserved on worker failure');
      } finally {
        flaky.dispose();
      }
    } finally {
      failCacheAlma.dispose();
    }

    // 4. 并发 force: true 合并：峰值并发子进程 <= 1，且 4 次并发 force 合流为至多 1 次追扫
    const forceAlma = createAlmaSourceScanner(dir);
    let sampledPeak = 0;
    const peakSampler = setInterval(() => {
      sampledPeak = Math.max(sampledPeak, forceAlma.getActiveChildCount());
    }, 5);
    try {
      const forceResults = await Promise.all([
        forceAlma.scan(settings, { force: true }),
        forceAlma.scan(settings, { force: true }),
        forceAlma.scan(settings, { force: true }),
        forceAlma.scan(settings, { force: true }),
      ]);
      clearInterval(peakSampler);
      assert.ok(sampledPeak <= 1, `sampled peak active children must be <= 1, got ${sampledPeak}`);
      assert.ok(forceAlma.getStats().peakActiveChildren <= 1, `peakActiveChildren must be <= 1, got ${forceAlma.getStats().peakActiveChildren}`);
      assert.ok(forceAlma.getStats().spawnCount <= 2, `concurrent force scans must coalesce to <= 2 spawns, got ${forceAlma.getStats().spawnCount}`);
      assert.equal(forceAlma.getActiveChildCount(), 0);
      for (const r of forceResults) {
        assert.ok(r.records.length >= cachedCount, 'every concurrent force caller must get valid records');
        assert.ok(r.stats.workerPid > 0 && r.stats.workerPid !== process.pid, 'force scan workerPid must differ from host PID');
      }
    } finally {
      clearInterval(peakSampler);
      forceAlma.dispose();
    }

    // 5. 并发 force: true 等待期间 dispose() 不得再拉起追扫子进程，且立即清理
    const d0 = Date.now();
    const pending1 = sleepAlma.scan(settings, { force: true });
    const pending2 = sleepAlma.scan(settings, { force: true });
    await new Promise((r) => setTimeout(r, 30));
    sleepAlma.dispose();
    const [disposedRes1, disposedRes2] = await Promise.all([pending1, pending2]);
    assert.ok((Date.now() - d0) < 2000, 'dispose must abort in-flight worker quickly');
    assert.equal(disposedRes1.changed, false);
    assert.equal(disposedRes2.changed, false);
    assert.equal(sleepAlma.getStats().spawnCount, 1, 'dispose during queued force must not trigger follow-up spawn');
    assert.equal(sleepAlma.getActiveChildCount(), 0);
  } finally {
    alma.dispose();
    timeoutAlma.dispose();
    sleepAlma.dispose();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

test('pricing priority: custom > host (Alma) > synced > bundled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-alma-price-'));
  try {
    const book = createPriceBook(dir);
    book.applySync([{ model: 'claude-sonnet-4-6', next: { input: 2.5, output: 12, cacheRead: 0.25 } }]);
    assert.equal(book.resolve('claude-sonnet-4-6')?.layer, 'synced');

    book.setHostPrices({
      'claude-sonnet-4-6': { provider: 'magpie', input: 1.8, output: 9.0, cacheRead: 0.18 },
      'custom-relay/alpha-model': { provider: 'magpie', input: 0.4, output: 1.6, cacheRead: 0.04 },
    });
    assert.equal(book.resolve('claude-sonnet-4-6')?.layer, 'host');
    assert.equal(book.resolve('claude-sonnet-4-6')?.input, 1.8);
    assert.equal(book.resolve('custom-relay/alpha-model')?.layer, 'host');

    book.saveCustomModels({ 'claude-sonnet-4-6': { input: 1.1, output: 5.5, cacheRead: 0.1 } });
    assert.equal(book.resolve('claude-sonnet-4-6')?.layer, 'custom');
    assert.equal(book.resolve('claude-sonnet-4-6')?.input, 1.1);
    assert.ok(book.status().hostCount >= 2);
  } finally {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

test('context-water supports alma label, cacheWrite inclusion, and activeThreadId pinning', () => {
  const now = Date.now();
  const res = evaluateContextWater({
    now,
    warnK: 400,
    dangerK: 500,
    activeThreadId: 'th-cur',
    almaActiveThreads: [{ id: 'th-cur', title: '当前会话' }],
    records: [
      {
        source: 'claude',
        sessionId: 'c-big',
        project: 'big',
        inputTokens: 100_000,
        cacheReadTokens: 200_000,
        cacheWriteTokens: 50_000,
        ts: now - 10_000,
      },
      {
        source: 'alma',
        sessionId: 'th-cur',
        sessionTitle: '当前会话',
        project: 'demo',
        inputTokens: 10_000,
        cacheReadTokens: 20_000,
        cacheWriteTokens: 15_000,
        ts: now - 5_000,
      },
    ],
  });
  assert.equal(res.active.length, 2);
  assert.equal(res.active[0].source, 'alma', 'activeThreadId should pin alma thread to top');
  assert.equal(res.active[0].isActiveThread, true);
  assert.equal(res.active[0].contextTokens, 45_000, 'alma must include cacheWriteTokens');
  assert.match(res.active[0].label, /^Alma · /);
});

test('computeBudgetStatus and mergeThemeStylesPatch preserve existing styles and user font', () => {
  const b = computeBudgetStatus(8.5, 50, { dailyBudgetUsd: 10, monthlyBudgetUsd: 200 });
  assert.equal(b.level, 'warn');
  assert.equal(b.dailyPct, 85);

  const merged = mergeThemeStylesPatch(
    {
      'custom:other-theme': { square: false, font: 'JetBrains Mono' },
      'custom:inkstone-qingci': { square: true, font: 'Maple Mono NF CN' },
    },
    {
      'custom:inkstone-qingci': { chrome: '', square: true },
      'custom:inkstone-xuanmo': { chrome: '', square: true },
    }
  );
  assert.deepEqual(merged['custom:other-theme'], { square: false, font: 'JetBrains Mono' });
  assert.equal(merged['custom:inkstone-qingci'].font, 'Maple Mono NF CN', 'existing custom font must be preserved');
  assert.equal(merged['custom:inkstone-xuanmo'].font, undefined, 'new theme must not inject hardcoded font');

  const merged2 = mergeThemeStylesPatch(
    {
      'custom:other-theme': { square: true },
      'custom:inkstone-qingci': { square: true, font: 'Maple Mono NF CN' },
    },
    {
      'custom:inkstone-qingci': { chrome: '', square: true },
      'custom:texzi-soft-ribbon-light': { chrome: '', square: false },
    }
  );
  assert.equal(merged2['custom:texzi-soft-ribbon-light'].square, false, 'origami themes keep rounded style');
  assert.equal(merged2['custom:texzi-soft-ribbon-light'].font, undefined);
  assert.equal(merged2['custom:inkstone-qingci'].font, 'Maple Mono NF CN');
  assert.deepEqual(merged2['custom:other-theme'], { square: true });
});

test('createLatestWinsQueue coalesces concurrent theme switches to the latest target', async () => {
  const queue = createLatestWinsQueue();
  const applied = [];
  const run = label => queue.enqueue(async () => {
    applied.push(label);
    await new Promise(r => setTimeout(r, 10));
    return { ok: true, label };
  });

  const results = await Promise.all([run('a'), run('b'), run('c')]);
  assert.equal(results.length, 3);
  assert.deepEqual(applied, ['c'], 'only the latest queued switch may run');
  assert.equal(results[2].label, 'c');
  assert.equal(results[0].superseded, true);
  assert.equal(results[1].superseded, true);
  assert.equal(queue.stats().enqueued, 3);
  assert.equal(queue.stats().executed, 1);

  // 串行单次调用正常执行，且失败不会毒化后续队列
  const single = await queue.enqueue(async () => ({ ok: true, label: 'd' }));
  assert.equal(single.label, 'd');
  await assert.rejects(() => queue.enqueue(async () => { throw new Error('boom'); }), /boom/);
  const after = await queue.enqueue(async () => ({ ok: true, label: 'e' }));
  assert.equal(after.label, 'e');

  // 前一个已开始执行时到达的新请求必须排队执行（最新目标不被丢弃）
  const order = [];
  const slow = queue.enqueue(async () => {
    order.push('slow');
    await new Promise(r => setTimeout(r, 20));
    return { ok: true, label: 'slow' };
  });
  await new Promise(r => setTimeout(r, 2));
  const fast = queue.enqueue(async () => {
    order.push('fast');
    return { ok: true, label: 'fast' };
  });
  const [slowRes, fastRes] = await Promise.all([slow, fast]);
  assert.deepEqual(order, ['slow', 'fast'], 'running task finishes, then the latest queued target runs');
  assert.equal(slowRes.label, 'slow');
  assert.equal(fastRes.label, 'fast');
  assert.equal(fastRes.superseded, undefined);
});

test('release gate: version is consistent across manifest, package and CHANGELOG', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/, 'manifest version must be SemVer');
  assert.equal(pkg.version, manifest.version, 'package.json version must match manifest.json');
  const changelog = readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8');
  const escaped = manifest.version.replace(/\./g, '\\.');
  const heading = new RegExp(`^#{1,3}\\s*\\[?v?${escaped}\\]?`, 'm');
  assert.match(changelog, heading, 'CHANGELOG.md must contain a heading for the current version');
});

test('release gate: manifest exposes store metadata and repository links', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(manifest.icon, 'assets/icon.png');
  assert.ok(existsSync(join(ROOT, manifest.icon)), 'manifest icon must exist on disk');
  assert.equal(manifest.repository, 'https://github.com/wahaha1024/OhMyAlma');
  assert.equal(manifest.homepage, 'https://github.com/wahaha1024/OhMyAlma#readme');
  assert.match(manifest.description, /local-only|read-only/i, 'description must state local read-only scope');
  assert.match(manifest.description, /no auth, no proxy/i, 'description must disclaim Antigravity auth/proxy');
  assert.equal(pkg.repository?.url, `${manifest.repository}.git`);
  assert.equal(pkg.homepage, manifest.homepage);
  assert.equal(pkg.license, manifest.license);
  assert.match(pkg.engines?.node || '', />=22/, 'node:sqlite test suite requires Node >= 22');
  for (const doc of ['README.md', 'README.zh-CN.md', 'CONTRIBUTING.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    assert.ok(existsSync(join(ROOT, doc)), `${doc} must exist`);
  }
});

test('release gate: no legacy brand assets, no private paths and full theme gallery in docs', () => {
  for (const legacy of ['assets/cover.jpg', 'assets/social-preview.jpg']) {
    assert.equal(existsSync(join(ROOT, legacy)), false, `${legacy} (legacy watermark) must not ship`);
  }
  const shipped = [
    'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'CONTRIBUTING.md',
    'manifest.json', 'package.json', 'THIRD-PARTY-NOTICES.md', 'main.ts',
    ...['src/alma-source.mjs', 'src/sqlite-compat.mjs', 'src/scanner.mjs', 'src/themes.mjs',
      'src/inkstone-themes.mjs', 'src/texzi-origami-themes.mjs'],
  ];
  for (const f of shipped) {
    const text = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(!/OhMyToken|ORCA PLUGIN/.test(text), `${f} must not mention the legacy brand`);
    assert.ok(!/\/Users\/[A-Za-z0-9_-]+\//.test(text), `${f} must not contain a private absolute path`);
  }
  for (const f of ['README.md', 'README.zh-CN.md']) {
    const text = readFileSync(join(ROOT, f), 'utf8');
    for (const th of ALL_THEMES) {
      assert.ok(text.includes(th.displayName), `${f} must showcase theme ${th.displayName}`);
    }
  }
  assert.match(readFileSync(join(ROOT, 'README.md'), 'utf8'), /README\.zh-CN\.md/, 'English README must link to Chinese README');
  assert.match(readFileSync(join(ROOT, 'README.zh-CN.md'), 'utf8'), /README\.md/, 'Chinese README must link to English README');
});
