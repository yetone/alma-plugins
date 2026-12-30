// 第 8 大数据源：通过独立 OS 子进程只读增量扫描 Alma 本地数据库 chat_threads.db
// 支持主对话（usage_records）+ 后台辅助（aux_usage_records）+ 动态 ACP 防重 + 同库权威模型目录复用
// 严禁在 Alma 宿主 Node 进程（含 worker_threads）内打开 chat_threads.db，以免释放 POSIX fcntl 锁引发 WAL/SHM 分裂。
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_WORKER_TIMEOUT_MS = 8_000;
const DEFAULT_BUSY_TIMEOUT_MS = 2_000;
const MAX_STDOUT_BYTES = 32 * 1024 * 1024;
const KILL_GRACE_MS = 200;

// 内联 CommonJS 子进程脚本，确保兼容 Alma bun build 单文件打包与 node:sqlite / bun:sqlite 双运行时。
// 严禁使用 fs.readFileSync(0) 读取 stdin（避免 EAGAIN）；严禁在 stdout.write 后调用 process.exit(0)（避免截断大 JSON）。
const ALMA_SQLITE_WORKER_SCRIPT = String.raw`
'use strict';
function openDb(dbPath, busyTimeoutMs) {
  try {
    const bunSqlite = require('bun:sqlite');
    const Database = bunSqlite && (bunSqlite.Database || bunSqlite.default);
    if (Database) {
      const db = new Database(dbPath, { readonly: true, create: false });
      try { db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = ' + busyTimeoutMs + ';'); } catch {}
      return {
        all(sql, ...params) { return db.query(sql).all(...params); },
        get(sql, ...params) { return db.query(sql).get(...params); },
        close() { try { db.close(); } catch {} },
      };
    }
  } catch {}
  const nodeSqlite = require('node:sqlite');
  const DatabaseSync = nodeSqlite && nodeSqlite.DatabaseSync;
  if (!DatabaseSync) {
    throw new Error('no_sqlite_driver');
  }
  const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
  try { db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = ' + busyTimeoutMs + ';'); } catch {}
  return {
    all(sql, ...params) { return db.prepare(sql).all(...params); },
    get(sql, ...params) { return db.prepare(sql).get(...params); },
    close() { try { db.close(); } catch {} },
  };
}

function safeJsonParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return fallback; }
}

function extractCompactMeta(caps) {
  if (!caps || typeof caps !== 'object') return null;
  const cw = Number(caps.contextWindow);
  const validCw = Number.isFinite(cw) && cw > 0 ? Math.round(cw) : 0;
  const rawPricing = caps.pricing && typeof caps.pricing === 'object' ? caps.pricing : null;
  if (!validCw && !rawPricing) return null;
  return [validCw, rawPricing];
}

function handleRequest(req) {
  const dbPath = String(req.dbPath || '');
  const includeAux = req.includeAux !== false;
  const busyTimeoutMs = Math.max(0, Number(req.busyTimeoutMs ?? 2000) || 0);
  let lastMainRowId = Math.max(0, Number(req.lastMainRowId || 0) || 0);
  let lastAuxRowId = Math.max(0, Number(req.lastAuxRowId || 0) || 0);
  let isFull = Boolean(req.needFull);

  const db = openDb(dbPath, busyTimeoutMs);
  let catalog = null;
  let mainRows = [];
  let auxRows = [];
  let activeThreads = [];

  try {
    if (!isFull) {
      try {
        const mRow = db.get('SELECT COALESCE(MAX(rowid), 0) AS mx FROM usage_records');
        if (Number(mRow && mRow.mx || 0) < lastMainRowId) isFull = true;
      } catch {}
      if (!isFull && includeAux) {
        try {
          const aRow = db.get('SELECT COALESCE(MAX(rowid), 0) AS mx FROM aux_usage_records');
          if (Number(aRow && aRow.mx || 0) < lastAuxRowId) isFull = true;
        } catch {}
      }
    }

    if (isFull) {
      lastMainRowId = 0;
      lastAuxRowId = 0;
      const capItems = [];
      const cacheItems = [];
      const providers = [];
      const providerModelItems = [];

      try {
        const capRows = db.all('SELECT id, capabilities FROM model_capabilities_cache');
        for (const row of capRows) {
          const meta = extractCompactMeta(safeJsonParse(row.capabilities, null));
          if (meta && row.id) capItems.push([String(row.id), meta[0], meta[1]]);
        }
      } catch {}

      try {
        const cacheRows = db.all('SELECT provider_id, models FROM provider_models_cache');
        for (const row of cacheRows) {
          const pid = String(row.provider_id || '').trim();
          const models = safeJsonParse(row.models, []);
          if (!Array.isArray(models)) continue;
          for (const m of models) {
            if (!m || typeof m !== 'object' || !m.id) continue;
            const meta = extractCompactMeta(m.capabilities || m);
            if (meta) cacheItems.push([pid, String(m.id), meta[0], meta[1]]);
          }
        }
      } catch {}

      // 严格仅查询非敏感元信息列，绝不读取 api_key / custom_headers / key_routes / acp_env
      try {
        const provRows = db.all('SELECT id, name, type, acp_command, available_models FROM providers WHERE enabled = 1');
        for (const row of provRows) {
          const pid = String(row.id || '').trim();
          providers.push({
            id: pid,
            name: String(row.name || ''),
            type: String(row.type || ''),
            acp_command: String(row.acp_command || ''),
          });
          const models = safeJsonParse(row.available_models, []);
          if (!Array.isArray(models)) continue;
          for (const m of models) {
            if (!m || typeof m !== 'object' || !m.id) continue;
            const meta = extractCompactMeta(m.capabilities || m);
            if (meta) providerModelItems.push([pid.toLowerCase(), String(m.id), meta[0], meta[1]]);
          }
        }
      } catch {}

      catalog = { capItems, cacheItems, providers, providerModelItems };
    }

    // agent_op_traces.context_tokens / chat_messages.metadata.usage 是单次请求的真实上下文占用；
    // usage_records.input_tokens 是整条消息内多次 API 调用的累计值，不能直接当上下文水位。
    let hasChatMessages = false;
    let hasAgentOpTraces = false;
    try {
      hasChatMessages = Boolean(
        db.get("SELECT 1 FROM pragma_table_info('chat_messages') WHERE name = 'metadata'")
      );
    } catch {}
    try {
      hasAgentOpTraces = Boolean(
        db.get("SELECT 1 FROM pragma_table_info('agent_op_traces') WHERE name = 'context_tokens'")
      );
    } catch {}

    // 标量子查询避免 LEFT JOIN agent_op_traces 在单消息多 trace 时放大行数
    const traceCtxExpr = hasAgentOpTraces
      ? "(SELECT a.context_tokens FROM agent_op_traces a WHERE a.message_id = u.message_id AND a.context_tokens > 0 ORDER BY a.updated_at DESC LIMIT 1), "
      : '';
    const metaCtxExpr = hasChatMessages
      ? "CAST(json_extract(cm.metadata, '$.usage.contextTokens') AS INTEGER), CAST(json_extract(cm.metadata, '$.usage.inputTokens') AS INTEGER), "
      : '';
    const contextSelect = (traceCtxExpr || metaCtxExpr)
      ? 'COALESCE(' + traceCtxExpr + metaCtxExpr + '0) AS context_tokens'
      : '0 AS context_tokens';

    try {
      mainRows = db.all(
        'SELECT ' +
          'u.rowid AS _rowid, ' +
          'u.id, u.message_id, u.thread_id, u.model, u.provider_id, ' +
          'u.input_tokens, u.output_tokens, u.cached_input_tokens, ' +
          'u.cache_write_input_tokens, u.reasoning_tokens, u.total_tokens, ' +
          'u.timestamp, u.created_at, ' +
          't.title AS thread_title, t.is_generating AS is_generating, ' +
          'w.name AS workspace_name, w.path AS workspace_path, w.worktree_branch AS worktree_branch, ' +
          contextSelect + ' ' +
        'FROM usage_records u ' +
        'LEFT JOIN chat_threads t ON t.id = u.thread_id ' +
        'LEFT JOIN workspaces w ON w.id = t.workspace_id ' +
        (hasChatMessages ? 'LEFT JOIN chat_messages cm ON cm.id = u.message_id ' : '') +
        'WHERE u.rowid > ? ' +
        'ORDER BY u.rowid ASC',
        lastMainRowId
      );
    } catch {
      mainRows = [];
    }

    if (includeAux) {
      try {
        auxRows = db.all(
          'SELECT ' +
            'a.rowid AS _rowid, ' +
            'a.id, a.purpose, a.model, a.provider_id, a.thread_id, ' +
            'a.input_tokens, a.output_tokens, a.cached_input_tokens, ' +
            'a.cache_write_input_tokens, a.reasoning_tokens, a.total_tokens, ' +
            'a.timestamp, a.created_at, ' +
            't.title AS thread_title, ' +
            'w.name AS workspace_name, w.path AS workspace_path ' +
          'FROM aux_usage_records a ' +
          'LEFT JOIN chat_threads t ON t.id = a.thread_id ' +
          'LEFT JOIN workspaces w ON w.id = t.workspace_id ' +
          'WHERE a.rowid > ? ' +
          'ORDER BY a.rowid ASC',
          lastAuxRowId
        );
      } catch {
        auxRows = [];
      }
    }

    try {
      const genRows = db.all(
        'SELECT id, title, model FROM chat_threads WHERE is_generating = 1 ORDER BY updated_at DESC LIMIT 10'
      );
      activeThreads = genRows.map((r) => ({ id: r.id, title: r.title, model: r.model }));
    } catch {
      activeThreads = [];
    }
  } finally {
    db.close();
  }

  return {
    ok: true,
    workerPid: process.pid,
    isFull,
    catalog,
    mainRows,
    auxRows,
    activeThreads,
  };
}

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { raw += chunk; });
process.stdin.on('end', () => {
  try {
    const req = JSON.parse(raw || '{}');
    const res = handleRequest(req);
    process.stdout.write(JSON.stringify(res));
  } catch (err) {
    process.stdout.write(JSON.stringify({
      ok: false,
      workerPid: process.pid,
      error: String((err && err.message) || err || 'worker_error'),
    }));
  }
});
`;

export function inferFallbackContextWindow(model = '') {
  const m = String(model || '').toLowerCase();
  if (/gemini|flash|neon|helium|carbon|hydrogen|pro-2|2\.5|3-/.test(m)) return 1_000_000;
  if (/claude|sonnet|opus|haiku/.test(m)) return 200_000;
  if (/gpt-5|gpt-4\.1|codex/.test(m)) return 400_000;
  if (/deepseek/.test(m)) return 128_000;
  return 200_000;
}

// 仅保留 scanner.mjs 实际存在本地扫描器的 CLI 源（不含 opencode，避免静默丢数）
const ACP_PROVIDER_TO_CLI = new Map([
  ['antigravity-acp', 'antigravity'],
  ['agy-acp', 'antigravity'],
  ['claude-acp', 'claude'],
  ['claude-code-acp', 'claude'],
  ['codex-acp', 'codex'],
  ['gemini-acp', 'gemini'],
  ['pi-acp', 'pi'],
]);

function inferCliSourceFromText(text) {
  const s = String(text || '').trim().toLowerCase();
  if (!s) return null;
  const base = s.split(/[\\/]/).pop() || s;
  if (ACP_PROVIDER_TO_CLI.has(s)) return ACP_PROVIDER_TO_CLI.get(s);
  if (/\bagy\b|antigravity/.test(base)) return 'antigravity';
  if (/claude/.test(base)) return 'claude';
  if (/codex/.test(base)) return 'codex';
  if (/gemini/.test(base)) return 'gemini';
  if (/^pi($|[-_\s])/.test(base)) return 'pi';
  return null;
}

function expandHome(p, home) {
  if (!p) return '';
  return p.startsWith('~/') ? join(home, p.slice(2)) : p;
}

export function resolveAlmaDbPath(settings = {}, home = homedir()) {
  const custom = String(settings.almaDbPath || '').trim();
  if (custom) return expandHome(custom, home);

  const candidates = [];
  if (process.env.ALMA_DATA_DIR) {
    candidates.push(join(process.env.ALMA_DATA_DIR, 'chat_threads.db'));
  }
  if (process.platform === 'darwin') {
    candidates.push(join(home, 'Library', 'Application Support', 'Alma', 'chat_threads.db'));
    candidates.push(join(home, 'Library', 'Application Support', 'alma', 'chat_threads.db'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming');
    candidates.push(join(appData, 'Alma', 'chat_threads.db'));
    candidates.push(join(appData, 'alma', 'chat_threads.db'));
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || join(home, '.config');
    candidates.push(join(xdg, 'alma', 'chat_threads.db'));
    candidates.push(join(home, '.local', 'share', 'alma', 'chat_threads.db'));
  }

  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0] || '';
}

function parseIsoMs(val) {
  if (val == null || val === '') return 0;
  if (typeof val === 'number') return val > 1e12 ? val : val * 1000;
  const n = Date.parse(String(val));
  return Number.isFinite(n) ? n : 0;
}

function safeJsonParse(raw, fallback = null) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(String(raw)); } catch { return fallback; }
}

function normalizePricingEntry(rawPricing, providerId = 'alma') {
  if (!rawPricing || typeof rawPricing !== 'object') return null;
  const input = Number(rawPricing.input);
  const output = Number(rawPricing.output ?? 0);
  if (!Number.isFinite(input) || input < 0) return null;
  if (!Number.isFinite(output) || output < 0) return null;
  if (input === 0 && output === 0) return null;
  const cacheReadRaw = Number(rawPricing.cacheRead ?? rawPricing.cachedInput ?? 0);
  const cacheRead = Number.isFinite(cacheReadRaw) && cacheReadRaw >= 0 ? cacheReadRaw : 0;
  const hasCw = rawPricing.cacheWrite !== undefined && rawPricing.cacheWrite !== null;
  const cacheWriteRaw = hasCw ? Number(rawPricing.cacheWrite) : NaN;
  const out = {
    provider: providerId || 'alma',
    input,
    output,
    cacheRead,
  };
  if (Number.isFinite(cacheWriteRaw) && cacheWriteRaw >= 0) {
    out.cacheWrite = cacheWriteRaw;
  }
  return out;
}

function recordModelMeta(modelMeta, pricingCatalog, rawId, caps, providerId = '') {
  if (!rawId || !caps || typeof caps !== 'object') return;
  const cw = Number(caps.contextWindow);
  const validCw = Number.isFinite(cw) && cw > 0 ? Math.round(cw) : 0;
  const pricing = normalizePricingEntry(caps.pricing, providerId || 'alma');
  if (!validCw && !pricing) return;

  const fullId = String(rawId).trim().toLowerCase();
  const colonIdx = fullId.indexOf(':');
  const bareId = colonIdx > 0 ? fullId.slice(colonIdx + 1) : fullId;
  const keys = new Set([fullId, bareId]);
  if (providerId) {
    const pid = String(providerId).trim().toLowerCase();
    keys.add(`${pid}:${bareId}`);
  }

  for (const k of keys) {
    if (!k) continue;
    const prev = modelMeta.get(k) || {};
    const next = {
      contextWindow: validCw || prev.contextWindow || 0,
      pricing: pricing || prev.pricing || null,
      providerId: providerId || prev.providerId || '',
    };
    modelMeta.set(k, next);
    if (pricing) {
      pricingCatalog[k] = pricing;
    }
  }
}

function createCatalogObject(modelMeta, pricingCatalog, acpProviders) {
  function lookup(model, providerId = '') {
    const raw = String(model || '').trim().toLowerCase();
    if (!raw) return null;
    const pid = String(providerId || '').trim().toLowerCase();
    if (pid && modelMeta.has(`${pid}:${raw}`)) return modelMeta.get(`${pid}:${raw}`);
    if (modelMeta.has(raw)) return modelMeta.get(raw);
    const colonIdx = raw.indexOf(':');
    if (colonIdx > 0) {
      const bare = raw.slice(colonIdx + 1);
      if (modelMeta.has(bare)) return modelMeta.get(bare);
    }
    return null;
  }

  function resolveContextWindow(model, providerId = '') {
    const hit = lookup(model, providerId);
    if (hit && hit.contextWindow > 0) return hit.contextWindow;
    return inferFallbackContextWindow(model);
  }

  return {
    modelMeta,
    pricingCatalog,
    acpProviders,
    lookup,
    resolveContextWindow,
    getPricingCatalog: () => pricingCatalog,
  };
}

function buildCatalogFromCompact(compact) {
  const modelMeta = new Map();
  const pricingCatalog = {};
  const acpProviders = new Map();
  if (!compact || typeof compact !== 'object') {
    return createCatalogObject(modelMeta, pricingCatalog, acpProviders);
  }

  const capItems = Array.isArray(compact.capItems) ? compact.capItems : [];
  for (const item of capItems) {
    if (!Array.isArray(item)) continue;
    const [idStr, cw, pricing] = item;
    const s = String(idStr || '');
    const colonIdx = s.indexOf(':');
    const pid = colonIdx > 0 ? s.slice(0, colonIdx) : '';
    recordModelMeta(modelMeta, pricingCatalog, s, { contextWindow: cw, pricing }, pid);
  }

  const cacheItems = Array.isArray(compact.cacheItems) ? compact.cacheItems : [];
  for (const item of cacheItems) {
    if (!Array.isArray(item)) continue;
    const [pid, modelId, cw, pricing] = item;
    recordModelMeta(modelMeta, pricingCatalog, modelId, { contextWindow: cw, pricing }, String(pid || '').trim());
  }

  const providers = Array.isArray(compact.providers) ? compact.providers : [];
  for (const row of providers) {
    if (!row || typeof row !== 'object') continue;
    const pid = String(row.id || '').trim().toLowerCase();
    if (String(row.type || '').toLowerCase() === 'acp') {
      const cli = inferCliSourceFromText(row.acp_command) || inferCliSourceFromText(pid) || inferCliSourceFromText(row.name);
      if (cli) acpProviders.set(pid, cli);
    }
  }

  const providerModelItems = Array.isArray(compact.providerModelItems) ? compact.providerModelItems : [];
  for (const item of providerModelItems) {
    if (!Array.isArray(item)) continue;
    const [pid, modelId, cw, pricing] = item;
    recordModelMeta(modelMeta, pricingCatalog, modelId, { contextWindow: cw, pricing }, String(pid || '').trim().toLowerCase());
  }

  return createCatalogObject(modelMeta, pricingCatalog, acpProviders);
}

/**
 * 保留兼容导出：从调用方传入的只读 SQLite 连接加载权威模型目录与 ACP 映射。
 * 严格仅查询非敏感元数据列，绝不读取 api_key / custom_headers / key_routes / acp_env。
 */
export function loadAlmaModelCatalog(db) {
  const modelMeta = new Map();
  const pricingCatalog = {};
  const acpProviders = new Map();

  try {
    const capRows = db.all('SELECT id, capabilities FROM model_capabilities_cache');
    for (const row of capRows) {
      const caps = safeJsonParse(row.capabilities, null);
      const idStr = String(row.id || '');
      const colonIdx = idStr.indexOf(':');
      const pid = colonIdx > 0 ? idStr.slice(0, colonIdx) : '';
      recordModelMeta(modelMeta, pricingCatalog, idStr, caps, pid);
    }
  } catch {}

  try {
    const cacheRows = db.all('SELECT provider_id, models FROM provider_models_cache');
    for (const row of cacheRows) {
      const pid = String(row.provider_id || '').trim();
      const models = safeJsonParse(row.models, []);
      if (!Array.isArray(models)) continue;
      for (const m of models) {
        if (m && typeof m === 'object' && m.id) {
          recordModelMeta(modelMeta, pricingCatalog, m.id, m.capabilities || m, pid);
        }
      }
    }
  } catch {}

  try {
    const provRows = db.all('SELECT id, name, type, acp_command, available_models FROM providers WHERE enabled = 1');
    for (const row of provRows) {
      const pid = String(row.id || '').trim().toLowerCase();
      if (String(row.type || '').toLowerCase() === 'acp') {
        const cli = inferCliSourceFromText(row.acp_command) || inferCliSourceFromText(pid) || inferCliSourceFromText(row.name);
        if (cli) acpProviders.set(pid, cli);
      }
      const models = safeJsonParse(row.available_models, []);
      if (!Array.isArray(models)) continue;
      for (const m of models) {
        if (m && typeof m === 'object' && m.id) {
          recordModelMeta(modelMeta, pricingCatalog, m.id, m.capabilities || m, pid);
        }
      }
    }
  } catch {}

  return createCatalogObject(modelMeta, pricingCatalog, acpProviders);
}

function emptyCatalog() {
  return {
    modelMeta: new Map(),
    pricingCatalog: {},
    acpProviders: new Map(),
    lookup: () => null,
    resolveContextWindow: (m) => inferFallbackContextWindow(m),
    getPricingCatalog: () => ({}),
  };
}

function splitAlmaTokens(row) {
  const rawIn = Math.max(0, Number(row.input_tokens || 0));
  const rawOut = Math.max(0, Number(row.output_tokens || 0));
  const cacheRead = Math.max(0, Number(row.cached_input_tokens || 0));
  const cacheWrite = Math.max(0, Number(row.cache_write_input_tokens || 0));
  const thinking = Math.max(0, Number(row.reasoning_tokens || 0));
  const total = Math.max(0, Number(row.total_tokens || 0));

  // Alma usage_records 中 input_tokens 包含 cached_input_tokens（验证：input + output == total）
  const inputTokens = (cacheRead + cacheWrite) <= rawIn
    ? Math.max(0, rawIn - cacheRead - cacheWrite)
    : rawIn;

  // Alma output_tokens 通常已包含 reasoning_tokens（验证：input + output == total）
  const outIncludesReasoning = thinking > 0 && thinking <= rawOut && (total === 0 || Math.abs((rawIn + rawOut) - total) <= 4);
  const outputTokens = outIncludesReasoning ? Math.max(0, rawOut - thinking) : rawOut;

  return { inputTokens, outputTokens, thinkingTokens: thinking, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite };
}

function mapAcpCliSource(providerId, model, acpProviders) {
  const p = String(providerId || '').trim().toLowerCase();
  if (acpProviders && acpProviders.has(p)) return acpProviders.get(p);
  if (ACP_PROVIDER_TO_CLI.has(p)) return ACP_PROVIDER_TO_CLI.get(p);
  const m = String(model || '').trim().toLowerCase();
  const colonIdx = m.indexOf(':');
  if (colonIdx > 0) {
    const prefix = m.slice(0, colonIdx);
    if (acpProviders && acpProviders.has(prefix)) return acpProviders.get(prefix);
    if (ACP_PROVIDER_TO_CLI.has(prefix)) return ACP_PROVIDER_TO_CLI.get(prefix);
  }
  return null;
}

function isCliSourceEnabled(cliId, settings) {
  if (cliId === 'claude') return settings.enableClaude !== false;
  if (cliId === 'codex') return settings.enableCodex !== false;
  if (cliId === 'antigravity') return settings.enableAntigravity !== false;
  if (cliId === 'gemini') return settings.enableGemini !== false;
  if (cliId === 'pi') return settings.enablePi !== false;
  return false;
}

function buildOptsKey(dbPath, settings) {
  return [
    dbPath,
    settings.includeAlmaAux !== false ? '1' : '0',
    settings.dedupeAlmaAcp !== false ? '1' : '0',
    settings.enableAntigravity !== false ? '1' : '0',
    settings.enableClaude !== false ? '1' : '0',
    settings.enableCodex !== false ? '1' : '0',
    settings.enableGemini !== false ? '1' : '0',
    settings.enablePi !== false ? '1' : '0',
  ].join('|');
}

function getDbSignature(dbPath, optsKey) {
  if (!dbPath || !existsSync(dbPath)) return '';
  let sig = '';
  try {
    const st = statSync(dbPath, { bigint: true });
    sig += `${st.ino}:${st.mtimeNs}:${st.size}`;
  } catch {
    return '';
  }
  const wal = `${dbPath}-wal`;
  if (existsSync(wal)) {
    try {
      const wst = statSync(wal, { bigint: true });
      sig += `|w:${wst.ino}:${wst.mtimeNs}:${wst.size}`;
    } catch {
      sig += '|w:err';
    }
  } else {
    sig += '|w:none';
  }
  return `${sig}|${optsKey}`;
}

function rowToMainRecord(row, catalog) {
  const tok = splitAlmaTokens(row);
  if (tok.inputTokens + tok.outputTokens + tok.thinkingTokens + tok.cacheReadTokens + tok.cacheWriteTokens <= 0) {
    return null;
  }
  const tsStart = parseIsoMs(row.timestamp);
  const tsEnd = parseIsoMs(row.created_at);
  const ts = tsEnd || tsStart || Date.now();
  const durMs = (tsStart > 0 && tsEnd > tsStart && (tsEnd - tsStart) < 600_000) ? (tsEnd - tsStart) : 0;
  const model = String(row.model || 'unknown').trim() || 'unknown';
  const provider = String(row.provider_id || '').trim() || undefined;
  const project = String(row.workspace_name || row.thread_title || 'Alma').trim() || 'Alma';

  return {
    id: `alma:${row.id}`,
    ts,
    source: 'alma',
    machine: 'local',
    model,
    provider,
    project,
    cwd: String(row.workspace_path || '').trim(),
    branch: String(row.worktree_branch || '').trim(),
    sessionId: String(row.thread_id || 'alma-main'),
    sessionTitle: String(row.thread_title || '').trim(),
    ...(Number(row.context_tokens || row.context_input_tokens) > 0
      ? { contextTokens: Math.round(Number(row.context_tokens || row.context_input_tokens)) }
      : {}),
    inputTokens: tok.inputTokens,
    outputTokens: tok.outputTokens,
    thinkingTokens: tok.thinkingTokens,
    cacheReadTokens: tok.cacheReadTokens,
    cacheWriteTokens: tok.cacheWriteTokens,
    contextWindow: catalog.resolveContextWindow(model, provider),
    durationMs: durMs,
    ttftMs: 0,
    estimated: false,
    isSubagent: false,
    isError: false,
    status: 'ok',
  };
}

function rowToAuxRecord(row, catalog) {
  const tok = splitAlmaTokens(row);
  if (tok.inputTokens + tok.outputTokens + tok.thinkingTokens + tok.cacheReadTokens + tok.cacheWriteTokens <= 0) {
    return null;
  }
  const tsStart = parseIsoMs(row.timestamp);
  const tsEnd = parseIsoMs(row.created_at);
  const ts = tsEnd || tsStart || Date.now();
  const durMs = (tsStart > 0 && tsEnd > tsStart && (tsEnd - tsStart) < 600_000) ? (tsEnd - tsStart) : 0;
  const model = String(row.model || 'unknown').trim() || 'unknown';
  const provider = String(row.provider_id || '').trim() || undefined;
  const purpose = String(row.purpose || 'aux').trim() || 'aux';
  const project = row.workspace_name ? `${row.workspace_name} (${purpose})` : `Alma · ${purpose}`;

  return {
    id: `alma:aux:${row.id}`,
    ts,
    source: 'alma',
    machine: 'local',
    model,
    provider,
    project,
    cwd: String(row.workspace_path || '').trim(),
    branch: '',
    sessionId: String(row.thread_id || `alma-aux-${purpose}`),
    sessionTitle: String(row.thread_title || `Alma ${purpose}`),
    contextTokens: 0,
    inputTokens: tok.inputTokens,
    outputTokens: tok.outputTokens,
    thinkingTokens: tok.thinkingTokens,
    cacheReadTokens: tok.cacheReadTokens,
    cacheWriteTokens: tok.cacheWriteTokens,
    contextWindow: catalog.resolveContextWindow(model, provider),
    durationMs: durMs,
    ttftMs: 0,
    estimated: false,
    isSubagent: true,
    subagentId: `aux:${purpose}`,
    isError: false,
    status: 'ok',
  };
}

function terminateChild(child, graceMs = KILL_GRACE_MS) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try { child.kill('SIGTERM'); } catch {}
  const killTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch {}
    }
  }, graceMs);
  killTimer.unref?.();
}

function runAlmaWorkerAsync(req, { execPath, script, timeoutMs, activeChildren, onActiveChange }) {
  return new Promise((resolve) => {
    const isBun = Boolean(process.versions?.bun) && execPath === process.execPath;
    const args = isBun ? ['-e', script] : ['--no-warnings', '-e', script];

    let child;
    try {
      child = spawn(execPath, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          OH_MY_ALMA_SQLITE_WORKER: '1',
        },
      });
    } catch (err) {
      resolve({ ok: false, error: String(err?.message || err || 'spawn_failed') });
      return;
    }

    activeChildren.add(child);
    onActiveChange?.(activeChildren.size);
    let settled = false;
    let timedOut = false;
    let overflowed = false;
    let stdoutBytes = 0;
    const stdoutChunks = [];
    const stderrChunks = [];
    let stderrBytes = 0;

    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild(child, KILL_GRACE_MS);
    }, timeoutMs);
    timer.unref?.();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeChildren.delete(child);
      resolve(result);
    };

    child.stdout.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        overflowed = true;
        terminateChild(child, 50);
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (stderrBytes < 4096) {
        stderrChunks.push(buf.subarray(0, 4096 - stderrBytes));
        stderrBytes += Math.min(buf.length, 4096 - stderrBytes);
      }
    });

    child.stdin.on('error', () => {});
    child.on('error', (err) => {
      finish({ ok: false, error: String(err?.message || err || 'child_error') });
    });

    child.on('close', (code, signal) => {
      if (overflowed) {
        finish({ ok: false, error: 'stdout_overflow' });
        return;
      }
      if (timedOut) {
        finish({ ok: false, error: `worker_timeout_${timeoutMs}ms` });
        return;
      }
      const rawOut = Buffer.concat(stdoutChunks).toString('utf8').trim();
      if (code !== 0) {
        const rawErr = Buffer.concat(stderrChunks).toString('utf8').trim();
        finish({ ok: false, error: rawErr || `worker_exit_${code ?? signal ?? 'unknown'}` });
        return;
      }
      if (!rawOut) {
        finish({ ok: false, error: 'worker_empty_output' });
        return;
      }
      try {
        const parsed = JSON.parse(rawOut);
        finish(parsed && typeof parsed === 'object' ? parsed : { ok: false, error: 'invalid_worker_payload' });
      } catch (err) {
        finish({ ok: false, error: `invalid_worker_json:${String(err?.message || err)}` });
      }
    });

    try {
      child.stdin.end(JSON.stringify(req));
    } catch {}
  });
}

export function createAlmaSourceScanner(home = homedir(), scannerOptions = {}) {
  const defaultTimeoutMs = Math.max(50, Number(scannerOptions.workerTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS) || DEFAULT_WORKER_TIMEOUT_MS);
  const busyTimeoutMs = Math.max(0, Number(scannerOptions.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS) || DEFAULT_BUSY_TIMEOUT_MS);
  const execPath = scannerOptions.execPath || process.execPath;
  const workerScript = scannerOptions.workerScript || ALMA_SQLITE_WORKER_SCRIPT;

  const activeChildren = new Set();
  let disposed = false;
  let inFlight = null;
  let inFlightOptsKey = '';
  let pendingFollowUp = null;
  let pendingFollowUpSpec = null;
  let peakActiveChildren = 0;
  let lastScanAt = 0;
  let lastWorkerPid = null;
  let spawnCount = 0;
  let lastError = null;

  let lastSig = '';
  let lastOptsKey = '';
  let lastMainRowId = 0;
  let lastAuxRowId = 0;
  let lastActiveSig = '';
  let cachedMain = [];
  let cachedAux = [];
  let mainCount = 0;
  let auxCount = 0;
  let acpDeduped = 0;
  let catalog = emptyCatalog();
  let lastResult = {
    changed: false,
    incremental: false,
    deltaRecords: [],
    records: [],
    modelCatalog: catalog,
    activeChanged: false,
    stats: {
      dbPath: '',
      exists: false,
      mainCount: 0,
      auxCount: 0,
      acpDeduped: 0,
      activeThreads: [],
      workerPid: null,
      spawnCount: 0,
      peakActiveChildren: 0,
      lastError: null,
    },
  };

  function resetState() {
    lastMainRowId = 0;
    lastAuxRowId = 0;
    cachedMain = [];
    cachedAux = [];
    mainCount = 0;
    auxCount = 0;
    acpDeduped = 0;
  }

  function unchangedResult(overrides = {}) {
    return {
      ...lastResult,
      changed: false,
      incremental: false,
      deltaRecords: [],
      activeChanged: false,
      stats: {
        ...lastResult.stats,
        workerPid: lastWorkerPid,
        spawnCount,
        peakActiveChildren,
        lastError,
      },
      ...overrides,
    };
  }

  function handleMissingDb(dbPath) {
    lastSig = '';
    lastOptsKey = '';
    lastActiveSig = '';
    lastError = null;
    resetState();
    catalog = emptyCatalog();
    lastResult = {
      changed: false,
      incremental: false,
      deltaRecords: [],
      records: [],
      modelCatalog: catalog,
      activeChanged: false,
      stats: {
        dbPath,
        exists: false,
        mainCount: 0,
        auxCount: 0,
        acpDeduped: 0,
        activeThreads: [],
        workerPid: lastWorkerPid,
        spawnCount,
        peakActiveChildren,
        lastError: null,
      },
    };
    return lastResult;
  }

  async function executeScan(settings, { force, timeoutMs, dbPath, optsKey, sig, needFull }) {
    const includeAux = settings.includeAlmaAux !== false;
    const dedupeAcp = settings.dedupeAlmaAcp !== false;

    spawnCount++;
    const payload = await runAlmaWorkerAsync(
      {
        dbPath,
        needFull,
        includeAux,
        lastMainRowId: needFull ? 0 : lastMainRowId,
        lastAuxRowId: needFull ? 0 : lastAuxRowId,
        busyTimeoutMs,
      },
      {
        execPath,
        script: workerScript,
        timeoutMs: Math.max(50, Number(timeoutMs ?? defaultTimeoutMs) || defaultTimeoutMs),
        activeChildren,
        onActiveChange: (count) => {
          if (count > peakActiveChildren) peakActiveChildren = count;
        },
      }
    );

    if (disposed || !payload?.ok) {
      if (!disposed) {
        lastError = String(payload?.error || 'worker_failed');
      }
      if (Number(payload?.workerPid) > 0) {
        lastWorkerPid = Number(payload.workerPid);
      }
      lastResult = {
        ...lastResult,
        stats: {
          ...lastResult.stats,
          dbPath,
          exists: lastResult.stats.exists,
          workerPid: lastWorkerPid,
          spawnCount,
          peakActiveChildren,
          lastError,
        },
      };
      return unchangedResult();
    }

    lastError = null;
    if (Number(payload.workerPid) > 0) {
      lastWorkerPid = Number(payload.workerPid);
    }
    lastScanAt = Date.now();

    const isFull = Boolean(needFull || payload.isFull);
    if (isFull) {
      resetState();
      catalog = buildCatalogFromCompact(payload.catalog);
    }

    const deltaRecords = [];
    const mainRows = Array.isArray(payload.mainRows) ? payload.mainRows : [];
    for (const row of mainRows) {
      const rid = Number(row._rowid || 0);
      if (rid > lastMainRowId) lastMainRowId = rid;
      const acpCli = mapAcpCliSource(row.provider_id, row.model, catalog.acpProviders);
      if (dedupeAcp && acpCli && isCliSourceEnabled(acpCli, settings)) {
        acpDeduped++;
        continue;
      }
      const rec = rowToMainRecord(row, catalog);
      if (!rec) continue;
      cachedMain.push(rec);
      deltaRecords.push(rec);
      mainCount++;
    }

    if (includeAux) {
      const auxRows = Array.isArray(payload.auxRows) ? payload.auxRows : [];
      for (const row of auxRows) {
        const rid = Number(row._rowid || 0);
        if (rid > lastAuxRowId) lastAuxRowId = rid;
        const acpCli = mapAcpCliSource(row.provider_id, row.model, catalog.acpProviders);
        if (dedupeAcp && acpCli && isCliSourceEnabled(acpCli, settings)) {
          acpDeduped++;
          continue;
        }
        const rec = rowToAuxRecord(row, catalog);
        if (!rec) continue;
        cachedAux.push(rec);
        deltaRecords.push(rec);
        auxCount++;
      }
    }

    const activeThreads = Array.isArray(payload.activeThreads) ? payload.activeThreads : [];
    const activeSig = activeThreads.map((t) => t.id).join(',');
    const activeChanged = activeSig !== lastActiveSig;
    lastActiveSig = activeSig;
    lastSig = sig;
    lastOptsKey = optsKey;

    const allRecords = isFull
      ? [...cachedMain, ...cachedAux]
      : (deltaRecords.length ? [...cachedMain, ...cachedAux] : lastResult.records);
    const changed = isFull || deltaRecords.length > 0;

    lastResult = {
      changed,
      incremental: !isFull && deltaRecords.length > 0,
      deltaRecords,
      records: allRecords,
      modelCatalog: catalog,
      activeChanged,
      stats: {
        dbPath,
        exists: true,
        mainCount,
        auxCount,
        acpDeduped,
        activeThreads,
        workerPid: lastWorkerPid,
        spawnCount,
        peakActiveChildren,
        lastError: null,
      },
    };
    return lastResult;
  }

  function launchScan(settings, { force, timeoutMs, dbPath, optsKey, sig }) {
    const latestSig = getDbSignature(dbPath, optsKey);
    inFlightOptsKey = optsKey;
    const task = executeScan(settings, {
      force,
      timeoutMs,
      dbPath,
      optsKey,
      sig: latestSig || sig,
      needFull: Boolean(force) || optsKey !== lastOptsKey || !lastResult.stats.exists,
    }).finally(() => {
      if (inFlight === task) {
        inFlight = null;
        inFlightOptsKey = '';
      }
    });
    inFlight = task;
    return task;
  }

  async function scan(settings = {}, { force = false, minIntervalMs = 0, timeoutMs } = {}) {
    if (disposed) return unchangedResult();

    const dbPath = resolveAlmaDbPath(settings, home);
    if (!dbPath || !existsSync(dbPath)) {
      return handleMissingDb(dbPath);
    }

    const optsKey = buildOptsKey(dbPath, settings);
    const sig = getDbSignature(dbPath, optsKey);
    const needFull = Boolean(force) || optsKey !== lastOptsKey || !lastResult.stats.exists;

    if (!needFull && sig && sig === lastSig) {
      return unchangedResult();
    }
    if (!needFull && minIntervalMs > 0 && lastScanAt > 0 && (Date.now() - lastScanAt) < minIntervalMs) {
      return unchangedResult();
    }

    // single-flight + 单槽 pendingFollowUp：确保任意时刻 peakActiveChildren <= 1，且并发多次 force/变更合流为至多 1 次追扫
    if (inFlight) {
      if (!force && optsKey === inFlightOptsKey) {
        return inFlight;
      }
      pendingFollowUpSpec = {
        settings: { ...settings },
        timeoutMs,
        force: Boolean(force || pendingFollowUpSpec?.force),
      };
      if (!pendingFollowUp) {
        const followUp = (async () => {
          try {
            while (inFlight) {
              await inFlight;
            }
            const spec = pendingFollowUpSpec;
            pendingFollowUpSpec = null;
            if (pendingFollowUp === followUp) pendingFollowUp = null;
            if (disposed || !spec) return unchangedResult();

            const nextDbPath = resolveAlmaDbPath(spec.settings, home);
            if (!nextDbPath || !existsSync(nextDbPath)) {
              return handleMissingDb(nextDbPath);
            }
            const nextOptsKey = buildOptsKey(nextDbPath, spec.settings);
            const nextSig = getDbSignature(nextDbPath, nextOptsKey);
            return await launchScan(spec.settings, {
              force: spec.force,
              timeoutMs: spec.timeoutMs,
              dbPath: nextDbPath,
              optsKey: nextOptsKey,
              sig: nextSig,
            });
          } finally {
            if (pendingFollowUp === followUp) pendingFollowUp = null;
          }
        })();
        pendingFollowUp = followUp;
      }
      return pendingFollowUp;
    }

    return launchScan(settings, { force: Boolean(force), timeoutMs, dbPath, optsKey, sig });
  }

  function dispose() {
    disposed = true;
    pendingFollowUpSpec = null;
    for (const child of activeChildren) {
      terminateChild(child, 150);
    }
  }

  return {
    scan,
    scanAsync: scan,
    dispose,
    getActiveChildCount: () => activeChildren.size,
    getStats: () => ({ ...lastResult.stats, workerPid: lastWorkerPid, spawnCount, peakActiveChildren, lastError }),
    getModelCatalog: () => catalog,
    getPricingCatalog: () => catalog.getPricingCatalog(),
    resolveContextWindow: (model, providerId) => catalog.resolveContextWindow(model, providerId),
  };
}
