import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import { createAlmaSourceScanner } from '../src/alma-source.mjs';
import { openReadOnlySqlite } from '../src/sqlite-compat.mjs';
import { createPriceBook } from '../src/pricing.mjs';
import { createScanner, parseJsonlLine } from '../src/scanner.mjs';
import { buildContextAlertTooltip, evaluateContextWater } from '../src/context-water.mjs';
import { buildMonitorSnapshot } from '../src/monitor.mjs';
import { buildTurnsFromRecords, parseHerdrTurnsFromFile } from '../src/herdr-turns.mjs';
import { evaluateContextWatermark } from '../src/report.mjs';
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
import {
  buildReportForwardDirective,
  buildPanelHtml,
  classifyWatchdogState,
  computeBudgetStatus,
  createLatestWinsQueue,
  createReportForwardGuard,
  createWatchdogService,
  createWorkspaceOpenHandler,
  filterGroupRooms,
  isGroupRoom,
  mergeThemeStylesPatch,
  normalizeWatchdogConfig,
  parseWatchdogLog,
  parseWatchdogResult,
  validateWatchdogConfig,
  WATCHDOG_DEFAULT_CONFIG,
} from '../main.ts';
import { computeGreenState, readGreenConfig, saveGreenConfig, saveGreenRestore, toggleGreenMode } from '../src/green-mode.mjs';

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
    CREATE TABLE chat_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT,
      message TEXT,
      metadata TEXT,
      created_at TEXT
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

  // usage_records 是整轮多次调用累计值，chat_messages.metadata.usage.inputTokens 才是单次上下文占用
  db.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?, ?)').run(
    'm-1', 'th-1', '{}', JSON.stringify({ usage: { inputTokens: 1800 } }), nowIsoEnd
  );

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
    assert.equal(u1.contextTokens, 1800, 'context occupancy must come from chat_messages.metadata.usage.inputTokens, not summed usage_records');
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

test('context-water uses real per-request contextTokens for Alma and avoids false high-water alerts', () => {
  const now = Date.now();
  const res = evaluateContextWater({
    now,
    warnK: 400,
    dangerK: 500,
    activeThreadId: 'my6sjnqyykiwzi4du3z',
    records: [
      {
        source: 'alma',
        sessionId: 'my6sjnqyykiwzi4du3z',
        sessionTitle: 'Room lane · Developer · 插件',
        project: 'coding',
        contextWindow: 400_000,
        // 同轮多次 API 调用累计 1,504,188，但真实上下文只有 113,683
        inputTokens: 1_390_476,
        cacheReadTokens: 1_283_712,
        contextTokens: 113_683,
        ts: now - 8_000,
      },
      {
        source: 'alma',
        sessionId: 'my7yxcvyfz9f307uenr',
        sessionTitle: '开发: 移除输入框左侧 toolbarBtn',
        project: 'coding',
        contextWindow: 400_000,
        inputTokens: 113_507,
        cacheReadTokens: 420_736,
        contextTokens: 40_252,
        ts: now - 6_000,
      },
      {
        source: 'alma',
        sessionId: 'alma-aux-tool',
        isSubagent: true,
        project: 'coding',
        inputTokens: 6_600,
        contextTokens: 6_600,
        ts: now - 1_000,
      },
    ],
  });
  assert.equal(res.level, 'normal', 'summed multi-call usage_records must not trigger false danger');
  assert.equal(res.exceeded.length, 0);
  assert.equal(res.active.length, 2, 'aux subagent requests must be excluded');
  assert.equal(res.active[0].contextTokens, 113_683);
  assert.equal(res.active[0].isActiveThread, true);
  assert.match(res.active[0].label, /当前对话|Room lane/);
  assert.notEqual(res.active[0].label, res.active[1].label, 'threads sharing a workspace must be distinguishable');
  assert.match(res.active[1].label, /开发: 移除/);
  assert.match(buildContextAlertTooltip([res.active[0]], 500), /28%/);
});

test('context-water keys Alma by full thread ID so similar prefixes do not mis-pin active session', () => {
  const now = Date.now();
  const res = evaluateContextWater({
    now,
    activeThreadId: 'th-common-AAA',
    records: [
      {
        source: 'alma', sessionId: 'th-common-AAA', project: 'coding',
        inputTokens: 20_000, contextTokens: 20_000, ts: now - 5_000,
      },
      {
        source: 'alma', sessionId: 'th-common-BBB', project: 'coding',
        inputTokens: 430_000, contextTokens: 430_000, ts: now - 3_000,
      },
    ],
  });
  assert.equal(res.active.length, 2);
  assert.equal(res.active.find(s => s.session === 'th-common-AAA')?.isActiveThread, true);
  assert.equal(res.active.find(s => s.session === 'th-common-BBB')?.isActiveThread, undefined);
  assert.equal(res.level, 'warn', 'only genuinely large single-request context should warn');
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

// Minimal 8-bit RGBA PNG decoder (no deps) so the brand-icon gate can assert real pixel facts.
const decodePngRgba = (buf) => {
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bitDepth !== 8 || colorType !== 6) {
    throw new Error(`assets/icon.png must be an 8-bit RGBA PNG (got bitDepth=${bitDepth} colorType=${colorType})`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4;
  const stride = width * 4;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 0xff;
    }
  }
  return { width, height, data: out };
};

const brandIconLinear = (v) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const brandIconLuminance = ([r, g, b]) => 0.2126 * brandIconLinear(r) + 0.7152 * brandIconLinear(g) + 0.0722 * brandIconLinear(b);
const brandIconContrast = (l1, l2) => (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);

test('brand icon geometry stays single-source across assets/icon.svg, panel/icons.js and main.ts TOOLBAR_ICON_SVG', () => {
  const pathDs = (svg) => [...svg.matchAll(/<path\b[^>]*\bd="([^"]+)"/g)].map((m) => m[1].trim());
  const svg = readFileSync(join(ROOT, 'assets/icon.svg'), 'utf8');
  const iconsJs = readFileSync(join(ROOT, 'panel/icons.js'), 'utf8');
  const mainTs = readFileSync(join(ROOT, 'main.ts'), 'utf8');
  const problems = [];

  // assets/icon.svg: Lucide-style single-colour line mark — no plate, no gradient, no hardcoded colour.
  if (/<rect\b/i.test(svg)) problems.push('assets/icon.svg contains a rect plate');
  if (/Gradient/i.test(svg)) problems.push('assets/icon.svg contains a gradient');
  if (/#[0-9a-fA-F]{3,8}\b/.test(svg)) problems.push('assets/icon.svg hardcodes a hex colour (must use currentColor)');
  if (!/stroke="currentColor"/.test(svg)) problems.push('assets/icon.svg does not stroke with currentColor');
  if (!/viewBox="0 0 24 24"/.test(svg)) problems.push('assets/icon.svg is not on the 24 grid');

  // Slice brand: .. refresh: so the extraction survives any quote/concatenation style.
  const brandStart = iconsJs.indexOf('brand:');
  const brandEnd = brandStart >= 0 ? iconsJs.indexOf('refresh:', brandStart) : -1;
  const brandSvg = brandEnd > brandStart ? iconsJs.slice(brandStart, brandEnd) : '';
  const toolbarBlock = mainTs.match(/const TOOLBAR_ICON_SVG =([\s\S]*?);\r?\n/);
  if (!brandSvg) problems.push('panel/icons.js does not define UI_SVG.brand');
  if (!toolbarBlock) problems.push('main.ts does not define TOOLBAR_ICON_SVG');
  const toolbarSvg = toolbarBlock ? toolbarBlock[1] : '';

  const assetDs = pathDs(svg);
  if (assetDs.length === 0) problems.push('assets/icon.svg carries no path data');
  const compare = (name, ds) => {
    if (ds.join('|') === assetDs.join('|')) return;
    problems.push(`${name} path data differs from assets/icon.svg (expected [${assetDs.join(' ; ')}], got [${ds.join(' ; ')}])`);
  };
  if (brandSvg) compare('panel/icons.js UI_SVG.brand', pathDs(brandSvg));
  if (toolbarBlock) compare('main.ts TOOLBAR_ICON_SVG', pathDs(toolbarSvg));
  // Lucide-style attribute contract on all three theme-adaptive vectors.
  const lucideAttrs = ['stroke="currentColor"', 'viewBox="0 0 24 24"', 'stroke-width="2"', 'fill="none"', 'stroke-linecap="round"', 'stroke-linejoin="round"'];
  for (const [name, block] of [['assets/icon.svg', svg], ['panel/icons.js UI_SVG.brand', brandSvg], ['main.ts TOOLBAR_ICON_SVG', toolbarSvg]]) {
    if (!block) continue;
    for (const attr of lucideAttrs) {
      if (!block.includes(attr)) problems.push(`${name} is missing ${attr}`);
    }
  }

  // assets/icon.png: transparent background + a single ink colour legible on both light and dark chrome.
  const png = decodePngRgba(readFileSync(join(ROOT, 'assets/icon.png')));
  let transparent = 0;
  let opaque = 0;
  const opaqueColors = new Map();
  for (let i = 0; i < png.data.length; i += 4) {
    const alpha = png.data[i + 3];
    if (alpha === 0) transparent++;
    if (alpha >= 250) {
      opaque++;
      const key = `${png.data[i]},${png.data[i + 1]},${png.data[i + 2]}`;
      opaqueColors.set(key, (opaqueColors.get(key) || 0) + 1);
    }
  }
  const totalPixels = png.width * png.height;
  if (transparent / totalPixels < 0.25) {
    problems.push(`assets/icon.png has no transparent background (${transparent}/${totalPixels} alpha=0 pixels) — an opaque plate shows up as a white box on dark themes`);
  }
  if (opaque === 0) {
    problems.push('assets/icon.png has no opaque ink pixels');
  } else {
    const sorted = [...opaqueColors.entries()].sort((x, y) => y[1] - x[1]);
    const [inkKey] = sorted[0];
    const ink = inkKey.split(',').map(Number);
    const within = [...opaqueColors.entries()].reduce((n, [k, c]) => {
      const [r, g, b] = k.split(',').map(Number);
      return n + (Math.max(Math.abs(r - ink[0]), Math.abs(g - ink[1]), Math.abs(b - ink[2])) <= 8 ? c : 0);
    }, 0);
    if (within / opaque < 0.9) {
      problems.push(`assets/icon.png opaque pixels are not a single ink colour (${opaqueColors.size} distinct RGB, dominant ${inkKey} covers ${((within / opaque) * 100).toFixed(1)}%)`);
    }
    const inkLum = brandIconLuminance(ink);
    const onWhite = brandIconContrast(inkLum, brandIconLuminance([255, 255, 255]));
    const onDark = brandIconContrast(inkLum, brandIconLuminance([0x16, 0x16, 0x1a]));
    if (onWhite < 3 || onDark < 3) {
      problems.push(`assets/icon.png ink ${inkKey} is not legible on both backgrounds (on #ffffff ${onWhite.toFixed(2)}:1, on #16161a ${onDark.toFixed(2)}:1, need >=3:1 each)`);
    }
  }

  assert.deepEqual(problems, [], `brand icon single-source gate failed:\n- ${problems.join('\n- ')}`);
});

test('alma-source prefers agent_op_traces.context_tokens and over200k pricing is not triggered by cumulative usage', async () => {
  const { dir, dbPath } = createTempAlmaFixture();
  const alma = createAlmaSourceScanner(dir);
  const book = createPriceBook(dir);
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE agent_op_traces (
        id TEXT PRIMARY KEY, message_id TEXT, thread_id TEXT,
        model TEXT, context_tokens INTEGER, updated_at TEXT
      );
    `);
    db.prepare('INSERT INTO agent_op_traces VALUES (?, ?, ?, ?, ?, ?)').run(
      'op-1', 'm-1', 'th-1', 'armor/auto-deepseek-v4.1-flash', 113_683, '2026-12-28T03:00:05.000Z'
    );
    db.prepare('INSERT INTO agent_op_traces VALUES (?, ?, ?, ?, ?, ?)').run(
      'op-1b', 'm-1', 'th-1', 'armor/auto-deepseek-v4.1-flash', 108_214, '2026-12-28T03:00:06.000Z'
    );
    // 模拟整轮多步累计 1,504,188（含缓存 1,283,712），真实单步上下文仅 108,214
    db.prepare('UPDATE usage_records SET input_tokens = ?, cached_input_tokens = ?, total_tokens = ? WHERE id = ?')
      .run(1_504_188, 1_283_712, 1_505_188, 'u-1');
    db.prepare('UPDATE providers SET available_models = ? WHERE id = ?').run(JSON.stringify([{
      id: 'armor/auto-deepseek-v4.1-flash',
      capabilities: {
        contextWindow: 1_048_576,
        pricing: {
          input: 0.3, output: 1.2, cacheRead: 0.01,
          over200k: { input: 0.6, output: 2.4, cacheRead: 0.02 },
        },
      },
    }]), 'magpie');
    db.close();

    const res = await alma.scan({ almaDbPath: dbPath, includeAlmaAux: true, dedupeAlmaAcp: true });
    assert.equal(res.stats.mainCount, 2, 'scalar subquery must not duplicate usage_records rows');
    const u1 = res.records.find(r => r.id === 'alma:u-1');
    assert.equal(u1.contextTokens, 108_214, 'latest agent_op_traces.context_tokens must win');
    book.setHostPrices(alma.getPricingCatalog());
    const cost = book.estimateTurnCost(u1);
    assert.equal(cost.over200k, false, 'cumulative multi-step input must not trigger over200k tier');
  } finally {
    alma.dispose();
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

test('report passes activeThreadContext and global max top is never masked by active[0]', () => {
  const now = Date.now();
  const records = [
    {
      source: 'alma', sessionId: 'th-current', sessionTitle: '当前会话', project: 'coding',
      inputTokens: 10_000, cacheReadTokens: 20_000, contextTokens: 32_000,
      contextWindow: 400_000, ts: now - 2_000,
    },
    {
      source: 'alma', sessionId: 'th-real-danger', sessionTitle: '高危会话', project: 'coding',
      inputTokens: 520_000, cacheReadTokens: 0, contextTokens: 520_000,
      contextWindow: 1_000_000, ts: now - 4_000,
    },
  ];
  const cw = evaluateContextWatermark(records, now, 400, 500, {
    activeThreadId: 'th-current',
    almaActiveThreads: [{ id: 'th-current' }],
  });
  assert.equal(cw.active[0].isActiveThread, true);
  assert.equal(cw.active[0].contextTokens, 32_000);
  assert.equal(cw.top.contextTokens, 520_000, 'top must be global max, not active[0]');
  assert.equal(cw.level, 'danger', 'active[0] low watermark must not mask other dangerous sessions');
  assert.equal(cw.exceeded.length, 1);

  // 原生 context-usage 真值补入当前会话（无 usage_records 行时也不漏报）
  const native = evaluateContextWatermark([], now, 400, 500, {
    activeThreadId: 'th-native',
    activeThreadContext: { threadId: 'th-native', contextTokens: 36_069, contextWindow: 400_000, title: '插件' },
  });
  assert.equal(native.active.length, 1);
  assert.equal(native.active[0].isActiveThread, true);
  assert.equal(native.active[0].contextTokens, 36_069);
  assert.equal(native.active[0].contextWindow, 400_000);
  assert.equal(native.level, 'normal');
});

test('monitor contextPeak uses real per-step context and ignores subagent streams', () => {
  const now = Date.now();
  const snap = buildMonitorSnapshot([
    {
      source: 'alma', sessionId: 'th-1', model: 'test',
      inputTokens: 1_390_476, cacheReadTokens: 1_283_712, contextTokens: 113_683,
      contextWindow: 1_000_000, outputTokens: 2_000, ts: now - 3_000,
    },
    {
      source: 'alma', sessionId: 'th-1', model: 'test', isSubagent: true,
      inputTokens: 600_000, cacheReadTokens: 0, contextTokens: 600_000,
      contextWindow: 1_000_000, outputTokens: 1_000, ts: now - 2_000,
    },
  ], { now });
  assert.equal(snap.totals.contextPeak, 113_683, 'contextPeak must use real single-step context, not cumulative input');
  assert.equal(snap.totals.contextPct, 11);
  assert.equal(snap.sessions[0].contextPeak, 113_683);
});

test('scanner normalizes inclusive cached input for Gemini and OpenAI compatible payloads', () => {
  const gemini = parseJsonlLine(
    JSON.stringify({ usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 600, candidatesTokenCount: 100 } }),
    'gemini', '/tmp/gemini.jsonl'
  );
  assert.equal(gemini.inputTokens, 400, 'Gemini promptTokenCount includes cachedContentTokenCount');
  assert.equal(gemini.cacheReadTokens, 600);

  const openai = parseJsonlLine(
    JSON.stringify({ usage: { prompt_tokens: 1000, cached_tokens: 600, completion_tokens: 100 } }),
    'extra', '/tmp/extra.jsonl'
  );
  assert.equal(openai.inputTokens, 400, 'OpenAI prompt_tokens includes cached_tokens');
  assert.equal(openai.cacheReadTokens, 600);

  const claude = parseJsonlLine(
    JSON.stringify({ usage: { input_tokens: 400, cache_read_input_tokens: 600, output_tokens: 100 } }),
    'claude', '/tmp/claude.jsonl'
  );
  assert.equal(claude.inputTokens, 400, 'Claude input_tokens is already fresh input');
  assert.equal(claude.cacheReadTokens, 600);
});

function writeHerdrFixture(lines) {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-herdr-'));
  const file = join(dir, 'transcript.jsonl');
  writeFileSync(file, `${lines.map(l => typeof l === 'string' ? l : JSON.stringify(l)).join('\n')}\n`);
  return { dir, file };
}

test('herdr Claude: dedupes split message.id usage, skips isSidechain, honors turn_duration', () => {
  const { dir, file } = writeHerdrFixture([
    { type: 'user', uuid: 'u1', timestamp: '2026-12-29T01:00:00.000Z', message: { role: 'user', content: '修复 <system-reminder>内部提示</system-reminder> 登录问题' } },
    { type: 'assistant', uuid: 'a1', requestRef: 'r1', timestamp: '2026-12-29T01:00:01.000Z', message: { id: 'msg_1', model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, cache_read_input_tokens: 4000, cache_creation_input_tokens: 2000, output_tokens: 500, output_tokens_details: { thinking_tokens: 100 } }, content: [{ type: 'thinking', thinking: 'x' }] } },
    { type: 'assistant', uuid: 'a2', requestRef: 'r1', timestamp: '2026-12-29T01:00:01.100Z', message: { id: 'msg_1', model: 'claude-sonnet-4-6', usage: { input_tokens: 1000, cache_read_input_tokens: 4000, cache_creation_input_tokens: 2000, output_tokens: 500, output_tokens_details: { thinking_tokens: 100 } }, content: [{ type: 'text', text: 'ok' }] } },
    { type: 'assistant', uuid: 'side', isSidechain: true, timestamp: '2026-12-29T01:00:01.200Z', message: { id: 'msg_side', model: 'claude-sonnet-4-6', usage: { input_tokens: 900_000, output_tokens: 99_000 }, content: [] } },
    { type: 'system', subtype: 'turn_duration', durationMs: 4000, timestamp: '2026-12-29T01:00:04.000Z' },
    { type: 'user', uuid: 'u2', timestamp: '2026-12-29T01:00:05.000Z', message: { role: 'user', content: '第二轮' } },
    { type: 'assistant', uuid: 'a3', timestamp: '2026-12-29T01:00:06.000Z', message: { id: 'msg_2', model: 'claude-sonnet-4-6', usage: { input_tokens: 200, cache_read_input_tokens: 800, output_tokens: 100 }, content: [] } },
  ]);
  try {
    const res = parseHerdrTurnsFromFile(file, { agent: 'claude', sessionId: 'claude-s1', priceBook: { estimateTurnCost: () => ({ usd: 0.01, unpriced: false, over200k: false }) } });
    assert.equal(Array.isArray(res), true);
    assert.equal(res.length, 2);
    const t = res[res.length - 1];
    assert.ok(t.title.includes('修复') && t.title.includes('登录问题') && !t.title.includes('system-reminder'));
    assert.equal(t.stepCount, 1, 'identical message.id split lines must be deduped');
    assert.equal(t.inputTokens, 1000);
    assert.equal(t.cacheReadTokens, 4000);
    assert.equal(t.cacheWriteTokens, 2000);
    assert.equal(t.totalInputTokens, 7000);
    assert.equal(t.outputTokens, 500);
    assert.equal(t.thinkingTokens, 100);
    assert.equal(t.cacheHitRate, 80, 'cacheHitRate denominator excludes cacheWrite');
    assert.equal(t.totalTokens, 7500);
    assert.equal(t.durationMs, 4000);
    assert.equal(t.durationEstimated, false);
    assert.equal(t.peakTokPerSec, null);
    assert.equal(t.avgTokPerSec, 125);
    assert.equal(t.peakContextTokens, 7000, 'sidechain usage must not inflate peak context');
    assert.equal(t.stepCount, 1);
    const cached = parseHerdrTurnsFromFile(file, {
      agent: 'claude', sessionId: 'claude-s1',
      priceBook: { estimateTurnCost: () => ({ usd: 0.01, unpriced: false, over200k: false }) }
    });
    assert.equal(cached.length, res.length, 'mtime+size unchanged must hit raw parse cache');
    assert.equal(cached[res.length - 1].stepCount, 1, 'cached raw turns must stay deduped');
    const relabeled = parseHerdrTurnsFromFile(file, {
      agent: 'claude', sessionId: 'claude-s1',
      turnsMeta: [{ id: 'u1', text: '清洗后的标题' }],
      priceBook: { estimateTurnCost: () => ({ usd: 0.5, unpriced: false, over200k: false }) }
    });
    assert.equal(relabeled[relabeled.length - 1].title, '清洗后的标题', 'turnsMeta changes must refresh cached result');
    assert.equal(relabeled[relabeled.length - 1].usd, 0.5, 'priceBook changes must refresh cached result');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('herdr pricing is computed per deduplicated step so cumulative input never triggers >200k tier', () => {
  const calls = [];
  const priceBook = {
    estimateTurnCost: rec => {
      const ctx = Number(rec.contextTokens || 0) ||
        (Number(rec.inputTokens || 0) + Number(rec.cacheReadTokens || 0) + Number(rec.cacheWriteTokens || 0));
      calls.push(ctx);
      return { usd: ctx > 200_000 ? 99 : (ctx / 1e6), unpriced: false, over200k: ctx > 200_000 };
    }
  };
  const steps = [0, 1, 2].map(i => ({
    turnId: 'turn-pricing', ts: 1000 + i * 1000,
    inputTokens: 80_000, cacheReadTokens: 20_000, cacheWriteTokens: 0,
    outputTokens: 500, durationMs: 1000
  }));
  const res = buildTurnsFromRecords(steps, { priceBook, turnsMeta: [{ text: '多步长对话' }] });
  assert.equal(res.length, 1);
  const t = res[0];
  assert.equal(t.totalInputTokens, 300_000, 'cumulative input exceeds 200k');
  assert.equal(t.peakContextTokens, 100_000, 'single-step context stays under 200k');
  assert.equal(t.over200k, false);
  assert.equal(calls.every(c => c <= 200_000), true, 'estimateTurnCost must receive per-step context only');
  assert.equal(t.usd, 0.3);
});

test('herdr Antigravity: USER_INPUT / PLANNER_RESPONSE and step_index rewind filtering', () => {
  const { dir, file } = writeHerdrFixture([
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-29T01:00:00Z', content: '<USER_REQUEST>第一轮任务</USER_REQUEST>' },
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-29T01:00:01Z', model: 'gemini-3', input_tokens: 1000, cache_read_tokens: 200, output_tokens: 50 },
    { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-29T01:00:02Z', model: 'gemini-3', input_tokens: 999_999, output_tokens: 999 },
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-29T01:00:03Z', model: 'gemini-3', input_tokens: 1500, cache_read_tokens: 300, output_tokens: 80 },
    { step_index: 2, type: 'USER_INPUT', created_at: '2026-12-29T01:00:04Z', content: '<USER_REQUEST>第二轮任务</USER_REQUEST><ADDITIONAL_METADATA>time</ADDITIONAL_METADATA>' },
    { step_index: 3, type: 'PLANNER_RESPONSE', created_at: '2026-12-29T01:00:06Z', model: 'gemini-3', input_tokens: 2000, cache_read_tokens: 500, output_tokens: 120 },
  ]);
  try {
    const agyDb = { timings: new Map([[1, { ttftMs: 240, durMs: 1200 }], [3, { ttftMs: 310, durMs: 1800 }]]) };
    const res = parseHerdrTurnsFromFile(file, { agent: 'agy', sessionId: 'agy-s1', agyDb, priceBook: { estimateTurnCost: () => ({ usd: 0.02, unpriced: false, over200k: false }) } });
    assert.equal(Array.isArray(res), true);
    assert.equal(res.length, 2);
    const t1 = res[res.length - 1];
    assert.equal(t1.title, '第一轮任务');
    assert.equal(t1.inputTokens, 1500, 'rewound step_index 2 must be dropped, last step 1 wins');
    assert.equal(t1.cacheReadTokens, 300);
    assert.equal(t1.outputTokens, 80);
    assert.equal(t1.stepCount, 1);
    assert.equal(t1.ttftMs, 240, 'measured agy DB TTFT is used when available');
    assert.equal(t1.durationMs, 1200);
    assert.equal(t1.durationEstimated, false);
    assert.equal(t1.peakTokPerSec, null);
    const t2 = res[0];
    assert.equal(t2.title, '第二轮任务');
    assert.equal(t2.inputTokens, 2000);
    assert.equal(t2.outputTokens, 120);
    assert.equal(t2.ttftMs, 310);
    assert.equal(t2.missingMetrics.includes('peakTokPerSec'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('herdr 9 metrics display — for unrecorded TTFT/peak speed and null speed outliers', () => {
  const { dir, file } = writeHerdrFixture([
    { type: 'user', uuid: 'u1', timestamp: '2026-12-29T01:00:00.000Z', message: { content: '快速轮次' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-12-29T01:00:00.010Z', message: { id: 'm1', model: 'm', usage: { input_tokens: 100, output_tokens: 50_000 }, content: [] } },
    { type: 'system', subtype: 'turn_duration', durationMs: 100, timestamp: '2026-12-29T01:00:00.100Z' },
    { type: 'user', uuid: 'u2', timestamp: '2026-12-29T01:00:01.000Z', message: { content: '无耗时轮次' } },
    { type: 'assistant', uuid: 'a2', timestamp: '2026-12-29T01:00:01.100Z', message: { id: 'm2', model: 'm', usage: { input_tokens: 10, output_tokens: 20 }, content: [] } },
  ]);
  try {
    const res = parseHerdrTurnsFromFile(file, { agent: 'claude' });
    assert.equal(res.length, 2);
    const fast = res.find(t => t.title === '快速轮次');
    const slow = res.find(t => t.title === '无耗时轮次');
    assert.equal(fast.avgTokPerSec, null, '>10k tok/s outlier must render as —');
    assert.equal(fast.peakTokPerSec, null);
    assert.equal(fast.durationMs, 100);
    assert.equal(slow.avgTokPerSec, null, 'missing duration must render as —');
    assert.equal(slow.durationEstimated, true);
    assert.equal(slow.peakTokPerSec, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('herdr Claude filters command pseudo-user lines without ghost turns or tag titles', () => {
  const { dir, file } = writeHerdrFixture([
    { type: 'user', uuid: 'cmd', timestamp: '2026-12-29T01:00:00.000Z', message: { role: 'user', content: '<command-name>/plan</command-name><command-message>plan</command-message><command-args>检查登录与权限</command-args>' } },
    { type: 'user', uuid: 'stdout', timestamp: '2026-12-29T01:00:00.100Z', message: { role: 'user', content: '<local-command-stdout>Turned on plan mode</local-command-stdout>' } },
    { type: 'assistant', uuid: 'a1', timestamp: '2026-12-29T01:00:01.000Z', message: { id: 'm1', model: 'm', usage: { input_tokens: 100, output_tokens: 50 }, content: [] } },
    { type: 'user', uuid: 'u2', timestamp: '2026-12-29T01:00:05.000Z', message: { role: 'user', content: '真实第二轮' } },
    { type: 'assistant', uuid: 'a2', timestamp: '2026-12-29T01:00:06.000Z', message: { id: 'm2', model: 'm', usage: { input_tokens: 30, output_tokens: 10 }, content: [] } },
    { type: 'user', uuid: 'cmd-only', timestamp: '2026-12-29T01:00:08.000Z', message: { role: 'user', content: '<local-command-stdout>No steps here</local-command-stdout>' } },
  ]);
  try {
    const turns = parseHerdrTurnsFromFile(file, { agent: 'claude', sessionId: 'claude-cmd' });
    assert.equal(turns.length, 2, 'command pseudo lines must not create ghost turns');
    assert.ok(turns.every(t => t.stepCount > 0));
    const cmdTurn = turns.find(t => t.title.includes('检查登录与权限'));
    assert.ok(cmdTurn, 'command-args must become a clean title');
    assert.equal(cmdTurn.title.includes('<'), false);
    assert.equal(cmdTurn.outputTokens, 50, 'usage after command pseudo lines must be retained');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('herdr agy duration is summed over deduplicated steps and agyDb changes refresh cache', () => {
  const { dir, file } = writeHerdrFixture([
    { step_index: 0, type: 'USER_INPUT', created_at: '2026-12-29T01:00:00Z', content: '<USER_REQUEST>任务</USER_REQUEST>' },
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-29T01:00:01Z', model: 'gemini-3', input_tokens: 100, output_tokens: 20 },
    { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2026-12-29T01:00:02Z', model: 'gemini-3', input_tokens: 200, output_tokens: 30 },
    { step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-29T01:00:03Z', model: 'gemini-3', input_tokens: 150, output_tokens: 25 },
  ]);
  try {
    const db1 = { timings: new Map([[1, { ttftMs: 100, durMs: 1000 }], [2, { ttftMs: 200, durMs: 2000 }]]) };
    const turns1 = parseHerdrTurnsFromFile(file, { agent: 'agy', sessionId: 'agy-dur', agyDb: db1 });
    assert.equal(turns1.length, 1);
    assert.equal(turns1[0].durationMs, 1000, 'rewound step_index 2 and earlier step 1 must not inflate duration');
    assert.equal(turns1[0].durationEstimated, false);
    const db2 = { timings: new Map([[1, { ttftMs: 100, durMs: 4000 }], [2, { ttftMs: 200, durMs: 2000 }]]) };
    const turns2 = parseHerdrTurnsFromFile(file, { agent: 'agy', sessionId: 'agy-dur', agyDb: db2 });
    assert.equal(turns2[0].durationMs, 4000, 'agyDb timing changes must invalidate raw cache');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('monitor detects Alma vs herdr sessions with running/recent priority and auto resolution', () => {
  const now = Date.now();
  const herdrSessions = [
    { paneId: 'hc:t1', sessionId: 'h-recent', tab: 'YBT-测试', title: '修复登录', agent: 'claude', status: 'idle', file: '/tmp/a.jsonl' },
    { paneId: 'hc:t2', sessionId: 'h-running', tab: 'YBT-开发', title: '', agent: 'agy', status: 'working', file: '/tmp/b.jsonl' },
  ];
  const records = [
    { source: 'claude', sessionId: 'h-recent', inputTokens: 100, outputTokens: 20, ts: now - 5_000 },
    { source: 'antigravity', sessionId: 'h-running', inputTokens: 80, outputTokens: 10, ts: now - 10_000 },
    { source: 'alma', sessionId: 'a-1', inputTokens: 50, outputTokens: 5, ts: now - 20_000 },
  ];
  // 1) running herdr wins even when Alma was activated most recently
  let snap = buildMonitorSnapshot(records, {
    now, sessionId: 'auto', herdrSessions,
    activeThreadId: 'a-1', lastAlmaActivatedAt: now - 1_000
  });
  assert.equal(snap.detectedSession.sessionId, 'h-running');
  assert.equal(snap.detectedSession.kind, 'herdr');
  assert.equal(snap.detectedSession.label, 'YBT-开发');
  assert.equal(snap.detectedSession.herdrAgent, 'agy');
  assert.equal(snap.detectedSession.herdrStatus, 'working');
  assert.equal(snap.selectedSession, 'h-running', 'auto resolves to detectedSession');

  // 2) recent herdr record newer than last Alma activation wins over active Alma thread
  snap = buildMonitorSnapshot(records, {
    now, sessionId: 'auto', herdrSessions: [herdrSessions[0]],
    activeThreadId: 'a-1', lastAlmaActivatedAt: now - 10_000
  });
  assert.equal(snap.detectedSession.sessionId, 'h-recent');
  assert.equal(snap.detectedSession.label, 'YBT-测试');

  // 3) when no active herdr, active Alma thread wins
  snap = buildMonitorSnapshot(records, {
    now, sessionId: 'auto', herdrSessions: [],
    activeThreadId: 'a-1', lastAlmaActivatedAt: now - 1_000
  });
  assert.equal(snap.detectedSession.sessionId, 'a-1');
  assert.equal(snap.detectedSession.kind, 'alma');
  assert.equal(snap.detectedSession.isActiveThread, true);
  assert.equal(snap.selectedSession, 'a-1');
});

test('herdr route keeps 12 permissions and only two monitor sub-tabs', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(manifest.permissions.length, 12);
  assert.ok(manifest.permissions.includes('network:localhost'));
  assert.ok(manifest.permissions.includes('filesystem:read'));
  const html = readFileSync(join(ROOT, 'panel/index.html'), 'utf8');
  const subTabs = html.match(/id="monSubTabs"[\s\S]*?<\/div>/)?.[0] || '';
  assert.equal((subTabs.match(/<button\b/g) || []).length, 2, 'no third sub-tab may be added');
});

test('every data-ico and UI_SVG.* reference resolves to an icon defined in panel/icons.js', () => {
  const iconsJs = readFileSync(join(ROOT, 'panel/icons.js'), 'utf8');
  const blockStart = iconsJs.indexOf('const UI_SVG = {');
  const blockEnd = blockStart >= 0 ? iconsJs.indexOf('\n  };', blockStart) : -1;
  const block = blockEnd > blockStart ? iconsJs.slice(blockStart, blockEnd) : '';
  assert.ok(block, 'panel/icons.js does not define UI_SVG');
  const hasIcon = (name) => new RegExp(`(^|[\\s{,])${name}\\s*:`).test(block);

  const problems = [];
  const html = readFileSync(join(ROOT, 'panel/index.html'), 'utf8');
  for (const m of html.matchAll(/data-ico="([^"]+)"/g)) {
    if (!hasIcon(m[1])) problems.push(`panel/index.html data-ico="${m[1]}" has no UI_SVG.${m[1]}`);
  }
  for (const file of readdirSync(join(ROOT, 'panel'))) {
    if (!file.endsWith('.js')) continue;
    const src = readFileSync(join(ROOT, 'panel', file), 'utf8');
    for (const m of src.matchAll(/UI_SVG\.([A-Za-z0-9_]+)/g)) {
      if (!hasIcon(m[1])) problems.push(`panel/${file} references UI_SVG.${m[1]} which is not defined`);
    }
  }
  assert.equal(problems.length, 0, `icon references without a definition:\n- ${[...new Set(problems)].join('\n- ')}`);
});

test('OKLCH 8-colour palette gate locks the approved hues, ΔE and contrast in panel/icons.js', () => {
  const expectedLight = ['#904D49', '#AC7F49', '#626927', '#549A76', '#00717C', '#5E8DBE', '#675891', '#AE739A'];
  const expectedDark = ['#CA827C', '#EABA83', '#969F5D', '#8FD7B0', '#49A8B3', '#97C9FD', '#9C8DCA', '#ECAED7'];
  const sandbox = { window: {} };
  runInNewContext(readFileSync(join(ROOT, 'panel/icons.js'), 'utf8'), sandbox);
  const icons = sandbox.window.OMT_ICONS;
  assert.ok(icons, 'panel/icons.js does not expose window.OMT_ICONS');
  const problems = [];

  const linear = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
  const srgb = (hex) => {
    const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
    return m ? [1, 3, 5].map(i => linear(parseInt(m[1].slice(i - 1, i + 1), 16) / 255)) : null;
  };
  const luminance = (hex) => {
    const [r, g, b] = srgb(hex);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const hi = Math.max(luminance(a), luminance(b));
    const lo = Math.min(luminance(a), luminance(b));
    return (hi + 0.05) / (lo + 0.05);
  };
  const lab = (hex) => {
    const [r, g, b] = srgb(hex);
    const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
    const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
  };
  const deltaE76 = (a, b) => {
    const [la, lb] = [lab(a), lab(b)];
    if (!la || !lb) return 0;
    return Math.hypot(la[0] - lb[0], la[1] - lb[1], la[2] - lb[2]);
  };
  const oklchHue = (hex) => {
    const [r, g, b] = srgb(hex);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    return (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360;
  };

  for (const [name, actual, expected, bg, minContrast] of [
    ['PALETTE_LIGHT', icons.PALETTE_LIGHT, expectedLight, '#F4F5F7', 3],
    ['PALETTE_DARK', icons.PALETTE_DARK, expectedDark, '#1E2530', 4.5]
  ]) {
    if (!Array.isArray(actual) || actual.length !== 8 || actual.join(',') !== expected.join(',')) {
      problems.push(`${name} must equal [${expected.join(', ')}], got [${Array.isArray(actual) ? actual.join(', ') : actual}]`);
      continue;
    }
    let minDe = Infinity;
    let minHue = Infinity;
    let minCr = Infinity;
    for (let i = 0; i < 8; i++) {
      minCr = Math.min(minCr, contrast(actual[i], bg));
      const h1 = oklchHue(actual[i]);
      const h2 = oklchHue(actual[(i + 1) % 8]);
      const dh = Math.abs(h1 - h2);
      minHue = Math.min(minHue, Math.min(dh, 360 - dh));
      for (let j = i + 1; j < 8; j++) minDe = Math.min(minDe, deltaE76(actual[i], actual[j]));
    }
    if (minHue < 40) problems.push(`${name} adjacent OKLCH hue gap ${minHue.toFixed(2)}° < 40°`);
    if (minDe < 25) problems.push(`${name} pairwise ΔE76 ${minDe.toFixed(2)} < 25`);
    if (minCr < minContrast) problems.push(`${name} contrast against ${bg} ${minCr.toFixed(2)}:1 < ${minContrast}:1`);
  }
  if (icons.MIN_SERIES_DELTA_E !== 25) problems.push(`MIN_SERIES_DELTA_E must be 25, got ${icons.MIN_SERIES_DELTA_E}`);
  if (icons.SERIES_ORDER?.join(',') !== '0,5,2,7,4,1,6,3') {
    problems.push(`SERIES_ORDER must be [0,5,2,7,4,1,6,3], got [${icons.SERIES_ORDER}]`);
  }

  // Semantic success colour must stay visually distinct from the categorical jade slot.
  const css = readFileSync(join(ROOT, 'panel/styles.css'), 'utf8');
  const okLight = css.match(/--ok:\s*(#[0-9a-fA-F]{6})\s*;/)?.[1];
  const okDark = [...css.matchAll(/--ok:\s*(#[0-9a-fA-F]{6})\s*;/g)].map(m => m[1])[1];
  if (okLight !== '#065F46') problems.push(`light --ok must be #065F46, got ${okLight}`);
  for (const [name, ok, pal] of [['light', okLight, expectedLight], ['dark', okDark, expectedDark]]) {
    if (!ok) { problems.push(`${name} --ok is missing`); continue; }
    const minDe = Math.min(...pal.map(c => deltaE76(ok, c)));
    if (minDe < 23) problems.push(`${name} --ok ΔE76 vs categorical palette ${minDe.toFixed(2)} < 23`);
  }
  assert.equal(problems.length, 0, `palette gate failed:\n- ${problems.join('\n- ')}`);
});

// 轻量 DOM 桩，用于在 node:vm 中直接执行 panel/*.js 并验证 10 项渲染/交互口径
function createPanelEnv() {
  const html = readFileSync(join(ROOT, 'panel/index.html'), 'utf8');
  const byId = new Map();
  let doc;
  class ClassList {
    constructor(initial = '') { this.set = new Set(String(initial).split(/\s+/).filter(Boolean)); }
    add(...xs) { xs.forEach(x => this.set.add(x)); }
    remove(...xs) { xs.forEach(x => this.set.delete(x)); }
    contains(x) { return this.set.has(x); }
    toggle(x, force) {
      const on = force === undefined ? !this.set.has(x) : Boolean(force);
      if (on) this.set.add(x); else this.set.delete(x);
      return on;
    }
  }
  class El {
    constructor(id = '', tag = 'div') {
      this.id = id; this.tagName = tag.toUpperCase();
      this._innerHTML = ''; this._textContent = '';
      this.style = { display: '', props: {}, setProperty(k, v) { this.props[k] = v; } };
      this.dataset = {}; this.title = ''; this.value = '';
      this.classList = new ClassList();
      this.children = []; this.listeners = {}; this.attrs = {}; this._qcache = new Map();
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = String(v == null ? '' : v); this.children = []; this._qcache = new Map(); }
    get textContent() { return this._textContent; }
    set textContent(v) { this._textContent = String(v == null ? '' : v); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'class') this.classList = new ClassList(String(v)); }
    getAttribute(k) { return this.attrs[k]; }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    dispatch(type, evt = {}) {
      for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {}, target: this, ...evt });
    }
    focus() {}
    appendChild(c) { this.children.push(c); return c; }
    remove() {}
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    querySelectorAll(sel) {
      if (/^#[a-zA-Z0-9_-]+ button$/.test(sel)) return doc.querySelectorAll(sel);
      if (this._qcache.has(sel)) return this._qcache.get(sel);
      const out = [];
      if (sel.startsWith('#')) {
        if (new RegExp(`id="${sel.slice(1)}"`).test(this._innerHTML)) {
          const e = new El(sel.slice(1)); e._fromHtml = true; out.push(e);
        }
      } else if (sel === '[data-open-ws]') {
        for (let i = 0; i < (this._innerHTML.match(/data-open-ws=/g) || []).length; i++) out.push(new El());
      }
      this._qcache.set(sel, out);
      return out;
    }
  }
  const i18nHtml = html.match(/<div class="hm-days">([\s\S]*?)<\/div>/)?.[1] || '';
  const i18nEls = [...i18nHtml.matchAll(/<span data-i18n="([^"]+)">([^<]*)<\/span>/g)].map(m => {
    const e = new El('', 'span'); e.dataset.i18n = m[1]; e.textContent = m[2]; return e;
  });
  doc = {
    readyState: 'loading',
    documentElement: new El('', 'html'),
    body: new El('', 'body'),
    getElementById(id) {
      if (!byId.has(id)) {
        const e = new El(id);
        if (id === 'settingsDrawer' || id === 'insightsDrawer') e.classList.add('drawer-mask');
        byId.set(id, e);
      }
      return byId.get(id);
    },
    createElement(tag) { return new El('', tag); },
    querySelector(sel) {
      if (sel.startsWith('#')) return this.getElementById(sel.slice(1));
      if (sel === '.drawer-mask.open') return [...byId.values()].find(e => e.classList.contains('drawer-mask') && e.classList.contains('open')) || null;
      return null;
    },
    querySelectorAll(sel) {
      if (/^#[a-zA-Z0-9_-]+ button$/.test(sel)) {
        const bodyHtml = this.getElementById('settingsDrawerBody').innerHTML;
        if (this._btnKey !== bodyHtml) {
          this._btnKey = bodyHtml;
          this._btnEls = [...bodyHtml.matchAll(/<button[^>]*data-fs="([^"]+)"[^>]*>/g)].map(m => {
            const e = new El('', 'button'); e.dataset.fs = m[1]; return e;
          });
        }
        return this._btnEls;
      }
      if (sel === '[data-i18n]') return i18nEls;
      return [];
    },
    listeners: {},
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    dispatch(type, evt = {}) {
      for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {}, ...evt });
    }
  };
  let lastSaved = '';
  const sandbox = {
    window: {}, document: doc, console,
    setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, Number, String, Array, Object, Set, Map, RegExp, JSON, Boolean, Error
  };
  sandbox.window.document = doc;
  sandbox.window.localStorage = { getItem: () => null, setItem(_k, v) { lastSaved = String(v); } };
  sandbox.window.matchMedia = () => ({ matches: false });
  for (const file of ['icons.js', 'state.js', 'charts.js', 'views.js', 'app.js']) {
    runInNewContext(readFileSync(join(ROOT, 'panel', file), 'utf8'), sandbox, { filename: file });
  }
  return { sandbox, doc, html, i18nEls, getSaved: () => lastSaved, S: sandbox.window.OMT_STATE, IC: sandbox.window.OMT_ICONS, CH: sandbox.window.OMT_CHARTS, V: sandbox.window.OMT_VIEWS };
}

function makeTrendReport(models, metricWeights) {
  return {
    hourly: Array.from({ length: 24 }, (_, h) => ({
      hour: `${String(h).padStart(2, '0')}:00`, hourIndex: h,
      tokens: 1000, usd: 10, reqs: 10, speeds: [],
      byModel: Object.fromEntries(models.map(m => [m, {
        tokens: 100 * (metricWeights?.[m]?.tokens ?? 1),
        usd: 10 * (metricWeights?.[m]?.usd ?? 1),
        reqs: 1, speeds: []
      }])),
      bySource: { alma: { tokens: 1000, usd: 10, reqs: 10, speeds: [] } }
    })),
    daily: Array.from({ length: 7 }, (_, d) => ({
      day: `2026-12-${String(20 + d).padStart(2, '0')}`,
      tokens: 1000, usd: 10, reqs: 10, speeds: [],
      byModel: Object.fromEntries(models.map(m => [m, {
        tokens: 100 * (metricWeights?.[m]?.tokens ?? 1),
        usd: 10 * (metricWeights?.[m]?.usd ?? 1),
        reqs: 1, speeds: []
      }])),
      bySource: { alma: { tokens: 1000, usd: 10, reqs: 10, speeds: [] } }
    }))
  };
}

test('panel #1/#2/#3: rankings share trend colours, neutral usage deltas, <1% and cache-read captions', () => {
  const env = createPanelEnv();
  const { S, doc, V, CH } = env;
  const models = ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-pro', 'claude-sonnet-4'];
  const weights = {
    'gemini-2.5-pro': { tokens: 1, usd: 5 },
    'gemini-2.5-flash': { tokens: 2, usd: 4 },
    'gemini-2.0-flash': { tokens: 3, usd: 3 },
    'gemini-1.5-pro': { tokens: 4, usd: 2 },
    'claude-sonnet-4': { tokens: 5, usd: 1 }
  };
  const rep = makeTrendReport(models, weights);
  rep.rankings = { model: models.map((name, i) => ({ name, tokens: (i + 1) * 100, usd: (5 - i) * 10, reqs: 1 })) };
  S.state.chartMetric = 'tokens';
  S.state.chartGroup = 'model';
  S.state.rankMode = 'model';

  const rankColors = () => [...doc.getElementById('rankList').children]
    .map(row => row.innerHTML.match(/--rc:([^;"']+)/)?.[1]);
  S.state.liveReport = rep;
  V.renderOverview({});
  assert.deepEqual(Object.keys(S.state.trendColorMap.colors).sort(), [...models].sort());
  assert.deepEqual(rankColors(), models.map(m => S.state.trendColorMap.colors[m]));
  assert.equal(new Set(models.slice(0, 4).map(m => S.state.trendColorMap.colors[m])).size, 4, '4 gemini-* series must not collapse to one hue');

  // 费用指标颠倒趋势排序后，Top5 仍逐键与排行同色
  S.state.chartMetric = 'cost';
  V.renderOverview({});
  assert.deepEqual(rankColors(), models.map(m => S.state.trendColorMap.colors[m]));
  assert.notEqual(S.state.trendColorMap.colors['gemini-2.5-pro'], S.state.trendColorMap.colors['claude-sonnet-4']);

  // 会话排行中多条 Alma 会话互不撞色
  S.state.rankMode = 'session';
  rep.rankings.session = ['s1', 's2', 's3'].map((id, i) => ({ name: `Alma ${i + 1}`, sessionId: id, source: 'alma', tokens: 100 - i * 10, usd: 1, reqs: 1 }));
  V.renderOverview({});
  assert.equal(new Set(rankColors()).size, 3, 'multiple Alma sessions must get distinct colours');

  // #2 涨跌语义
  assert.equal(S.fmtDeltaBadge(61.2, false, 'neutral'), '<span class="delta-badge neutral">+61.2%</span>');
  assert.equal(S.fmtDeltaBadge(-32.3, false, 'neutral'), '<span class="delta-badge neutral">-32.3%</span>');
  assert.equal(S.fmtDeltaBadge(10, false, false), '<span class="delta-badge down">+10.0%</span>');
  assert.equal(S.fmtDeltaBadge(5, true, true), '<span class="delta-badge up">+5.0pp</span>');
  S.state.rankMode = 'model';
  S.state.range = 'today';
  rep.deltas = { tokensPct: 61.2, usdPct: 10, requestsPct: -32.3, cacheHitRateDiff: 5 };
  rep.kpis = {
    totalTokens: 242_130_000, totalIn: 23_560_000, totalOut: 1_210_000,
    totalCR: 217_360_000, totalCW: 0, requests: 100, avgTokensPerReq: 100,
    rangeDays: 1, totalUsd: 12, savedUsd: 3, cacheHitRate: 90,
    sessions: 5, activeDays: 1, modelCount: 3
  };
  V.renderOverview({});
  assert.match(doc.getElementById('kpiTokDelta').innerHTML, /delta-badge neutral/);
  assert.match(doc.getElementById('kpiReqDelta').innerHTML, /delta-badge neutral/);
  assert.match(doc.getElementById('kpiCostDelta').innerHTML, /delta-badge down/);
  assert.match(doc.getElementById('kpiCacheDelta').innerHTML, /delta-badge up/);

  // #3 口径与假零
  V.renderOverview({});
  assert.match(doc.getElementById('compLegend').innerHTML, /输出[\s\S]*?<1%/);
  assert.match(doc.getElementById('compLegend').innerHTML, /缓存写[\s\S]*?0%/);
  assert.equal((doc.getElementById('compTrack').innerHTML.match(/class="comp-seg"/g) || []).length, 3);
  assert.match(doc.getElementById('kpiInOut').textContent, /缓读 217\.36M/);
  assert.match(doc.getElementById('kpiInOut').title, /缓写 0/);
  assert.equal(doc.getElementById('kpiAvgDayCost').textContent, '');
  assert.equal(doc.getElementById('kpiAvgDayCost').style.display, 'none');
  S.state.noCache = true;
  V.renderOverview({});
  assert.doesNotMatch(doc.getElementById('kpiInOut').textContent, /缓读/);
  S.state.noCache = false;
  S.state.range = '7d';
  rep.kpis.rangeDays = 7;
  V.renderOverview({});
  assert.match(doc.getElementById('kpiAvgDayCost').textContent, /日均/);
  assert.equal(doc.getElementById('kpiAvgDayCost').style.display, '');

  // #9 静态骨架条
  S.state.loadState = 'loading';
  S.state.isSwitching = true;
  V.renderOverview({});
  assert.match(doc.getElementById('kpiTokens').innerHTML, /skel-val/);
  assert.match(doc.getElementById('kpiTokens').innerHTML, /skel-sub/);
  S.state.loadState = 'ok';
  S.state.isSwitching = false;
  S.state.liveReport = null;
  V.renderOverview({});
  assert.equal(doc.getElementById('kpiTokens').innerHTML, '—');
});

test('panel #4/#6: context watermark folding, scale, axis zero-stripping, now-line and i18n', () => {
  const env = createPanelEnv();
  const { S, doc, V, CH } = env;
  const active = Array.from({ length: 5 }, (_, i) => ({
    session: `s${i}`, label: `Session ${i + 1}`, source: 'alma',
    contextTokens: 317_000 - i * 20_000, contextWindow: 1_000_000, cwd: ''
  }));
  const rep = { contextWatermark: { level: 'normal', warnK: 400, dangerK: 500, top: { contextTokens: 317_000 }, active } };
  S.state.ctxUserExpanded = null;
  S.state.ctxShowAll = false;
  S.state.liveReport = rep;
  V.renderOverview({});
  const strip = doc.getElementById('ctxStrip');
  assert.equal(strip.classList.contains('is-collapsed'), true);
  assert.match(strip.innerHTML, /aria-expanded="false"/);
  assert.match(strip.innerHTML, /活跃上下文[\s\S]*最高 317k/);
  assert.doesNotMatch(strip.innerHTML, /m21\.73 18/, 'normal state must not show alert triangle');
  assert.match(strip.innerHTML, /ctx-dot/);

  // 点击展开 normal 水位
  strip.querySelector('#ctxToggle').dispatch('click');
  assert.equal(S.state.ctxUserExpanded, true);
  S.state.liveReport = rep;
  V.renderOverview({});
  assert.equal(strip.classList.contains('is-collapsed'), false);
  assert.equal((strip.innerHTML.match(/class="ctx-item"/g) || []).length, 4);
  assert.match(strip.innerHTML, /id="ctxMoreBtn"[^>]*>\+1 个活跃会话/);
  assert.match(strip.innerHTML, /class="ctx-scale"/);
  assert.match(strip.innerHTML, /200k/);
  assert.match(strip.innerHTML, /上限 1000k/);
  assert.match(strip.innerHTML, /<span class="ctx-pct">\d+%<\/span>/);
  // 展开全部 → 5 行 + 收起按钮
  strip.querySelector('#ctxMoreBtn').dispatch('click');
  S.state.liveReport = rep;
  V.renderOverview({});
  assert.equal((strip.innerHTML.match(/class="ctx-item"/g) || []).length, 5);
  assert.match(strip.innerHTML, /id="ctxMoreBtn"[^>]*>收起/);

  // warn 自动展开 + 警告三角
  S.state.ctxUserExpanded = null;
  rep.contextWatermark.level = 'warn';
  S.state.liveReport = rep;
  V.renderOverview({});
  assert.equal(strip.classList.contains('is-collapsed'), false);
  assert.match(strip.innerHTML, /m21\.73 18/);
  S.saveUiState();
  assert.doesNotMatch(env.getSaved(), /ctxExpanded|ctxUserExpanded/);

  // #6 Y 轴去尾零
  assert.equal(CH.fmtAxisVal(1e8), '100M');
  assert.equal(CH.fmtAxisVal(5e7), '50M');
  assert.equal(CH.fmtAxisVal(1.25e7), '12.5M');
  assert.equal(CH.fmtAxisVal(5e4), '50k');
  assert.equal(CH.fmtAxisVal(0), '0');

  const trendRep = makeTrendReport(['claude-sonnet-4']);
  S.state.range = 'today';
  CH.renderTrendChart(trendRep, null);
  assert.match(doc.getElementById('trendSvg').innerHTML, /class="now-line"/);
  assert.match(doc.getElementById('trendSvg').innerHTML, /class="now-lbl"[^>]*>现在/);
  S.state.range = 'yesterday';
  CH.renderTrendChart(trendRep, null);
  assert.doesNotMatch(doc.getElementById('trendSvg').innerHTML, /class="now-line"/);
  S.state.range = '7d';
  CH.renderTrendChart(trendRep, null);
  assert.doesNotMatch(doc.getElementById('trendSvg').innerHTML, /class="now-line"/);

  // 热力图星期经 applyI18n 切换
  S.state.lang = 'en';
  doc.dispatch('DOMContentLoaded');
  assert.deepEqual(env.i18nEls.map(e => e.textContent).filter(Boolean), ['Mon', 'Wed', 'Fri']);
  assert.equal(S.t('hmMon'), 'Mon');
  S.state.lang = 'zh';
  doc.dispatch('DOMContentLoaded');
  assert.deepEqual(env.i18nEls.map(e => e.textContent).filter(Boolean), ['一', '三', '五']);
});

test('panel #5/#7/#8/#10: dashed cleanup, chevron, Esc layering and settings font scale', () => {
  const env = createPanelEnv();
  const { S, doc, html, V } = env;
  const css = readFileSync(join(ROOT, 'panel/styles.css'), 'utf8');
  const views = readFileSync(join(ROOT, 'panel/views.js'), 'utf8');
  const app = readFileSync(join(ROOT, 'panel/app.js'), 'utf8');

  // #5 全部 7 处内联/CSS 虚线及 10px 小字清理
  assert.equal((css.match(/1px dashed/g) || []).length, 0);
  assert.equal((app.match(/1px dashed/g) || []).length, 0);
  assert.equal((views.match(/font-size:10px/g) || []).length, 0);
  assert.match(css, /\.rank-sub\s*\{[^}]*font-size:\s*10\.5px/);
  assert.match(css, /\.herdr-turn-line\s*\{[^}]*font-size:\s*11px/);
  assert.doesNotMatch(css, /omt-shimmer/);

  // #7 herdr 卡片 chevron DOM 契约
  assert.match(views, /class="herdr-turn-hd is-clickable"[^>]*aria-expanded="\$\{open/);
  assert.match(views, /class="herdr-turn-hd-main"/);
  assert.match(views, /\$\{IC\.UI_SVG\.chevron\}/);

  // #10b 字号控件迁进设置 1. 外观与语言；#10c 宽屏双列容器
  const monitor = html.slice(html.indexOf('<section class="view-pane" id="view-monitor"'), html.indexOf('<footer class="panel-foot">'));
  assert.doesNotMatch(monitor, /id="fontScaleTabs"/);
  assert.equal((monitor.match(/id="monSubTabs"[\s\S]*?<\/div>/)?.[0].match(/<button/g) || []).length, 2);
  const splitStart = html.indexOf('<div class="ov-split">');
  const split = html.slice(splitStart, html.indexOf('<!-- 26-Week Activity Heatmap -->'));
  assert.match(split, /id="trendSvg"/);
  assert.match(split, /id="rankList"/);
  assert.match(css, /@container panel \(min-width: 720px\)[\s\S]*?\.ov-split/);

  V.renderSettingsDrawer({ onThemeOrLangChange: () => {} });
  const body = doc.getElementById('settingsDrawerBody');
  const appearance = body.innerHTML.slice(body.innerHTML.indexOf('1. 外观与语言'), body.innerHTML.indexOf('2. 刷新与显示'));
  assert.match(appearance, /id="setFontScaleTabs"/);
  const fsButtons = doc.querySelectorAll('#setFontScaleTabs button');
  assert.equal(fsButtons.length, 3);
  let cbFired = false;
  V.renderSettingsDrawer({ onThemeOrLangChange: () => { cbFired = true; } });
  fsButtons[2].dispatch('click');
  assert.equal(S.state.fontScale, 1.1);
  assert.equal(cbFired, true);
  doc.dispatch('DOMContentLoaded');
  assert.equal(doc.documentElement.style.props['--omt-fs-scale'], '1.1');

  // #8 全局 Esc：最顶层优先、每次只关一层
  doc.getElementById('settingsDrawer').classList.add('open');
  S.state.openDrawer = 'settings';
  doc.getElementById('dialogOverlay').classList.add('open');
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(doc.getElementById('dialogOverlay').classList.contains('open'), false);
  assert.equal(doc.getElementById('settingsDrawer').classList.contains('open'), true);
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(doc.getElementById('settingsDrawer').classList.contains('open'), false);
  assert.equal(S.state.openDrawer, null);
  doc.getElementById('filterPopover').classList.add('open');
  doc.dispatch('keydown', { key: 'Escape' });
  assert.equal(doc.getElementById('filterPopover').classList.contains('open'), false);
});

// 节能模式测试用的 Alma 本地 API 假实现：维护 bots / settings 内存态并记录调用
function createGreenApiMock({ bots = [], settings = {} } = {}) {
  const state = {
    bots: bots.map(b => ({ ...b })),
    settings: JSON.parse(JSON.stringify(settings))
  };
  const calls = [];
  const apiFetch = async (path, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method, path, body });
    if (path === '/api/settings' && method === 'GET') return JSON.parse(JSON.stringify(state.settings));
    if (path === '/api/settings' && method === 'PUT') {
      state.settings = {
        ...state.settings,
        ...body,
        chat: { ...(state.settings.chat || {}), ...(body?.chat || {}) }
      };
      return { ok: true };
    }
    if (path === '/api/bots' && method === 'GET') return { bots: state.bots.map(b => ({ ...b })) };
    const m = /^\/api\/bots\/([^/]+)$/.exec(path);
    if (m && method === 'PUT') {
      const slug = decodeURIComponent(m[1]);
      const bot = state.bots.find(b => b.slug === slug);
      if (bot) {
        bot.model = body.model;
        bot.reasoningEffort = body.reasoningEffort;
      }
      return { ok: true };
    }
    return null;
  };
  return { apiFetch, state, calls };
}

test('green-mode: computeGreenState classifies on/off/partial by switchableBots and does not misreport fixed bots', () => {
  const toolModel = { model: 'p/tool', thinking: 'high' };
  const alma = { slug: 'alma', name: 'Alma', model: 'p/cheap', reasoningEffort: 'low' };
  const dev = { slug: 'dev', name: 'Dev', model: 'p/pro', reasoningEffort: 'high' };
  const greenBots = {
    alma: { model: 'p/cheap', reasoningEffort: 'low' },
    dev: { model: 'p/cheap', reasoningEffort: 'low' }
  };

  // on：所有 bot 都命中 greenTarget（model + effort 均一致）
  const on = computeGreenState({
    bots: [{ ...alma, slug: 'alma' }, { ...alma, slug: 'dev' }],
    toolModel,
    config: { green: { bots: greenBots }, restore: { bots: {} } }
  });
  assert.equal(on.mode, 'on');
  assert.equal(on.matched, 2);
  assert.equal(on.total, 2);
  assert.equal(on.switchableMatched, 2);
  assert.equal(on.switchableTotal, 2);

  // partial：alma 命中、dev 未命中且可切换
  const partial = computeGreenState({
    bots: [alma, dev],
    toolModel,
    config: { green: { bots: greenBots }, restore: { bots: {} } }
  });
  assert.equal(partial.mode, 'partial');
  assert.equal(partial.matched, 1);
  assert.equal(partial.switchableMatched, 1);
  assert.equal(partial.switchableTotal, 2);

  // effort 不一致不算命中（model 相同但强度不同）
  const effortMismatch = computeGreenState({
    bots: [alma, { ...dev, slug: 'dev', model: 'p/cheap', reasoningEffort: 'medium' }],
    toolModel,
    config: { green: { bots: greenBots }, restore: { bots: {} } }
  });
  assert.equal(effortMismatch.mode, 'partial');
  assert.equal(effortMismatch.matched, 1);
  assert.equal(effortMismatch.botRows.find(r => r.slug === 'dev').matched, false);

  // off：无 bot 命中 greenTarget，且无 restore 时按全部 bot 计算
  const off = computeGreenState({
    bots: [dev, { ...dev, slug: 'dev2' }],
    toolModel,
    config: { green: { bots: greenBots }, restore: { bots: {} } }
  });
  assert.equal(off.mode, 'off');
  assert.equal(off.matched, 0);
  assert.equal(off.switchableMatched, 0);
  assert.equal(off.switchableTotal, 2);

  // switchableBots 口径：alma 的 green 与 restore 相同（不可切换）且恰好命中 green，
  // dev 可切换但处于 restore 状态 → 只按可切换的 dev 判定，应为 off 而非 partial
  const fixedGreen = computeGreenState({
    bots: [alma, dev],
    toolModel,
    config: {
      green: { bots: greenBots },
      restore: {
        bots: {
          alma: { model: 'p/cheap', reasoningEffort: 'low' },
          dev: { model: 'p/pro', reasoningEffort: 'high' }
        }
      }
    }
  });
  assert.equal(fixedGreen.mode, 'off', 'fixed bot matching green must not trigger partial');
  assert.equal(fixedGreen.matched, 1);
  assert.equal(fixedGreen.switchableMatched, 0);
  assert.equal(fixedGreen.switchableTotal, 1);
  assert.equal(fixedGreen.botRows.find(r => r.slug === 'alma').switchable, false);
  assert.equal(fixedGreen.botRows.find(r => r.slug === 'dev').switchable, true);
});

test('green-mode: toggle on snapshots restore without overwriting existing restore entries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-alma-green-'));
  const configPath = join(dir, 'config.json');
  const initialConfig = {
    version: 1,
    green: {
      bots: {
        alma: { model: 'p/cheap', reasoningEffort: 'low' },
        dev: { model: 'p/cheap', reasoningEffort: 'low' }
      },
      defaultModel: 'p/cheap',
      fallbackModels: null
    },
    restore: {
      bots: { alma: { model: 'p/original-alma', reasoningEffort: 'high' } },
      defaultModel: 'p/original-default'
    }
  };
  writeFileSync(configPath, `${JSON.stringify(initialConfig, null, 2)}\n`, 'utf8');
  try {
    const { apiFetch, state, calls } = createGreenApiMock({
      bots: [
        { slug: 'alma', name: 'Alma', model: 'p/pro', reasoningEffort: 'high' },
        { slug: 'dev', name: 'Dev', model: 'p/pro', reasoningEffort: 'high' }
      ],
      settings: { toolModel: { model: 'p/tool', thinking: 'high' }, chat: { defaultModel: 'p/chat-current' } }
    });
    const deps = { configPath, apiFetch, skipCatalog: true, catalog: [] };

    const res = await toggleGreenMode({ enabled: true }, deps);
    assert.equal(res.ok, true);
    assert.equal(res.mode, 'on');

    const saved = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(saved.restore.bots.alma, { model: 'p/original-alma', reasoningEffort: 'high' },
      'existing restore entry must not be overwritten by actual bot state');
    assert.deepEqual(saved.restore.bots.dev, { model: 'p/pro', reasoningEffort: 'high' },
      'missing restore entry must snapshot the actual bot state');
    assert.equal(saved.restore.defaultModel, 'p/original-default',
      'existing restore defaultModel must not be overwritten by chat.defaultModel');

    const botPuts = calls.filter(c => c.method === 'PUT' && c.path.startsWith('/api/bots/'));
    assert.deepEqual(botPuts.map(c => [c.path, c.body]), [
      ['/api/bots/alma', { model: 'p/cheap', reasoningEffort: 'low' }],
      ['/api/bots/dev', { model: 'p/cheap', reasoningEffort: 'low' }]
    ]);
    const settingsPuts = calls.filter(c => c.method === 'PUT' && c.path === '/api/settings');
    assert.equal(settingsPuts.length, 1);
    assert.equal(settingsPuts[0].body.chat.defaultModel, 'p/cheap');
    assert.equal('fallbackModels' in settingsPuts[0].body.chat, false);
    assert.equal(state.settings.chat.defaultModel, 'p/cheap');

    // 再次切回常规模式：alma 恢复原有 restore，dev 恢复快照，defaultModel 回到 restore.defaultModel
    const offRes = await toggleGreenMode({ enabled: false }, deps);
    assert.equal(offRes.ok, true);
    assert.equal(offRes.mode, 'off');
    assert.equal(state.bots.find(b => b.slug === 'alma').model, 'p/original-alma');
    assert.equal(state.bots.find(b => b.slug === 'alma').reasoningEffort, 'high');
    assert.equal(state.bots.find(b => b.slug === 'dev').model, 'p/pro');
    assert.equal(state.bots.find(b => b.slug === 'dev').reasoningEffort, 'high');
    assert.equal(state.settings.chat.defaultModel, 'p/original-default');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('green-mode: corrupted config JSON is rejected without overwriting the file or calling Alma API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-alma-green-bad-'));
  const configPath = join(dir, 'config.json');
  const broken = '{ "version": 1, "green": { "bots": ';
  writeFileSync(configPath, broken, 'utf8');
  try {
    const { apiFetch, calls } = createGreenApiMock({
      bots: [{ slug: 'alma', name: 'Alma', model: 'p/pro', reasoningEffort: 'high' }],
      settings: { toolModel: { model: 'p/tool', thinking: 'high' }, chat: { defaultModel: 'p/chat-current' } }
    });
    const deps = { configPath, apiFetch, skipCatalog: true, catalog: [] };

    const read = readGreenConfig(configPath);
    assert.equal(read.exists, true);
    assert.equal(read.config, null);
    assert.ok(read.error, 'corrupted JSON must surface a parse error');

    const toggled = await toggleGreenMode({ enabled: true }, deps);
    assert.equal(toggled.ok, false);
    assert.equal(toggled.error, 'config_corrupted');
    assert.equal(readFileSync(configPath, 'utf8'), broken, 'toggle must not overwrite corrupted config');

    const saved = await saveGreenConfig({
      bots: { alma: { model: 'p/cheap', reasoningEffort: 'low' } },
      applyIfActive: true
    }, deps);
    assert.equal(saved.ok, false);
    assert.equal(saved.error, 'config_corrupted');
    assert.equal(readFileSync(configPath, 'utf8'), broken, 'saveConfig must not overwrite corrupted config');
    assert.equal(calls.length, 0, 'no Alma API call may happen when config is corrupted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('usage.workspace.open: Alma thread deep link spawns open on macOS and surfaces real spawn errors', async () => {
  const makeFakeChild = (onStart) => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.unref = () => { child.unreffed = true; };
    queueMicrotask(() => onStart(child));
    return child;
  };
  let openExternalCalls = 0;
  const context = {
    ui: { openExternal: async () => { openExternalCalls++; return true; } },
    chat: { getThread: async (id) => ({ id }) },
    logger: { warn: () => {} },
  };

  // 1) macOS Alma 行：优先 alma://thread/<id>，走 detached 子进程 open，不走 headless 空壳 openExternal
  const calls = [];
  const spawnOk = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return makeFakeChild((child) => child.emit('close', 0, null));
  };
  const okHandler = createWorkspaceOpenHandler({
    context,
    platform: 'darwin',
    spawn: spawnOk,
    existsSync: () => true,
  });
  const okRes = await okHandler({ source: 'alma', session: 'th-1', cwd: '/tmp', project: 'demo' });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.openedThread, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'open');
  assert.deepEqual(calls[0].args, ['alma://thread/th-1']);
  assert.equal(calls[0].opts.detached, true);
  assert.equal(calls[0].opts.stdio[0], 'ignore');
  assert.equal(openExternalCalls, 0, 'openExternal must not be the only path on macOS');

  // 2) 深链失败（spawn error + errno）→ 回退 open <cwd> 打开访达目录
  const fallbackCalls = [];
  const spawnDeepFail = (cmd, args) => {
    fallbackCalls.push(args[0]);
    return makeFakeChild((child) => {
      if (String(args[0]).startsWith('alma://')) {
        const err = new Error('spawn open ENOENT');
        err.code = 'ENOENT';
        err.errno = -2;
        child.emit('error', err);
      } else {
        child.emit('close', 0, null);
      }
    });
  };
  const fallbackHandler = createWorkspaceOpenHandler({
    context,
    platform: 'darwin',
    spawn: spawnDeepFail,
    existsSync: () => true,
  });
  const fallbackRes = await fallbackHandler({ source: 'alma', session: 'th-2', cwd: '/tmp', project: 'demo' });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.openedExternal, true);
  assert.deepEqual(fallbackCalls, ['alma://thread/th-2', '/tmp']);

  // 3) 深链与目录都失败：返回真实 stderr/errno，不静默吞成 copiedOnly
  const failCalls = [];
  const spawnAllFail = (cmd, args) => {
    failCalls.push(args[0]);
    return makeFakeChild((child) => {
      if (String(args[0]).startsWith('alma://')) {
        child.stderr.emit('data', 'LSOpenURLsWithRole() failed');
        child.emit('close', 1, null);
      } else {
        const err = new Error('spawn open EACCES');
        err.code = 'EACCES';
        err.errno = -13;
        child.emit('error', err);
      }
    });
  };
  const failHandler = createWorkspaceOpenHandler({
    context,
    platform: 'darwin',
    spawn: spawnAllFail,
    existsSync: () => true,
  });
  const failRes = await failHandler({ source: 'alma', session: 'th-3', cwd: '/tmp', project: 'demo' });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.copiedOnly, undefined, 'must not silently degrade to copiedOnly');
  assert.match(failRes.reason, /LSOpenURLsWithRole/);
  assert.match(failRes.reason, /EACCES/);
  assert.deepEqual(failCalls, ['alma://thread/th-3', '/tmp']);

  // 4) 非 macOS：回退宿主 openExternal；宿主缺失时给出 unsupported 原因
  const hostCalls = [];
  const hostHandler = createWorkspaceOpenHandler({
    context: {
      ui: { openExternal: async (uri) => { hostCalls.push(uri); return true; } },
      chat: { getThread: async (id) => ({ id }) },
    },
    platform: 'linux',
    existsSync: () => true,
  });
  const hostRes = await hostHandler({ source: 'alma', session: 'th-4', cwd: '/tmp' });
  assert.equal(hostRes.ok, true);
  assert.deepEqual(hostCalls, ['alma://thread/th-4']);

  const noHostHandler = createWorkspaceOpenHandler({
    context: { chat: { getThread: async (id) => ({ id }) } },
    platform: 'linux',
    existsSync: () => false,
  });
  const noHostRes = await noHostHandler({ source: 'alma', session: 'th-5' });
  assert.equal(noHostRes.ok, false);
  assert.match(noHostRes.reason, /unsupported/);

  // 5) getThread 抛异常：查询失败不阻断深链尝试，仍应唤起 open alma://thread/<id>
  const throwCalls = [];
  const spawnThrowOk = (cmd, args) => {
    throwCalls.push(args[0]);
    return makeFakeChild((child) => child.emit('close', 0, null));
  };
  const throwHandler = createWorkspaceOpenHandler({
    context: {
      ui: { openExternal: async () => true },
      chat: { getThread: async () => { throw new Error('db locked'); } },
      logger: { warn: () => {} },
    },
    platform: 'darwin',
    spawn: spawnThrowOk,
    existsSync: () => true,
  });
  const throwRes = await throwHandler({ source: 'alma', session: 'th-6', cwd: '/tmp', project: 'demo' });
  assert.equal(throwRes.ok, true, 'getThread 抛异常不应阻断深链尝试');
  assert.equal(throwRes.openedThread, true);
  assert.deepEqual(throwCalls, ['alma://thread/th-6']);
});

test('features tab: 模式→功能 rename keeps data-tab/ids and i18n keys in zh/en', () => {
  const html = readFileSync(join(ROOT, 'panel/index.html'), 'utf8');
  const stateJs = readFileSync(join(ROOT, 'panel/state.js'), 'utf8');
  assert.match(html, /<button[^>]*data-tab="modes"[^>]*data-i18n="tabModes"[^>]*>功能<\/button>/);
  assert.match(html, /<section[^>]*id="view-modes"[^>]*aria-label="功能"/);
  assert.equal((html.match(/data-tab="modes"/g) || []).length, 1, 'data-tab="modes" contract unchanged');
  assert.match(stateJs, /tabModes:\s*'功能'/);
  assert.match(stateJs, /tabModes:\s*'Functions'/);
  const env = createPanelEnv();
  const { S } = env;
  assert.equal(S.t('tabModes'), '功能');
  S.state.lang = 'en';
  assert.equal(S.t('tabModes'), 'Functions');
  // 新增的 watchdog / 正常态模型 i18n 键中英文齐全
  const keys = [
    'wdTitle', 'wdStateOn', 'wdStatePaused', 'wdStateDisabled', 'wdStateMissing', 'wdStateError',
    'wdRunNow', 'wdMetaLastRun', 'wdMetaDuration', 'wdMetaExit', 'wdMetaCycles',
    'wdLogTitle', 'wdLogOpen', 'wdLogEmpty', 'wdMissingHint',
    'wdLaunchAgentBadge', 'wdLaunchAgentHint',
    'wdCfgRoomsAll', 'wdCfgRoomsAllMeta', 'wdCfgRoomsSelAll', 'wdCfgRoomsClear',
    'wdCfgRoomsLoading', 'wdCfgRoomsEmpty', 'wdCfgRoomsErr', 'wdCfgRoomsRetry',
    'wdCfgRoomsNeed', 'wdCfgRoomsMembers', 'wdCfgRoomsPaused',
    'wdCfgScopeRoots', 'wdCfgScopeRootsHint', 'wdCfgScopeErr',
    'greenEnergyModel', 'greenRestoreModel', 'greenSyncFromAlma', 'greenRestoreHintOn', 'greenRestoreHintOff'
  ];
  for (const lang of ['zh', 'en']) {
    S.state.lang = lang;
    for (const key of keys) assert.notEqual(S.t(key), key, `${lang} missing i18n key ${key}`);
  }
  S.state.lang = 'zh';
  assert.equal(S.t('wdTitle'), '定时巡检');
  assert.equal(S.t('wdStateMissing'), '未安装');
  S.state.lang = 'en';
  assert.equal(S.t('wdStateMissing'), 'Not installed');
});

test('panel: watchdog card renders missing/on/paused/disabled/error states with log lines', () => {
  const env = createPanelEnv();
  const { S, doc, V } = env;
  env.sandbox.window.OhMyAlma = { isAlma: true, request: async () => null };
  S.state.green = {
    loading: false, busy: false, error: '',
    data: { mode: 'off', botRows: [], configError: null, switchableMatched: 0, switchableTotal: 0 }
  };
  const render = wd => {
    S.state.watchdog = { loading: false, busy: false, acting: false, error: '', data: wd };
    V.renderModesView({});
    return doc.getElementById('view-modes').innerHTML;
  };

  // missing：未安装 → is-missing 徽标 + 未安装文案 + 开关/立即巡检禁用 + 空日志
  let out = render({ installed: false, enabled: false, state: 'missing', logLines: [] });
  assert.match(out, /class="card wd-card" id="wdCard"/);
  assert.match(out, /class="wd-badge is-missing"/);
  assert.match(out, /<span class="wd-dot is-off"><\/span>未安装/);
  assert.match(out, /未检测到巡检组件/);
  assert.match(out, /id="wdToggle"[^>]*disabled/);
  assert.match(out, /aria-checked="false"/);
  assert.match(out, /id="wdRunNow"[^>]*disabled/);
  assert.match(out, /class="btn btn-sm wd-act-btn is-icon" id="wdConfigBtn"[^>]*aria-label="巡检设置"/);
  assert.match(out, /id="wdConfigBtn"[^>]*>[\s\S]*?<svg/);
  assert.ok(out.indexOf('id="wdConfigBtn"') < out.indexOf('id="wdRunNow"') && out.indexOf('id="wdRunNow"') < out.indexOf('id="wdToggle"'), 'action order: settings → run now → switch');
  assert.match(out, /class="wd-log-empty">暂无日志/);
  assert.match(out, /id="wdOpenLog"/);

  // enabled（正常启用）→ is-on 徽标、运行中、开关打开、元信息与日志行
  out = render({
    installed: true, enabled: true, paused: false, running: false, state: 'on',
    cycles: 42, lastRunAt: new Date(2026, 11, 30, 9, 11, 58).toISOString(),
    lastDurationMs: 1234, lastExitCode: 0, lastError: null,
    logLines: [
      { time: '09:11:58', text: 'quiet but within window: 43s < 720s', level: '' },
      { time: '09:12:00', text: 'timeout alert: 3 timeouts in 30m', level: 'warn' }
    ]
  });
  assert.match(out, /class="wd-badge is-on"/);
  assert.match(out, /<span class="wd-dot is-on"><\/span>运行中/);
  assert.match(out, /class="wd-switch is-on" id="wdToggle"/);
  assert.match(out, /aria-checked="true"/);
  assert.match(out, /12-30 09:11:58/);
  assert.match(out, /1\.2s/);
  assert.match(out, /class="wd-meta-v">0<\/span>/);
  assert.match(out, /class="wd-meta-v">42<\/span>/);
  assert.match(out, /wd-log-line"><span class="wd-log-time">09:11:58<\/span>quiet but within window/);
  assert.match(out, /wd-log-line is-warn"><span class="wd-log-time">09:12:00<\/span>timeout alert/);
  assert.doesNotMatch(out, /id="wdToggle"[^>]*disabled/);

  // paused → is-paused 徽标 + 已暂停
  out = render({ installed: true, enabled: true, paused: true, running: false, state: 'paused', cycles: 5, lastExitCode: 0, logLines: [] });
  assert.match(out, /class="wd-badge is-paused"/);
  assert.match(out, /<span class="wd-dot is-paused"><\/span>已暂停/);
  assert.match(out, /aria-checked="true"/);

  // disabled → is-disabled 徽标 + 已停用 + 开关关闭（可重新开启）
  out = render({ installed: true, enabled: false, paused: false, state: 'disabled', logLines: [] });
  assert.match(out, /class="wd-badge is-disabled"/);
  assert.match(out, /<span class="wd-dot is-disabled"><\/span>已停用/);
  assert.match(out, /aria-checked="false"/);
  assert.match(out, /定时巡检已停用/);
  assert.match(out, /id="wdRunNow"[^>]*disabled/);

  // error → is-error 徽标 + 异常 + 错误行
  out = render({ installed: true, enabled: true, paused: false, state: 'error', lastError: 'boom: script crashed', lastExitCode: 1, logLines: [] });
  assert.match(out, /class="wd-badge is-error"/);
  assert.match(out, /<span class="wd-dot is-error"><\/span>异常/);
  assert.match(out, /wd-log-line is-err">最近错误：boom: script crashed/);

  // 旧 LaunchAgent plist 仍在 → warn 徽标 + 提示行；未命中时不显示
  out = render({ installed: true, enabled: true, paused: false, state: 'on', launchAgentActive: true, logLines: [] });
  assert.match(out, /class="wd-badge is-warn"><span class="wd-dot is-warn"><\/span>旧 LaunchAgent 仍在/);
  assert.match(out, /wd-log-line is-warn">检测到旧 LaunchAgent 配置文件仍在/);
  out = render({ installed: true, enabled: true, paused: false, state: 'on', launchAgentActive: false, logLines: [] });
  assert.doesNotMatch(out, /wd-badge is-warn/);
  assert.doesNotMatch(out, /检测到旧 LaunchAgent/);

  // 执行中（立即巡检 busy）→ is-busy 禁用
  S.state.watchdog = { loading: false, busy: false, acting: true, error: '', data: { installed: true, enabled: true, paused: false, state: 'on', logLines: [] } };
  V.renderModesView({});
  out = doc.getElementById('view-modes').innerHTML;
  assert.match(out, /wd-act-btn is-busy" id="wdRunNow" disabled/);
  assert.match(out, /巡检中…/);

  // 点击开关 / 立即巡检 / 打开日志触发回调（on 态点开关 → 请求关闭）
  const fired = [];
  S.state.watchdog = { loading: false, busy: false, acting: false, error: '', data: { installed: true, enabled: true, paused: false, state: 'on', logLines: [] } };
  V.renderModesView({
    onToggleWatchdog: v => fired.push(['toggle', v]),
    onRunWatchdog: () => fired.push(['run']),
    onOpenWatchdogLog: () => fired.push(['log']),
    onOpenWatchdogConfig: () => fired.push(['config'])
  });
  const viewEl = doc.getElementById('view-modes');
  viewEl.querySelector('#wdConfigBtn').dispatch('click');
  viewEl.querySelector('#wdToggle').dispatch('click');
  viewEl.querySelector('#wdRunNow').dispatch('click');
  viewEl.querySelector('#wdOpenLog').dispatch('click');
  assert.deepEqual(fired, [['config'], ['toggle', false], ['run'], ['log']]);
});

test('panel: switching to the Functions tab loads watchdog status and stops polling on leave', async () => {
  const env = createPanelEnv();
  const { S } = env;
  const reqs = [];
  const cleared = [];
  const realClear = env.sandbox.clearInterval;
  env.sandbox.clearInterval = (t) => { cleared.push(t); return realClear(t); };
  const statusData = { mode: 'off', botRows: [], configError: null, switchableMatched: 0, switchableTotal: 0 };
  env.sandbox.window.OhMyAlma = {
    isAlma: true,
    request: async (name) => {
      reqs.push(name);
      if (name === 'green.status') return statusData;
      if (name === 'watchdog.status') return { ok: true, installed: true, enabled: true, state: 'on', logLines: [] };
      return null;
    }
  };
  env.sandbox.window.OMT_APP.switchTab('modes');
  await new Promise(r => setTimeout(r, 20));
  assert.ok(reqs.includes('green.status'), 'entering Functions tab loads green status');
  assert.ok(reqs.includes('watchdog.status'), 'entering Functions tab loads watchdog status');
  assert.equal(S.state.tab, 'modes');
  const beforeClear = cleared.length;
  env.sandbox.window.OMT_APP.switchTab('overview');
  assert.equal(S.state.tab, 'overview');
  assert.ok(cleared.length > beforeClear, 'leaving Functions tab must clear the watchdog polling timer');
  env.sandbox.window.OMT_APP.stopWatchdogPolling();
});

function makeFakeChild({ stdout = '', stderr = '', exitCode = 0, signal = null, emitError = null } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.exitCode = null;
  proc.signalCode = null;
  proc.kill = () => { proc.signalCode = proc.signalCode || 'SIGKILL'; };
  setImmediate(() => {
    if (emitError) { proc.emit('error', emitError); return; }
    if (stdout) proc.stdout.emit('data', Buffer.from(stdout));
    if (stderr) proc.stderr.emit('data', Buffer.from(stderr));
    proc.exitCode = exitCode;
    proc.signalCode = signal;
    proc.emit('close', exitCode, signal);
  });
  return proc;
}

test('watchdog service: embedded scheduler runs python, parses WATCHDOG_RESULT into snapshot targetRooms, maps states', async () => {
  const home = mkdtempSync(join(tmpdir(), 'oh-my-alma-wd-'));
  try {
    const cfgDir = join(home, '.config', 'alma');
    mkdirSync(join(cfgDir, 'logs'), { recursive: true });
    writeFileSync(join(cfgDir, 'logs', 'room-watchdog-plugin.log'), [
      '2026-12-30 09:10:00 cycle start',
      '2026-12-30 09:11:58 timeout alert: 3 timeouts in 30m',
      '2026-12-30 09:12:00 api error: boom',
    ].join('\n') + '\n', 'utf8');

    const spawns = [];
    const spawnOk = (cmd, args, opts) => {
      spawns.push({ cmd, args, env: opts.env });
      return makeFakeChild({
        stdout: 'WATCHDOG_RESULT {"rooms":{"mode":"all","count":1,"targets":["room_abc-123"],"skipped":["room_dm-1"]}}\n',
      });
    };
    const svc = createWatchdogService({
      home, platform: 'linux', scriptPath: '/tmp/room-watchdog.py', python: 'python3', spawn: spawnOk,
      apiFetch: async () => ({ rooms: [] }),
    });
    let st = await svc.status();
    assert.equal(st.ok, true);
    assert.equal(st.installed, true);
    assert.equal(st.state, 'on');
    assert.equal(st.enabled, true);
    assert.equal(st.commandAvailable, true);
    assert.equal(st.degraded, false);
    assert.equal(st.targetRooms, null, 'no run yet → targetRooms null');
    assert.deepEqual(st.config, { enabled: true, intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: false });
    assert.equal(st.logLines.length, 3);
    assert.deepEqual(st.logLines[1], { time: '09:11:58', text: 'timeout alert: 3 timeouts in 30m', level: 'warn' });
    assert.equal(st.logLines[2].level, 'err');

    // 触发一轮：解析 WATCHDOG_RESULT → 快照 targetRooms
    const run = await svc.runNow();
    assert.equal(run.ok, true);
    assert.equal(run.started, true);
    await svc.whenIdle();
    st = await svc.status();
    assert.equal(st.cycles, 1);
    assert.equal(st.lastExitCode, 0);
    assert.deepEqual(st.targetRooms, { mode: 'all', count: 1, targets: ['room_abc-123'], skipped: ['room_dm-1'] });
    assert.equal(spawns[0].args[0], '/tmp/room-watchdog.py');
    assert.equal(spawns[0].env.WATCHDOG_SCOPE_ROOTS, '', 'empty scopeRoots stays empty so python warns');
    assert.equal(spawns[0].env.WATCHDOG_ROOM_IDS, '', 'empty rooms → traverse all group rooms');
    assert.equal(spawns[0].env.WATCHDOG_SILENCE_SEC, '720');
    const snap = JSON.parse(readFileSync(join(cfgDir, 'room-watchdog-plugin-state.json'), 'utf8'));
    assert.deepEqual(snap.targetRooms, { mode: 'all', count: 1, targets: ['room_abc-123'], skipped: ['room_dm-1'] });
    assert.equal(snap.config.rooms.length, 0);
    assert.equal(snap.enabled, true);
    assert.equal(snap.pluginId, 'oh-my-alma', 'snapshot belongs to host plugin after merge');

    // scopeRoots 非空 → 自动追加 <home>/.config/alma/plugins；rooms 非空 → 逗号拼接
    const svc2 = createWatchdogService({
      home, platform: 'linux', scriptPath: '/tmp/room-watchdog.py', python: 'python3', spawn: spawnOk,
      apiFetch: async () => ({ rooms: [] }),
    });
    const saved = await svc2.saveConfig({ enabled: true, intervalSec: 60, silenceSec: 600, cooldownSec: 300, maxWakes: 3, scopeRoots: ['/work', '/work/app'], rooms: ['room_abc-123', 'room_def-456'] });
    assert.equal(saved.ok, true);
    const env2 = svc2.buildChildEnv();
    assert.equal(env2.WATCHDOG_SCOPE_ROOTS, `/work:/work/app:${join(home, '.config', 'alma', 'plugins')}`);
    assert.equal(env2.WATCHDOG_ROOM_IDS, 'room_abc-123,room_def-456');
    assert.equal(env2.WATCHDOG_SILENCE_SEC, '600');
    assert.equal(env2.WATCHDOG_COOLDOWN_SEC, '300');
    assert.equal(env2.WATCHDOG_MAX_WAKES, '3');
    const cfgFile = JSON.parse(readFileSync(join(cfgDir, 'room-watchdog-config.json'), 'utf8'));
    assert.deepEqual(cfgFile.scopeRoots, ['/work', '/work/app']);
    assert.deepEqual(cfgFile.rooms, ['room_abc-123', 'room_def-456']);

    // toggle(false) → disabled；toggle(true) → on
    const off = await svc.toggle(false);
    assert.equal(off.ok, true);
    assert.equal(off.enabled, false);
    assert.equal(off.status.state, 'disabled');
    assert.equal(off.status.enabled, false);
    const on = await svc.toggle(true);
    assert.equal(on.ok, true);
    assert.equal(on.status.state, 'on');
    svc.dispose();
    svc2.dispose();

    // 解析失败 / 无该行 → targetRooms: null 且不改 lastExitCode
    for (const [label, stdout, expectLog] of [
      ['bad json', 'WATCHDOG_RESULT {not json\n', 'WATCHDOG_RESULT parse failed'],
      ['missing line', 'some other output\n', null],
    ]) {
      const svc3 = createWatchdogService({
        home, platform: 'linux', scriptPath: '/tmp/room-watchdog.py', python: 'python3',
        spawn: () => makeFakeChild({ stdout }), apiFetch: async () => ({ rooms: [] }),
      });
      await svc3.runNow();
      await svc3.whenIdle();
      const s3 = await svc3.status();
      assert.equal(s3.targetRooms, null, label);
      assert.equal(s3.lastExitCode, 0, label);
      if (expectLog) assert.ok(s3.logLines.some(l => l.text.includes(expectLog)), label);
      svc3.dispose();
    }

    // spawn error → lastError，锁释放（下一轮可再启动）
    let throwNext = true;
    const svc4 = createWatchdogService({
      home, platform: 'linux', scriptPath: '/tmp/room-watchdog.py', python: 'python3',
      spawn: () => {
        if (throwNext) { throwNext = false; throw new Error('ENOENT'); }
        return makeFakeChild({ stdout: 'WATCHDOG_RESULT {"rooms":{"mode":"selected","count":1,"targets":["room_abc-123"],"skipped":[]}}\n' });
      },
      apiFetch: async () => ({ rooms: [] }),
    });
    await svc4.runNow();
    await svc4.whenIdle();
    let s4 = await svc4.status();
    assert.match(s4.lastError, /^spawn error/);
    assert.equal(s4.state, 'error');
    assert.equal(s4.running, false);
    await svc4.runNow();
    await svc4.whenIdle();
    s4 = await svc4.status();
    assert.equal(s4.lastError, null);
    assert.equal(s4.state, 'on');
    assert.deepEqual(s4.targetRooms, { mode: 'selected', count: 1, targets: ['room_abc-123'], skipped: [] });
    svc4.dispose();

    // launchAgentActive：plist 存在即上报 true
    mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(join(home, 'Library', 'LaunchAgents', 'com.alma.room-watchdog.plist'), '<plist/>', 'utf8');
    const svc5 = createWatchdogService({ home, platform: 'linux', spawn: spawnOk, apiFetch: async () => ({ rooms: [] }) });
    assert.equal((await svc5.status()).launchAgentActive, true);
    svc5.dispose();

    // 日志解析：无时间前缀的行也保留
    const parsed = parseWatchdogLog('plain line\nerror: failed to run\n', 10);
    assert.deepEqual(parsed[0], { time: '', text: 'plain line', level: '' });
    assert.equal(parsed[1].level, 'err');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('watchdog service: rooms() returns only group rooms with memberCount', async () => {
  const svc = createWatchdogService({
    home: join(tmpdir(), 'oh-my-alma-wd-rooms-none'),
    platform: 'linux',
    apiFetch: async (path) => {
      assert.equal(path, '/api/rooms');
      return { rooms: [
        { threadId: 'room_abc-123', title: '插件', mode: 'group', members: ['a', 'b'], paused: true },
        { threadId: 'room_dm-1', title: '私聊', mode: 'dm', members: ['a', 'b'] },
        { threadId: 'room_solo-1', title: '单人', mode: 'group', members: ['a'] },
      ] };
    },
  });
  const res = await svc.rooms();
  assert.equal(res.ok, true);
  assert.deepEqual(res.rooms, [{ id: 'room_abc-123', title: '插件', memberCount: 2, paused: true }]);
  const fail = await createWatchdogService({ home: join(tmpdir(), 'oh-my-alma-wd-rooms-none'), platform: 'linux', apiFetch: async () => { throw new Error('boom'); } }).rooms();
  assert.equal(fail.ok, false);
  assert.match(fail.error, /boom/);
});

test('green-mode: saveGreenRestore writes restore snapshot and only PUTs /api/bots when mode is off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oh-my-alma-green-restore-'));
  const configPath = join(dir, 'config.json');
  const baseConfig = () => ({
    version: 1,
    green: {
      bots: {
        alma: { model: 'p/cheap', reasoningEffort: 'low' },
        dev: { model: 'p/cheap', reasoningEffort: 'low' }
      },
      defaultModel: null,
      fallbackModels: null
    },
    restore: {
      bots: {
        alma: { model: 'p/pro', reasoningEffort: 'high' },
        dev: { model: 'p/pro', reasoningEffort: 'high' }
      }
    }
  });
  const settings = { toolModel: { model: 'p/tool', thinking: 'high' }, chat: { defaultModel: 'p/chat' } };
  try {
    // off 态：actual == restore（p/pro），无 bot 命中 green → mode off → 保存正常态模型同时 PUT /api/bots/dev
    writeFileSync(configPath, `${JSON.stringify(baseConfig(), null, 2)}\n`, 'utf8');
    {
      const { apiFetch, state, calls } = createGreenApiMock({
        bots: [
          { slug: 'alma', name: 'Alma', model: 'p/pro', reasoningEffort: 'high' },
          { slug: 'dev', name: 'Dev', model: 'p/pro', reasoningEffort: 'high' }
        ],
        settings
      });
      const res = await saveGreenRestore(
        { bots: { dev: { model: 'p/pro', reasoningEffort: 'low' } } },
        { configPath, apiFetch, skipCatalog: true, catalog: [] }
      );
      assert.equal(res.ok, true);
      assert.equal(res.applied, true);
      assert.equal(res.mode, 'off');
      const saved = JSON.parse(readFileSync(configPath, 'utf8'));
      assert.deepEqual(saved.restore.bots.dev, { model: 'p/pro', reasoningEffort: 'low' });
      assert.deepEqual(saved.restore.bots.alma, { model: 'p/pro', reasoningEffort: 'high' }, 'untouched bot keeps its snapshot');
      assert.deepEqual(saved.green.bots, baseConfig().green.bots, 'green config must stay untouched');
      const botPuts = calls.filter(c => c.method === 'PUT' && c.path.startsWith('/api/bots/'));
      assert.deepEqual(botPuts.map(c => [c.path, c.body]), [
        ['/api/bots/dev', { model: 'p/pro', reasoningEffort: 'low' }]
      ]);
      assert.equal(state.bots.find(b => b.slug === 'dev').reasoningEffort, 'low');
      assert.equal(state.bots.find(b => b.slug === 'alma').reasoningEffort, 'high');
    }

    // on 态：actual == green（p/cheap）→ mode on → 只更新 restore 快照，不 PUT /api/bots
    writeFileSync(configPath, `${JSON.stringify(baseConfig(), null, 2)}\n`, 'utf8');
    {
      const { apiFetch, state, calls } = createGreenApiMock({
        bots: [
          { slug: 'alma', name: 'Alma', model: 'p/cheap', reasoningEffort: 'low' },
          { slug: 'dev', name: 'Dev', model: 'p/cheap', reasoningEffort: 'low' }
        ],
        settings
      });
      const res = await saveGreenRestore(
        { bots: { dev: { model: 'p/new', reasoningEffort: 'max' } } },
        { configPath, apiFetch, skipCatalog: true, catalog: [] }
      );
      assert.equal(res.ok, true);
      assert.equal(res.applied, false);
      assert.equal(res.mode, 'on');
      const saved = JSON.parse(readFileSync(configPath, 'utf8'));
      assert.deepEqual(saved.restore.bots.dev, { model: 'p/new', reasoningEffort: 'max' });
      const botPuts = calls.filter(c => c.method === 'PUT' && c.path.startsWith('/api/bots/'));
      assert.equal(botPuts.length, 0, 'on mode must only update the restore snapshot');
      assert.equal(state.bots.find(b => b.slug === 'dev').model, 'p/cheap');
      assert.equal(state.bots.find(b => b.slug === 'dev').reasoningEffort, 'low');
    }

    // syncFromAlma：把 restore 快照刷新为 /api/bots 当前值（修 @dev 漂移）
    writeFileSync(configPath, `${JSON.stringify(baseConfig(), null, 2)}\n`, 'utf8');
    {
      const { apiFetch, calls } = createGreenApiMock({
        bots: [
          { slug: 'alma', name: 'Alma', model: 'p/pro', reasoningEffort: 'high' },
          { slug: 'dev', name: 'Dev', model: 'p/pro', reasoningEffort: 'medium' }
        ],
        settings
      });
      const res = await saveGreenRestore(
        { syncFromAlma: true },
        { configPath, apiFetch, skipCatalog: true, catalog: [] }
      );
      assert.equal(res.ok, true);
      const saved = JSON.parse(readFileSync(configPath, 'utf8'));
      assert.deepEqual(saved.restore.bots.dev, { model: 'p/pro', reasoningEffort: 'medium' });
      assert.deepEqual(saved.restore.bots.alma, { model: 'p/pro', reasoningEffort: 'high' });
      assert.ok(calls.some(c => c.method === 'PUT' && c.path === '/api/bots/dev' && c.body.reasoningEffort === 'medium'));
    }

    // 坏 JSON：拒绝覆写且不调用 Alma API
    const broken = '{ "version": 1, "restore": { "bots": ';
    writeFileSync(configPath, broken, 'utf8');
    {
      const { apiFetch, calls } = createGreenApiMock({ bots: [{ slug: 'dev', name: 'Dev', model: 'p/pro', reasoningEffort: 'high' }], settings });
      const res = await saveGreenRestore(
        { bots: { dev: { model: 'p/new', reasoningEffort: 'low' } } },
        { configPath, apiFetch, skipCatalog: true, catalog: [] }
      );
      assert.equal(res.ok, false);
      assert.equal(res.error, 'config_corrupted');
      assert.equal(readFileSync(configPath, 'utf8'), broken);
      assert.equal(calls.length, 0);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('panel: green config dialog lists all bots including @alma with normal-model column', async () => {
  const env = createPanelEnv();
  const { S, doc } = env;
  const statusData = {
    mode: 'off',
    switchableMatched: 0,
    switchableTotal: 1,
    configError: null,
    catalog: [
      { id: 'p/cheap', providerId: 'p', providerName: 'P', modelId: 'cheap', label: 'Cheap', reasoningLevels: ['low', 'high'] },
      { id: 'p/pro', providerId: 'p', providerName: 'P', modelId: 'pro', label: 'Pro', reasoningLevels: ['low', 'medium', 'high'] }
    ],
    botRows: [
      {
        slug: 'alma', id: 'alma', name: '乌',
        actual: { model: 'p/pro', effort: 'high' },
        greenTarget: { model: 'p/cheap', effort: 'low' },
        restoreTarget: { model: 'p/cheap', effort: 'low' },
        matched: false, matchRestore: true, switchable: false
      },
      {
        slug: 'dev', id: 'dev', name: '开发经理',
        actual: { model: 'p/pro', effort: 'medium' },
        greenTarget: { model: 'p/cheap', effort: 'low' },
        restoreTarget: { model: 'p/pro', effort: 'high' },
        matched: false, matchRestore: false, switchable: true
      }
    ],
    config: {
      version: 1,
      green: {
        bots: {
          alma: { model: 'p/cheap', reasoningEffort: 'low' },
          dev: { model: 'p/cheap', reasoningEffort: 'low' }
        }
      },
      restore: {
        bots: {
          alma: { model: 'p/pro', reasoningEffort: 'high' },
          dev: { model: 'p/pro', reasoningEffort: 'high' }
        }
      }
    }
  };
  const calls = [];
  env.sandbox.window.OhMyAlma = {
    isAlma: true,
    request: async (name, input) => {
      calls.push({ name, input });
      if (name === 'green.status') return statusData;
      if (name === 'green.saveConfig') return { ok: true, applied: false, status: statusData };
      if (name === 'green.saveRestore') return { ok: true, applied: true, mode: 'off', errors: [], status: statusData };
      return null;
    }
  };
  assert.ok(env.sandbox.window.OMT_APP && typeof env.sandbox.window.OMT_APP.openGreenConfigDialog === 'function');

  env.sandbox.window.OMT_APP.openGreenConfigDialog();
  await new Promise(r => setTimeout(r, 10));
  const body = doc.getElementById('dialogBody').innerHTML;
  // @alma（switchable=false）不再被隐藏，两个 bot 都渲染
  assert.match(body, /data-slug="alma"/, '@alma must not be hidden by switchable filter');
  assert.match(body, /data-slug="dev"/);
  assert.equal((body.match(/class="green-cfg-row"/g) || []).length, 2);
  // 每个 bot 双列：节能模型 + 正常态模型
  assert.equal((body.match(/class="green-cfg-pair"/g) || []).length, 2);
  assert.equal((body.match(/class="green-cfg-sub is-green"/g) || []).length, 2);
  assert.match(body, /节能模型/);
  assert.match(body, /正常态（非节能）/);
  assert.match(body, /data-green-model="alma"/);
  assert.match(body, /data-restore-model="alma"/);
  assert.match(body, /data-restore-model="dev"/);
  assert.match(body, /data-restore-effort="dev"/);
  // off 态说明：保存正常态模型会同时更新 Alma
  assert.match(body, /保存正常态模型会同时更新 Alma 中机器人当前设置/);

  const almaRow = body.slice(body.indexOf('data-slug="alma"'), body.indexOf('data-slug="dev"'));
  const devRow = body.slice(body.indexOf('data-slug="dev"'));
  // @alma：restore 快照与 actual 一致（p/pro/high）→ 已同步，不显示漂移按钮
  assert.match(almaRow, /green-cfg-tag is-ok green-cfg-restore-state">与 Alma 一致/);
  assert.doesNotMatch(almaRow, /data-restore-sync/);
  // @dev：restore 快照 high 与 actual medium 不一致 → 漂移 + 从 Alma 同步按钮
  assert.match(devRow, /green-cfg-tag is-drift green-cfg-restore-state">与 Alma 不一致/);
  assert.match(devRow, /data-restore-sync="dev"/);
  assert.match(devRow, /从 Alma 同步/);

  // restore 快照缺失时用 GET /api/bots 当前模型反显（并标未记录快照）
  delete statusData.config.restore.bots.dev;
  env.sandbox.window.OMT_APP.openGreenConfigDialog();
  await new Promise(r => setTimeout(r, 10));
  const body2 = doc.getElementById('dialogBody').innerHTML;
  const devRow2 = body2.slice(body2.indexOf('data-slug="dev"'));
  assert.match(devRow2, /green-cfg-tag is-warn green-cfg-restore-state">未记录快照/);
  assert.match(devRow2, /data-restore-sync="dev"/);
  assert.match(devRow2, /data-restore-model="dev"[^>]*>[\s\S]*?<option value="p\/pro" selected>/, 'missing snapshot falls back to /api/bots actual model');

  // on 态提示：正常态模型只更新恢复快照，关闭节能后生效
  statusData.mode = 'on';
  env.sandbox.window.OMT_APP.openGreenConfigDialog();
  await new Promise(r => setTimeout(r, 10));
  const body3 = doc.getElementById('dialogBody').innerHTML;
  assert.match(body3, /修改正常态模型只更新恢复快照，关闭节能后才会写入 Alma/);
});

test('watchdog config: status exposes config, falls back to config file, clamps and defaults', async () => {
  const home = mkdtempSync(join(tmpdir(), 'oh-my-alma-wd-cfg-'));
  try {
    const cfgDir = join(home, '.config', 'alma');
    mkdirSync(cfgDir, { recursive: true });
    const configPath = join(cfgDir, 'room-watchdog-config.json');
    const svc = () => createWatchdogService({ home, platform: 'linux', apiFetch: async () => ({ rooms: [] }) });

    // 1) 配置文件合法值 → 原样透出
    const pluginCfg = { enabled: false, intervalSec: 300, silenceSec: 900, cooldownSec: 600, maxWakes: 3, scopeRoots: ['/work'], rooms: ['room_abc-123'], reportGuard: true };
    writeFileSync(configPath, JSON.stringify(pluginCfg), 'utf8');
    let st = await svc().status();
    assert.deepEqual(st.config, pluginCfg);
    assert.equal(st.enabled, false);
    assert.equal(st.state, 'disabled');

    // 2) 越界钳制 + 缺字段/非法房间/非法范围回退默认
    writeFileSync(configPath, JSON.stringify({ intervalSec: 5, silenceSec: 999999, maxWakes: 99, rooms: ['bad id'], scopeRoots: ['relative/path'] }), 'utf8');
    st = await svc().status();
    assert.deepEqual(st.config, { enabled: true, intervalSec: 30, silenceSec: 86400, cooldownSec: 1800, maxWakes: 10, scopeRoots: [], rooms: [], reportGuard: false });

    // 3) 配置文件损坏 → 回退默认值并 warn，不抛错
    const warns = [];
    writeFileSync(configPath, '{not json', 'utf8');
    st = await createWatchdogService({
      home, platform: 'linux', apiFetch: async () => ({ rooms: [] }),
      context: { logger: { warn: m => warns.push(m) } },
    }).status();
    assert.deepEqual(st.config, { enabled: true, intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: false });
    assert.ok(warns.some(m => m.includes('config JSON invalid')));

    // 4) 配置文件缺失 → 默认值
    rmSync(configPath);
    st = await svc().status();
    assert.deepEqual(st.config, { enabled: true, intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: false });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('watchdog config: saveConfig validates, writes atomically and rejects out-of-range/invalid values', async () => {
  const home = mkdtempSync(join(tmpdir(), 'oh-my-alma-wd-save-'));
  try {
    const cfgDir = join(home, '.config', 'alma');
    const configPath = join(cfgDir, 'room-watchdog-config.json');
    let apiCalls = 0;
    const svc = createWatchdogService({ home, platform: 'linux', apiFetch: async () => { apiCalls++; return { rooms: [] }; } });
    const good = { enabled: true, intervalSec: 60, silenceSec: 600, cooldownSec: 300, maxWakes: 4, scopeRoots: ['/work'], rooms: ['room_abc-123'], reportGuard: false };
    for (const bad of [
      { ...good, intervalSec: 29 },
      { ...good, intervalSec: 3601 },
      { ...good, silenceSec: 59 },
      { ...good, cooldownSec: -1 },
      { ...good, cooldownSec: 86401 },
      { ...good, maxWakes: 0 },
      { ...good, maxWakes: 11 },
      { ...good, intervalSec: 'abc' },
      { ...good, rooms: ['bad id'] },
      { ...good, rooms: ['short'] },
      { ...good, scopeRoots: ['relative/path'] },
      { ...good, enabled: 'yes' },
      null,
    ]) {
      const r = await svc.saveConfig(bad);
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.ok(r.error);
    }
    assert.equal(existsSync(configPath), false, 'invalid config must not be written');
    assert.equal(apiCalls, 0, 'saveConfig is local, no API calls');

    // 合法配置：整数取整、去重、写盘并更新内存配置
    const ok = await svc.saveConfig({ ...good, intervalSec: 60.4, maxWakes: '4', rooms: [' room_abc-123 ', 'room_abc-123'], scopeRoots: [' /work ', '/work'] });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.config, good);
    const disk = JSON.parse(readFileSync(configPath, 'utf8'));
    assert.deepEqual(disk, good);
    assert.deepEqual(svc.getConfig(), good);

    // enabled=false 停用
    const off = await svc.saveConfig({ ...good, enabled: false });
    assert.equal(off.ok, true);
    assert.equal(off.config.enabled, false);
    svc.dispose();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('watchdog config: normalize/validate defaults, clamp on read and reject on write; no hardcoded room IDs', () => {
  assert.deepEqual(normalizeWatchdogConfig(null), WATCHDOG_DEFAULT_CONFIG);
  assert.deepEqual(normalizeWatchdogConfig('garbage'), WATCHDOG_DEFAULT_CONFIG);
  assert.deepEqual(normalizeWatchdogConfig([]), WATCHDOG_DEFAULT_CONFIG);
  assert.deepEqual(
    normalizeWatchdogConfig({ intervalSec: 'NaN', silenceSec: -5, cooldownSec: 1e9, maxWakes: 2.6, rooms: ['bad id'], scopeRoots: ['relative'] }),
    { enabled: true, intervalSec: 120, silenceSec: 60, cooldownSec: 86400, maxWakes: 3, scopeRoots: [], rooms: [], reportGuard: false }
  );
  assert.deepEqual(
    normalizeWatchdogConfig({ enabled: false, intervalSec: 45, silenceSec: 600, cooldownSec: 0, maxWakes: 1, scopeRoots: ['/work'], rooms: ['room_abc-123'] }),
    { enabled: false, intervalSec: 45, silenceSec: 600, cooldownSec: 0, maxWakes: 1, scopeRoots: ['/work'], rooms: ['room_abc-123'], reportGuard: false }
  );

  const low = validateWatchdogConfig({ intervalSec: 5, silenceSec: 720, cooldownSec: 1800, maxWakes: 2 });
  assert.equal(low.ok, false);
  assert.match(low.error, /intervalSec/);
  assert.equal(validateWatchdogConfig({ intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, rooms: ['bad id'] }).ok, false);
  assert.equal(validateWatchdogConfig({ intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, rooms: ['short'] }).ok, false);
  assert.equal(validateWatchdogConfig({ intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: ['relative/path'] }).ok, false);
  assert.equal(validateWatchdogConfig({ intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, enabled: 'yes' }).ok, false);
  assert.equal(validateWatchdogConfig({ intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, reportGuard: 'yes' }).ok, false);
  const good = validateWatchdogConfig({ intervalSec: 30.6, silenceSec: 60, cooldownSec: 0, maxWakes: 10, rooms: [' room_abc-123 '], scopeRoots: [' /work '] });
  assert.equal(good.ok, true);
  assert.deepEqual(good.config, { enabled: true, intervalSec: 31, silenceSec: 60, cooldownSec: 0, maxWakes: 10, scopeRoots: ['/work'], rooms: ['room_abc-123'], reportGuard: false });

  // 默认配置：不写死本机房间 ID / 本机路径；rooms 空数组 = 巡检全部群聊房间
  assert.deepEqual(WATCHDOG_DEFAULT_CONFIG, { enabled: true, intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: false });
  assert.ok(!('roomId' in WATCHDOG_DEFAULT_CONFIG));
  const mainSrc = readFileSync(new URL('../main.ts', import.meta.url), 'utf8');
  const wdSrc = readFileSync(new URL('../src/watchdog.mjs', import.meta.url), 'utf8');
  const pySrc = readFileSync(new URL('../room-watchdog.py', import.meta.url), 'utf8');
  const appSrc = readFileSync(new URL('../panel/app.js', import.meta.url), 'utf8');
  assert.ok(!/roomId/.test(wdSrc), 'watchdog module must not use legacy roomId');
  assert.ok(!/roomId/.test(pySrc), 'python script must not use legacy roomId');
  assert.ok(!/WATCHDOG_ROOM_ID\b/.test(pySrc), 'python script reads WATCHDOG_ROOM_IDS only');
  assert.ok(!/\/Users\//.test(pySrc), 'python script must not contain private absolute paths');
  assert.ok(!/execute-command/.test(mainSrc), 'main.ts must not call execute-command anymore');
  assert.ok(!/room-watchdog\.(status|run-now|config\.save|pause|resume)/.test(mainSrc), 'main.ts must not route room-watchdog.* commands');
  assert.ok(/watchdog\.rooms/.test(mainSrc), 'main.ts exposes watchdog.rooms RPC');
  assert.ok(!/roomId/.test(appSrc), 'panel/app.js must not reference roomId');
  assert.ok(/wdCfgRoomList/.test(appSrc) && /wdCfgRoomsAll/.test(appSrc) && /wdCfgScopeRoots/.test(appSrc));
});

test('watchdog: WATCHDOG_RESULT parsing and group-room filtering', () => {
  const all = parseWatchdogResult('noise\nWATCHDOG_RESULT {"rooms":{"mode":"all","count":1,"targets":["room_abc-123"],"skipped":["room_dm-1"]}}\n');
  assert.equal(all.ok, true);
  assert.deepEqual(all.result, { mode: 'all', count: 1, targets: ['room_abc-123'], skipped: ['room_dm-1'] });

  const selected = parseWatchdogResult('WATCHDOG_RESULT {"rooms":{"mode":"selected","count":0,"targets":[],"skipped":["room_dm-1"]}}\n');
  assert.deepEqual(selected.result, { mode: 'selected', count: 0, targets: [], skipped: ['room_dm-1'] });

  const last = parseWatchdogResult('WATCHDOG_RESULT {"rooms":{"mode":"all","count":1,"targets":["a"],"skipped":[]}}\nWATCHDOG_RESULT {"rooms":{"mode":"selected","count":2,"targets":["b","c"],"skipped":[]}}\n');
  assert.equal(last.result.count, 2, 'uses the last marker line');

  const missing = parseWatchdogResult('plain output');
  assert.equal(missing.ok, false);
  assert.equal(missing.missing, true);
  assert.equal(missing.result, null);
  const broken = parseWatchdogResult('WATCHDOG_RESULT {oops');
  assert.equal(broken.ok, false);
  assert.equal(broken.missing, false);
  assert.equal(broken.result, null);

  const many = Array.from({ length: 80 }, (_, i) => `room_${String(i).padStart(4, '0')}`);
  const capped = parseWatchdogResult('WATCHDOG_RESULT ' + JSON.stringify({ rooms: { mode: 'all', count: 80, targets: many, skipped: many } }));
  assert.equal(capped.result.targets.length, 50, 'targets capped at 50');
  assert.equal(capped.result.skipped.length, 50, 'skipped capped at 50');

  // 群聊白名单：mode=group && members >= 2；私聊/单成员/未知 mode 跳过
  const rooms = [
    { threadId: 'room_abc-123', title: '插件', mode: 'group', members: ['a', 'b'], paused: false },
    { threadId: 'room_dm-1', title: '私聊', mode: 'dm', members: ['a', 'b'] },
    { threadId: 'room_solo-1', title: '单人', mode: 'group', members: ['a'] },
    { threadId: 'room_new-1', title: '未知', mode: 'channel', members: ['a', 'b', 'c'] },
  ];
  assert.equal(isGroupRoom(rooms[0]), true);
  assert.equal(isGroupRoom(rooms[1]), false);
  assert.equal(isGroupRoom(rooms[2]), false);
  assert.equal(isGroupRoom(rooms[3]), false);
  assert.deepEqual(filterGroupRooms(rooms), [{ id: 'room_abc-123', title: '插件', memberCount: 2, paused: false }]);
});

test('panel: watchdog config dialog renders room multi-select (all rooms default) and scopeRoots', async () => {
  const env = createPanelEnv();
  const { S, doc } = env;
  const calls = [];
  env.sandbox.window.OhMyAlma = {
    isAlma: true,
    request: async (name, input) => {
      calls.push({ name, input });
      if (name === 'watchdog.rooms') return { ok: true, rooms: [
        { id: 'room_abc-123', title: '插件', memberCount: 5, paused: false },
        { id: 'room_def-456', title: '已暂停房间', memberCount: 3, paused: true },
      ] };
      if (name === 'watchdog.saveConfig') return { ok: true, config: input };
      return null;
    }
  };
  S.state.watchdog = {
    loading: false, busy: false, acting: false, error: '', rooms: null,
    data: { config: { enabled: true, intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: ['/work'], rooms: ['room_abc-123'] } }
  };
  env.sandbox.window.OMT_APP.openWatchdogConfigDialog();
  await new Promise(r => setTimeout(r, 20));
  const body = doc.getElementById('dialogBody').innerHTML;
  assert.match(body, /class="wd-room-item wd-room-all"/);
  assert.match(body, /id="wdCfgRoomsAll"/);
  assert.match(body, /id="wdCfgRoomList"/);
  assert.match(body, /id="wdCfgRoomsTools"/);
  assert.match(body, /id="wdCfgRoomsSelAll"/);
  assert.match(body, /id="wdCfgRoomsClear"/);
  assert.match(body, /id="wdCfgRoomsLoading"/);
  assert.match(body, /id="wdCfgRoomsEmpty"/);
  assert.match(body, /id="wdCfgRoomsErr"/);
  assert.match(body, /id="wdCfgRoomsRetry"/);
  assert.match(body, /id="wdCfgScopeRoots"/);
  assert.match(body, /全部房间（默认）/);
  assert.ok(calls.some(c => c.name === 'watchdog.rooms'), 'selecting specific rooms loads room list');
  const listHtml = doc.getElementById('wdCfgRoomList').innerHTML;
  assert.match(listHtml, /data-room-id="room_abc-123"/);
  assert.match(listHtml, /插件/);
  assert.match(listHtml, /5 人/);
  assert.match(listHtml, /已暂停/);
  assert.match(listHtml, /class="wd-room-item is-checked" data-room-id="room_abc-123"/);
  assert.doesNotMatch(listHtml, /class="wd-room-item is-checked" data-room-id="room_def-456"/);

  // 默认全部房间（rooms: []）时勾选「全部房间」且不会去拉列表
  calls.length = 0;
  S.state.watchdog.data.config.rooms = [];
  env.sandbox.window.OMT_APP.openWatchdogConfigDialog();
  await new Promise(r => setTimeout(r, 20));
  const body2 = doc.getElementById('dialogBody').innerHTML;
  assert.match(body2, /id="wdCfgRoomsAll" checked/);
  assert.ok(!calls.some(c => c.name === 'watchdog.rooms'), 'default all-rooms mode does not fetch room list');
});

test('room-watchdog.py: filters group rooms, warns when all selected are skipped / scope roots empty, and emits WATCHDOG_RESULT', async () => {
  const { createServer } = await import('node:http');
  const { spawn } = await import('node:child_process');
  const home = mkdtempSync(join(tmpdir(), 'oh-my-alma-py-'));
  const server = createServer((req, res) => {
    const send = obj => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/api/rooms') {
      send({ rooms: [
        { threadId: 'room_abc-123', title: '插件', mode: 'group', members: ['a', 'b'] },
        { threadId: 'room_dm-1', title: '私聊', mode: 'dm', members: ['a', 'b'] },
        { threadId: 'room_solo-1', title: '单人', mode: 'group', members: ['a'] },
      ] });
      return;
    }
    if (req.url.startsWith('/api/rooms/')) { send({ paused: true }); return; }
    if (req.url === '/api/herdr/workspaces') { send({ workspaces: [] }); return; }
    if (req.url === '/api/herdr/groups') { send({ groups: {} }); return; }
    if (req.url === '/api/lead/all') { send({ leads: [] }); return; }
    send({});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const runPy = (extraEnv) => new Promise((resolve, reject) => {
    const child = spawn('python3', [join(ROOT, 'room-watchdog.py'), '--dry-run'], {
      env: {
        ...process.env,
        HOME: home,
        WATCHDOG_ALMA_API: `http://127.0.0.1:${port}/api`,
        WATCHDOG_NATIVE_LOG: '',
        WATCHDOG_ROOM_IDS: '',
        WATCHDOG_SCOPE_ROOTS: '',
        ...extraEnv,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += String(d); });
    child.stderr.on('data', d => { stderr += String(d); });
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout, stderr }));
  });
  const markerOf = out => out.split('\n').find(l => l.startsWith('WATCHDOG_RESULT '));
  const logPath = join(home, '.config', 'alma', 'logs', 'room-watchdog.log');
  try {
    // 1) WATCHDOG_ROOM_IDS 为空 → 遍历 /api/rooms，只留 1 个群聊房间；scopeRoots 为空 → warn 但不过滤
    let r = await runPy({});
    assert.equal(r.code, 0, r.stderr);
    const marker = markerOf(r.stdout);
    assert.ok(marker, 'WATCHDOG_RESULT line emitted');
    assert.deepEqual(JSON.parse(marker.slice('WATCHDOG_RESULT '.length)), { rooms: { mode: 'all', count: 1, targets: ['room_abc-123'], skipped: ['room_dm-1', 'room_solo-1'] } });
    let logText = readFileSync(logPath, 'utf8');
    assert.match(logText, /warn: WATCHDOG_SCOPE_ROOTS is empty, scope filter disabled/);
    assert.match(logText, /rooms: all \(1 group, 2 skipped\)/);
    assert.match(logText, /skip non-group room room_dm-1 \(mode=dm, members=2\)/);
    assert.match(r.stderr, /warn: WATCHDOG_SCOPE_ROOTS is empty/);

    // 2) 选中的房间全是私聊/单人 → count 0 + warn（不能静默），退出码仍 0
    r = await runPy({ WATCHDOG_ROOM_IDS: 'room_dm-1,room_solo-1' });
    assert.equal(r.code, 0, r.stderr);
    const marker2 = markerOf(r.stdout);
    assert.deepEqual(JSON.parse(marker2.slice('WATCHDOG_RESULT '.length)), { rooms: { mode: 'selected', count: 0, targets: [], skipped: ['room_dm-1', 'room_solo-1'] } });
    logText = readFileSync(logPath, 'utf8');
    assert.match(logText, /warn: all selected rooms skipped \(non-group\): room_dm-1,room_solo-1/);
    assert.match(logText, /rooms: selected \(0\/2\)/);
    assert.match(r.stderr, /warn: all selected rooms skipped/);

    // 3) 选中群聊房间 → mode=selected count=1；scopeRoots 非空时不 warn
    r = await runPy({ WATCHDOG_ROOM_IDS: 'room_abc-123', WATCHDOG_SCOPE_ROOTS: '/work:/work/app' });
    assert.equal(r.code, 0, r.stderr);
    const marker3 = markerOf(r.stdout);
    assert.deepEqual(JSON.parse(marker3.slice('WATCHDOG_RESULT '.length)), { rooms: { mode: 'selected', count: 1, targets: ['room_abc-123'], skipped: [] } });
    logText = readFileSync(logPath, 'utf8');
    assert.match(logText, /rooms: selected \(1\/1\)/);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('report-forward A+: directive is verbatim-stable, carries room thread id, and degrades on mapping conflict', async () => {
  const specific = buildReportForwardDirective('room_abc-123');
  assert.match(specific, /room_abc-123/);
  assert.match(specific, /\[Room/);
  assert.match(specific, /alma room post/);
  assert.equal(specific, buildReportForwardDirective('room_abc-123'), 'directive must be byte-identical across calls');
  assert.doesNotMatch(specific, /\d{4}-\d{2}-\d{2}|\d{2}:\d{2}:\d{2}/, 'no timestamps that would break prompt cache');
  const generic = buildReportForwardDirective('');
  assert.doesNotMatch(generic, /room_abc-123/);
  assert.match(generic, /房间 ID 见 system prompt 里的房间信息/);

  let roomForLane = 'room_abc-123';
  let apiCalls = 0;
  const warns = [];
  const guard = createReportForwardGuard({
    refreshIntervalMs: 1_000_000,
    logger: { warn: m => warns.push(m) },
    apiFetch: async (path) => {
      apiCalls++;
      if (path === '/api/threads') {
        return [
          { id: 'lane-1', title: 'Room lane · 开发 · 房间' },
          { id: 'th-normal', title: '普通会话' },
        ];
      }
      if (path === '/api/threads/lane-1') {
        return { id: 'lane-1', metadata: { botLane: { botId: 'bot_dev', roomThreadId: roomForLane } } };
      }
      throw new Error(`unexpected ${path}`);
    },
  });

  const r1 = await guard.refresh();
  assert.equal(r1.ok, true);
  assert.equal(guard.size(), 1, 'only title-prefixed lanes are mapped');

  const callsAfterRefresh = apiCalls;
  const out1 = { systemPrompt: 'BASE PROMPT' };
  guard.handle({ threadId: 'lane-1' }, out1);
  assert.equal(apiCalls, callsAfterRefresh, 'hook must never issue network requests');
  assert.match(out1.systemPrompt, /^BASE PROMPT\n\n/);
  assert.match(out1.systemPrompt, /room_abc-123/);

  const out2 = { systemPrompt: 'BASE PROMPT' };
  guard.handle({ threadId: 'lane-1' }, out2);
  assert.equal(out2.systemPrompt, out1.systemPrompt, 'two calls must produce identical text');

  const untouched = { systemPrompt: 'BASE PROMPT' };
  guard.handle({ threadId: 'th-normal' }, untouched);
  assert.equal(untouched.systemPrompt, 'BASE PROMPT', 'non-lane threads are not touched');

  // 同一 lane 两次刷新映射到不同 room → 降级为通用文案（不含具体房间 ID）
  roomForLane = 'room_other-456';
  const r2 = await guard.refresh();
  assert.equal(r2.ok, true);
  assert.equal(guard.isDegraded('lane-1'), true);
  assert.ok(warns.some(m => m.includes('mapping conflict')));
  const out3 = { systemPrompt: '' };
  guard.handle({ threadId: 'lane-1' }, out3);
  assert.doesNotMatch(out3.systemPrompt, /room_abc-123|room_other-456/);
  assert.match(out3.systemPrompt, /房间 ID 见 system prompt 里的房间信息/);
  guard.stop();

  // 刷新失败但已有旧缓存 → 降级为通用文案
  let fail = false;
  const warns2 = [];
  const guard2 = createReportForwardGuard({
    refreshIntervalMs: 1_000_000,
    logger: { warn: m => warns2.push(m) },
    apiFetch: async (path) => {
      if (fail) throw new Error('api down');
      if (path === '/api/threads') return [{ id: 'lane-2', title: 'Room lane · 架构 · 房间' }];
      if (path === '/api/threads/lane-2') return { id: 'lane-2', metadata: { botLane: { roomThreadId: 'room_keep-789' } } };
      throw new Error(`unexpected ${path}`);
    },
  });
  await guard2.refresh();
  const okOut = {};
  guard2.handle({ threadId: 'lane-2' }, okOut);
  assert.match(okOut.systemPrompt, /room_keep-789/);
  fail = true;
  const failed = await guard2.refresh();
  assert.equal(failed.ok, false);
  assert.ok(warns2.some(m => m.includes('refresh failed')));
  const degOut = {};
  guard2.handle({ threadId: 'lane-2' }, degOut);
  assert.doesNotMatch(degOut.systemPrompt, /room_keep-789/);
  assert.match(degOut.systemPrompt, /房间 ID 见 system prompt 里的房间信息/);
  guard2.stop();
});

function makeReportGuardFixture({ replyAgeMs = 300_000, replyId = 'm1', replyText = 'SECRET-REPORT-BODY', forwarded = false } = {}) {
  const ts = new Date(Date.now() - replyAgeMs).toISOString();
  const calls = [];
  const posts = [];
  const state = { replyId, forwarded, replyAgeMs };
  const apiFetch = async (path, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    calls.push({ method, path, body: init.body ? JSON.parse(init.body) : null });
    if (path === '/api/threads' && method === 'GET') {
      return [{ id: 'lane-1', title: 'Room lane · 开发 · 测试房间' }];
    }
    if (path === '/api/threads/lane-1' && method === 'GET') {
      return { id: 'lane-1', metadata: { botLane: { botId: 'bot_1', roomThreadId: 'room_abc-123' } } };
    }
    if (path === '/api/rooms' && method === 'GET') {
      return { rooms: [{ threadId: 'room_abc-123', mode: 'group', members: [{ botId: 'bot_1', slug: 'dev' }] }] };
    }
    if (path.startsWith('/api/threads/lane-1/messages') && method === 'GET') {
      const replyTs = new Date(Date.now() - state.replyAgeMs).toISOString();
      return [{
        id: 'u1', timestamp: new Date(Date.parse(replyTs) - 1000).toISOString(),
        message: { role: 'user', parts: [{ type: 'text', text: '请处理' }] },
      }, {
        id: state.replyId, timestamp: replyTs,
        message: { role: 'assistant', parts: [{ type: 'text', text: replyText }] },
        metadata: { botAuthor: { botId: 'bot_1', slug: 'dev' } },
      }];
    }
    if (path.startsWith('/api/threads/room_abc-123/messages') && method === 'GET') {
      const messages = state.forwarded
        ? [{ id: 'f1', timestamp: new Date(Date.now() - 1000).toISOString(), message: { role: 'assistant', parts: [{ type: 'text', text: 'forwarded' }] }, metadata: { botAuthor: { botId: 'bot_1', slug: 'dev' } } }]
        : [];
      return { messages, total: messages.length, offset: 0, limit: 100, hasMore: false };
    }
    if (path === '/api/rooms/room_abc-123/post' && method === 'POST') {
      posts.push(JSON.parse(init.body));
      return { ok: true };
    }
    return { rooms: [] };
  };
  return { apiFetch, calls, posts, state };
}

test('report-guard B-lite: default off makes no API calls; enabled reminds once with dedupe and cooldown', async () => {
  const home = mkdtempSync(join(tmpdir(), 'oh-my-alma-rg-'));
  try {
    const mkSvc = (apiFetch) => createWatchdogService({
      home, platform: 'linux', scriptPath: '/tmp/room-watchdog.py', python: 'python3',
      spawn: () => makeFakeChild({ stdout: 'WATCHDOG_RESULT {"rooms":{"mode":"all","count":0,"targets":[],"skipped":[]}}\n' }),
      apiFetch,
    });

    // 1) 默认关闭：reportGuard 默认 false，不发任何 API 请求
    const f0 = makeReportGuardFixture();
    const svc0 = mkSvc(f0.apiFetch);
    assert.equal(svc0.getConfig().reportGuard, false);
    await svc0.runNow();
    await svc0.whenIdle();
    assert.equal(f0.calls.length, 0, 'reportGuard=false must not issue requests');
    assert.equal(f0.posts.length, 0);
    svc0.dispose();

    // 2) 开启：判定未转发 → 发一条短提醒（@dev，不复制正文）
    const f1 = makeReportGuardFixture();
    const svc1 = mkSvc(f1.apiFetch);
    const saved = await svc1.saveConfig({ enabled: true, intervalSec: 60, silenceSec: 600, cooldownSec: 300, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: true });
    assert.equal(saved.ok, true);
    await svc1.runNow();
    await svc1.whenIdle();
    assert.equal(f1.posts.length, 1, 'one reminder for the unforwarded reply');
    assert.match(f1.posts[0].text, /@dev/);
    assert.match(f1.posts[0].text, /alma room post room_abc-123/);
    assert.ok(!f1.posts[0].text.includes('SECRET-REPORT-BODY'), 'reminder must not copy the report body');
    const stateFile = JSON.parse(readFileSync(join(home, '.config', 'alma', 'room-watchdog-plugin-state.json'), 'utf8'));
    assert.ok(Array.isArray(stateFile.unforwardedSeen) && stateFile.unforwardedSeen.some(x => x.key === 'lane-1:m1'), 'dedupe key stored');
    const lastExit = (await svc1.status()).lastExitCode;
    assert.equal(lastExit, 0, 'guard must not alter lastExitCode');

    // 3) 同一回复再巡检 → 去重键生效，不再提醒
    await svc1.runNow();
    await svc1.whenIdle();
    assert.equal(f1.posts.length, 1, 'dedupe key prevents repeat reminder');

    // 4) 新回复（新 key）但同一 bot 冷却 15 分钟 → 不再提醒
    f1.state.replyId = 'm2';
    await svc1.runNow();
    await svc1.whenIdle();
    assert.equal(f1.posts.length, 1, 'per-bot cooldown blocks a second reminder');
    svc1.dispose();

    // 5) 已转发（房间内有该 bot 在窗口内发言）→ 不提醒
    const f2 = makeReportGuardFixture({ forwarded: true });
    const svc2 = mkSvc(f2.apiFetch);
    await svc2.saveConfig({ enabled: true, intervalSec: 60, silenceSec: 600, cooldownSec: 300, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: true });
    // 清掉上次 state 里的冷却与去重，确保只测「已转发」
    const stPath = join(home, '.config', 'alma', 'room-watchdog-plugin-state.json');
    const st = JSON.parse(readFileSync(stPath, 'utf8'));
    writeFileSync(stPath, JSON.stringify({ ...st, unforwardedSeen: [], lastRemindAt: {} }), 'utf8');
    const svc2b = mkSvc(f2.apiFetch);
    await svc2b.saveConfig({ enabled: true, intervalSec: 60, silenceSec: 600, cooldownSec: 300, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: true });
    await svc2b.runNow();
    await svc2b.whenIdle();
    assert.equal(f2.posts.length, 0, 'already forwarded reply must not be reminded');
    svc2b.dispose();
    svc2.dispose();

    // 6) 网络失败静默降级：不阻塞巡检、不改 lastExitCode/lastError
    const svc3 = mkSvc(async () => { throw new Error('api down'); });
    await svc3.saveConfig({ enabled: true, intervalSec: 60, silenceSec: 600, cooldownSec: 300, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: true });
    await svc3.runNow();
    await svc3.whenIdle();
    const st3 = await svc3.status();
    assert.equal(st3.lastExitCode, 0);
    assert.equal(st3.lastError, null);
    svc3.dispose();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('panel: watchdog settings dialog renders reportGuard checkbox and i18n key in zh/en', () => {
  const env = createPanelEnv();
  const { S, doc } = env;
  assert.notEqual(S.t('wdCfgReportGuard'), 'wdCfgReportGuard');
  S.state.lang = 'en';
  assert.notEqual(S.t('wdCfgReportGuard'), 'wdCfgReportGuard');
  S.state.lang = 'zh';
  env.sandbox.window.OhMyAlma = {
    isAlma: true,
    request: async () => ({ ok: true, config: { enabled: true, intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: true } }),
  };
  S.state.watchdog = {
    loading: false, busy: false, acting: false, error: '', rooms: null,
    data: { config: { enabled: true, intervalSec: 120, silenceSec: 720, cooldownSec: 1800, maxWakes: 2, scopeRoots: [], rooms: [], reportGuard: true } },
  };
  env.sandbox.window.OMT_APP.openWatchdogConfigDialog();
  const body = doc.getElementById('dialogBody').innerHTML;
  assert.match(body, /id="wdCfgReportGuard" checked/, 'checkbox reflects saved reportGuard=true');
  assert.match(body, /汇报转发兜底/);
});
