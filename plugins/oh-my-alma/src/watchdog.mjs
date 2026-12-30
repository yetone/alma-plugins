// OhMyAlma — room-watchdog 内嵌调度器（零 LLM Token、零新权限）
// 把原独立插件 room-watchdog 的递归 setTimeout 调度、配置读写、python3 兜底与快照写入
// 合并进主插件；通过环境变量把范围根目录 / 目标房间 / Alma API 等注入 room-watchdog.py。
import { spawn as nodeSpawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const WATCHDOG_PLUGIN_ID = 'room-watchdog';
// 快照里的归属插件：巡检已并入主插件 oh-my-alma（日志前缀仍沿用 room-watchdog 便于区分）
export const WATCHDOG_STATE_PLUGIN_ID = 'oh-my-alma';
export const WATCHDOG_LOG_LIMIT = 20;
export const WATCHDOG_SNAPSHOT_FIELDS = [
  'pluginId', 'enabled', 'paused', 'running', 'cycles', 'lastRunAt',
  'lastExitCode', 'lastDurationMs', 'lastError', 'scriptPath', 'python',
  'launchAgentActive', 'config', 'targetRooms',
];

export const WATCHDOG_DEFAULT_CONFIG = {
  enabled: true,
  intervalSec: 120,
  silenceSec: 720,
  cooldownSec: 1800,
  maxWakes: 2,
  // 范围根目录与房间列表均因环境而异，仓库默认留空；rooms 为空数组 = 巡检全部群聊房间
  scopeRoots: [],
  rooms: [],
  // B-lite 汇报转发兜底：默认关闭
  reportGuard: false,
};

export const WATCHDOG_CONFIG_LIMITS = {
  intervalSec: { min: 30, max: 3600 },
  silenceSec: { min: 60, max: 86400 },
  cooldownSec: { min: 0, max: 86400 },
  maxWakes: { min: 1, max: 10 },
};

export const WATCHDOG_ROOM_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;
const NUMERIC_CONFIG_KEYS = ['intervalSec', 'silenceSec', 'cooldownSec', 'maxWakes'];

const DEFAULT_FIRST_DELAY_MS = 15000;
const DEFAULT_RUN_TIMEOUT_MS = 90000;
const KILL_GRACE_MS = 3000;
const STDERR_SUMMARY_MAX = 500;
const TARGET_LIST_MAX = 50;
const WATCHDOG_RESULT_PREFIX = 'WATCHDOG_RESULT ';

// ===== B-lite 汇报转发兜底 =====
const REPORT_GUARD_MIN_AGE_MS = 180_000;
const REPORT_GUARD_MAX_AGE_MS = 900_000;
const REPORT_GUARD_FORWARD_LOOKBACK_MS = 60_000;
const REPORT_GUARD_COOLDOWN_MS = 900_000;
const REPORT_GUARD_SEEN_LIMIT = 200;
const ROOM_LANE_TITLE_PREFIX = 'Room lane · ';

function reportGuardMessageList(resp) {
  if (Array.isArray(resp)) return resp;
  if (resp && Array.isArray(resp.messages)) return resp.messages;
  return [];
}

function parseReportGuardEntry(raw) {
  const msg = raw?.message && typeof raw.message === 'object' ? raw.message : raw;
  const role = String(msg?.role || raw?.role || '');
  const parts = Array.isArray(msg?.parts) ? msg.parts : (Array.isArray(raw?.parts) ? raw.parts : []);
  const text = parts
    .filter(p => p && p.type === 'text' && typeof p.text === 'string')
    .map(p => p.text)
    .join('\n')
    .trim();
  const tsRaw = raw?.timestamp || raw?.createdAt || msg?.timestamp || msg?.createdAt || '';
  const ts = Date.parse(String(tsRaw));
  const meta = raw?.metadata && typeof raw.metadata === 'object'
    ? raw.metadata
    : (msg?.metadata && typeof msg.metadata === 'object' ? msg.metadata : {});
  const botAuthor = meta?.botAuthor && typeof meta.botAuthor === 'object' ? meta.botAuthor : {};
  const id = String(raw?.id || msg?.id || '').trim();
  return {
    id,
    role,
    text,
    ts,
    botSlug: String(botAuthor.slug || '').trim(),
    botId: String(botAuthor.botId || '').trim(),
  };
}

const PATH_EXTRA = [
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  '/opt/homebrew/bin',
  '/usr/local/bin',
  join(homedir(), '.local', 'bin'),
];

function clampInt(v, min, max) {
  return Math.min(max, Math.max(min, Math.floor(v)));
}

function envNumber(name) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function envInt(name, def) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : def;
}

function asAbsolutePathList(raw) {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\r\n:]+/)
      : null;
  if (!items) return null;
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!isAbsolutePath(trimmed)) return null;
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function asRoomIdList(raw) {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : null;
  if (!items) return null;
  const out = [];
  for (const item of items) {
    if (typeof item !== 'string') return null;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!WATCHDOG_ROOM_ID_RE.test(trimmed)) return null;
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function isAbsolutePath(p) {
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
}

/** 宽松归一化：越界钳制、缺失回退（用于 status 兜底读取配置文件） */
export function normalizeWatchdogConfig(raw, defaults = WATCHDOG_DEFAULT_CONFIG) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const key of NUMERIC_CONFIG_KEYS) {
    const v = Number(src[key]);
    const { min, max } = WATCHDOG_CONFIG_LIMITS[key];
    out[key] = src[key] === undefined || src[key] === null || src[key] === '' || !Number.isFinite(v)
      ? defaults[key]
      : Math.min(max, Math.max(min, Math.round(v)));
  }
  out.enabled = typeof src.enabled === 'boolean' ? src.enabled : defaults.enabled;
  out.reportGuard = typeof src.reportGuard === 'boolean' ? src.reportGuard : defaults.reportGuard;
  const scopeParsed = src.scopeRoots === undefined ? null : asAbsolutePathList(src.scopeRoots);
  out.scopeRoots = scopeParsed === null ? [...defaults.scopeRoots] : scopeParsed;
  const roomsParsed = src.rooms === undefined ? null : asRoomIdList(src.rooms);
  out.rooms = roomsParsed === null ? [...defaults.rooms] : roomsParsed;
  return {
    enabled: out.enabled,
    intervalSec: out.intervalSec,
    silenceSec: out.silenceSec,
    cooldownSec: out.cooldownSec,
    maxWakes: out.maxWakes,
    scopeRoots: out.scopeRoots,
    rooms: out.rooms,
    reportGuard: out.reportGuard,
  };
}

/** 严格校验：越界/非数字/非法路径/非法房间 ID 直接拒绝，整数强制取整（用于保存配置） */
export function validateWatchdogConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'config must be an object' };
  }
  const out = {};
  for (const key of NUMERIC_CONFIG_KEYS) {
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
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    return { ok: false, error: 'enabled must be a boolean' };
  }
  out.enabled = raw.enabled === undefined ? true : raw.enabled;
  if (raw.reportGuard !== undefined && typeof raw.reportGuard !== 'boolean') {
    return { ok: false, error: 'reportGuard must be a boolean' };
  }
  out.reportGuard = raw.reportGuard === undefined ? false : raw.reportGuard;

  if (raw.scopeRoots !== undefined) {
    const scope = asAbsolutePathList(raw.scopeRoots);
    if (scope === null) {
      return { ok: false, error: 'scopeRoots must be an array of absolute paths' };
    }
    out.scopeRoots = scope;
  } else {
    out.scopeRoots = [];
  }

  if (raw.rooms !== undefined) {
    const rooms = asRoomIdList(raw.rooms);
    if (rooms === null) {
      return { ok: false, error: 'rooms must be an array of room IDs matching /^[A-Za-z0-9_-]{6,64}$/' };
    }
    out.rooms = rooms;
  } else {
    out.rooms = [];
  }

  return {
    ok: true,
    config: {
      enabled: out.enabled,
      intervalSec: out.intervalSec,
      silenceSec: out.silenceSec,
      cooldownSec: out.cooldownSec,
      maxWakes: out.maxWakes,
      scopeRoots: out.scopeRoots,
      rooms: out.rooms,
      reportGuard: out.reportGuard,
    },
  };
}

export function pickWatchdogSnapshot(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const nested = src.state && typeof src.state === 'object' && !Array.isArray(src.state) ? src.state : {};
  const out = {};
  for (const key of WATCHDOG_SNAPSHOT_FIELDS) {
    if (src[key] !== undefined) out[key] = src[key];
    else if (nested[key] !== undefined) out[key] = nested[key];
  }
  return out;
}

export function classifyWatchdogState(input) {
  const v = input || {};
  if (!v.installed) return 'missing';
  if (!v.enabled) return 'disabled';
  if (v.lastError || (typeof v.lastExitCode === 'number' && v.lastExitCode !== 0)) return 'error';
  if (v.paused) return 'paused';
  if (v.running) return 'running';
  return 'on';
}

export function parseWatchdogLog(text, limit = WATCHDOG_LOG_LIMIT) {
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

/** 群聊判定白名单：mode=group 且成员 >= 2；未知 mode 默认跳过（宁可不巡，也不误巡私聊） */
export function isGroupRoom(r) {
  if (!r || typeof r !== 'object') return false;
  return r.mode === 'group' && Array.isArray(r.members) && r.members.length >= 2;
}

/** 只保留群聊房间并映射为面板所需的精简字段（带 memberCount） */
export function filterGroupRooms(rooms) {
  const list = Array.isArray(rooms) ? rooms : [];
  const out = [];
  for (const r of list) {
    if (!isGroupRoom(r)) continue;
    const id = String(r.threadId || r.id || '').trim();
    if (!id) continue;
    out.push({
      id,
      title: String(r.title || id),
      memberCount: r.members.length,
      paused: Boolean(r.paused),
    });
  }
  return out;
}

/**
 * 解析 room-watchdog.py 的 stdout 机器行：
 *   WATCHDOG_RESULT {"rooms":{"mode":"all","count":1,"targets":[...],"skipped":[...]}}
 * 取最后一条；无该行 → { ok:false, missing:true }；JSON 损坏 → { ok:false, error }。
 */
export function parseWatchdogResult(stdout) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  let line = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith(WATCHDOG_RESULT_PREFIX)) {
      line = lines[i];
      break;
    }
  }
  if (!line) return { ok: false, missing: true, result: null };
  let parsed;
  try {
    parsed = JSON.parse(line.slice(WATCHDOG_RESULT_PREFIX.length));
  } catch (err) {
    return { ok: false, missing: false, error: err?.message || String(err), result: null };
  }
  const rooms = parsed && typeof parsed === 'object' ? parsed.rooms : null;
  if (!rooms || typeof rooms !== 'object' || Array.isArray(rooms)) {
    return { ok: false, missing: false, error: 'missing rooms object', result: null };
  }
  const mode = rooms.mode === 'selected' ? 'selected' : 'all';
  const targets = (Array.isArray(rooms.targets) ? rooms.targets : []).map(String).slice(0, TARGET_LIST_MAX);
  const skipped = (Array.isArray(rooms.skipped) ? rooms.skipped : []).map(String).slice(0, TARGET_LIST_MAX);
  const countRaw = Number(rooms.count);
  const count = Number.isFinite(countRaw) ? Math.max(0, Math.floor(countRaw)) : targets.length;
  return { ok: true, missing: false, result: { mode, count, targets, skipped } };
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLocalTimestamp(d = new Date()) {
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  );
}

function localIsoString(d = new Date()) {
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? '+' : '-';
  const abs = Math.abs(offMin);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19);
  return `${local}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

function summarizeStderr(text) {
  const cleaned = String(text || '')
    .replace(/[\r\n\t]+/g, ' | ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > STDERR_SUMMARY_MAX
    ? `${cleaned.slice(0, STDERR_SUMMARY_MAX)}…`
    : cleaned;
}

function envDefaults() {
  const intervalEnv = envNumber('ROOM_WATCHDOG_INTERVAL_MS');
  const roomsEnv = process.env.WATCHDOG_ROOM_IDS;
  const scopeEnv = process.env.WATCHDOG_SCOPE_ROOTS;
  const raw = {
    intervalSec: intervalEnv !== undefined ? intervalEnv / 1000 : WATCHDOG_DEFAULT_CONFIG.intervalSec,
    silenceSec: envNumber('WATCHDOG_SILENCE_SEC') ?? WATCHDOG_DEFAULT_CONFIG.silenceSec,
    cooldownSec: envNumber('WATCHDOG_COOLDOWN_SEC') ?? WATCHDOG_DEFAULT_CONFIG.cooldownSec,
    maxWakes: envNumber('WATCHDOG_MAX_WAKES') ?? WATCHDOG_DEFAULT_CONFIG.maxWakes,
    scopeRoots: scopeEnv ? scopeEnv.split(':').map(s => s.trim()).filter(Boolean) : WATCHDOG_DEFAULT_CONFIG.scopeRoots,
    rooms: roomsEnv ? roomsEnv.split(',').map(s => s.trim()).filter(Boolean) : WATCHDOG_DEFAULT_CONFIG.rooms,
  };
  return normalizeWatchdogConfig(raw, WATCHDOG_DEFAULT_CONFIG);
}

/**
 * room-watchdog 内嵌服务（原独立插件 main.ts 的调度器迁移）：
 * - 递归 setTimeout 调度（首跑 15s，默认间隔 120s，可在面板设置并即时重排）；
 * - 配置文件 > 环境变量 > 默认值；原子写盘；越界/非法值拒绝保存；
 * - 每轮 spawn python3 room-watchdog.py（90s 超时，SIGTERM → SIGKILL，spawn error 释放锁）；
 * - 解析 stdout 的 WATCHDOG_RESULT 行写入快照 targetRooms；
 * - 状态快照写 ~/.config/alma/room-watchdog-plugin-state.json，日志写 logs/room-watchdog-plugin.log。
 */
export function createWatchdogService(deps = {}) {
  const home = deps.home || homedir();
  const apiFetch = deps.apiFetch || defaultApiFetch();
  const spawnFn = deps.spawn || nodeSpawn;
  const platform = deps.platform || process.platform;
  const ctx = deps.context || {};
  const logger = ctx?.logger || {};

  const base = join(home, '.config', 'alma');
  const paths = {
    statePath: join(base, 'room-watchdog-plugin-state.json'),
    configPath: join(base, 'room-watchdog-config.json'),
    logPaths: [
      join(base, 'logs', 'room-watchdog-plugin.log'),
      join(base, 'logs', 'room-watchdog.log'),
    ],
    launchAgentPlist: join(home, 'Library', 'LaunchAgents', 'com.alma.room-watchdog.plist'),
    pluginsDir: join(base, 'plugins'),
  };

  const firstDelayMs = envInt('ROOM_WATCHDOG_FIRST_DELAY_MS', DEFAULT_FIRST_DELAY_MS);
  const runTimeoutMs = envInt('ROOM_WATCHDOG_RUN_TIMEOUT_MS', DEFAULT_RUN_TIMEOUT_MS);

  function warn(msg) {
    try { logger.warn?.(msg); } catch { /* ignore */ }
  }
  function info(msg) {
    try { logger.info?.(msg); } catch { /* ignore */ }
  }
  function errorLog(msg) {
    try { logger.error?.(msg); } catch { /* ignore */ }
  }

  function detectLaunchAgent() {
    try { return existsSync(paths.launchAgentPlist); } catch { return false; }
  }

  function appendLog(line) {
    try {
      mkdirSync(dirname(paths.logPaths[0]), { recursive: true });
      appendFileSync(paths.logPaths[0], `${formatLocalTimestamp()} ${line}\n`, 'utf8');
    } catch {
      /* 日志写入失败不能影响巡检调度 */
    }
  }

  function readLogTail(lines) {
    for (const p of paths.logPaths) {
      if (!existsSync(p)) continue;
      try {
        const content = readFileSync(p, 'utf8');
        const all = content.split('\n').filter(l => l.length > 0);
        if (all.length > 0) return { logPath: p, lines: all.slice(-lines) };
      } catch { /* ignore */ }
    }
    return { logPath: paths.logPaths[0], lines: [] };
  }

  function resolveScriptPath() {
    if (deps.scriptPath) return deps.scriptPath;
    const candidates = [];
    const envScript = process.env.ROOM_WATCHDOG_SCRIPT;
    if (envScript) candidates.push(envScript);
    if (ctx?.extensionPath) candidates.push(join(ctx.extensionPath, 'room-watchdog.py'));
    try {
      let here = decodeURIComponent(new URL(import.meta.url).pathname);
      if (/^\/[A-Za-z]:\//.test(here)) here = here.slice(1);
      candidates.push(join(dirname(here), '..', 'room-watchdog.py'));
    } catch { /* import.meta.url 不可用时跳过兜底 */ }
    for (const c of candidates) {
      try {
        if (existsSync(c)) return c;
      } catch { /* ignore */ }
    }
    return candidates[0] || join(home, '.config', 'alma', 'plugins', 'oh-my-alma', 'room-watchdog.py');
  }

  function resolvePython() {
    if (deps.python) return deps.python;
    const envPy = process.env.ROOM_WATCHDOG_PYTHON;
    if (envPy) return envPy;
    const candidates = [
      '/usr/bin/python3',
      '/opt/homebrew/bin/python3',
      '/usr/local/bin/python3',
      join(home, '.local', 'bin', 'python3'),
    ];
    for (const c of candidates) {
      try {
        if (existsSync(c)) return c;
      } catch { /* ignore */ }
    }
    return 'python3';
  }

  const scriptPath = resolveScriptPath();
  const python = resolvePython();

  function loadConfig() {
    const baseCfg = envDefaults();
    let text;
    try {
      if (!existsSync(paths.configPath)) return baseCfg;
      text = readFileSync(paths.configPath, 'utf8');
    } catch (err) {
      warn(`[${WATCHDOG_PLUGIN_ID}] config read failed, using defaults: ${err?.message ?? err}`);
      return baseCfg;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      warn(`[${WATCHDOG_PLUGIN_ID}] config JSON invalid, using defaults: ${err?.message ?? err}`);
      return baseCfg;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      warn(`[${WATCHDOG_PLUGIN_ID}] config root is not an object, using defaults`);
      return baseCfg;
    }
    return normalizeWatchdogConfig(parsed, baseCfg);
  }

  let cfg = loadConfig();

  function writeConfigAtomic(config) {
    let tmp = '';
    try {
      mkdirSync(dirname(paths.configPath), { recursive: true });
      tmp = `${paths.configPath}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
      renameSync(tmp, paths.configPath);
      return { ok: true };
    } catch (err) {
      if (tmp) {
        try { unlinkSync(tmp); } catch { /* ignore */ }
      }
      return { ok: false, error: `write config failed: ${err?.message ?? err}` };
    }
  }

  function buildChildEnv(config) {
    const current = (process.env.PATH || '').split(':').filter(Boolean);
    const merged = [...current];
    for (const p of PATH_EXTRA) {
      if (!merged.includes(p)) merged.push(p);
    }
    const scopeRoots = [...config.scopeRoots];
    // 自动追加本地插件目录（仅当用户已配置范围根目录时；为空则保持空串让 py 打 warn 并不过滤）
    if (scopeRoots.length > 0 && !scopeRoots.includes(paths.pluginsDir)) {
      scopeRoots.push(paths.pluginsDir);
    }
    const nativeLog = process.env.WATCHDOG_NATIVE_LOG !== undefined
      ? process.env.WATCHDOG_NATIVE_LOG
      : platform === 'darwin'
        ? join(home, 'Library', 'Application Support', 'alma', 'logs', 'native.log')
        : '';
    return {
      ...process.env,
      PATH: merged.join(':'),
      WATCHDOG_SILENCE_SEC: String(config.silenceSec),
      WATCHDOG_COOLDOWN_SEC: String(config.cooldownSec),
      WATCHDOG_MAX_WAKES: String(config.maxWakes),
      WATCHDOG_SCOPE_ROOTS: scopeRoots.join(':'),
      WATCHDOG_ROOM_IDS: config.rooms.join(','),
      WATCHDOG_ALMA_API: process.env.WATCHDOG_ALMA_API || `http://127.0.0.1:${process.env.ALMA_PORT || '23001'}/api`,
      WATCHDOG_NATIVE_LOG: nativeLog,
      WATCHDOG_ALMA_DB: process.env.WATCHDOG_ALMA_DB || join(home, 'Library', 'Application Support', 'alma', 'chat_threads.db'),
    };
  }

  const state = {
    pluginId: WATCHDOG_STATE_PLUGIN_ID,
    enabled: cfg.enabled,
    paused: false,
    running: false,
    cycles: 0,
    lastRunAt: null,
    lastExitCode: null,
    lastDurationMs: null,
    lastError: null,
    scriptPath,
    python,
    launchAgentActive: detectLaunchAgent(),
    targetRooms: null,
    // B-lite 去重与冷却（持久化在 state 文件）
    unforwardedSeen: [],
    lastRemindAt: {},
  };

  // 恢复上次快照里的统计字段；运行态以本次进程为准
  try {
    if (existsSync(paths.statePath)) {
      const prev = JSON.parse(readFileSync(paths.statePath, 'utf8'));
      if (prev && typeof prev === 'object') {
        if (typeof prev.cycles === 'number' && prev.cycles >= 0) state.cycles = prev.cycles;
        if (typeof prev.lastRunAt === 'string' || prev.lastRunAt === null) state.lastRunAt = prev.lastRunAt ?? null;
        if (typeof prev.lastExitCode === 'number' || prev.lastExitCode === null) state.lastExitCode = prev.lastExitCode ?? null;
        if (typeof prev.lastDurationMs === 'number' || prev.lastDurationMs === null) state.lastDurationMs = prev.lastDurationMs ?? null;
        if (typeof prev.lastError === 'string' || prev.lastError === null) state.lastError = prev.lastError ?? null;
        if (prev.targetRooms && typeof prev.targetRooms === 'object' && !Array.isArray(prev.targetRooms)) {
          state.targetRooms = normalizeTargetRooms(prev.targetRooms);
        }
        if (Array.isArray(prev.unforwardedSeen)) {
          state.unforwardedSeen = prev.unforwardedSeen
            .filter(x => x && typeof x === 'object' && typeof x.key === 'string' && Number.isFinite(Number(x.ts)))
            .map(x => ({ key: x.key, ts: Number(x.ts) }))
            .sort((a, b) => a.ts - b.ts)
            .slice(-REPORT_GUARD_SEEN_LIMIT);
        }
        if (prev.lastRemindAt && typeof prev.lastRemindAt === 'object' && !Array.isArray(prev.lastRemindAt)) {
          const map = {};
          for (const [slug, ts] of Object.entries(prev.lastRemindAt)) {
            if (typeof slug === 'string' && slug && Number.isFinite(Number(ts))) map[slug] = Number(ts);
          }
          state.lastRemindAt = map;
        }
      }
    }
  } catch {
    /* 首次运行或旧快照损坏，用默认值 */
  }

  function normalizeTargetRooms(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const mode = raw.mode === 'selected' ? 'selected' : 'all';
    const targets = (Array.isArray(raw.targets) ? raw.targets : []).map(String).slice(0, TARGET_LIST_MAX);
    const skipped = (Array.isArray(raw.skipped) ? raw.skipped : []).map(String).slice(0, TARGET_LIST_MAX);
    const countRaw = Number(raw.count);
    const count = Number.isFinite(countRaw) ? Math.max(0, Math.floor(countRaw)) : targets.length;
    return { mode, count, targets, skipped };
  }

  function writeState() {
    state.pluginId = WATCHDOG_STATE_PLUGIN_ID;
    state.enabled = cfg.enabled;
    state.running = child !== null;
    state.scriptPath = scriptPath;
    state.python = python;
    state.launchAgentActive = detectLaunchAgent();
    try {
      mkdirSync(dirname(paths.statePath), { recursive: true });
      const tmp = `${paths.statePath}.tmp-${process.pid}-${Date.now()}`;
      writeFileSync(tmp, `${JSON.stringify({ ...state, config: { ...cfg } }, null, 2)}\n`, 'utf8');
      renameSync(tmp, paths.statePath);
    } catch (err) {
      warn(`[${WATCHDOG_PLUGIN_ID}] state write failed: ${err?.message ?? err}`);
    }
  }

  async function fetchLatestMessages(threadId) {
    const first = await apiFetch(`/api/threads/${encodeURIComponent(threadId)}/messages?limit=100&offset=0`);
    if (Array.isArray(first)) return first.slice(-100);
    const total = Number(first?.total) || 0;
    const msgs = reportGuardMessageList(first);
    if (total > msgs.length && total > 0) {
      const offset = Math.max(0, total - 100);
      const tail = await apiFetch(`/api/threads/${encodeURIComponent(threadId)}/messages?limit=100&offset=${offset}`);
      return reportGuardMessageList(tail);
    }
    return msgs;
  }

  /**
   * B-lite 汇报转发兜底（默认关闭，由 cfg.reportGuard 控制）：
   * 每个 bot lane 取最后一条 assistant 文本回复（其后无 user 消息 = 回合结束），
   * 若房间在 [回复ts-60s, now] 内没有该 bot 的发言，则发一条短提醒 @ 它补发。
   * 所有网络错误都吞掉降级，不影响巡检结果与 lastExitCode。
   */
  async function runReportGuard() {
    const now = Date.now();
    try {
      const threadsRaw = await apiFetch('/api/threads');
      const threads = Array.isArray(threadsRaw) ? threadsRaw : (Array.isArray(threadsRaw?.threads) ? threadsRaw.threads : []);
      const laneCandidates = threads.filter(t => String(t?.title || '').startsWith(ROOM_LANE_TITLE_PREFIX));
      if (laneCandidates.length === 0) return { ok: true, reminded: 0 };

      // botId → slug：从 /api/rooms 成员表解析；失败时退回 lane 消息的 botAuthor.slug
      const slugByBotId = new Map();
      try {
        const roomsRaw = await apiFetch('/api/rooms');
        const roomList = Array.isArray(roomsRaw) ? roomsRaw : (Array.isArray(roomsRaw?.rooms) ? roomsRaw.rooms : []);
        for (const room of roomList) {
          for (const m of Array.isArray(room?.members) ? room.members : []) {
            const bid = String(m?.botId || '').trim();
            const slug = String(m?.slug || '').trim();
            if (bid && slug) slugByBotId.set(bid, slug);
          }
        }
      } catch (err) {
        warn(`[${WATCHDOG_PLUGIN_ID}] report-guard rooms lookup failed: ${err?.message ?? err}`);
      }

      for (const t of laneCandidates) {
        const laneId = String(t?.id || '').trim();
        if (!laneId) continue;
        try {
          const detail = await apiFetch(`/api/threads/${encodeURIComponent(laneId)}`);
          const botLane = detail?.metadata?.botLane;
          const roomThread = String(botLane?.roomThreadId || '').trim();
          if (!roomThread) continue;

          const entries = reportGuardMessageList(await fetchLatestMessages(laneId))
            .map(parseReportGuardEntry)
            .filter(e => e.text);
          if (entries.length === 0) continue;
          entries.sort((a, b) => (Number.isFinite(a.ts) ? a.ts : 0) - (Number.isFinite(b.ts) ? b.ts : 0));

          let lastAssistantIdx = -1;
          for (let i = entries.length - 1; i >= 0; i--) {
            if (entries[i].role === 'assistant' && entries[i].text) { lastAssistantIdx = i; break; }
          }
          if (lastAssistantIdx < 0) continue;
          const pendingUser = entries.slice(lastAssistantIdx + 1).some(e => e.role === 'user');
          if (pendingUser) continue; // 回合尚未结束

          const reply = entries[lastAssistantIdx];
          if (!Number.isFinite(reply.ts)) continue;
          const age = now - reply.ts;
          if (age < REPORT_GUARD_MIN_AGE_MS || age > REPORT_GUARD_MAX_AGE_MS) continue;

          const seenKey = `${laneId}:${reply.id || reply.ts}`;
          if (state.unforwardedSeen.some(x => x.key === seenKey)) continue;

          const slug = slugByBotId.get(String(botLane?.botId || '').trim()) || reply.botSlug;
          if (!slug) continue;

          const lastAt = Number(state.lastRemindAt[slug] || 0);
          if (lastAt && now - lastAt < REPORT_GUARD_COOLDOWN_MS) continue;

          let roomRaw;
          try {
            roomRaw = await fetchLatestMessages(roomThread);
          } catch (err) {
            warn(`[${WATCHDOG_PLUGIN_ID}] report-guard room messages failed (${roomThread}): ${err?.message ?? err}`);
            continue;
          }
          const forwarded = reportGuardMessageList(roomRaw)
            .map(parseReportGuardEntry)
            .some(e => e.botSlug === slug && Number.isFinite(e.ts) && e.ts >= reply.ts - REPORT_GUARD_FORWARD_LOOKBACK_MS && e.ts <= now);
          if (forwarded) continue;

          // 只提醒，绝不复制汇报正文
          const reminder = `@${slug} 你上一条子线程汇报没有转发到房间，请用 \`alma room post ${roomThread} "<正文>"\` 补发。`;
          await apiFetch(`/api/rooms/${encodeURIComponent(roomThread)}/post`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: reminder }),
          });
          state.unforwardedSeen.push({ key: seenKey, ts: now });
          state.unforwardedSeen.sort((a, b) => a.ts - b.ts);
          if (state.unforwardedSeen.length > REPORT_GUARD_SEEN_LIMIT) {
            state.unforwardedSeen = state.unforwardedSeen.slice(-REPORT_GUARD_SEEN_LIMIT);
          }
          state.lastRemindAt[slug] = now;
          writeState();
          appendLog(`report-guard reminded @${slug} in room ${roomThread} lane=${laneId} msg=${reply.id || reply.ts}`);
          // 每轮最多发 1 条提醒
          return { ok: true, reminded: 1 };
        } catch (err) {
          warn(`[${WATCHDOG_PLUGIN_ID}] report-guard lane ${laneId} failed: ${err?.message ?? err}`);
        }
      }
    } catch (err) {
      warn(`[${WATCHDOG_PLUGIN_ID}] report-guard failed: ${err?.message ?? err}`);
      return { ok: false, reminded: 0, error: err?.message ?? String(err) };
    }
    return { ok: true, reminded: 0 };
  }

  let child = null;
  let guardPromise = null;
  let runTimer = null;
  let killTimer = null;
  let scheduleTimer = null;
  let disposed = false;
  let activated = false;
  let settled = false;
  let timedOut = false;
  let idleResolvers = [];

  function clearRunTimers() {
    if (runTimer) { clearTimeout(runTimer); runTimer = null; }
    if (killTimer) { clearTimeout(killTimer); killTimer = null; }
  }

  function clearSchedule() {
    if (scheduleTimer) { clearTimeout(scheduleTimer); scheduleTimer = null; }
  }

  function settleIdle() {
    const list = idleResolvers;
    idleResolvers = [];
    for (const resolve of list) resolve();
  }

  // 递归 setTimeout：每轮触发后按当前 intervalSec 重排；停用/销毁时不启动定时器
  function armSchedule(ms) {
    clearSchedule();
    if (disposed || !cfg.enabled || state.paused) return;
    const delay = Number.isFinite(ms) && ms > 0 ? ms : cfg.intervalSec * 1000;
    scheduleTimer = setTimeout(() => {
      scheduleTimer = null;
      if (disposed || !cfg.enabled || state.paused) return;
      startRun('schedule');
      armSchedule(cfg.intervalSec * 1000);
    }, delay);
    scheduleTimer.unref?.();
  }

  function finish(exitCode, signal, error, durationMs, stderrText, stdoutText, forceKill = true) {
    if (settled) return;
    settled = true;
    clearRunTimers();
    const proc = child;
    child = null;
    if (forceKill && proc && proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }

    state.cycles += 1;
    state.lastRunAt = localIsoString(new Date());
    state.lastExitCode = exitCode;
    state.lastDurationMs = durationMs;
    state.lastError = error;

    const parsed = parseWatchdogResult(stdoutText);
    if (parsed.ok) {
      state.targetRooms = parsed.result;
    } else {
      state.targetRooms = null;
      if (!parsed.missing) {
        appendLog(`warn: WATCHDOG_RESULT parse failed: ${parsed.error}`);
        warn(`[${WATCHDOG_PLUGIN_ID}] WATCHDOG_RESULT parse failed: ${parsed.error}`);
      }
    }
    writeState();

    const stderrSummary = summarizeStderr(stderrText);
    const parts = [
      `run end exit=${exitCode === null ? 'null' : exitCode}`,
      `signal=${signal ?? '-'}`,
      `duration=${durationMs}ms`,
    ];
    if (timedOut) parts.push('timeout=true');
    if (error) parts.push(`error=${summarizeStderr(error)}`);
    parts.push(`stderr=${stderrSummary || '-'}`);
    appendLog(parts.join(' '));

    if (error) {
      if (String(error).startsWith('spawn error')) {
        errorLog(`[${WATCHDOG_PLUGIN_ID}] ${parts.join(' ')}`);
      } else {
        warn(`[${WATCHDOG_PLUGIN_ID}] ${parts.join(' ')}`);
      }
    } else {
      info(`[${WATCHDOG_PLUGIN_ID}] exit=${exitCode} duration=${durationMs}ms`);
    }
    settleIdle();
    // 每轮结束按当前 intervalSec 重排（停用/销毁时不启动）
    if (!disposed && cfg.enabled && !state.paused) armSchedule(cfg.intervalSec * 1000);
  }

  function startRun(trigger) {
    if (disposed) return false;
    if (child !== null) return false;

    settled = false;
    timedOut = false;
    const startedAt = Date.now();
    appendLog(`run start trigger=${trigger} python=${python} script=${scriptPath}`);
    state.lastRunAt = localIsoString(new Date(startedAt));
    writeState();

    let stdoutBuf = '';
    let stderrBuf = '';
    const appendCapped = (cur, chunk) => (cur + chunk).slice(-STDERR_SUMMARY_MAX * 8);

    let proc;
    try {
      proc = spawnFn(python, [scriptPath], {
        env: buildChildEnv(cfg),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish(null, null, `spawn error: ${err?.message ?? err}`, Date.now() - startedAt, '', '');
      return true;
    }
    if (!proc || typeof proc.on !== 'function') {
      finish(null, null, 'spawn error: invalid child process', Date.now() - startedAt, '', '');
      return true;
    }
    child = proc;
    // B-lite：spawn python 之后并行跑汇报转发兜底，失败静默降级，不阻塞巡检
    if (cfg.reportGuard) {
      const p = runReportGuard()
        .catch(err => { warn(`[${WATCHDOG_PLUGIN_ID}] report-guard error: ${err?.message ?? err}`); })
        .finally(() => { if (guardPromise === p) guardPromise = null; });
      guardPromise = p;
    }

    proc.stdout?.on?.('data', d => { stdoutBuf = appendCapped(stdoutBuf, String(d)); });
    proc.stderr?.on?.('data', d => { stderrBuf = appendCapped(stderrBuf, String(d)); });

    proc.on('error', err => {
      // 必须释放锁：ENOENT 等 spawn 错误不会触发 close
      finish(null, null, `spawn error: ${err?.message ?? err}`, Date.now() - startedAt, stderrBuf, stdoutBuf);
    });

    proc.on('close', (code, signal) => {
      const duration = Date.now() - startedAt;
      if (settled) return;
      let error = null;
      if (timedOut) {
        error = `timeout after ${runTimeoutMs}ms${signal ? ` (signal ${signal})` : ''}`;
      } else if (signal) {
        error = `terminated by signal ${signal}`;
      } else if (code !== 0) {
        const s = summarizeStderr(stderrBuf);
        error = `exit code ${code}${s ? `: ${s}` : ''}`;
      }
      finish(code, signal, error, duration, stderrBuf, stdoutBuf);
    });

    runTimer = setTimeout(() => {
      if (settled || !child) return;
      timedOut = true;
      appendLog(`run timeout after ${runTimeoutMs}ms, sending SIGTERM`);
      warn(`[${WATCHDOG_PLUGIN_ID}] timeout after ${runTimeoutMs}ms, sending SIGTERM`);
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        if (settled || !child) return;
        appendLog(`run still alive ${KILL_GRACE_MS}ms after SIGTERM, sending SIGKILL`);
        warn(`[${WATCHDOG_PLUGIN_ID}] still alive after SIGTERM, sending SIGKILL`);
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        finish(null, 'SIGKILL', `timeout after ${runTimeoutMs}ms; SIGKILL after ${KILL_GRACE_MS}ms`, Date.now() - startedAt, stderrBuf, stdoutBuf);
      }, KILL_GRACE_MS);
      killTimer.unref?.();
    }, runTimeoutMs);
    runTimer.unref?.();

    return true;
  }

  function snapshot() {
    state.running = child !== null;
    return {
      pluginId: WATCHDOG_STATE_PLUGIN_ID,
      enabled: cfg.enabled,
      paused: state.paused,
      running: state.running,
      cycles: state.cycles,
      lastRunAt: state.lastRunAt,
      lastExitCode: state.lastExitCode,
      lastDurationMs: state.lastDurationMs,
      lastError: state.lastError,
      scriptPath,
      python,
      launchAgentActive: detectLaunchAgent(),
      config: {
        enabled: cfg.enabled,
        intervalSec: cfg.intervalSec,
        silenceSec: cfg.silenceSec,
        cooldownSec: cfg.cooldownSec,
        maxWakes: cfg.maxWakes,
        scopeRoots: [...cfg.scopeRoots],
        rooms: [...cfg.rooms],
        reportGuard: cfg.reportGuard,
      },
      targetRooms: state.targetRooms ? { ...state.targetRooms, targets: [...state.targetRooms.targets], skipped: [...state.targetRooms.skipped] } : null,
    };
  }

  async function status() {
    const snap = snapshot();
    const tail = readLogTail(WATCHDOG_LOG_LIMIT);
    const installed = true;
    const enabled = snap.enabled;
    const stateName = classifyWatchdogState({
      installed,
      enabled,
      paused: snap.paused,
      running: snap.running,
      lastError: snap.lastError,
      lastExitCode: snap.lastExitCode,
    });
    return {
      ok: true,
      ...snap,
      installed,
      state: stateName,
      logPath: tail.logPath,
      logLines: parseWatchdogLog(tail.lines.join('\n'), WATCHDOG_LOG_LIMIT),
      commandAvailable: true,
      degraded: false,
      pluginFound: true,
      errors: [],
    };
  }

  async function saveConfig(input) {
    const checked = validateWatchdogConfig(input);
    if (!checked.ok) return { ok: false, error: checked.error || 'invalid config' };
    const written = writeConfigAtomic(checked.config);
    if (!written.ok) return { ok: false, error: written.error };
    cfg = { ...checked.config };
    state.enabled = cfg.enabled;
    if (!cfg.enabled) clearSchedule();
    else if (!disposed && !state.paused) armSchedule(cfg.intervalSec * 1000);
    writeState();
    appendLog(`config saved interval=${cfg.intervalSec}s silence=${cfg.silenceSec}s cooldown=${cfg.cooldownSec}s maxWakes=${cfg.maxWakes} enabled=${cfg.enabled} reportGuard=${cfg.reportGuard} rooms=${cfg.rooms.length ? cfg.rooms.join(',') : 'all'} scopeRoots=${cfg.scopeRoots.length}`);
    info(`[${WATCHDOG_PLUGIN_ID}] config saved interval=${cfg.intervalSec}s`);
    return { ok: true, config: { ...cfg } };
  }

  async function toggle(enabled) {
    const want = Boolean(enabled);
    const res = await saveConfig({ ...cfg, enabled: want });
    if (!res.ok) return { ok: false, error: res.error };
    if (!want) clearSchedule();
    else if (!disposed && !state.paused) armSchedule(firstDelayMs);
    const st = await status();
    return { ok: true, enabled: want, action: want ? 'enable' : 'disable', status: st };
  }

  async function runNow() {
    const started = startRun('manual');
    return { ok: true, started, status: started ? await status() : await status() };
  }

  async function openLog() {
    const p = paths.logPaths.find(x => existsSync(x)) || paths.logPaths[0];
    if (platform === 'darwin') {
      try {
        const proc = spawnFn('open', [p], { detached: true, stdio: 'ignore' });
        proc?.unref?.();
        return { ok: true, path: p };
      } catch (err) {
        return { ok: false, path: p, error: err?.message || String(err) };
      }
    }
    const openExternal = typeof ctx.ui?.openExternal === 'function' ? ctx.ui.openExternal.bind(ctx.ui) : null;
    if (!openExternal) return { ok: false, path: p, error: `unsupported platform: ${platform}` };
    try {
      const opened = await openExternal(pathToFileURL(p).href);
      return opened === false ? { ok: false, path: p, error: 'openExternal returned false' } : { ok: true, path: p };
    } catch (err) {
      return { ok: false, path: p, error: err?.message || String(err) };
    }
  }

  async function rooms() {
    let payload;
    try {
      payload = await apiFetch('/api/rooms');
    } catch (err) {
      return { ok: false, error: err?.message || String(err), rooms: [] };
    }
    const list = Array.isArray(payload) ? payload : Array.isArray(payload?.rooms) ? payload.rooms : [];
    return { ok: true, rooms: filterGroupRooms(list) };
  }

  function activate() {
    if (activated) return;
    activated = true;
    writeState();
    appendLog(`plugin activated python=${python} script=${scriptPath} firstDelay=${firstDelayMs}ms interval=${cfg.intervalSec}s timeout=${runTimeoutMs}ms`);
    info(`[${WATCHDOG_PLUGIN_ID}] activated script=${scriptPath} python=${python} firstDelay=${firstDelayMs}ms interval=${cfg.intervalSec}s timeout=${runTimeoutMs}ms`);
    if (cfg.enabled && !state.paused) armSchedule(firstDelayMs);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearSchedule();
    clearRunTimers();
    const proc = child;
    if (proc) {
      try { proc.kill('SIGTERM'); } catch { /* ignore */ }
      // 同步释放锁并落盘，避免快照停留在 running=true
      finish(null, 'SIGTERM', 'plugin disposed', state.lastDurationMs ?? 0, '', '', false);
      if (proc.exitCode === null && proc.signalCode === null) {
        const t = setTimeout(() => {
          try { proc.kill('SIGKILL'); } catch { /* ignore */ }
        }, KILL_GRACE_MS);
        t.unref?.();
      }
    }
    writeState();
    appendLog('plugin deactivated');
    info(`[${WATCHDOG_PLUGIN_ID}] deactivated`);
    settleIdle();
  }

  /** 等待当前子进程结束（无子进程时立即 resolve）；主要供测试与外部同步使用 */
  function whenIdle() {
    const waitChild = child === null ? Promise.resolve() : new Promise(resolve => idleResolvers.push(resolve));
    return waitChild.then(async () => {
      const p = guardPromise;
      if (p) { try { await p; } catch { /* ignore */ } }
    });
  }

  return {
    paths,
    activate,
    dispose,
    whenIdle,
    status,
    toggle,
    runNow,
    saveConfig,
    openLog,
    rooms,
    getSnapshot: snapshot,
    buildChildEnv: () => buildChildEnv(cfg),
    getConfig: () => ({ ...cfg }),
  };
}

function defaultApiFetch() {
  const base = `http://127.0.0.1:${process.env.ALMA_PORT || '23001'}`;
  return async (path, init) => {
    const res = await fetch(`${base}${path}`, init);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${typeof data === 'string' ? data : JSON.stringify(data)}`);
    }
    return data;
  };
}
