// Alma Bridge Manager — manage MD/UI ACP bridges and verify agents from inside Alma.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADAPTERS, CATEGORY_LABELS, DEFAULT_SKIP_IDS, adapterFor } from './lib/catalog.mjs';
import { detectPack, detectApps, getHome, resolveNode, resolvePython, joinPath, exists } from './lib/discover.mjs';
import { installBundled } from './lib/installer.mjs';
import { AlmaApi } from './lib/alma-api.mjs';
import { quickVerify, deepVerify, pickTestModel } from './lib/verifier.mjs';
import { syncProviders } from './lib/sync.mjs';
import { renderPanelHtml } from './lib/ui-page.mjs';

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PANEL_ID = 'dashboard';
const PANEL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M4 17h16M8 7v10M16 7v10"/></svg>';

let appsCache = null;
function cachedApps() {
  if (!appsCache) {
    try { appsCache = detectApps(); } catch { appsCache = {}; }
  }
  return appsCache;
}

export async function activate(context) {
  const { logger, ui, commands, tools, storage } = context;
  const settings = context.settings || { get: (_k, d) => d, update: async () => {} };

  let lastResults = {};
  let lastSyncAt = '';
  let panel = null;
  let statusItem = null;
  let disposed = false;
  let busy = null;
  const disposables = [];

  // ---- config / storage helpers ----
  function cfg() {
    const get = (key, def) => {
      try { return settings.get(key, def); } catch { return def; }
    };
    const skipRaw = String(get('bridgeManager.skipIds', DEFAULT_SKIP_IDS.join(',')));
    return {
      apiBase: String(get('bridgeManager.apiBase', 'http://127.0.0.1:23001') || 'http://127.0.0.1:23001'),
      packDir: String(get('bridgeManager.packDir', '') || ''),
      nodePath: String(get('bridgeManager.nodePath', '') || ''),
      pythonPath: String(get('bridgeManager.pythonPath', '') || ''),
      skipIds: skipRaw.split(',').map((s) => s.trim()).filter(Boolean),
      prompt: String(get('bridgeManager.prompt', '只回复 OK') || '只回复 OK'),
      deepTimeoutMs: Number(get('bridgeManager.deepTimeoutMs', 90000)) || 90000,
    };
  }

  async function loadState() {
    try {
      const saved = await storage?.local?.get?.('lastResults', {});
      lastResults = saved && typeof saved === 'object' ? saved : {};
      const meta = await storage?.local?.get?.('meta', {});
      lastSyncAt = meta && meta.lastSyncAt ? meta.lastSyncAt : '';
    } catch { /* ignore */ }
  }
  async function saveState() {
    try { await storage?.local?.set?.('lastResults', lastResults); } catch { /* ignore */ }
    try { await storage?.local?.set?.('meta', { lastSyncAt }); } catch { /* ignore */ }
  }

  function logLine(line) {
    logger.info(line);
    try { panel?.postMessage({ type: 'log', line }); } catch { /* ignore */ }
  }
  function toast(text) {
    try { panel?.postMessage({ type: 'toast', text }); } catch { /* ignore */ }
  }
  function setBusy(id, label) {
    busy = id || label ? { id: id || '', label: label || '' } : null;
    try { panel?.postMessage({ type: 'busy', busy: Boolean(busy), id: busy?.id, label: busy?.label }); } catch { /* ignore */ }
  }

  async function buildState() {
    const c = cfg();
    const pack = detectPack({ override: c.packDir });
    const node = resolveNode({ packRoot: pack.root, configured: c.nodePath });
    const python = resolvePython({ packRoot: pack.root, configured: c.pythonPath });
    let providers = [];
    let apiError = '';
    try {
      const api = new AlmaApi(c.apiBase);
      providers = await api.listProviders(6000);
    } catch (err) {
      apiError = err && err.message ? err.message : String(err);
    }
    const map = new Map(providers.map((p) => [p.id, p]));
    const rows = ADAPTERS.map((a) => {
      const p = map.get(a.id);
      const avail = p && Array.isArray(p.availableModels) ? p.availableModels.length : 0;
      const saved = lastResults[a.id] || {};
      return {
        id: a.id,
        name: a.name,
        category: a.category,
        desc: a.desc,
        requires: a.requires || [],
        installed: Boolean(p),
        enabled: p ? Boolean(p.enabled) : false,
        models: avail,
        packFile: exists(joinPath(pack.root, a.dest)),
        lastQuick: saved.quick || null,
        lastDeep: saved.deep || null,
      };
    });
    const groups = Object.keys(CATEGORY_LABELS)
      .map((cat) => ({ cat, label: CATEGORY_LABELS[cat], rows: rows.filter((r) => r.category === cat) }))
      .filter((g) => g.rows.length);
    const extras = providers.filter((p) => p.type === 'acp' && !adapterFor(p.id));
    return {
      time: new Date().toISOString(),
      pack,
      runtime: { node, python },
      apiError,
      settings: c,
      stats: {
        installed: rows.filter((r) => r.installed).length,
        packReady: rows.filter((r) => r.packFile).length,
        withModels: rows.filter((r) => r.models > 0).length,
        lastSyncAt,
        extraProviders: extras.length,
      },
      groups,
      rows,
      providers: providers.map((p) => ({
        id: p.id,
        name: p.name,
        type: p.type,
        enabled: p.enabled,
        models: Array.isArray(p.availableModels) ? p.availableModels.length : 0,
      })),
    };
  }

  async function pushState() {
    try {
      const state = await buildState();
      try { panel?.postMessage({ type: 'state', state }); } catch { /* ignore */ }
      if (statusItem) {
        const suffix = state.apiError ? ' !' : '';
        statusItem.text = `桥 ${state.stats.installed}/${state.rows.length}${suffix}`;
        statusItem.tooltip = `Alma Bridge Manager\n已接入 ${state.stats.installed}/${state.rows.length} 个桥，模型可用 ${state.stats.withModels} 个\n桥目录：${state.pack.root || '(未设置)'}\n点击打开桥管理面板`;
      }
      return state;
    } catch (err) {
      logger.warn('pushState failed: ' + (err && err.message ? err.message : err));
      return null;
    }
  }

  // ---- operations ----
  async function opSync() {
    if (busy) return { skipped: true };
    setBusy('', '同步服务商到 Alma…');
    const c = cfg();
    const pack = detectPack({ override: c.packDir });
    logLine(`开始同步：桥目录 ${pack.root}`);
    try {
      const api = new AlmaApi(c.apiBase);
      const r = await syncProviders({
        api,
        packRoot: pack.root,
        skipIds: c.skipIds,
        nodePath: c.nodePath,
        pythonPath: c.pythonPath,
        log: logLine,
      });
      lastSyncAt = new Date().toISOString();
      await saveState();
      logLine(`同步完成：来源=${r.source} 新建=${r.created} 更新=${r.updated} 保留=${r.kept} 失败=${r.failed}`);
      if (r.patched && r.patched.length) {
        for (const p of r.patched) logLine(`doubao 补丁：${p.state} (${p.file})`);
      }
      ui.showNotification?.(`桥同步完成：新建 ${r.created}，更新 ${r.updated}，失败 ${r.failed}`, { type: r.failed ? 'warning' : 'success' });
      return r;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logLine('同步失败：' + msg);
      ui.showError?.('桥管理：同步失败 ' + msg);
      return { error: msg };
    } finally {
      setBusy(null);
      await pushState();
    }
  }

  async function opInstall() {
    if (busy) return { skipped: true };
    setBusy('', '安装内置桥文件…');
    const c = cfg();
    const pack = detectPack({ override: c.packDir });
    logLine(`安装内置桥 → ${pack.root}`);
    try {
      const res = installBundled({
        pluginRoot: PLUGIN_ROOT,
        packRoot: pack.root,
        home: getHome(),
        apps: cachedApps(),
        overwrite: false,
      });
      logLine(`安装完成：复制 ${res.copied}，已存在/跳过 ${res.skipped}，失败 ${res.errors.length}`);
      for (const e of res.errors) logLine(`  失败 ${e.dest}: ${e.error}`);
      ui.showNotification?.(`内置桥安装完成：复制 ${res.copied} 个，跳过 ${res.skipped} 个`, { type: res.errors.length ? 'warning' : 'success' });
      return res;
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      logLine('安装失败：' + msg);
      ui.showError?.('桥管理：安装内置桥失败 ' + msg);
      return { error: msg };
    } finally {
      setBusy(null);
      await pushState();
    }
  }

  function rememberResult(id, kind, result) {
    if (!lastResults[id]) lastResults[id] = {};
    lastResults[id][kind] = result;
  }

  async function opVerifyOne(id, { deep = false, model = '' } = {}) {
    if (busy) return { skipped: true };
    const c = cfg();
    const api = new AlmaApi(c.apiBase);
    if (deep) {
      setBusy(id, `深度测试 ${id}…`);
      logLine(`深度测试 ${id} 开始（真实对话“${c.prompt}”）`);
      try {
        let providers = [];
        try { providers = await api.listProviders(10000); } catch { /* ignore */ }
        const p = providers.find((x) => x.id === id);
        const modelId = model || pickTestModel(p, adapterFor(id));
        const r = await deepVerify(api, {
          providerId: id,
          model: modelId,
          prompt: c.prompt,
          timeoutMs: c.deepTimeoutMs,
        });
        rememberResult(id, 'deep', r);
        await saveState();
        logLine(`深度测试 ${id}: ${r.ok ? '通过' : '失败'} model=${r.model} reply=${JSON.stringify((r.reply || '').slice(0, 80))}${r.error ? ' err=' + r.error : ''} (${r.ms}ms)`);
        ui.showNotification?.(`${id} 深度测试：${r.ok ? '通过' : '失败'}`, { type: r.ok ? 'success' : 'warning' });
        return r;
      } catch (err) {
        const r = { ok: false, error: err && err.message ? err.message : String(err), at: new Date().toISOString() };
        rememberResult(id, 'deep', r);
        await saveState();
        logLine(`深度测试 ${id} 异常：${r.error}`);
        return r;
      } finally {
        setBusy(null);
        await pushState();
      }
    }
    setBusy(id, `验证 ${id}…`);
    logLine(`验证 ${id}（ACP 握手 + 模型列表）`);
    try {
      const r = await quickVerify(api, id, { timeoutMs: 120000 });
      rememberResult(id, 'quick', r);
      await saveState();
      logLine(`验证 ${id}: ${r.ok ? '通过' : '失败'} 模型=${r.count}${r.error ? ' err=' + r.error : ''} (${r.ms}ms)`);
      return r;
    } finally {
      setBusy(null);
      await pushState();
    }
  }

  async function opVerifyAll({ deep = false } = {}) {
    if (busy) return { skipped: true };
    const c = cfg();
    setBusy('', deep ? '全部深度测试…' : '全部验证…');
    try {
      const api = new AlmaApi(c.apiBase);
      let providers = [];
      try { providers = await api.listProviders(10000); } catch (err) {
        logLine('读取服务商失败：' + (err && err.message ? err.message : err));
        ui.showError?.('桥管理：无法连接 Alma 本地 API');
        return { error: 'api' };
      }
      const targets = providers.filter((p) => p.type === 'acp' && ADAPTERS.some((a) => a.id === p.id));
      logLine(`共 ${targets.length} 个托管桥，开始${deep ? '深度测试' : '验证'}`);
      const summary = [];
      for (const p of targets) {
        if (disposed) break;
        let r;
        if (deep) {
          setBusy(p.id, `深度测试 ${p.id}…`);
          const modelId = pickTestModel(p, adapterFor(p.id));
          r = await deepVerify(api, { providerId: p.id, model: modelId, prompt: c.prompt, timeoutMs: c.deepTimeoutMs });
          rememberResult(p.id, 'deep', r);
        } else {
          setBusy(p.id, `验证 ${p.id}…`);
          r = await quickVerify(api, p.id, { timeoutMs: 120000 });
          rememberResult(p.id, 'quick', r);
        }
        await saveState();
        summary.push({ id: p.id, ok: r.ok });
        logLine(`  ${p.id}: ${r.ok ? '通过' : '失败'}${r.error ? ' err=' + r.error : ''}`);
      }
      const okCount = summary.filter((s) => s.ok).length;
      ui.showNotification?.(`桥验证完成：通过 ${okCount}/${summary.length}`, { type: okCount === summary.length ? 'success' : 'warning' });
      return { total: summary.length, ok: okCount, results: summary };
    } finally {
      setBusy(null);
      await pushState();
    }
  }

  // ---- UI: panel, commands, toolbar, status bar ----
  try {
    if (ui.createPanel) {
      panel = ui.createPanel({ id: PANEL_ID, title: '桥管理', icon: PANEL_ICON, html: renderPanelHtml() });
      disposables.push(panel);
      const sub = panel.onMessage(async (message) => {
        if (!message || typeof message !== 'object') return;
        const type = message.type;
        if (type === 'ready' || type === 'refresh') {
          await pushState();
        } else if (type === 'sync') {
          await opSync();
        } else if (type === 'install') {
          await opInstall();
        } else if (type === 'verify' && message.id) {
          await opVerifyOne(message.id, { deep: false });
        } else if (type === 'deep' && message.id) {
          await opVerifyOne(message.id, { deep: true, model: message.model || '' });
        } else if (type === 'verifyAll') {
          await opVerifyAll({ deep: false });
        } else if (type === 'deepAll') {
          await opVerifyAll({ deep: true });
        }
      });
      if (sub && sub.dispose) disposables.push(sub);
    } else {
      logger.warn('createPanel is unavailable in this Alma version');
    }
  } catch (err) {
    logger.warn('panel setup failed: ' + (err && err.message ? err.message : err));
  }

  function togglePanel() {
    if (panel) {
      try { panel.toggle(); } catch (err) { logger.warn('panel toggle failed: ' + (err && err.message ? err.message : err)); }
    } else {
      ui.showWarning?.('当前 Alma 版本不支持插件面板（需要 Desktop 0.4.2985+）');
    }
  }

  async function opDeepTestCommand() {
    let providers = [];
    try {
      providers = await new AlmaApi(cfg().apiBase).listProviders(8000);
    } catch { /* ignore */ }
    const acp = providers.filter((p) => p.type === 'acp');
    if (!acp.length) {
      ui.showWarning?.('还没有可测试的 ACP 服务商，请先同步桥。');
      return;
    }
    const picked = await ui.showQuickPick?.(
      acp.map((p) => ({
        label: p.name || p.id,
        description: p.id,
        detail: `模型 ${Array.isArray(p.availableModels) ? p.availableModels.length : 0} 个`,
        value: p.id,
      })),
      { title: '选择要深度测试的 Agent', placeholder: '只回复 OK' }
    );
    if (!picked) return;
    await opVerifyOne(picked, { deep: true });
  }

  const commandDefs = [
    ['openPanel', togglePanel],
    ['sync', opSync],
    ['verifyAll', () => opVerifyAll({ deep: false })],
    ['verifyAllDeep', () => opVerifyAll({ deep: true })],
    ['installBridges', opInstall],
    ['deepTest', opDeepTestCommand],
  ];
  for (const [shortId, handler] of commandDefs) {
    try {
      const d = commands.register(shortId, handler);
      if (d && d.dispose) disposables.push(d);
    } catch (err) {
      logger.warn(`command ${shortId} register failed: ${err && err.message ? err.message : err}`);
    }
  }

  try {
    if (ui.createStatusBarItem) {
      statusItem = ui.createStatusBarItem({ id: 'bridge-manager', alignment: 'right', priority: 60 });
      statusItem.text = '桥 …';
      statusItem.tooltip = 'Alma Bridge Manager';
      statusItem.command = 'alma-bridge-manager.openPanel';
      statusItem.show();
      disposables.push(statusItem);
    }
  } catch (err) {
    logger.warn('status bar setup failed: ' + (err && err.message ? err.message : err));
  }

  try {
    if (ui.createToolbarButton) {
      const tb = ui.createToolbarButton({
        id: 'bridge-manager',
        icon: PANEL_ICON,
        tooltip: '桥管理 / Agent 验证',
        priority: 40,
        onClick: () => togglePanel(),
      });
      if (tb && tb.dispose) disposables.push(tb);
    }
  } catch (err) {
    logger.warn('toolbar button setup failed: ' + (err && err.message ? err.message : err));
  }

  // ---- AI tools ----
  const toolDefs = [
    ['status', {
      description: '列出 Alma Bridge Manager 管理的 MD/UI 桥：发现到的桥目录、已接入服务商、模型数量与最近验证结果。',
      outputSafetyMode: 'compact',
      parameters: { type: 'object', properties: {} },
      execute: async () => buildState(),
    }],
    ['sync', {
      description: '把桥目录中的 ACP 桥幂等同步进 Alma（新增/更新服务商）。默认使用插件自带目录 ~/.alma-bridge-manager/pack；仅当 packDir 手动指向已有 T3Code 目录时才读取其 providerInstances。',
      outputSafetyMode: 'compact',
      parameters: { type: 'object', properties: { dryRun: { type: 'boolean', description: '只预览不写入' } } },
      execute: async (params) => {
        const c = cfg();
        const pack = detectPack({ override: c.packDir });
        const r = await syncProviders({
          api: new AlmaApi(c.apiBase),
          packRoot: pack.root,
          skipIds: c.skipIds,
          dryRun: Boolean(params && params.dryRun),
          nodePath: c.nodePath,
          pythonPath: c.pythonPath,
        });
        if (!params || !params.dryRun) { lastSyncAt = new Date().toISOString(); await saveState(); await pushState(); }
        return r;
      },
    }],
    ['verify', {
      description: '验证一个或全部桥：默认执行 ACP 握手并抓取模型列表；deep=true 时发起真实对话“只回复 OK”。',
      outputSafetyMode: 'compact',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '服务商 id，例如 scnet / teleagent；省略则验证全部' },
          deep: { type: 'boolean', description: '是否做真实对话测试（较慢）' },
          model: { type: 'string', description: '深度测试使用的模型 id' },
        },
      },
      execute: async (params) => {
        const id = params && params.id ? String(params.id) : '';
        const deep = Boolean(params && params.deep);
        if (id) return opVerifyOne(id, { deep, model: params.model || '' });
        return opVerifyAll({ deep });
      },
    }],
  ];
  for (const [shortId, def] of toolDefs) {
    try {
      const d = tools.register(shortId, def);
      if (d && d.dispose) disposables.push(d);
    } catch (err) {
      logger.warn(`tool ${shortId} register failed: ${err && err.message ? err.message : err}`);
    }
  }

  // ---- boot ----
  await loadState();
  await pushState();
  logger.info('Alma Bridge Manager activated');

  return {
    dispose() {
      disposed = true;
      for (const d of disposables.reverse()) {
        try { d && typeof d.dispose === 'function' && d.dispose(); } catch { /* ignore */ }
      }
      logger.info('Alma Bridge Manager deactivated');
    },
  };
}

export default { activate };
