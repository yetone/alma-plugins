// OhMyAlma — Alma 复合插件主入口
// 整合本地 AI CLI + Alma 原生 Token 监控与 16 套主题（6 墨观 Inkstone + 10 折纸玻璃 Origami Glass）
import { spawn as nodeSpawn } from 'node:child_process';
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
import { parseHerdrTurnsFromFile } from './src/herdr-turns.mjs';
import { getGreenStatus, saveGreenConfig, saveGreenRestore, toggleGreenMode } from './src/green-mode.mjs';
import { readAntigravityDb } from './src/antigravity-db.mjs';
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

// 与 @ui 重绘的 assets/icon.svg / panel/icons.js 品牌矢量保持一致（单色 currentColor 适配状态栏）
const TOOLBAR_ICON_SVG =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M3.34 19a10 10 0 1 1 17.32 0"/>' +
  '<path d="M6.2 14h2.2l2-3.4 3.2 6.8 2-3.4h2.2"/>' +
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

// 复用 network:localhost 读取宿主当前主题的方角/字体配置，让面板跟随 Alma 的 square / font
type HostThemeStyle = { square?: boolean; font?: string };
async function fetchHostThemeStyle(): Promise<{ colorScheme?: string; style: HostThemeStyle }> {
  try {
    const s: any = await fetchAlmaApi('/api/settings');
    const mode = s?.general?.theme;
    const colorScheme = mode === 'light'
      ? 'light'
      : (mode === 'dark' || mode === 'soft-dark' ? 'dark' : undefined);
    const key = mode === 'light'
      ? s?.themeConfig?.lightTheme
      : s?.themeConfig?.darkTheme;
    const raw = key ? s?.themeConfig?.styles?.[String(key)] : null;
    const style: HostThemeStyle = {};
    if (raw && typeof raw.square === 'boolean') style.square = raw.square;
    if (raw && typeof raw.font === 'string' && raw.font.trim()) style.font = raw.font.trim();
    return { colorScheme, style };
  } catch {
    return { style: {} };
  }
}

// 复用现有 network:localhost 权限读取 Alma 原生上下文真值（5s 轻量缓存）
const ACTIVE_THREAD_CONTEXT_TTL_MS = 5000;
let activeThreadContext: {
  threadId: string;
  contextTokens: number;
  contextWindow?: number;
  model?: string;
  title?: string;
} | null = null;
let activeThreadContextTs = 0;

async function fetchActiveThreadContext(threadId: string) {
  const id = String(threadId || '').trim();
  if (!id) return null;
  if (activeThreadContext?.threadId === id && Date.now() - activeThreadContextTs < ACTIVE_THREAD_CONTEXT_TTL_MS) {
    return activeThreadContext;
  }
  let value: typeof activeThreadContext = null;
  try {
    const thread = await fetchAlmaApi(`/api/threads/${encodeURIComponent(id)}`);
    const model = thread?.model ? String(thread.model) : '';
    if (model) {
      const usage = await fetchAlmaApi(
        `/api/threads/${encodeURIComponent(id)}/context-usage?model=${encodeURIComponent(model)}`
      );
      const tokens = Math.max(0, Number(usage?.totalTokens || 0));
      if (tokens > 0) {
        value = {
          threadId: id,
          contextTokens: Math.round(tokens),
          contextWindow: Number(usage?.contextWindow) > 0 ? Math.round(Number(usage.contextWindow)) : undefined,
          model,
          title: thread?.title ? String(thread.title) : undefined,
        };
      }
    }
  } catch {
    // 原生接口不可用时静默退回本地记录，绝不阻断扫描
  }
  activeThreadContext = value;
  activeThreadContextTs = Date.now();
  return value;
}

// 复用 network:localhost 只读目录：10s workspaces TTL + 15s 每 pane 文件元信息 TTL，fail-open 不阻塞实时 tick
type HerdrCatalogEntry = {
  paneId: string;
  sessionId: string;
  tab: string;
  title: string;
  agent: string;
  status: string;
  cwd: string;
  file: string;
  kind: 'herdr';
};
const HERDR_WORKSPACES_TTL_MS = 10_000;
const HERDR_CHAT_TTL_MS = 15_000;
let herdrCatalog: HerdrCatalogEntry[] = [];
let herdrCatalogTs = 0;
let herdrCatalogBusy = false;
let greenBusy = false;
const herdrChatMeta = new Map<string, { ts: number; sessionId: string; file: string }>();

async function refreshHerdrCatalog(force = false) {
  if (herdrCatalogBusy) return herdrCatalog;
  if (!force && Date.now() - herdrCatalogTs < HERDR_WORKSPACES_TTL_MS) return herdrCatalog;
  herdrCatalogBusy = true;
  try {
    const data = await fetchAlmaApi('/api/herdr/workspaces');
    const chats: Array<Record<string, any>> = [];
    for (const ws of data?.workspaces || []) {
      for (const c of ws?.chats || []) chats.push(c);
    }
    const metas = new Map<string, { sessionId: string; file: string }>();
    // 并发 <= 4，避免瞬时打满本地接口
    for (let i = 0; i < chats.length; i += 4) {
      await Promise.all((chats.slice(i, i + 4)).map(async c => {
        const paneId = String(c?.pane_id || '').trim();
        if (!paneId) return;
        const hit = herdrChatMeta.get(paneId);
        if (hit && Date.now() - hit.ts < HERDR_CHAT_TTL_MS) {
          metas.set(paneId, { sessionId: hit.sessionId, file: hit.file });
          return;
        }
        try {
          const r = await fetchAlmaApi(`/api/herdr/chat?pane=${encodeURIComponent(paneId)}&limit=1`);
          // agy 的 session_id 可能带 ~分支 后缀，去后缀对齐 convId
          const meta = {
            sessionId: String(r?.session_id || '').split('~')[0],
            file: String(r?.file || '')
          };
          herdrChatMeta.set(paneId, { ts: Date.now(), ...meta });
          metas.set(paneId, meta);
        } catch {}
      }));
    }
    herdrCatalog = chats.map(c => {
      const paneId = String(c?.pane_id || '');
      const meta = metas.get(paneId) || { sessionId: '', file: '' };
      return {
        paneId,
        sessionId: meta.sessionId,
        tab: String(c?.tab || ''),
        title: String(c?.title || ''),
        agent: String(c?.agent || ''),
        status: String(c?.status || ''),
        cwd: String(c?.cwd || ''),
        file: meta.file,
        kind: 'herdr' as const
      };
    }).filter(h => h.paneId && h.sessionId);
    herdrCatalogTs = Date.now();
  } catch {
    // fail-open：目录不可用时保留上一次缓存，不阻断扫描与实时页
  } finally {
    herdrCatalogBusy = false;
  }
  return herdrCatalog;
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

export interface WorkspaceOpenDeps {
  context?: any;
  platform?: string;
  spawn?: typeof nodeSpawn;
  existsSync?: (p: string) => boolean;
}

/**
 * 「活跃上下文行 ↗」处理器：
 * - macOS 走 detached 子进程 `open <url>` 真实唤起系统 URL（宿主 server.mjs 的 openExternal 在 headless 下是空壳）；
 * - 非 macOS 回退 context.ui.openExternal，缺失时返回明确 unsupported 原因；
 * - Alma 会话优先 `alma://thread/<id>`，失败/非 Alma 回退 `open <cwd>`；
 * - 所有失败原因（含真实 stderr / errno）汇总进 reason，不静默吞成 copiedOnly。
 */
export function createWorkspaceOpenHandler(deps: WorkspaceOpenDeps = {}) {
  const ctx = deps.context || {};
  const platform = deps.platform || process.platform;
  const spawnFn = deps.spawn || nodeSpawn;
  const exists = deps.existsSync || existsSync;

  const openViaSpawn = (target: string, label: string): Promise<{ ok: boolean; error?: string }> =>
    new Promise((resolve) => {
      let settled = false;
      const finish = (r: { ok: boolean; error?: string }) => {
        if (!settled) {
          settled = true;
          resolve(r);
        }
      };
      let child: any;
      try {
        child = spawnFn('open', [target], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (err: any) {
        finish({ ok: false, error: `${label}失败：spawn open 抛出 ${err?.code || err?.errno || 'ERR'} ${err?.message || String(err)}` });
        return;
      }
      let stderr = '';
      try {
        child?.stderr?.on?.('data', (chunk: any) => { stderr += String(chunk); });
      } catch {}
      child?.once?.('error', (err: any) => {
        finish({ ok: false, error: `${label}失败：spawn open ${err?.code || err?.errno || 'ERR'} ${err?.message || String(err)}` });
      });
      child?.once?.('close', (code: number | null, signal: string | null) => {
        if (code === 0) {
          finish({ ok: true });
          return;
        }
        const detail = stderr.trim();
        finish({
          ok: false,
          error: `${label}失败：open 退出码 ${code ?? 'null'}${signal ? ` signal=${signal}` : ''}${detail ? `：${detail}` : ''}`,
        });
      });
      try { child?.unref?.(); } catch {}
    });

  const openViaHost = async (uri: string, label: string): Promise<{ ok: boolean; error?: string }> => {
    const openExternal = typeof ctx.ui?.openExternal === 'function' ? ctx.ui.openExternal.bind(ctx.ui) : null;
    if (!openExternal) {
      return { ok: false, error: `${label}失败：当前平台 ${platform} 不支持直接唤起系统 URL（unsupported），宿主也未提供 openExternal` };
    }
    try {
      const opened = await openExternal(uri);
      if (opened === false) return { ok: false, error: `${label}失败：宿主 openExternal 返回未打开` };
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: `${label}失败：宿主 openExternal 异常 ${err?.code || err?.errno || ''} ${err?.message || String(err)}`.trim() };
    }
  };

  const openUri = (uri: string, label: string) => (platform === 'darwin' ? openViaSpawn(uri, label) : openViaHost(uri, label));
  const openFolder = (dir: string, label: string) =>
    platform === 'darwin' ? openViaSpawn(dir, label) : openViaHost(pathToFileURL(dir).href, label);

  return async (input: any) => {
    const req = input || {};
    const cwd = String(req.cwd || '').trim();
    const source = String(req.source || '').trim();
    const threadId = String(req.session || '').trim();
    const lbl = req.project
      ? (req.branch ? `${req.project} (${req.branch})` : req.project)
      : (req.title ? String(req.title) : '会话');
    const reasons: string[] = [];

    // 1) 优先跳到对应的 Alma 会话（alma://thread/<id> 深链）
    if (source === 'alma') {
      if (!threadId) {
        reasons.push('未取到会话 thread id');
      } else {
        let threadExists: boolean | null = null;
        if (typeof ctx.chat?.getThread === 'function') {
          try {
            const th = await ctx.chat.getThread(threadId);
            threadExists = Boolean(th);
          } catch (err: any) {
            // 查询失败不阻断深链尝试，交给真实唤起结果判断
            threadExists = true;
            ctx.logger?.warn?.(`usage.workspace.open: getThread(${threadId}) 失败：${err?.message || err}`);
          }
        } else {
          threadExists = true;
        }
        if (threadExists === false) {
          reasons.push(`Alma 会话不存在或已删除：${threadId}`);
        } else if (threadExists === true) {
          const deep = await openUri(`alma://thread/${encodeURIComponent(threadId)}`, '打开 Alma 会话');
          if (deep.ok) {
            return {
              ok: true,
              openedThread: true,
              threadId,
              workspaceName: lbl,
              cwd: cwd || undefined,
              message: `已跳转到 Alma 会话：${lbl}`,
            };
          }
          reasons.push(deep.error || '打开 Alma 会话失败');
        }
      }
    }

    // 2) 回退：打开工作目录（macOS 用 open <cwd> 打开访达）
    if (cwd) {
      if (!exists(cwd)) {
        reasons.push(`工作目录不存在：${cwd}`);
      } else {
        const opened = await openFolder(cwd, '打开访达目录');
        if (opened.ok) {
          return {
            ok: true,
            openedExternal: true,
            workspaceName: lbl,
            cwd,
            message: `已在访达打开：${cwd}`,
          };
        }
        reasons.push(opened.error || '打开访达目录失败');
      }
    } else {
      reasons.push('该会话未记录本地工作目录');
    }

    // 3) 全部失败：返回真实原因（含 stderr / errno），不静默吞成 copiedOnly
    return {
      ok: false,
      workspaceName: lbl,
      cwd: cwd || undefined,
      reason: reasons.join('；') || '无法打开对应工作目录',
    };
  };
}

export interface WatchdogDeps {
  apiFetch?: (path: string, init?: RequestInit) => Promise<any>;
  home?: string;
  readFile?: (p: string) => string;
  exists?: (p: string) => boolean;
  spawn?: typeof nodeSpawn;
  platform?: string;
  context?: any;
}

const WATCHDOG_PLUGIN_ID = 'room-watchdog';
const WATCHDOG_LOG_LIMIT = 20;
const WATCHDOG_SNAPSHOT_FIELDS = [
  'pluginId', 'enabled', 'paused', 'running', 'cycles', 'lastRunAt',
  'lastExitCode', 'lastDurationMs', 'lastError', 'scriptPath', 'python',
  'launchAgentActive', 'config',
] as const;

export interface WatchdogConfig {
  intervalSec: number;
  silenceSec: number;
  cooldownSec: number;
  maxWakes: number;
  roomId: string;
}

export const WATCHDOG_DEFAULT_CONFIG: WatchdogConfig = {
  intervalSec: 120,
  silenceSec: 720,
  cooldownSec: 1800,
  maxWakes: 2,
  // 房间 ID 因环境而异，仓库默认留空（未配置）；本地由插件配置/环境变量提供
  roomId: '',
};

export const WATCHDOG_CONFIG_LIMITS = {
  intervalSec: { min: 30, max: 3600 },
  silenceSec: { min: 60, max: 86400 },
  cooldownSec: { min: 0, max: 86400 },
  maxWakes: { min: 1, max: 10 },
} as const;

export const WATCHDOG_ROOM_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

/** 宽松归一化：越界钳制、缺失回退（用于 status 兜底读取配置文件/插件上报） */
export function normalizeWatchdogConfig(raw: any, defaults: WatchdogConfig = WATCHDOG_DEFAULT_CONFIG): WatchdogConfig {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out: any = {};
  for (const key of ['intervalSec', 'silenceSec', 'cooldownSec', 'maxWakes'] as const) {
    const v = Number(src[key]);
    const { min, max } = WATCHDOG_CONFIG_LIMITS[key];
    out[key] = src[key] === undefined || src[key] === null || src[key] === '' || !Number.isFinite(v)
      ? defaults[key]
      : Math.min(max, Math.max(min, Math.round(v)));
  }
  const roomRaw = typeof src.roomId === 'string' ? src.roomId.trim() : '';
  out.roomId = WATCHDOG_ROOM_ID_RE.test(roomRaw) ? roomRaw : defaults.roomId;
  return out as WatchdogConfig;
}

/** 严格校验：越界/非数字直接拒绝，整数强制取整（用于保存配置） */
export function validateWatchdogConfig(raw: any): { ok: boolean; config?: WatchdogConfig; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'config must be an object' };
  }
  const out: any = {};
  for (const key of ['intervalSec', 'silenceSec', 'cooldownSec', 'maxWakes'] as const) {
    const rawVal = raw[key];
    const n = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    const { min, max } = WATCHDOG_CONFIG_LIMITS[key];
    if (rawVal === undefined || rawVal === null || rawVal === '' || !Number.isFinite(n)) {
      return { ok: false, error: `${key} must be an integer within ${min}-${max}` };
    }
    const v = Math.round(n);
    if (v < min || v > max) {
      return { ok: false, error: `${key} out of range: ${v} not in ${min}-${max}` };
    }
    out[key] = v;
  }
  const roomRaw = raw.roomId === undefined || raw.roomId === null ? '' : raw.roomId;
  if (typeof roomRaw !== 'string') {
    return { ok: false, error: 'roomId must be a string' };
  }
  const roomTrim = roomRaw.trim();
  // 空字符串表示未配置（仓库默认），非空必须符合房间 ID 规则
  if (roomTrim !== '' && !WATCHDOG_ROOM_ID_RE.test(roomTrim)) {
    return { ok: false, error: 'roomId must match /^[A-Za-z0-9_-]{6,64}$/' };
  }
  out.roomId = roomTrim;
  return { ok: true, config: out as WatchdogConfig };
}

function watchdogPaths(home: string) {
  const base = join(home, '.config', 'alma');
  return {
    statePath: join(base, 'room-watchdog-plugin-state.json'),
    configPath: join(base, 'room-watchdog-config.json'),
    logPaths: [
      join(base, 'logs', 'room-watchdog-plugin.log'),
      join(base, 'logs', 'room-watchdog.log'),
    ],
    pluginDir: join(base, 'plugins', WATCHDOG_PLUGIN_ID),
  };
}

export function pickWatchdogSnapshot(raw: any): Record<string, any> {
  const src = raw && typeof raw === 'object' ? raw : {};
  const nested = src.state && typeof src.state === 'object' && !Array.isArray(src.state) ? src.state : {};
  const out: Record<string, any> = {};
  for (const key of WATCHDOG_SNAPSHOT_FIELDS) {
    if (src[key] !== undefined) out[key] = src[key];
    else if (nested[key] !== undefined) out[key] = nested[key];
  }
  return out;
}

export function classifyWatchdogState(input: any): string {
  const v = input || {};
  if (!v.installed) return 'missing';
  if (!v.enabled) return 'disabled';
  if (v.lastError || (typeof v.lastExitCode === 'number' && v.lastExitCode !== 0)) return 'error';
  if (v.paused) return 'paused';
  if (v.running) return 'running';
  return 'on';
}

export function parseWatchdogLog(text: string, limit = WATCHDOG_LOG_LIMIT): Array<{ time: string; text: string; level: string }> {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  const tail = lines.slice(-Math.max(1, limit));
  return tail.map(line => {
    let time = '';
    let body = line;
    const m = /^(\d{4}-\d{2}-\d{2}[ T])?(\d{2}:\d{2}:\d{2})\s+(.*)$/.exec(line);
    if (m) {
      time = m[2];
      body = m[3];
    }
    if (body.length > 400) body = `${body.slice(0, 400)}…`;
    const level = /\b(error|err|fail(?:ed|ure)?|exception|traceback|fatal)\b/i.test(body)
      ? 'err'
      : /\b(warn(?:ing)?|timeout alert|fuse tripped|skip:|cooldown)\b/i.test(body)
        ? 'warn'
        : '';
    return { time, text: body, level };
  });
}

/**
 * room-watchdog 独立插件的状态桥：
 * - 优先 POST /api/plugins/execute-command (room-watchdog.status)；
 * - execute-command 不可用（插件未加载/未实现命令）时降级读快照文件 + GET /api/plugins；
 * - 日志读 ~/.config/alma/logs/room-watchdog-plugin.log，兜底 room-watchdog.log；
 * - 插件未安装/未启用分别映射为 missing / disabled，不抛错。
 */
export function createWatchdogService(deps: WatchdogDeps = {}) {
  const home = deps.home || homedir();
  const apiFetch = deps.apiFetch || fetchAlmaApi;
  const readFile = deps.readFile || ((p: string) => readFileSync(p, 'utf8'));
  const exists = deps.exists || existsSync;
  const spawnFn = deps.spawn || nodeSpawn;
  const platform = deps.platform || process.platform;
  const ctx = deps.context || {};
  const paths = watchdogPaths(home);

  async function status() {
    const errors: Array<{ step: string; error: string }> = [];
    let plugin: any = null;
    try {
      const list = await apiFetch('/api/plugins');
      if (Array.isArray(list)) plugin = list.find((p: any) => p && p.id === WATCHDOG_PLUGIN_ID) || null;
      else errors.push({ step: 'GET /api/plugins', error: 'unexpected_response' });
    } catch (err: any) {
      errors.push({ step: 'GET /api/plugins', error: err?.message || String(err) });
    }

    let commandResult: Record<string, any> | null = null;
    let commandAvailable = false;
    let commandError = '';
    try {
      const r = await apiFetch('/api/plugins/execute-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commandId: `${WATCHDOG_PLUGIN_ID}.status`, args: [] }),
      });
      if (r && typeof r === 'object' && !r.error && r.ok !== false) {
        const payload = (r.result && typeof r.result === 'object') ? r.result : r;
        const picked = pickWatchdogSnapshot(payload);
        if (Object.keys(picked).length > 0) {
          commandResult = picked;
          commandAvailable = true;
        }
      } else if (r && typeof r === 'object' && r.error) {
        commandError = String(r.error);
      }
    } catch (err: any) {
      commandError = err?.message || String(err);
    }

    let snapshot: Record<string, any> | null = null;
    if (exists(paths.statePath)) {
      try {
        snapshot = pickWatchdogSnapshot(JSON.parse(readFile(paths.statePath)));
      } catch (err: any) {
        errors.push({ step: 'read state snapshot', error: err?.message || String(err) });
      }
    }

    const merged: Record<string, any> = { ...(snapshot || {}), ...(commandResult || {}) };
    // 配置：优先用插件 status 上报的 config；缺失时只读配置文件兜底，损坏/越界回退并钳制
    let configRaw: any = merged.config;
    if (!configRaw || typeof configRaw !== 'object' || Array.isArray(configRaw)) {
      configRaw = null;
      if (exists(paths.configPath)) {
        try {
          configRaw = JSON.parse(readFile(paths.configPath));
        } catch (err: any) {
          errors.push({ step: 'read config', error: err?.message || String(err) });
        }
      }
    }
    const config = normalizeWatchdogConfig(configRaw);
    const installed = Boolean(plugin) || commandAvailable;
    const enabled = installed && (plugin ? plugin.enabled !== false : merged.enabled !== false);
    const paused = Boolean(merged.paused);
    const running = Boolean(merged.running);
    const lastError = merged.lastError ? String(merged.lastError) : null;
    const lastExitCode = typeof merged.lastExitCode === 'number' ? merged.lastExitCode : null;
    const state = classifyWatchdogState({ installed, enabled, paused, running, lastError, lastExitCode });
    // 旧 LaunchAgent 的 plist 仍在磁盘：下次登录会与插件重复巡检（插件未上报时由桥接侧兜底探测）
    let launchAgentActive = merged.launchAgentActive === true;
    if (merged.launchAgentActive === undefined) {
      try {
        launchAgentActive = exists(join(home, 'Library', 'LaunchAgents', 'com.alma.room-watchdog.plist'));
      } catch {}
    }

    let logPath = '';
    let logText = '';
    for (const p of paths.logPaths) {
      if (!exists(p)) continue;
      try {
        const t = readFile(p);
        logPath = p;
        logText = t;
        if (String(t).trim()) break;
      } catch {}
    }
    const logLines = parseWatchdogLog(logText, WATCHDOG_LOG_LIMIT);

    const numOrNull = (v: any) => (v == null ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
    return {
      ok: true,
      pluginId: WATCHDOG_PLUGIN_ID,
      installed,
      enabled,
      paused,
      running,
      state,
      cycles: numOrNull(merged.cycles),
      lastRunAt: merged.lastRunAt == null ? null : merged.lastRunAt,
      lastExitCode,
      lastDurationMs: numOrNull(merged.lastDurationMs),
      lastError,
      scriptPath: merged.scriptPath ? String(merged.scriptPath) : null,
      python: merged.python ? String(merged.python) : null,
      launchAgentActive,
      config,
      logPath: logPath || paths.logPaths[0],
      logLines,
      commandAvailable,
      commandError: commandError || null,
      degraded: !commandAvailable,
      pluginFound: Boolean(plugin),
      errors,
    };
  }

  async function toggle(enabled: boolean) {
    const want = Boolean(enabled);
    const action = want ? 'enable' : 'disable';
    try {
      await apiFetch(`/api/plugins/${WATCHDOG_PLUGIN_ID}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err), action };
    }
    const st = await status();
    return { ok: true, enabled: want, action, status: st };
  }

  async function runNow() {
    try {
      const r = await apiFetch('/api/plugins/execute-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commandId: `${WATCHDOG_PLUGIN_ID}.run-now`, args: [] }),
      });
      if (r && typeof r === 'object' && r.error) return { ok: false, error: String(r.error) };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
    const st = await status();
    return { ok: true, status: st };
  }

  async function saveConfig(cfg: any) {
    const checked = validateWatchdogConfig(cfg);
    if (!checked.ok) return { ok: false, error: checked.error || 'invalid config' };
    try {
      const r = await apiFetch('/api/plugins/execute-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ commandId: `${WATCHDOG_PLUGIN_ID}.config.save`, args: [checked.config] }),
      });
      if (!r || typeof r !== 'object') return { ok: false, error: 'empty response' };
      if (r.error) return { ok: false, error: String(r.error) };
      const payload = (r.result && typeof r.result === 'object') ? r.result : r;
      if (payload.ok === false) return { ok: false, error: String(payload.error || 'save failed') };
      const saved = payload.config && typeof payload.config === 'object'
        ? normalizeWatchdogConfig(payload.config)
        : (checked.config as WatchdogConfig);
      return { ok: true, config: saved };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  async function openLog() {
    const p = paths.logPaths.find(x => exists(x)) || paths.logPaths[0];
    if (platform === 'darwin') {
      try {
        const child = spawnFn('open', [p], { detached: true, stdio: 'ignore' });
        child?.unref?.();
        return { ok: true, path: p };
      } catch (err: any) {
        return { ok: false, path: p, error: err?.message || String(err) };
      }
    }
    const openExternal = typeof ctx.ui?.openExternal === 'function' ? ctx.ui.openExternal.bind(ctx.ui) : null;
    if (!openExternal) return { ok: false, path: p, error: `unsupported platform: ${platform}` };
    try {
      const opened = await openExternal(pathToFileURL(p).href);
      return opened === false ? { ok: false, path: p, error: 'openExternal returned false' } : { ok: true, path: p };
    } catch (err: any) {
      return { ok: false, path: p, error: err?.message || String(err) };
    }
  }

  return { status, toggle, runNow, saveConfig, openLog, paths };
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
  let activeMonitorSession = 'auto';
  let lastSnapHash = '';
  let currentActiveThreadId = '';
  let lastAlmaActivatedAt = 0;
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
      activeThreadContext: activeThreadContext?.threadId === currentActiveThreadId ? activeThreadContext : undefined,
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

  // 创建侧边栏面板
  const panelHtml = buildPanelHtml(context.extensionPath);
  const panel = context.ui.createPanel({
    id: 'oh-my-alma',
    title: 'OhMyAlma',
    icon: TOOLBAR_ICON_SVG,
    html: panelHtml,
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
      if (currentActiveThreadId) void fetchActiveThreadContext(currentActiveThreadId);
      void refreshHerdrCatalog(forceDiscovery);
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
    return buildMonitorSnapshot(filtered, {
      sessionId,
      herdrSessions: herdrCatalog,
      activeThreadId: currentActiveThreadId,
      lastAlmaActivatedAt
    });
  }

  function snapshotSig(snap: any) {
    const lastBar = snap?.bars?.length ? snap.bars[snap.bars.length - 1] : null;
    return `${snap?.status}|${snap?.sessionId}|${snap?.detectedSession?.sessionId || ''}|${snap?.detectedSession?.kind || ''}|${snap?.tokPerSec}|${snap?.bars?.length || 0}|${lastBar?.id || ''}|${lastBar?.total || 0}|${snap?.sessions?.length || 0}`;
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
      void refreshHerdrCatalog();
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
  // room-watchdog 独立插件状态桥（execute-command 不可用时降级读快照 + /api/plugins）
  const watchdogService = createWatchdogService({ context, apiFetch: fetchAlmaApi });

  const rpcHandlers: Record<string, (input: any) => Promise<any>> = {
    'telemetry.attach': async (input) => {
      const req = input || {};
      if (req.sessionId || req.session) activeMonitorSession = String(req.sessionId || req.session);
      leaseExpiresAt = Date.now() + 95_000;
      loadSettings();
      await scanner.scan(settings, { hotOnly: true });
      await refreshHerdrCatalog();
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
    'herdr.turns': async (input) => {
      const req = input || {};
      await refreshHerdrCatalog();
      const pane = String(req.paneId || '').trim();
      const sid = String(req.sessionId || '').trim().split('~')[0];
      let entry = herdrCatalog.find(h => (pane && h.paneId === pane) || (sid && h.sessionId === sid));
      if (!entry && pane) {
        try {
          const r = await fetchAlmaApi(`/api/herdr/chat?pane=${encodeURIComponent(pane)}&limit=1`);
          const file = String(r?.file || '');
          if (file) {
            entry = {
              paneId: pane,
              sessionId: String(r?.session_id || '').split('~')[0],
              tab: '',
              title: '',
              agent: file.includes('/antigravity-cli/') ? 'agy' : 'claude',
              status: '',
              cwd: '',
              file,
              kind: 'herdr'
            };
          }
        } catch {}
      }
      if (!entry?.file) return { ok: false, reason: 'herdr_pane_not_found' };
      const turnsMeta: Array<{ id: string; text: string }> = [];
      const turnsPane = pane || entry.paneId;
      if (turnsPane) {
        try {
          const r = await fetchAlmaApi(`/api/herdr/chat/turns?pane=${encodeURIComponent(turnsPane)}`);
          // /api/herdr/chat/turns 的 id 已是 Claude uuid 或 agy:${step_index}，无需再加前缀
          for (const t of r?.turns || []) {
            if (t?.id != null) turnsMeta.push({ id: String(t.id), text: String(t.text || '') });
          }
        } catch {}
      }
      const convId = String(entry.sessionId || '').split('~')[0];
      const agyDb = entry.agent === 'agy' && convId ? readAntigravityDb(entry.file, convId) : null;
      const parsed = parseHerdrTurnsFromFile(entry.file, {
        agent: entry.agent,
        sessionId: convId,
        turnsMeta,
        priceBook,
        agyDb
      });
      if (!Array.isArray(parsed)) return { ok: false, reason: 'herdr_parse_failed' };
      const limit = Math.max(1, Math.min(50, Number(req.limit || 50)));
      const turns = parsed.slice(0, limit);
      const sum = (k: string) => turns.reduce((s: number, t: any) => s + Number(t[k] || 0), 0);
      const durationMs = sum('durationMs');
      const out = sum('outputTokens');
      const rawSpeed = durationMs > 0 ? +(out / (durationMs / 1000)).toFixed(1) : null;
      const totals = {
        turns: turns.length,
        inputTokens: sum('inputTokens'),
        totalInputTokens: sum('totalInputTokens'),
        outputTokens: out,
        thinkingTokens: sum('thinkingTokens'),
        cacheReadTokens: sum('cacheReadTokens'),
        cacheWriteTokens: sum('cacheWriteTokens'),
        totalTokens: sum('totalTokens'),
        cacheHitRate: (() => {
          const denom = sum('inputTokens') + sum('cacheReadTokens');
          return denom > 0 ? +((sum('cacheReadTokens') / denom) * 100).toFixed(1) : 0;
        })(),
        ttftMs: null,
        durationMs,
        avgTokPerSec: rawSpeed !== null && rawSpeed <= 10_000 ? rawSpeed : null,
        peakTokPerSec: null,
        peakContextTokens: Math.max(0, ...turns.map((t: any) => Number(t.peakContextTokens || 0))),
        usd: +sum('usd').toFixed(6),
        savedUsd: +sum('savedUsd').toFixed(6),
        unpriced: turns.some((t: any) => t.unpriced),
        over200k: turns.some((t: any) => t.over200k)
      };
      return { ok: true, session: entry, turns, totals };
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
      const activeThreadContext = await fetchActiveThreadContext(currentActiveThreadId);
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
        activeThreadContext,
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
    'usage.workspace.open': createWorkspaceOpenHandler({ context }),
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
      const hostTheme = await fetchHostThemeStyle();
      postEvent('alma.theme.changed', { colorScheme: th.type, themeStyle: hostTheme.style });
      return { ok: true, applied: th.displayName, type: th.type, ...res };
    },
    'green.status': async () => {
      if (greenBusy) return { ok: false, busy: true };
      return getGreenStatus({ apiFetch: fetchAlmaApi });
    },
    'green.toggle': async (input) => {
      if (greenBusy) return { ok: false, busy: true };
      greenBusy = true;
      try {
        return await toggleGreenMode({ enabled: Boolean(input?.enabled) }, { apiFetch: fetchAlmaApi });
      } finally {
        greenBusy = false;
      }
    },
    'green.saveConfig': async (input) => {
      if (greenBusy) return { ok: false, busy: true };
      greenBusy = true;
      try {
        return await saveGreenConfig(input || {}, { apiFetch: fetchAlmaApi });
      } finally {
        greenBusy = false;
      }
    },
    'green.saveRestore': async (input) => {
      if (greenBusy) return { ok: false, busy: true };
      greenBusy = true;
      try {
        return await saveGreenRestore(input || {}, { apiFetch: fetchAlmaApi });
      } finally {
        greenBusy = false;
      }
    },
    'watchdog.status': async () => watchdogService.status(),
    'watchdog.toggle': async (input) => watchdogService.toggle(Boolean(input?.enabled)),
    'watchdog.runNow': async () => watchdogService.runNow(),
    'watchdog.saveConfig': async (input) => watchdogService.saveConfig(input),
    'watchdog.openLog': async () => watchdogService.openLog(),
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
      const hostTheme = await fetchHostThemeStyle();
      panel.postMessage({ type: 'init', storage: kv, colorScheme: hostTheme.colorScheme, themeStyle: hostTheme.style });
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
    lastAlmaActivatedAt = Date.now();
    void refreshHerdrCatalog();
    if (nextId !== currentActiveThreadId) {
      currentActiveThreadId = nextId;
      invalidateSummaryCache();
      updateStatusBar();
      postEvent('usage.changed', { updatedAt: Date.now() });
      void fetchActiveThreadContext(nextId).then(() => {
        if (disposed || currentActiveThreadId !== nextId) return;
        invalidateSummaryCache();
        updateStatusBar();
        postEvent('usage.changed', { updatedAt: Date.now() });
      });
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
    setTimeout(async () => {
      const hostTheme = await fetchHostThemeStyle();
      postEvent('alma.theme.changed', { colorScheme: hostTheme.colorScheme || colorScheme, themeStyle: hostTheme.style });
    }, 150);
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
  void refreshHerdrCatalog();
  initialScanTimer = setTimeout(() => {
    initialScanTimer = null;
    void runScan(true, false);
  }, 50);

  context.logger?.info?.(`OhMyAlma v1.1.0 activated (cache: ${cacheDir}, cachedRecords: ${scanner.getRecords().length})`);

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
      todayItem?.dispose?.();
      waterItem?.dispose?.();
      panel?.dispose?.();
    },
  };
}
