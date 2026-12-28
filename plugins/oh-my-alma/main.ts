// OhMyAlma — Alma 复合插件主入口
// 整合本地 AI CLI + Alma 原生 Token 监控与 16 套主题（6 墨观 Inkstone + 10 折纸玻璃 Origami Glass）
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createScanner } from './src/scanner.mjs';
import { createPriceBook } from './src/pricing.mjs';
import { buildReport, buildCsv, filterAndPriceRecords } from './src/report.mjs';
import { analyzeBreakdown, buildExplainPrompt } from './src/breakdown.mjs';
import { buildMonitorSnapshot, buildMonitorMarkdown, nextPollIntervalMs } from './src/monitor.mjs';
import { buildContextAlertTooltip, fmtContextK } from './src/context-water.mjs';
import { ALL_THEMES, THEME_COLLECTIONS, findThemeByName, toPanelThemeItem } from './src/themes.mjs';

function fmtCompact(n: number) {
  const v = Number(n || 0);
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  return String(Math.round(v));
}

function fmtUsd(usd: number, cur = 'USD', rate = 1) {
  const sym = cur === 'CNY' ? '¥' : '$';
  return `${sym}${(Number(usd || 0) * rate).toFixed(2)}`;
}

const ALMA_API_BASE = `http://127.0.0.1:${process.env.ALMA_PORT || '23001'}`;
const PANEL_STORAGE_KEYS = new Set(['oh-my-alma.uiState.v1']);
const BUSINESS_UI_KEYS = ['currency', 'refreshSec', 'showBudgetStrip', 'defaultView'];

const TOOLBAR_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M3 19h18"/>' +
  '<rect x="5" y="11" width="3.5" height="8" rx="0.8"/>' +
  '<rect x="10.25" y="7" width="3.5" height="12" rx="0.8"/>' +
  '<rect x="15.5" y="4" width="3.5" height="15" rx="0.8"/>' +
  '</svg>';

const ZAP_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>' +
  '</svg>';

const WARN_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>' +
  '<line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>' +
  '</svg>';

const SETTING_DEFAULTS: Record<string, any> = {
  defaultView: 'overview',
  defaultRange: '7d',
  currency: 'USD',
  usdToCny: 7.25,
  refreshSec: 60,
  contextWarnK: 400,
  contextDangerK: 500,
  enableAlma: true,
  includeAlmaAux: true,
  dedupeAlmaAcp: true,
  almaDbPath: '',
  enableClaude: true,
  enableCodex: true,
  enableAntigravity: true,
  enableGemini: true,
  enablePi: true,
  extraFolders: '',
  showBudgetStrip: false,
  dailyBudgetUsd: 0,
  monthlyBudgetUsd: 0,
  claudeDir: '',
  codexDir: '',
};

export function computeBudgetStatus(todayUsd: number, monthUsd: number, settings: Record<string, any> = {}) {
  const dailyLimit = Math.max(0, Number(settings.dailyBudgetUsd || 0));
  const monthlyLimit = Math.max(0, Number(settings.monthlyBudgetUsd || 0));
  const dailyPct = dailyLimit > 0 ? Math.round((todayUsd / dailyLimit) * 100) : 0;
  const monthlyPct = monthlyLimit > 0 ? Math.round((monthUsd / monthlyLimit) * 100) : 0;
  let level = 'ok';
  if ((dailyLimit > 0 && todayUsd >= dailyLimit) || (monthlyLimit > 0 && monthUsd >= monthlyLimit)) {
    level = 'over';
  } else if ((dailyLimit > 0 && dailyPct >= 80) || (monthlyLimit > 0 && monthlyPct >= 80)) {
    level = 'warn';
  }
  return {
    dailyUsd: todayUsd,
    dailyLimit,
    dailyPct,
    monthlyUsd: monthUsd,
    monthlyLimit,
    monthlyPct,
    level,
  };
}

/**
 * 深度合并 themeConfig.styles：保留所有非本插件主题配置，且不覆盖用户已在本插件主题上自定义的 font。
 */
export function mergeThemeStylesPatch(
  existingStyles: Record<string, any> = {},
  nextPatch: Record<string, any> = {}
): Record<string, any> {
  const merged: Record<string, any> = {};
  if (existingStyles && typeof existingStyles === 'object') {
    for (const [k, v] of Object.entries(existingStyles)) {
      merged[k] = v && typeof v === 'object' ? { ...v } : v;
    }
  }
  for (const [k, v] of Object.entries(nextPatch || {})) {
    if (v && typeof v === 'object') {
      const prev = merged[k] && typeof merged[k] === 'object' ? merged[k] : {};
      merged[k] = {
        ...prev,
        ...v,
        ...(prev.font && !v.font ? { font: prev.font } : {}),
      };
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

function fmtSpeedShort(s: number) {
  return s && s > 0 ? `${Math.round(s)} tok/s` : '';
}

function stripBusinessKeysFromUiState(raw: string): string {
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return raw;
    for (const k of BUSINESS_UI_KEYS) delete obj[k];
    return JSON.stringify(obj);
  } catch {
    return raw;
  }
}

/**
 * Latest-Wins 串行队列：并发触发时只串行执行「最新」的那一次任务，
 * 被后续请求覆盖的旧任务直接返回 { superseded: true }，避免高频连点导致主题样式叠加乱序。
 */
export function createLatestWinsQueue() {
  let tail: Promise<any> = Promise.resolve();
  let enqueued = 0;
  let executed = 0;

  return {
    enqueue(task: () => Promise<any>) {
      const seq = ++enqueued;
      const run = async () => {
        if (seq !== enqueued) return { superseded: true, seq };
        executed++;
        return await task();
      };
      const result = tail.then(run, run);
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
    stats() {
      return { enqueued, executed };
    },
  };
}

export function buildPanelHtml(extensionPath: string): string {
  const panelDir = join(extensionPath, 'panel');
  let html = readFileSync(join(panelDir, 'index.html'), 'utf8');
  const css = readFileSync(join(panelDir, 'styles.css'), 'utf8');
  const scripts: Record<string, string> = {
    'alma-bridge.js': readFileSync(join(panelDir, 'alma-bridge.js'), 'utf8'),
    'icons.js': readFileSync(join(panelDir, 'icons.js'), 'utf8'),
    'state.js': readFileSync(join(panelDir, 'state.js'), 'utf8'),
    'charts.js': readFileSync(join(panelDir, 'charts.js'), 'utf8'),
    'views.js': readFileSync(join(panelDir, 'views.js'), 'utf8'),
    'app.js': readFileSync(join(panelDir, 'app.js'), 'utf8'),
  };

  html = html.replace(
    /<link\s+rel="stylesheet"\s+href="(?:\.\/)?styles\.css"\s*\/?>/i,
    () => `<style>\n${css}\n</style>`
  );

  for (const [src, code] of Object.entries(scripts)) {
    const escaped = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`<script\\s+src="(?:\\.\\/)?${escaped}"\\s*><\\/script>`, 'i');
    const safeCode = code.replace(/<\/script>/gi, '<\\/script>');
    html = html.replace(re, () => `<script>\n${safeCode}\n</script>`);
  }

  return html;
}

async function fetchAlmaApi(path: string, init?: RequestInit) {
  const res = await fetch(`${ALMA_API_BASE}${path}`, init);
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  }
  return data;
}

async function syncInkstoneCustomThemes(opts: {
  onlyName?: string;
  applyPair?: { light?: string; dark?: string; switchMode?: 'light' | 'dark' };
} = {}) {
  const { onlyName, applyPair } = opts;
  const targets = onlyName
    ? ALL_THEMES.filter(t => t.name === onlyName)
    : ALL_THEMES;
  const existing: any[] = (await fetchAlmaApi('/api/custom-themes')) || [];
  const byName = new Map(existing.map((t: any) => [t.name, t]));
  const stylesPatch: Record<string, any> = {};
  let created = 0;
  let updated = 0;

  for (const th of targets) {
    const payload = {
      name: th.name,
      displayName: th.displayName,
      type: th.type,
      base30: th.base30,
      base16: th.base16,
    };
    const hit = byName.get(th.name);
    if (hit) {
      await fetchAlmaApi(`/api/custom-themes/${hit.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base30: th.base30, base16: th.base16 }),
      });
      updated++;
    } else {
      await fetchAlmaApi('/api/custom-themes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      created++;
    }
    if (th.style) {
      stylesPatch[`custom:${th.name}`] = th.style;
    }
  }

  const currentSettings = (await fetchAlmaApi('/api/settings')) || {};
  const existingThemeConfig = currentSettings.themeConfig || {};
  const mergedStyles = mergeThemeStylesPatch(existingThemeConfig.styles || {}, stylesPatch);

  const settingsPatch: Record<string, any> = {
    themeConfig: {
      styles: mergedStyles,
    },
  };
  if (applyPair?.light) {
    settingsPatch.themeConfig.lightTheme = `custom:${applyPair.light}`;
    settingsPatch.themeConfig.pluginThemeId = null;
  }
  if (applyPair?.dark) {
    settingsPatch.themeConfig.darkTheme = `custom:${applyPair.dark}`;
    settingsPatch.themeConfig.pluginThemeId = null;
  }
  if (applyPair?.switchMode) {
    settingsPatch.general = { theme: applyPair.switchMode };
  }

  await fetchAlmaApi('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settingsPatch),
  });

  return { created, updated, total: targets.length, themeCount: ALL_THEMES.length };
}

export async function activate(context: any) {
  const cacheDir =
    context.globalStoragePath ||
    context.storagePath ||
    join(homedir(), '.config', 'alma', 'plugins-data', 'oh-my-alma');
  try { mkdirSync(cacheDir, { recursive: true }); } catch {}

  const scanner = createScanner({
    home: homedir(),
    checkpointPath: join(cacheDir, 'checkpoint.json'),
  });
  const priceBook = createPriceBook(cacheDir);

  let settings: Record<string, any> = {};
  let scanTimer: ReturnType<typeof setInterval> | null = null;
  let initialScanTimer: ReturnType<typeof setTimeout> | null = null;
  let monitorTimer: ReturnType<typeof setTimeout> | null = null;
  let chatRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let chatRefreshForce = false;
  let disposed = false;
  let monitorTicking = false;
  let leaseExpiresAt = 0;
  let idleSince = Date.now();
  let activeMonitorSession = 'all';
  let lastSnapHash = '';
  let currentActiveThreadId = '';
  let copySeq = 1;
  const pendingCopyAcks = new Map<string, (ok: boolean) => void>();

  const summaryCache: {
    version: number;
    settingsSig: string;
    activeThreadId: string;
    todayRep: any;
    monthRep: any;
    budget: any;
  } = {
    version: -1,
    settingsSig: '',
    activeThreadId: '',
    todayRep: null,
    monthRep: null,
    budget: null,
  };

  function loadSettings() {
    const next: Record<string, any> = {};
    for (const [k, defVal] of Object.entries(SETTING_DEFAULTS)) {
      const v = context.settings?.get?.(k, defVal);
      next[k] = v === undefined ? defVal : v;
    }
    settings = next;
    return settings;
  }

  function getEnabledSourcesSet() {
    const set = new Set<string>();
    if (settings.enableAlma !== false) set.add('alma');
    if (settings.enableClaude !== false) set.add('claude');
    if (settings.enableCodex !== false) set.add('codex');
    if (settings.enableAntigravity !== false) set.add('antigravity');
    if (settings.enableGemini !== false) set.add('gemini');
    if (settings.enablePi !== false) set.add('pi');
    if (String(settings.extraFolders || '').trim()) set.add('extra');
    return set;
  }

  function getSettingsCacheSig() {
    return [
      [...getEnabledSourcesSet()].sort().join(','),
      settings.contextWarnK,
      settings.contextDangerK,
      settings.dailyBudgetUsd,
      settings.monthlyBudgetUsd,
      settings.currency,
      settings.usdToCny,
      settings.showBudgetStrip ? 1 : 0,
      priceBook.status().hostCount,
      priceBook.status().customCount,
      priceBook.status().syncedCount,
    ].join('|');
  }

  function invalidateSummaryCache() {
    summaryCache.version = -1;
  }

  function getCachedTodayMonth() {
    const version = scanner.getVersion();
    const settingsSig = getSettingsCacheSig();
    if (
      summaryCache.todayRep &&
      summaryCache.version === version &&
      summaryCache.settingsSig === settingsSig &&
      summaryCache.activeThreadId === currentActiveThreadId
    ) {
      return summaryCache;
    }
    const enabledSources = getEnabledSourcesSet();
    const records = scanner.getRecords();
    const almaActiveThreads = scanner.getAlmaStats?.()?.activeThreads || [];
    const todayRep = buildReport(records, priceBook, {
      range: 'today',
      warnK: Number(settings.contextWarnK || 400),
      dangerK: Number(settings.contextDangerK || 500),
      enabledSources,
      homeDir: homedir(),
      scanAntigravity: true,
      activeThreadId: currentActiveThreadId,
      almaActiveThreads,
    });
    const monthRep = buildReport(records, priceBook, { range: 'month', enabledSources });
    const budget = computeBudgetStatus(todayRep.kpis.totalUsd, monthRep.kpis.totalUsd, settings);
    summaryCache.version = version;
    summaryCache.settingsSig = settingsSig;
    summaryCache.activeThreadId = currentActiveThreadId;
    summaryCache.todayRep = todayRep;
    summaryCache.monthRep = monthRep;
    summaryCache.budget = budget;
    return summaryCache;
  }

  function getWorktreeRoots() {
    const roots: string[] = [];
    if (context.workspace?.rootPath) roots.push(context.workspace.rootPath);
    if (Array.isArray(context.workspace?.workspaceFolders)) {
      for (const f of context.workspace.workspaceFolders) {
        if (typeof f === 'string' && f) roots.push(f);
        else if (f?.path) roots.push(f.path);
      }
    }
    return [...new Set(roots)];
  }

  // 创建状态栏双项
  const todayItem = context.ui.createStatusBarItem({
    id: 'today',
    alignment: 'right',
    priority: 20,
  });
  todayItem.icon = ZAP_ICON_SVG;
  todayItem.text = '0 · $0.00';
  todayItem.tooltip = 'OhMyAlma: 今日 Token、估算费用与实时速率（点击打开监控面板）';
  todayItem.command = `${context.id}.openPanel`;
  todayItem.show();

  const waterItem = context.ui.createStatusBarItem({
    id: 'context-alert',
    alignment: 'right',
    priority: 19,
  });
  waterItem.icon = WARN_ICON_SVG;
  waterItem.text = '';
  waterItem.tooltip = 'OhMyAlma: 活跃会话上下文水位预警';
  waterItem.command = `${context.id}.openPanel`;
  waterItem.hide();

  // 创建侧边栏面板与工具栏按钮
  const panelHtml = buildPanelHtml(context.extensionPath);
  const panel = context.ui.createPanel({
    id: 'oh-my-alma',
    title: 'OhMyAlma',
    icon: TOOLBAR_ICON_SVG,
    html: panelHtml,
  });

  const toolbarBtn = context.ui.createToolbarButton({
    id: 'oh-my-alma',
    icon: TOOLBAR_ICON_SVG,
    tooltip: 'OhMyAlma · Token 监控与墨观主题',
    priority: 15,
    onClick: () => panel.toggle(),
  });

  function postEvent(event: string, payload: any) {
    try {
      panel.postMessage({ type: 'event', event, payload });
    } catch {}
  }

  function updateStatusBar() {
    try {
      const { todayRep, budget } = getCachedTodayMonth();
      const wm = todayRep.contextWatermark;
      const cur = settings.currency === 'CNY' ? 'CNY' : 'USD';
      const rate = cur === 'CNY' ? Number(settings.usdToCny || 7.25) : 1;
      const spd = fmtSpeedShort(todayRep.kpis.medianSpeed);
      const budgetTag =
        settings.showBudgetStrip && (budget.level === 'over' || budget.level === 'warn')
          ? ` · ${budget.level === 'over' ? '预算超限' : '近预算'}`
          : '';

      todayItem.text = `${fmtCompact(todayRep.kpis.totalTokens)} · ${fmtUsd(todayRep.kpis.totalUsd, cur, rate)}${spd ? ` · ${spd}` : ''}${budgetTag}`;
      todayItem.tooltip = `OhMyAlma 今日用量 (${todayRep.kpis.requests} 次请求 · 缓存命中 ${todayRep.kpis.cacheHitRate}%) — 点击打开面板`;

      const top = wm?.top || null;
      if (wm && wm.level !== 'normal' && top) {
        const badge = wm.level === 'danger' ? '红灯' : '预警';
        waterItem.text = `${badge} ${fmtContextK(top.contextTokens)}`;
        waterItem.tooltip = buildContextAlertTooltip(
          wm.exceeded || [top],
          wm.dangerK || Number(settings.contextDangerK || 500)
        );
        waterItem.show();
      } else {
        waterItem.hide();
      }
    } catch (err: any) {
      context.logger?.warn?.(`OhMyAlma statusBar update failed: ${err?.message || err}`);
    }
  }

  async function runScan(notifyPanel = true, forceDiscovery = false) {
    if (disposed) return null;
    loadSettings();
    try {
      const res = await scanner.scan(settings, { hotOnly: false, forceDiscovery });
      if (disposed) return null;
      priceBook.setHostPrices(scanner.getAlmaPricingCatalog?.() || {});
      invalidateSummaryCache();
      updateStatusBar();
      if (notifyPanel && (res.added > 0 || forceDiscovery)) {
        postEvent('usage.changed', { updatedAt: Date.now() });
      }
      return res;
    } catch (err: any) {
      context.logger?.warn?.(`OhMyAlma scan error: ${err?.message || err}`);
      return null;
    }
  }

  function scheduleChatRefresh(forceDiscovery = false) {
    if (forceDiscovery) chatRefreshForce = true;
    if (chatRefreshTimer) clearTimeout(chatRefreshTimer);
    chatRefreshTimer = setTimeout(() => {
      const force = chatRefreshForce;
      chatRefreshForce = false;
      void runScan(true, force);
    }, 1500);
  }

  function buildSnap(sessionId: string) {
    const enabled = getEnabledSourcesSet();
    const filtered = scanner.getRecords().filter((r: any) => !r.source || enabled.has(r.source));
    return buildMonitorSnapshot(filtered, { sessionId });
  }

  function snapshotSig(snap: any) {
    const lastBar = snap?.bars?.length ? snap.bars[snap.bars.length - 1] : null;
    return `${snap?.status}|${snap?.sessionId}|${snap?.tokPerSec}|${snap?.bars?.length || 0}|${lastBar?.id || ''}|${lastBar?.total || 0}|${snap?.sessions?.length || 0}`;
  }

  function stopMonitorLoop() {
    if (monitorTimer) {
      clearTimeout(monitorTimer);
      monitorTimer = null;
    }
  }

  async function tickMonitor() {
    monitorTimer = null;
    if (disposed || monitorTicking || Date.now() >= leaseExpiresAt) return;
    monitorTicking = true;
    try {
      await scanner.scan(settings, { hotOnly: true });
      if (disposed || Date.now() >= leaseExpiresAt) return;
      priceBook.setHostPrices(scanner.getAlmaPricingCatalog?.() || {});
      const snap = buildSnap(activeMonitorSession);
      if (snap.status === 'live') idleSince = Date.now();
      const sig = snapshotSig(snap);
      if (sig !== lastSnapHash) {
        lastSnapHash = sig;
        postEvent('telemetry.snapshot', snap);
      }
      if (!disposed && Date.now() < leaseExpiresAt) {
        monitorTimer = setTimeout(() => { void tickMonitor(); }, nextPollIntervalMs(snap, Date.now() - idleSince));
      }
    } catch (err: any) {
      context.logger?.warn?.(`OhMyAlma monitor tick error: ${err?.message || err}`);
    } finally {
      monitorTicking = false;
    }
  }

  function restartScanTimer() {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    const sec = Number(settings.refreshSec ?? 60);
    if (sec > 0) {
      const ms = Math.max(5, sec) * 1000;
      scanTimer = setInterval(() => { void runScan(true, false); }, ms);
    }
  }

  async function copyViaPanelOrFallback(
    text: string,
    { title = '今日用量摘要', interactive = true }: { title?: string; interactive?: boolean } = {}
  ) {
    const copyId = `cp-${copySeq++}`;
    const copied = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        pendingCopyAcks.delete(copyId);
        resolve(false);
      }, 400);
      pendingCopyAcks.set(copyId, (ok) => {
        clearTimeout(timer);
        pendingCopyAcks.delete(copyId);
        resolve(Boolean(ok));
      });
      postEvent('alma.copy.text', { text, copyId });
    });

    if (copied) {
      context.ui.showNotification('已复制今日用量摘要到剪贴板', { type: 'success', duration: 2500 });
      return { ok: true, copied: true, summary: text };
    }

    context.ui.showNotification(text.replace(/^###\s*/m, '').replace(/\n+/g, ' · '), {
      type: 'info',
      duration: 4000,
    });
    if (interactive !== false && typeof context.ui.showInputBox === 'function') {
      void context.ui.showInputBox({
        title,
        prompt: '侧边栏面板未打开，按 ⌘C / Ctrl+C 复制以下内容',
        value: text,
      }).catch(() => {});
    }
    return { ok: true, copied: false, fallback: 'inputBox', summary: text };
  }

  // 注册全部 RPC 处理器
  // 主题切换 Latest-Wins 串行队列（高频连点时仅执行最新目标）
  const themeQueue = createLatestWinsQueue();

  const rpcHandlers: Record<string, (input: any) => Promise<any>> = {
    'telemetry.attach': async (input) => {
      const req = input || {};
      if (req.sessionId || req.session) activeMonitorSession = String(req.sessionId || req.session);
      leaseExpiresAt = Date.now() + 95_000;
      loadSettings();
      await scanner.scan(settings, { hotOnly: true });
      if (disposed) return buildSnap(activeMonitorSession);
      priceBook.setHostPrices(scanner.getAlmaPricingCatalog?.() || {});
      const snap = buildSnap(activeMonitorSession);
      if (snap.status === 'live') idleSince = Date.now();
      lastSnapHash = snapshotSig(snap);
      stopMonitorLoop();
      monitorTimer = setTimeout(() => { void tickMonitor(); }, nextPollIntervalMs(snap, Date.now() - idleSince));
      return snap;
    },
    'telemetry.select': async (input) => {
      const req = input || {};
      activeMonitorSession = String(req.sessionId || req.session || 'all');
      leaseExpiresAt = Date.now() + 95_000;
      const snap = buildSnap(activeMonitorSession);
      lastSnapHash = snapshotSig(snap);
      return snap;
    },
    'telemetry.detach': async () => {
      leaseExpiresAt = 0;
      stopMonitorLoop();
      return { ok: true };
    },
    'telemetry.markdown': async (input) => {
      const req = input || {};
      const snap = buildSnap(req.sessionId || req.session || activeMonitorSession);
      return { markdown: buildMonitorMarkdown(snap, req.lang || 'zh') };
    },
    'usage.report': async (input) => {
      const req = input || {};
      loadSettings();
      const forceScan = Boolean(req.forceScan);
      if (forceScan || scanner.getRecords().length === 0) {
        await scanner.scan(settings, { hotOnly: false, forceDiscovery: forceScan });
        priceBook.setHostPrices(scanner.getAlmaPricingCatalog?.() || {});
        invalidateSummaryCache();
        updateStatusBar();
      } else {
        const added = (await scanner.scan(settings, { hotOnly: true })).added;
        priceBook.setHostPrices(scanner.getAlmaPricingCatalog?.() || {});
        if (added > 0) invalidateSummaryCache();
      }
      const records = scanner.getRecords();
      const worktreeRoots = req.worktreeOnly ? getWorktreeRoots() : [];
      const enabledSources = getEnabledSourcesSet();
      const almaActiveThreads = scanner.getAlmaStats?.()?.activeThreads || [];
      const report = buildReport(records, priceBook, {
        ...req,
        worktreeRoots,
        warnK: Number(settings.contextWarnK || 400),
        dangerK: Number(settings.contextDangerK || 500),
        enabledSources,
        homeDir: homedir(),
        scanAntigravity: true,
        activeThreadId: currentActiveThreadId,
        almaActiveThreads,
      });
      const { budget } = getCachedTodayMonth();
      return {
        report,
        budget,
        sources: scanner.getSources(),
        metrics: scanner.getMetrics(),
        settings,
        prices: priceBook.status(),
        customPrices: priceBook.getCustom(),
        activeThreadId: currentActiveThreadId || undefined,
      };
    },
    'usage.workspace.open': async (input) => {
      const req = input || {};
      const cwd = String(req.cwd || '').trim();
      const lbl = req.project ? (req.branch ? `${req.project} (${req.branch})` : req.project) : '会话目录';
      if (!cwd) {
        return { ok: false, reason: '该会话未记录本地工作目录' };
      }
      if (existsSync(cwd) && typeof context.ui.openExternal === 'function') {
        try {
          await context.ui.openExternal(pathToFileURL(cwd).href);
          return {
            ok: true,
            openedExternal: true,
            workspaceName: lbl,
            cwd,
            message: `已在系统文件管理器打开：${cwd}`,
          };
        } catch {}
      }
      return {
        ok: true,
        workspaceName: lbl,
        cwd,
        copiedOnly: true,
        message: `路径：${cwd}`,
      };
    },
    'usage.breakdown': async (input) => {
      const req = input || {};
      const worktreeRoots = req.worktreeOnly ? getWorktreeRoots() : [];
      const { filtered } = filterAndPriceRecords(scanner.getRecords(), priceBook, {
        ...req,
        worktreeRoots,
        enabledSources: getEnabledSourcesSet(),
      });
      return analyzeBreakdown(filtered);
    },
    'usage.explain': async (input) => {
      const req = input || {};
      return { prompt: buildExplainPrompt(req.pattern || {}, req.lang || 'zh') };
    },
    'usage.explain.openThread': async (input) => {
      const req = input || {};
      const title = String(req.title || 'OhMyAlma 费用洞察诊断').trim();
      const thread = await context.chat.createThread({ title });
      return { ok: true, threadId: thread?.id || '', title };
    },
    'usage.exportCsv': async (input) => {
      const req = input || {};
      const worktreeRoots = req.worktreeOnly ? getWorktreeRoots() : [];
      const { filtered } = filterAndPriceRecords(scanner.getRecords(), priceBook, {
        ...req,
        worktreeRoots,
        enabledSources: getEnabledSourcesSet(),
      });
      return { csv: buildCsv(filtered), count: filtered.length };
    },
    'prices.syncPreview': async () => ({ diffs: await priceBook.previewSync() }),
    'prices.apply': async (input) => {
      const count = priceBook.applySync((input || {}).selected || []);
      invalidateSummaryCache();
      updateStatusBar();
      return { count };
    },
    'prices.undo': async () => {
      const ok = priceBook.undoSync();
      invalidateSummaryCache();
      updateStatusBar();
      return { ok };
    },
    'prices.reset': async () => {
      const ok = priceBook.resetSync();
      invalidateSummaryCache();
      updateStatusBar();
      return { ok };
    },
    'prices.resetConfirm': async () => {
      const confirmed = await context.ui.showConfirmDialog(
        '确定清除已同步的在线价格缓存，恢复为内置价格与 Alma 宿主定价吗？',
        { title: '重置模型价格', confirmLabel: '确认重置', cancelLabel: '取消' }
      );
      if (!confirmed) return { ok: false, cancelled: true };
      priceBook.resetSync();
      invalidateSummaryCache();
      updateStatusBar();
      return { ok: true };
    },
    'prices.pickAlias': async (input) => {
      const req = input || {};
      const rawModel = String(req.rawModel || '').trim();
      if (!rawModel) return { ok: false, cancelled: true };
      const candidates = [
        ...new Set([
          ...Object.keys(scanner.getAlmaPricingCatalog?.() || {}),
          'claude-sonnet-4-6',
          'claude-opus-4-6',
          'claude-haiku-4-5',
          'gpt-5.2-codex',
          'gpt-5',
          'gemini-2.5-pro',
          'gemini-2.5-flash',
          'deepseek-chat',
          'deepseek-reasoner',
        ]),
      ].sort();
      const picked = await context.ui.showQuickPick(
        candidates.map(m => ({ label: m, value: m })),
        { title: `绑定模型价格别名：${rawModel}`, placeholder: '搜索或选择标准模型' }
      );
      if (!picked) return { ok: false, cancelled: true };
      priceBook.saveAlias(rawModel, picked);
      invalidateSummaryCache();
      updateStatusBar();
      return { ok: true, target: picked };
    },
    'prices.saveCustom': async (input) => {
      const custom = priceBook.saveCustomModels((input || {}).models || {});
      invalidateSummaryCache();
      updateStatusBar();
      return { custom };
    },
    'prices.saveAlias': async (input) => {
      const req = input || {};
      const aliases = priceBook.saveAlias(req.rawModel, req.targetModel);
      invalidateSummaryCache();
      updateStatusBar();
      return { aliases };
    },
    'prices.getCustom': async () => ({
      custom: priceBook.getCustom(),
      aliases: priceBook.getAliases(),
      status: priceBook.status(),
    }),
    'settings.save': async (input = {}) => {
      const errors: any[] = [];
      let requiresDiscovery = false;
      for (const [key, value] of Object.entries(input || {})) {
        if (!(key in SETTING_DEFAULTS)) continue;
        if (
          key.startsWith('enable') ||
          key === 'includeAlmaAux' ||
          key === 'dedupeAlmaAcp' ||
          key === 'almaDbPath' ||
          key === 'extraFolders' ||
          key === 'claudeDir' ||
          key === 'codexDir'
        ) {
          requiresDiscovery = true;
        }
        try {
          await context.settings.update(key, value);
          settings[key] = value;
        } catch (err: any) {
          errors.push({ key, error: err?.message || String(err) });
        }
      }
      if (errors.length) {
        return { ok: false, errors, settings };
      }
      invalidateSummaryCache();
      restartScanTimer();
      await runScan(true, requiresDiscovery);
      postEvent('settings.changed', settings);
      return { ok: true, settings };
    },
    'inkstone.list': async () => {
      let active: any = null;
      try {
        const s = await fetchAlmaApi('/api/settings');
        active = {
          mode: s?.general?.theme || 'light',
          lightTheme: s?.themeConfig?.lightTheme || null,
          darkTheme: s?.themeConfig?.darkTheme || null,
        };
      } catch {}
      return {
        themes: ALL_THEMES.map(toPanelThemeItem),
        collections: THEME_COLLECTIONS,
        active,
      };
    },
    'inkstone.apply': async (input) => {
      const req = input || {};
      const slug = String(req.name || '').trim();
      const th = findThemeByName(slug);
      if (!th) {
        const confirmed = await context.ui.showConfirmDialog(
          `将 ${ALL_THEMES.length} 套完整主题（墨观 Inkstone + 折纸玻璃 Origami Glass）同步到 Alma 自定义主题库（保留其他主题样式与已配置字体）？`,
          { title: '同步全部主题', confirmLabel: '同步', cancelLabel: '取消' }
        );
        if (!confirmed) return { ok: false, cancelled: true };
        const res = await themeQueue.enqueue(() => syncInkstoneCustomThemes());
        return { ok: true, ...res };
      }
      const pair = th.type === 'light'
        ? { light: th.name, switchMode: 'light' as const }
        : { dark: th.name, switchMode: 'dark' as const };
      const res = await themeQueue.enqueue(() => syncInkstoneCustomThemes({ onlyName: th.name, applyPair: pair }));
      if (res?.superseded) return { ok: true, superseded: true, requested: th.name };
      postEvent('alma.theme.changed', { colorScheme: th.type });
      return { ok: true, applied: th.displayName, type: th.type, ...res };
    },
  };

  // 面板消息总线（分键写入 context.storage.local，消除整包读写竞态）
  const panelMsgSub = panel.onMessage(async (msg: any) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'copy:ack' && msg.copyId) {
      const resolver = pendingCopyAcks.get(String(msg.copyId));
      if (resolver) resolver(Boolean(msg.ok));
      return;
    }

    if (msg.type === 'ready') {
      const kv: Record<string, string> = {};
      for (const k of PANEL_STORAGE_KEYS) {
        const val = await context.storage.local.get(k);
        if (val != null) kv[k] = String(val);
      }
      // 一次性从旧 panel_kv 迁移纯 UI 视图态（剥离业务配置字段）
      if (!kv['oh-my-alma.uiState.v1']) {
        const legacy = (await context.storage.local.get('panel_kv')) || null;
        const oldRaw = legacy && typeof legacy === 'object' ? legacy['oh-my-token.uiState.v1'] : null;
        if (oldRaw) {
          const cleaned = stripBusinessKeysFromUiState(String(oldRaw));
          kv['oh-my-alma.uiState.v1'] = cleaned;
          await context.storage.local.set('oh-my-alma.uiState.v1', cleaned);
        }
      }
      let colorScheme: string | undefined;
      try {
        const s = await fetchAlmaApi('/api/settings');
        const mode = s?.general?.theme;
        if (mode === 'light') colorScheme = 'light';
        else if (mode === 'dark' || mode === 'soft-dark') colorScheme = 'dark';
      } catch {}
      panel.postMessage({ type: 'init', storage: kv, colorScheme });
      return;
    }

    if (msg.type === 'storage.set' && PANEL_STORAGE_KEYS.has(String(msg.key || ''))) {
      await context.storage.local.set(String(msg.key), String(msg.value ?? ''));
      return;
    }

    if (msg.type === 'storage.remove' && PANEL_STORAGE_KEYS.has(String(msg.key || ''))) {
      await context.storage.local.delete(String(msg.key));
      return;
    }

    if (msg.type === 'rpc') {
      const handler = rpcHandlers[msg.method];
      if (!handler) {
        panel.postMessage({ type: 'rpc:res', id: msg.id, ok: false, error: `Unknown RPC: ${msg.method}` });
        return;
      }
      try {
        const result = await handler(msg.params);
        panel.postMessage({ type: 'rpc:res', id: msg.id, ok: true, result });
      } catch (err: any) {
        panel.postMessage({ type: 'rpc:res', id: msg.id, ok: false, error: err?.message || String(err) });
      }
    }
  });

  // 注册 5 个插件命令
  const cmdOpen = context.commands.register('openPanel', {
    title: 'OhMyAlma: 打开/切换用量监控面板',
    handler: async () => {
      panel.toggle();
      return { ok: true };
    },
  });

  const cmdRefresh = context.commands.register('refresh', {
    title: 'OhMyAlma: 立即全量刷新 Token 数据',
    handler: async () => {
      const run = () => runScan(true, true);
      const res = typeof context.ui.withProgress === 'function'
        ? await context.ui.withProgress({ title: 'OhMyAlma: 正在全量刷新 Token 数据...' }, run)
        : await run();
      const total = res?.total ?? scanner.getRecords().length;
      context.ui.showNotification(
        `OhMyAlma 已刷新：共 ${total} 条记录`,
        { type: 'success', duration: 2500 }
      );
      return { ok: true, total };
    },
  });

  const cmdCopySummary = context.commands.register('copyTodaySummary', {
    title: 'OhMyAlma: 复制今日用量与费用摘要',
    handler: async (opts?: { interactive?: boolean }) => {
      loadSettings();
      const { todayRep } = getCachedTodayMonth();
      const cur = settings.currency === 'CNY' ? 'CNY' : 'USD';
      const rate = cur === 'CNY' ? Number(settings.usdToCny || 7.25) : 1;
      const lines = [
        `### OhMyAlma 今日用量摘要`,
        `- 总 Token：${fmtCompact(todayRep.kpis.totalTokens)}（${todayRep.kpis.requests} 次请求）`,
        `- 估算费用：${fmtUsd(todayRep.kpis.totalUsd, cur, rate)}`,
        `- 缓存命中：${todayRep.kpis.cacheHitRate}%`,
        todayRep.kpis.medianSpeed ? `- 中位速率：${Math.round(todayRep.kpis.medianSpeed)} tok/s` : '',
      ].filter(Boolean);
      return copyViaPanelOrFallback(lines.join('\n'), {
        title: 'OhMyAlma 今日用量摘要',
        interactive: opts?.interactive !== false,
      });
    },
  });

  const cmdSwitchTheme = context.commands.register('switchInkstoneTheme', {
    title: 'OhMyAlma: 快速切换主题（墨观 + 折纸玻璃）',
    handler: async () => {
      const collectionName = new Map(THEME_COLLECTIONS.map(c => [c.id, c.name]));
      const picked = await context.ui.showQuickPick(
        ALL_THEMES.map(t => ({
          label: t.displayName,
          description: `${t.type === 'light' ? '浅色' : '深色'} · ${collectionName.get(t.collection) || t.collection || ''}`,
          value: t.name,
        })),
        { title: `切换主题（${ALL_THEMES.length} 套）`, placeholder: '选择后将安全合并至 Alma 自定义主题库并切换' }
      );
      if (!picked) return { ok: false, cancelled: true };
      const th = findThemeByName(picked);
      if (!th) return { ok: false };
      const pair = th.type === 'light'
        ? { light: th.name, switchMode: 'light' as const }
        : { dark: th.name, switchMode: 'dark' as const };
      const res = await themeQueue.enqueue(() => syncInkstoneCustomThemes({ onlyName: th.name, applyPair: pair }));
      if (res?.superseded) return { ok: true, superseded: true, requested: th.name };
      postEvent('alma.theme.changed', { colorScheme: th.type });
      context.ui.showNotification(`已切换主题：${th.displayName}`, { type: 'success', duration: 2500 });
      return { ok: true, applied: th.displayName, ...res };
    },
  });

  const cmdSyncThemes = context.commands.register('syncInkstoneThemes', {
    title: 'OhMyAlma: 同步 16 套完整主题至 Alma 自定义主题库',
    handler: async (opts?: { skipConfirm?: boolean }) => {
      if (!opts?.skipConfirm && typeof context.ui.showConfirmDialog === 'function') {
        const confirmed = await context.ui.showConfirmDialog(
          `将 ${ALL_THEMES.length} 套完整 Base46 主题（6 墨观 + 10 折纸玻璃）同步至 Alma 自定义主题库？（保留其他主题样式与已配置字体）`,
          { title: '同步全部主题', confirmLabel: '确认同步', cancelLabel: '取消' }
        );
        if (!confirmed) return { ok: false, cancelled: true };
      }
      const res = await themeQueue.enqueue(() => syncInkstoneCustomThemes());
      context.ui.showNotification(
        `主题已同步（新建 ${res.created} / 更新 ${res.updated}，共 ${res.total} 套）`,
        { type: 'success', duration: 3000 }
      );
      return { ok: true, ...res };
    },
  });

  // 监听 Alma 生命周期事件
  const msgDoneSub = context.events.on('chat.message.didReceive', () => scheduleChatRefresh(false));
  const subagentDoneSub = context.events.on('chat.subagent.didComplete', () => scheduleChatRefresh(false));
  const threadActSub = context.events.on('thread.activated', (input: any) => {
    const nextId = String(input?.threadId || input?.id || '').trim();
    if (nextId !== currentActiveThreadId) {
      currentActiveThreadId = nextId;
      invalidateSummaryCache();
      updateStatusBar();
      postEvent('usage.changed', { updatedAt: Date.now() });
    }
  });
  const modelsChangeSub = context.events.on('provider.models.transform', () => scheduleChatRefresh(true));
  const quitSub = context.events.on('app.willQuit', () => {
    disposed = true;
    scanner.dispose?.();
    scanner.saveCheckpoint();
  });

  const themeChangeSub = context.events.on('theme.willChange', (input: any) => {
    const t = String(input?.theme || input?.mode || '');
    const colorScheme = t === 'light' ? 'light' : (t === 'dark' || t === 'soft-dark' ? 'dark' : undefined);
    setTimeout(() => postEvent('alma.theme.changed', { colorScheme }), 150);
  });

  const settingsSub = context.settings?.onDidChange?.(() => {
    loadSettings();
    invalidateSummaryCache();
    restartScanTimer();
    void runScan(true, true).then(() => postEvent('settings.changed', settings));
  });

  // 启动：快速加载 checkpoint 渲染状态栏，异步触发首次扫描避免阻塞激活
  loadSettings();
  try {
    const active = await context.chat?.getActiveThread?.();
    if (active?.id) currentActiveThreadId = String(active.id);
  } catch {}
  priceBook.setHostPrices(scanner.getAlmaPricingCatalog?.() || {});
  updateStatusBar();
  restartScanTimer();
  initialScanTimer = setTimeout(() => {
    initialScanTimer = null;
    void runScan(true, false);
  }, 50);

  context.logger?.info?.(`OhMyAlma v1.0.0 activated (cache: ${cacheDir}, cachedRecords: ${scanner.getRecords().length})`);

  return {
    dispose() {
      disposed = true;
      if (scanTimer) clearInterval(scanTimer);
      if (initialScanTimer) clearTimeout(initialScanTimer);
      if (chatRefreshTimer) clearTimeout(chatRefreshTimer);
      for (const [, resolve] of pendingCopyAcks) resolve(false);
      pendingCopyAcks.clear();
      stopMonitorLoop();
      scanner.dispose?.();
      scanner.saveCheckpoint();
      panelMsgSub?.dispose?.();
      cmdOpen?.dispose?.();
      cmdRefresh?.dispose?.();
      cmdCopySummary?.dispose?.();
      cmdSwitchTheme?.dispose?.();
      cmdSyncThemes?.dispose?.();
      msgDoneSub?.dispose?.();
      subagentDoneSub?.dispose?.();
      threadActSub?.dispose?.();
      modelsChangeSub?.dispose?.();
      quitSub?.dispose?.();
      themeChangeSub?.dispose?.();
      settingsSub?.dispose?.();
      toolbarBtn?.dispose?.();
      todayItem?.dispose?.();
      waterItem?.dispose?.();
      panel?.dispose?.();
    },
  };
}
