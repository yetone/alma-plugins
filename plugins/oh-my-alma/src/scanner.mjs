import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { readAntigravityDb } from './antigravity-db.mjs';
import { createAlmaSourceScanner, inferFallbackContextWindow, resolveAlmaDbPath } from './alma-source.mjs';

const CHUNK_BYTES = 256 * 1024; // 256KB streaming incremental read
const HOT_POOL_MAX = 16;        // Max hot files polled at 350ms
const DISCOVERY_INTERVAL_MS = 20_000;
const HUGE_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB threshold for tail-first cold mount
const TAIL_BYTES = 64 * 1024;   // 64KB tail read on cold mount
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const CHECKPOINT_VERSION = 6;

const NEEDLE_STRINGS = [
  '"usage"',
  'usage',
  'input_tokens',
  'output_tokens',
  'promptTokenCount',
  'token_count',
  'token_usage_record',
  '"tokens"',
  'turn_context',
  'session_meta',
  'response_item',
  'ERROR_MESSAGE',
  'isApiErrorMessage',
  'api-request',
  '"error"',
  'Active Workspaces',
  'Command Working Directory'
];
const NEEDLE_BUFFERS = NEEDLE_STRINGS.map(s => Buffer.from(s));

function expandHome(p, home) {
  if (!p) return '';
  return p.startsWith('~/') ? join(home, p.slice(2)) : p;
}

function walkFiles(dir, exts, out = [], depth = 0) {
  if (depth > 6 || !dir || !existsSync(dir)) return out;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walkFiles(full, exts, out, depth + 1);
    else if (exts.some(ext => e.name.endsWith(ext))) out.push(full);
  }
  return out;
}

function statFileSafe(p) {
  try {
    const st = statSync(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

export function normalizeErrorStatus(raw) {
  const s = String(raw || '').trim();
  if (!s) return 'error';
  if (/429|rate.?limit|quota|too many/i.test(s)) return '429 rate_limit';
  if (/401|403|auth/i.test(s)) return 'auth_error';
  if (/5\d\d|overloaded|internal|upstream|bad gateway|timeout/i.test(s)) return '500 upstream_error';
  return s.length > 32 ? s.slice(0, 32) : s;
}

function parseTsMs(v, fallback = Date.now()) {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return fallback;
}

function extractWorkspaceFromText(text) {
  const m1 = text.match(/Active Workspaces:\s*\n-\s*([^\r\n"<]+)/);
  if (m1?.[1]) return m1[1].trim();
  const m2 = text.match(/Command Working Directory:\s*([^\r\n"<]+)/);
  return m2?.[1]?.trim() || '';
}

function extractConvIdFromAgyPath(filePath) {
  const normPath = String(filePath || '').replace(/\\/g, '/');
  const m = normPath.match(/\/brain\/([^/]+)\/\.system_generated\//);
  return m?.[1] || '';
}

// 发现 Antigravity brain 目录并按会话只选唯一主文件（优先 transcript.jsonl，缺失时回退 transcript_full.jsonl）
export function discoverAntigravityTranscripts(home = homedir(), env = process.env) {
  const orcaAppData = process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'orca')
    : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'orca');

  const brainDirs = [];
  const seenDirs = new Set();
  const pushBrainDir = (p) => {
    if (!p || seenDirs.has(p)) return;
    try {
      if (statSync(p).isDirectory()) {
        seenDirs.add(p);
        brainDirs.push(p);
      }
    } catch {}
  };

  pushBrainDir(join(home, '.gemini', 'antigravity-cli', 'brain'));
  for (const container of [join(orcaAppData, 'agy-sessions'), join(home, '.gemini', 'antigravity-cli', 'orca-sessions')]) {
    let entries;
    try { entries = readdirSync(container, { withFileTypes: true }); } catch { continue; }
    for (const d of entries) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      pushBrainDir(join(container, d.name, 'brain'));
    }
  }

  const bestByConv = new Map();
  for (const brainDir of brainDirs) {
    let entries;
    try { entries = readdirSync(brainDir, { withFileTypes: true }); } catch { continue; }
    for (const d of entries) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const logsDir = join(brainDir, d.name, '.system_generated', 'logs');
      // 优先选择 compact 主文件 transcript.jsonl，缺失时回退 transcript_full.jsonl，绝不同时计入
      let targetFile = join(logsDir, 'transcript.jsonl');
      let st = statFileSafe(targetFile);
      if (!st) {
        targetFile = join(logsDir, 'transcript_full.jsonl');
        st = statFileSafe(targetFile);
      }
      if (!st) continue;
      const candidate = { convId: d.name, filePath: targetFile, size: st.size, mtimeMs: st.mtimeMs };
      const key = d.name.toLowerCase();
      const prev = bestByConv.get(key);
      if (!prev) {
        bestByConv.set(key, candidate);
      } else {
        const sameName = basename(candidate.filePath) === basename(prev.filePath);
        const better = sameName
          ? (candidate.size > prev.size || (candidate.size === prev.size && candidate.mtimeMs > prev.mtimeMs))
          : (candidate.mtimeMs > prev.mtimeMs || (candidate.mtimeMs === prev.mtimeMs && candidate.size > prev.size));
        if (better) bestByConv.set(key, candidate);
      }
    }
  }
  return [...bestByConv.values()].map(x => x.filePath);
}

// Codex 会话文件按 UUID 去重，避免 ~/.codex 与 Orca runtime home 双重计入
export function dedupeCodexSessionFiles(files) {
  const bestBySession = new Map();
  const plain = [];
  for (const f of files) {
    const st = statFileSafe(f);
    if (!st) continue;
    const m = basename(f).match(UUID_RE);
    if (!m) {
      plain.push(f);
      continue;
    }
    const key = m[1].toLowerCase();
    const prev = bestBySession.get(key);
    if (!prev || st.size > prev.size || (st.size === prev.size && st.mtimeMs > prev.mtimeMs)) {
      bestBySession.set(key, { file: f, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  return [...plain, ...[...bestBySession.values()].map(x => x.file)];
}

// Fast byte-level pre-filter: skips ~80%+ of pure prose/tool-output lines before JSON.parse
export function lineHasUsageNeedle(bufOrStr) {
  if (Buffer.isBuffer(bufOrStr)) {
    for (const n of NEEDLE_BUFFERS) {
      if (bufOrStr.indexOf(n) !== -1) return true;
    }
    return false;
  }
  for (const n of NEEDLE_STRINGS) {
    if (bufOrStr.includes(n)) return true;
  }
  return false;
}

export function parseJsonlLine(line, sourceId, filePath, machine = 'local', fileCtx = null) {
  if (!line) return null;
  if (sourceId === 'antigravity' && fileCtx && !fileCtx.cwd && line.includes('Workspaces')) {
    const ws = extractWorkspaceFromText(line.replace(/\\n/g, '\n'));
    if (ws) fileCtx.cwd = ws;
  }
  if (!lineHasUsageNeedle(line)) return null;
  let obj;
  try { obj = JSON.parse(line); } catch { return null; }

  const normPath = String(filePath || '').replace(/\\/g, '/');
  const now = Date.now();
  const rawTs = obj.timestamp ?? obj.created_at ?? obj.time;
  const parsedTs = parseTsMs(rawTs, 0);

  // --- Codex 上下文跟踪与累计 token_count 去重 ---
  if (sourceId === 'codex') {
    const payload = obj.payload && typeof obj.payload === 'object' ? obj.payload : {};
    if (fileCtx) {
      if (!fileCtx.sessionId) {
        const fm = basename(filePath).match(UUID_RE);
        if (fm) fileCtx.sessionId = fm[1].toLowerCase();
      }
      if (obj.type === 'session_meta') {
        const sid = String(payload.session_id || payload.id || '');
        if (sid) fileCtx.sessionId = sid;
        if (typeof payload.cwd === 'string' && payload.cwd) fileCtx.cwd = payload.cwd;
        if (typeof payload.git?.branch === 'string' && payload.git.branch) fileCtx.branch = payload.git.branch;
        return null;
      }
      if (obj.type === 'turn_context') {
        if (typeof payload.cwd === 'string' && payload.cwd) fileCtx.cwd = payload.cwd;
        if (typeof payload.model === 'string' && payload.model) fileCtx.model = payload.model;
        if (parsedTs) fileCtx.lastCallStartTs = parsedTs;
        fileCtx.firstRespTs = 0;
        return null;
      }
      if (obj.type === 'response_item') {
        const pt = String(payload.type || '');
        const role = String(payload.role || '');
        if (role === 'user' || pt.endsWith('_output')) {
          if (parsedTs) fileCtx.lastCallStartTs = parsedTs;
          fileCtx.firstRespTs = 0;
        } else if (role === 'assistant' || pt === 'reasoning' || pt.endsWith('_call')) {
          if (!fileCtx.firstRespTs && parsedTs) fileCtx.firstRespTs = parsedTs;
        }
        return null;
      }
      if (obj.type === 'event_msg' && payload.type === 'error') {
        const sess = fileCtx.sessionId || basename(filePath, '.jsonl');
        const ts = parsedTs || now;
        const cwd = fileCtx.cwd || obj.cwd || '';
        const errStatus = normalizeErrorStatus(payload.message || payload.error || 'upstream_error');
        return {
          id: `codex:${sess}:err:${ts}:${createHash('sha1').update(String(payload.message || '')).digest('hex').slice(0, 6)}`,
          ts,
          source: 'codex',
          machine,
          model: fileCtx.model || obj.model || 'unknown',
          project: cwd ? basename(cwd) : basename(resolve(filePath, '..')),
          branch: fileCtx.branch || '',
          cwd,
          sessionId: sess,
          parentSessionId: null,
          isSubagent: false,
          subagentName: null,
          inputTokens: 0,
          outputTokens: 0,
          thinkingTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          contextWindow: inferFallbackContextWindow(fileCtx.model || ''),
          durationMs: 0,
          ttftMs: 0,
          estimated: false,
          status: errStatus,
          isError: true,
          toolName: null,
          filePathRef: null,
          commandRef: null
        };
      }
    }

    let usage = null;
    let cumTotal = 0;
    let callKey = '';
    if (obj.type === 'token_usage_record') {
      usage = payload.usage || null;
      cumTotal = Number(payload.thread_token_usage?.total_tokens || 0);
      callKey = String(payload.response_id || cumTotal || '');
    } else if (obj.type === 'event_msg' && payload.type === 'token_count') {
      usage = payload.info?.last_token_usage || null;
      cumTotal = Number(payload.info?.total_token_usage?.total_tokens || 0);
      callKey = String(cumTotal || '');
      // 仅在缺失 last_token_usage 且存在 total_token_usage 时做增量回退
      if (!usage && payload.info?.total_token_usage && cumTotal > 0) {
        const totU = payload.info.total_token_usage;
        const prevTot = fileCtx?.lastTotalObj || null;
        if (prevTot && cumTotal > (fileCtx.lastTotalTokens || 0)) {
          usage = {
            input_tokens: Math.max(0, Number(totU.input_tokens || 0) - Number(prevTot.input_tokens || 0)),
            cached_input_tokens: Math.max(0, Number(totU.cached_input_tokens || 0) - Number(prevTot.cached_input_tokens || 0)),
            cache_write_input_tokens: Math.max(0, Number(totU.cache_write_input_tokens || 0) - Number(prevTot.cache_write_input_tokens || 0)),
            output_tokens: Math.max(0, Number(totU.output_tokens || 0) - Number(prevTot.output_tokens || 0)),
            reasoning_output_tokens: Math.max(0, Number(totU.reasoning_output_tokens || 0) - Number(prevTot.reasoning_output_tokens || 0))
          };
        } else if (!prevTot) {
          usage = totU;
        }
      }
    } else if (payload.type === 'token_count') {
      usage = payload.info?.last_token_usage || payload.info?.total_token_usage || null;
      cumTotal = Number(payload.info?.total_token_usage?.total_tokens || 0);
      callKey = String(cumTotal || '');
    } else {
      usage = obj?.message?.usage || obj?.usage || obj?.payload?.usage || obj?.metrics?.usage || null;
    }

    if (!usage || typeof usage !== 'object') return null;
    if (cumTotal > 0 && fileCtx) {
      if (fileCtx.seenTotals?.has(cumTotal) || fileCtx.lastTotalTokens === cumTotal) return null;
      if (!fileCtx.seenTotals) fileCtx.seenTotals = new Set();
      fileCtx.seenTotals.add(cumTotal);
      fileCtx.lastTotalTokens = cumTotal;
      if (payload.info?.total_token_usage) fileCtx.lastTotalObj = payload.info.total_token_usage;
    }

    const rawInput = Math.max(0, Number(usage.input_tokens ?? usage.prompt_tokens ?? 0));
    const cacheReadTokens = Math.max(0, Number(usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? usage.cached_tokens ?? 0));
    const cacheWriteTokens = Math.max(0, Number(usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens ?? 0));
    const inputTokens = usage.cached_input_tokens != null ? Math.max(0, rawInput - cacheReadTokens) : rawInput;
    const outputTokens = Math.max(0, Number(usage.output_tokens ?? usage.completion_tokens ?? 0));
    const thinkingTokens = Math.max(0, Number(usage.reasoning_output_tokens ?? usage.output_tokens_details?.thinking_tokens ?? 0));
    if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens <= 0) return null;

    const ts = parsedTs || now;
    const startTs = fileCtx?.lastCallStartTs || 0;
    const firstTs = fileCtx?.firstRespTs || 0;
    const rawDuration = Number(obj.durationMs || obj.duration_ms || 0);
    const durationMs = rawDuration > 0
      ? rawDuration
      : (startTs && ts >= startTs && ts - startTs < 1_800_000 ? ts - startTs : 0);
    const ttftMs = Number(obj.ttftMs || obj.ttft_ms || 0) ||
      (startTs && firstTs && firstTs >= startTs && firstTs <= ts ? firstTs - startTs : 0);
    if (fileCtx) {
      if (ts) fileCtx.lastCallStartTs = ts;
      fileCtx.firstRespTs = 0;
    }

    const model = fileCtx?.model || obj?.message?.model || obj?.model || payload?.model || payload?.info?.model || 'unknown';
    const cwd = fileCtx?.cwd || obj.cwd || payload.cwd || '';
    const sessionId = fileCtx?.sessionId || obj.sessionId || obj.session_id || basename(filePath, '.jsonl');
    const isErr = Boolean(obj.isError || obj.status === 'error' || obj.error);
    const turnId = callKey
      ? `codex:${sessionId}:${callKey}`
      : (obj.turnId || obj.id || `codex:${sessionId}:${createHash('sha1').update(`${ts}:${inputTokens}:${outputTokens}:${cacheReadTokens}`).digest('hex').slice(0, 12)}`);

    return {
      id: turnId,
      ts,
      source: 'codex',
      machine,
      model: model === '<synthetic>' ? 'unknown' : model,
      project: cwd ? basename(cwd) : basename(resolve(filePath, '..')),
      branch: fileCtx?.branch || obj.branch || '',
      cwd,
      sessionId,
      parentSessionId: obj.parent_thread_id || obj.parentSessionId || null,
      isSubagent: Boolean(obj.parent_thread_id || obj.parentSessionId),
      subagentName: obj.subagentName || obj.agent_name || null,
      inputTokens,
      outputTokens,
      thinkingTokens: Math.min(outputTokens, thinkingTokens),
      cacheReadTokens,
      cacheWriteTokens,
      contextWindow: Number(obj.context_window || obj.contextWindow || inferFallbackContextWindow(model)),
      durationMs,
      ttftMs,
      estimated: false,
      status: isErr ? normalizeErrorStatus(obj.error || obj.status) : 'ok',
      isError: isErr,
      toolName: obj?.toolName || obj?.tool || null,
      filePathRef: obj?.filePath || null,
      commandRef: obj?.command || null
    };
  }

  // --- Antigravity ---
  if (sourceId === 'antigravity') {
    const convId = extractConvIdFromAgyPath(filePath) || obj.conversation_id || obj.sessionId || obj.session_id || basename(filePath, '.jsonl');
    const stepIdx = obj.step_index != null && Number.isFinite(Number(obj.step_index)) ? Number(obj.step_index) : -1;
    const isErr = obj.type === 'ERROR_MESSAGE' || obj.status === 'ERROR' || Boolean(obj.isError || obj.error);
    const hasTopTokens = obj.input_tokens != null || obj.output_tokens != null || obj.cache_read_tokens != null;
    const usage = obj?.message?.usage || obj?.usage || obj?.usageMetadata || (hasTopTokens ? obj : null);
    const rawInput = Math.max(0, Number(usage?.input_tokens ?? usage?.promptTokenCount ?? usage?.input ?? 0));
    const cacheReadTokens = Math.max(0, Number(usage?.cache_read_input_tokens ?? usage?.cache_read_tokens ?? usage?.cachedContentTokenCount ?? 0));
    // Gemini promptTokenCount 含 cachedContentTokenCount；agy 的 input_tokens 已是未命中缓存的 fresh input
    const inputIncludesCache = usage?.input_tokens == null && usage?.cachedContentTokenCount != null;
    const inputTokens = inputIncludesCache ? Math.max(0, rawInput - cacheReadTokens) : rawInput;
    const cacheWriteTokens = Math.max(0, Number(usage?.cache_creation_input_tokens ?? usage?.cache_write ?? 0));
    const outputTokens = Math.max(0, Number(usage?.output_tokens ?? usage?.candidatesTokenCount ?? usage?.output ?? 0));
    if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens <= 0 && !isErr) return null;

    const dbInfo = fileCtx?.agyDb || null;
    const dbt = stepIdx >= 0 ? dbInfo?.timings?.get(stepIdx) : undefined;
    const ts = dbt?.startMs || parsedTs || now;
    const rawDuration = Number(obj.durationMs || obj.duration_ms || 0);
    // 绝不再将缺失耗时硬编码为 1000；无真实耗时则保持 0，不污染速度采样
    const durationMs = dbt?.durMs > 0 ? dbt.durMs : (rawDuration > 0 ? rawDuration : 0);
    const ttftMs = dbt?.ttftMs > 0 ? dbt.ttftMs : Math.max(0, Number(obj.ttftMs || obj.ttft_ms || 0));
    const rawModel = obj?.message?.model || obj?.model || fileCtx?.model || 'unknown';
    if (rawModel && rawModel !== 'unknown' && fileCtx) fileCtx.model = rawModel;
    const model = rawModel === '<synthetic>' ? 'unknown' : rawModel;
    const cwd = obj.cwd || fileCtx?.cwd || dbInfo?.cwd || '';
    const idKey = stepIdx >= 0 ? String(stepIdx) : String(obj.turnId || obj.id || ts);

    return {
      id: `antigravity:${convId}:${idKey}`,
      ts,
      source: 'antigravity',
      machine,
      model,
      project: cwd ? basename(cwd) : (convId ? convId.slice(0, 12) : basename(resolve(filePath, '..'))),
      branch: obj.branch || '',
      cwd,
      sessionId: convId,
      parentSessionId: null,
      isSubagent: false,
      subagentName: null,
      inputTokens,
      outputTokens,
      thinkingTokens: 0,
      cacheReadTokens,
      cacheWriteTokens,
      contextWindow: Number(obj.context_window || obj.contextWindow || inferFallbackContextWindow(model)),
      durationMs,
      ttftMs,
      estimated: durationMs <= 0,
      status: isErr ? normalizeErrorStatus(obj.error || obj.status || 'upstream_error') : 'ok',
      isError: isErr,
      toolName: obj?.toolName || obj?.tool || null,
      filePathRef: obj?.filePath || null,
      commandRef: obj?.command || null
    };
  }

  // --- Claude / Gemini / Pi / Extra ---
  if (sourceId === 'claude' && fileCtx) {
    if (typeof obj.cwd === 'string' && obj.cwd) fileCtx.cwd = obj.cwd;
    if (typeof obj.gitBranch === 'string' && obj.gitBranch) fileCtx.branch = obj.gitBranch;
    if (obj.sessionId || obj.session_id) fileCtx.sessionId = String(obj.sessionId || obj.session_id);
    if (obj.type === 'api-request') {
      if (parsedTs) fileCtx.lastReqTs = parsedTs;
      if (obj.params?.model) fileCtx.lastReqModel = String(obj.params.model);
      return null;
    }
    if (obj.type === 'user') {
      if (parsedTs) fileCtx.lastReqTs = parsedTs;
      return null;
    }
  }

  const geminiTokens = sourceId === 'gemini' && obj?.tokens && typeof obj.tokens === 'object' ? obj.tokens : null;
  const geminiMeta = obj?.usageMetadata || obj?.message?.usageMetadata || null;
  const topLevelTokens = (obj?.input_tokens != null || obj?.output_tokens != null || obj?.cache_read_tokens != null)
    ? obj
    : null;
  const usage = obj?.message?.usage || obj?.usage || obj?.payload?.usage || obj?.metrics?.usage || geminiTokens || geminiMeta || topLevelTokens;
  const isErr = Boolean(
    obj.isApiErrorMessage ||
    obj.isError ||
    (sourceId === 'gemini' && obj.type === 'error') ||
    (obj.status && obj.status !== 'ok') ||
    obj.error
  );
  if ((!usage || typeof usage !== 'object') && !isErr) return null;

  const u = usage || {};
  const rawInput = Math.max(0, Number(u.input_tokens ?? u.prompt_tokens ?? u.promptTokenCount ?? u.input ?? 0));
  const cacheReadTokens = Math.max(0, Number(u.cache_read_input_tokens ?? u.cached_input_tokens ?? u.cache_read_tokens ?? u.cached_tokens ?? u.cachedContentTokenCount ?? u.cached ?? u.cache_read ?? 0));
  const cacheWriteTokens = Math.max(0, Number(u.cache_creation_input_tokens ?? u.cache_write_input_tokens ?? u.cache_write ?? 0));
  // Gemini 与 OpenAI 兼容协议中 promptTokenCount / prompt_tokens 含缓存输入，统一归一化为 fresh input
  const inputIncludesCache = (geminiTokens && u.cached != null)
    || (u.promptTokenCount != null && u.cachedContentTokenCount != null)
    || (u.prompt_tokens != null && (u.cached_tokens != null || u.cached_input_tokens != null));
  const inputTokens = inputIncludesCache
    ? Math.max(0, rawInput - cacheReadTokens)
    : rawInput;
  const thinkingTokens = Math.max(0, Number(
    u.output_tokens_details?.thinking_tokens ??
    u.reasoning_output_tokens ??
    u.thoughtsTokenCount ??
    u.thoughts ??
    u.thinking_tokens ??
    0
  ));
  const baseOutput = Math.max(0, Number(u.output_tokens ?? u.completion_tokens ?? u.candidatesTokenCount ?? u.output ?? 0));
  const outputTokens = geminiTokens && u.thoughts != null ? baseOutput + thinkingTokens : baseOutput;
  if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens <= 0 && !isErr) return null;

  const ts = parsedTs || now;
  const rawModel = obj?.message?.model || obj?.model || obj?.payload?.model || obj?.payload?.info?.model || fileCtx?.lastReqModel || 'unknown';
  const model = rawModel === '<synthetic>' ? 'unknown' : rawModel;
  const sessionId = obj.sessionId || obj.session_id || obj.conversation_id || fileCtx?.sessionId || basename(filePath, '.jsonl');
  const isSubagentPath = normPath.includes('/subagents/');
  const parentSessionId = obj.parent_thread_id || obj.parentSessionId || (isSubagentPath ? basename(dirname(dirname(normPath))) : null);
  const isSubagent = Boolean(parentSessionId && parentSessionId !== sessionId);
  const cwd = obj.cwd || fileCtx?.cwd || '';
  const project = cwd ? basename(cwd) : basename(resolve(filePath, '..'));
  const rawDuration = Number(obj.durationMs || obj.duration_ms || 0);
  const rawTtft = Number(obj.ttftMs || obj.ttft_ms || 0);
  let durationMs = rawDuration > 0 ? rawDuration : 0;
  let ttftMs = rawTtft > 0 ? rawTtft : 0;
  if (sourceId === 'claude' && fileCtx?.lastReqTs && ts >= fileCtx.lastReqTs && ts - fileCtx.lastReqTs < 600_000) {
    if (!ttftMs) ttftMs = ts - fileCtx.lastReqTs;
    if (!durationMs) durationMs = ts - fileCtx.lastReqTs;
  }
  if (sourceId === 'claude' && fileCtx && ts) fileCtx.lastReqTs = ts;

  // Claude 去重：优先 message.id，缺失时回退 requestId（不再用随机/行 uuid）
  let turnId;
  if (sourceId === 'claude') {
    const msgId = obj?.message?.id || '';
    const reqId = obj?.requestId || obj?.requestRef || '';
    if (msgId) turnId = `claude:${sessionId}:${msgId}${reqId ? ':' + reqId : ''}`;
    else if (reqId) turnId = `claude:${sessionId}:${reqId}`;
    else turnId = `claude:${sessionId}:${createHash('sha1').update(`${ts}:${model}:${inputTokens}:${outputTokens}:${cacheReadTokens}`).digest('hex').slice(0, 12)}`;
  } else if (sourceId === 'gemini') {
    const gid = obj.id != null ? String(obj.id) : `${ts}:${inputTokens}:${outputTokens}`;
    turnId = `gemini:${String(sessionId).slice(0, 16)}:${gid}`;
  } else {
    turnId = obj.turnId || obj.uuid || obj.id || createHash('sha1').update(`${sourceId}:${sessionId}:${ts}:${inputTokens}:${outputTokens}`).digest('hex').slice(0, 16);
  }

  const status = isErr
    ? normalizeErrorStatus(obj.apiErrorStatus || obj.error || obj.content || obj.status)
    : 'ok';

  return {
    id: turnId,
    ts,
    source: sourceId,
    machine,
    model,
    project,
    branch: obj.gitBranch || obj.branch || fileCtx?.branch || '',
    cwd,
    sessionId,
    parentSessionId,
    isSubagent,
    subagentName: obj.subagentName || obj.agent_name || (isSubagent ? basename(filePath, '.jsonl') : null),
    inputTokens,
    outputTokens,
    thinkingTokens: Math.min(outputTokens, thinkingTokens),
    cacheReadTokens,
    cacheWriteTokens,
    contextWindow: Number(obj.context_window || obj.contextWindow || inferFallbackContextWindow(model)),
    durationMs,
    ttftMs,
    estimated: false,
    status,
    isError: isErr,
    toolName: obj?.toolName || obj?.tool || null,
    filePathRef: obj?.filePath || null,
    commandRef: obj?.command || null
  };
}

export function createScanner({ home = homedir(), checkpointPath = null, env = process.env } = {}) {
  const fileMeta = new Map();       // filePath -> { ino, offset, mtimeMs, sourceId }
  const fileCtxMap = new Map();     // filePath -> per-file parsing context (cwd, model, seenTotals, agyDb...)
  const sessionLastModel = new Map(); // `${source}:${sessionId}` -> last known non-unknown model
  const recordIndexById = new Map();
  const records = [];
  const sourceStats = new Map();
  const sourceTurnCounts = new Map();
  const hotPool = new Map();        // filePath -> { sourceId, mtimeMs }
  const backfillQueue = [];         // { filePath, sourceId, pos, endPos }
  const almaScanner = createAlmaSourceScanner(home);
  let lastDiscoveryAt = 0;
  let mutationSeq = 0;
  let metrics = { hotPolls: 0, fullDiscoveries: 0, bytesRead: 0, linesSkippedByNeedle: 0, backfillChunks: 0 };

  function replaceSourceRecords(sourceId, nextRecords) {
    const kept = [];
    recordIndexById.clear();
    sourceTurnCounts.clear();
    for (const r of records) {
      if (r.source === sourceId) continue;
      recordIndexById.set(r.id, kept.length);
      kept.push(r);
      sourceTurnCounts.set(r.source, (sourceTurnCounts.get(r.source) || 0) + 1);
    }
    records.length = 0;
    for (const r of kept) records.push(r);
    let added = 0;
    for (const r of nextRecords) {
      added += pushRecord(r);
    }
    mutationSeq++;
    return added;
  }

  async function syncAlmaSource(settings = {}, now = Date.now(), force = false, { minIntervalMs = 0 } = {}) {
    const enabled = settings.enableAlma !== false;
    const dbPath = resolveAlmaDbPath(settings, home);
    if (!enabled) {
      if ((sourceTurnCounts.get('alma') || 0) > 0) {
        replaceSourceRecords('alma', []);
      }
      sourceStats.set('alma', {
        id: 'alma',
        name: 'Alma',
        path: dbPath,
        files: existsSync(dbPath) ? 1 : 0,
        turns: 0,
        enabled: false,
        updatedAt: now
      });
      return 0;
    }
    const res = await almaScanner.scan(settings, { force, minIntervalMs });
    let delta = 0;
    if (res.incremental) {
      for (const r of res.deltaRecords) {
        delta += pushRecord(r);
      }
    } else if (res.changed) {
      const prevCount = sourceTurnCounts.get('alma') || 0;
      replaceSourceRecords('alma', res.records);
      delta = Math.max(0, res.records.length - prevCount);
    }
    const st = res.stats;
    const detail = st.acpDeduped > 0
      ? `Alma (主${st.mainCount} · 辅${st.auxCount} · 去重ACP ${st.acpDeduped})`
      : (st.auxCount > 0 ? `Alma (主${st.mainCount} · 辅${st.auxCount})` : 'Alma');
    sourceStats.set('alma', {
      id: 'alma',
      name: detail,
      path: st.dbPath || dbPath,
      files: st.exists ? 1 : 0,
      turns: sourceTurnCounts.get('alma') || 0,
      enabled: true,
      meta: st,
      updatedAt: now
    });
    return delta;
  }

  function getFileCtx(filePath, sourceId) {
    let ctx = fileCtxMap.get(filePath);
    if (!ctx) {
      ctx = {};
      if (sourceId === 'antigravity') {
        const convId = extractConvIdFromAgyPath(filePath);
        if (convId) {
          const dbInfo = readAntigravityDb(filePath, convId);
          ctx.agyDb = dbInfo;
          if (dbInfo?.cwd) ctx.cwd = dbInfo.cwd;
          const knownModel = sessionLastModel.get(`antigravity:${convId}`);
          if (knownModel) ctx.model = knownModel;
        }
      }
      fileCtxMap.set(filePath, ctx);
    } else if (sourceId === 'antigravity') {
      // 增量轮询时仅在需要时刷新 SQLite timing
      const convId = extractConvIdFromAgyPath(filePath);
      if (convId) {
        const dbInfo = readAntigravityDb(filePath, convId);
        ctx.agyDb = dbInfo;
        if (dbInfo?.cwd && !ctx.cwd) ctx.cwd = dbInfo.cwd;
        if (!ctx.model) {
          const knownModel = sessionLastModel.get(`antigravity:${convId}`);
          if (knownModel) ctx.model = knownModel;
        }
      }
    }
    return ctx;
  }

  function loadCheckpoint() {
    if (!checkpointPath || !existsSync(checkpointPath)) return false;
    try {
      const parsed = JSON.parse(readFileSync(checkpointPath, 'utf8'));
      // 仅恢复 v5 及以上版本 checkpoint，确保旧版本缓存（含未持久化 fileCtx 导致的 unknown 模型）自动失效重扫
      if (parsed?.v !== CHECKPOINT_VERSION || !Array.isArray(parsed?.records)) return false;
      const files = parsed.files || {};
      for (const [fp, meta] of Object.entries(files)) {
        if (meta && typeof meta.offset === 'number') {
          fileMeta.set(fp, { ino: meta.ino || 0, offset: meta.offset, mtimeMs: meta.mtimeMs || 0, sourceId: meta.sourceId || 'claude' });
          if (meta.ctx && typeof meta.ctx === 'object') {
            const restoredCtx = {};
            if (meta.ctx.model) restoredCtx.model = meta.ctx.model;
            if (meta.ctx.cwd) restoredCtx.cwd = meta.ctx.cwd;
            if (meta.ctx.branch) restoredCtx.branch = meta.ctx.branch;
            if (meta.ctx.sessionId) restoredCtx.sessionId = meta.ctx.sessionId;
            if (meta.ctx.lastReqModel) restoredCtx.lastReqModel = meta.ctx.lastReqModel;
            if (Object.keys(restoredCtx).length) fileCtxMap.set(fp, restoredCtx);
          }
        }
      }
      for (const rec of parsed.records) {
        if (!rec || !rec.id) continue;
        if (recordIndexById.has(rec.id)) continue;
        if (rec.model && rec.model !== 'unknown' && rec.sessionId) {
          sessionLastModel.set(`${rec.source}:${rec.sessionId}`, rec.model);
        }
        recordIndexById.set(rec.id, records.length);
        records.push(rec);
        sourceTurnCounts.set(rec.source, (sourceTurnCounts.get(rec.source) || 0) + 1);
      }
      return true;
    } catch { return false; }
  }
  loadCheckpoint();

  function saveCheckpoint() {
    if (!checkpointPath) return false;
    try {
      mkdirSync(dirname(checkpointPath), { recursive: true });
      const pendingBackfillFiles = new Set(backfillQueue.map(j => j.filePath));
      const files = {};
      for (const [fp, meta] of fileMeta.entries()) {
        if (pendingBackfillFiles.has(fp)) continue;
        const rawCtx = fileCtxMap.get(fp);
        const ctx = rawCtx ? {
          ...(rawCtx.model && rawCtx.model !== 'unknown' ? { model: rawCtx.model } : {}),
          ...(rawCtx.cwd ? { cwd: rawCtx.cwd } : {}),
          ...(rawCtx.branch ? { branch: rawCtx.branch } : {}),
          ...(rawCtx.sessionId ? { sessionId: rawCtx.sessionId } : {}),
          ...(rawCtx.lastReqModel && rawCtx.lastReqModel !== 'unknown' ? { lastReqModel: rawCtx.lastReqModel } : {})
        } : null;
        files[fp] = {
          ino: meta.ino,
          offset: meta.offset,
          mtimeMs: meta.mtimeMs,
          sourceId: meta.sourceId,
          ...(ctx && Object.keys(ctx).length ? { ctx } : {})
        };
      }
      const persistedRecords = records.filter(r => r.source !== 'alma');
      writeFileSync(checkpointPath, JSON.stringify({ v: CHECKPOINT_VERSION, savedAt: Date.now(), files, records: persistedRecords }));
      return true;
    } catch { return false; }
  }

  function getDefaultRoots(settings = {}) {
    const roots = [];
    const claudeBase = expandHome(settings.claudeDir || env.CLAUDE_CONFIG_DIR || '', home) || join(home, '.claude');
    const codexBase = expandHome(settings.codexDir || env.CODEX_HOME || '', home) || join(home, '.codex');

    if (settings.enableClaude !== false) {
      roots.push({ id: 'claude', name: 'Claude Code', dir: join(claudeBase, 'projects'), exts: ['.jsonl'] });
    }
    const orcaAppData = process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'orca')
      : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'orca');
    if (settings.enableCodex !== false) {
      const codexDirs = [join(codexBase, 'sessions')];
      const orcaCodex = join(orcaAppData, 'codex-runtime-home');
      if (existsSync(orcaCodex)) codexDirs.push(orcaCodex);
      roots.push({ id: 'codex', name: 'Codex CLI', dir: codexDirs[0], dirs: codexDirs, exts: ['.jsonl'], dedupeCodex: true });
    }
    if (settings.enableAntigravity !== false) {
      roots.push({
        id: 'antigravity',
        name: 'Antigravity',
        dir: join(home, '.gemini', 'antigravity-cli', 'brain'),
        exts: ['.jsonl'],
        discover: () => discoverAntigravityTranscripts(home, env)
      });
    }
    if (settings.enableGemini !== false) {
      roots.push({ id: 'gemini', name: 'Gemini CLI', dir: join(home, '.gemini', 'tmp'), exts: ['.json'] });
    }
    if (settings.enablePi !== false) {
      roots.push({ id: 'pi', name: 'Pi Agent', dir: join(home, '.pi', 'agent', 'sessions'), exts: ['.jsonl'] });
    }
    const extra = String(settings.extraFolders || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    for (const rawDir of extra) {
      roots.push({ id: 'extra', name: `Extra (${basename(rawDir)})`, dir: expandHome(rawDir, home), exts: ['.jsonl'] });
    }
    return roots;
  }

  function pushRecord(rec) {
    if (!rec || !rec.id) return 0;
    const sessKey = rec.sessionId ? `${rec.source}:${rec.sessionId}` : '';
    if (rec.model && rec.model !== 'unknown') {
      if (sessKey) sessionLastModel.set(sessKey, rec.model);
      rec.contextWindow = almaScanner.resolveContextWindow(rec.model, rec.provider);
    } else if (sessKey && sessionLastModel.has(sessKey)) {
      rec.model = sessionLastModel.get(sessKey);
      rec.contextWindow = almaScanner.resolveContextWindow(rec.model, rec.provider);
    }
    const existingIdx = recordIndexById.get(rec.id);
    if (existingIdx !== undefined) {
      const prev = records[existingIdx];
      prev.inputTokens = Math.max(prev.inputTokens || 0, rec.inputTokens || 0);
      prev.outputTokens = Math.max(prev.outputTokens || 0, rec.outputTokens || 0);
      prev.thinkingTokens = Math.max(prev.thinkingTokens || 0, rec.thinkingTokens || 0);
      prev.cacheReadTokens = Math.max(prev.cacheReadTokens || 0, rec.cacheReadTokens || 0);
      prev.cacheWriteTokens = Math.max(prev.cacheWriteTokens || 0, rec.cacheWriteTokens || 0);
      if (rec.ts > prev.ts) prev.ts = rec.ts;
      if (rec.durationMs > (prev.durationMs || 0)) {
        prev.durationMs = rec.durationMs;
        prev.estimated = Boolean(rec.estimated);
      }
      if (rec.ttftMs > (prev.ttftMs || 0)) prev.ttftMs = rec.ttftMs;
      if (Number(rec.contextTokens) > 0 && (rec.ts >= prev.ts || !(Number(prev.contextTokens) > 0))) {
        prev.contextTokens = Math.round(Number(rec.contextTokens));
      }
      if ((!prev.model || prev.model === 'unknown') && rec.model && rec.model !== 'unknown') prev.model = rec.model;
      const isWeakProject = p => !p || p === 'unknown' || /^\d{2}$/.test(p) || p === 'sessions';
      if (rec.cwd && (!prev.cwd || (isWeakProject(prev.project) && !isWeakProject(rec.project)))) {
        prev.cwd = rec.cwd;
        if (rec.project) prev.project = rec.project;
      } else if (isWeakProject(prev.project) && rec.project && !isWeakProject(rec.project)) {
        prev.project = rec.project;
      }
      if (!prev.branch && rec.branch) prev.branch = rec.branch;
      if (rec.isError || (rec.status && rec.status !== 'ok')) {
        prev.isError = true;
        prev.status = rec.status;
      }
      return 0;
    }
    recordIndexById.set(rec.id, records.length);
    records.push(rec);
    sourceTurnCounts.set(rec.source, (sourceTurnCounts.get(rec.source) || 0) + 1);
    mutationSeq++;
    return 1;
  }

  function readRangeJsonl(filePath, sourceId, startPos, endPos, machine = 'local', dropFirstPartial = false) {
    if (endPos <= startPos) return 0;
    const fileCtx = getFileCtx(filePath, sourceId);
    let added = 0;
    let leftover = '';
    const fd = openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, endPos - startPos));
      let pos = startPos;
      let isFirstChunk = dropFirstPartial;
      while (pos < endPos) {
        const toRead = Math.min(buf.length, endPos - pos);
        const bytesRead = readSync(fd, buf, 0, toRead, pos);
        if (bytesRead <= 0) break;
        pos += bytesRead;
        metrics.bytesRead += bytesRead;
        const slice = buf.subarray(0, bytesRead);
        if (!leftover && !lineHasUsageNeedle(slice)) {
          const lastNl = slice.lastIndexOf(10);
          leftover = lastNl >= 0 ? slice.subarray(lastNl + 1).toString('utf8') : '';
          metrics.linesSkippedByNeedle++;
          isFirstChunk = false;
          continue;
        }
        const text = leftover + slice.toString('utf8');
        const lines = text.split('\n');
        if (isFirstChunk) { lines.shift(); isFirstChunk = false; }
        leftover = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          if (!lineHasUsageNeedle(line)) { metrics.linesSkippedByNeedle++; continue; }
          added += pushRecord(parseJsonlLine(line, sourceId, filePath, machine, fileCtx));
        }
      }
      if (leftover.trim() && lineHasUsageNeedle(leftover)) {
        added += pushRecord(parseJsonlLine(leftover, sourceId, filePath, machine, fileCtx));
      }
    } finally {
      closeSync(fd);
    }
    return added;
  }

  function primeCodexHeaderMeta(filePath, endPos, machine = 'local') {
    const headEnd = Math.min(TAIL_BYTES, endPos);
    if (headEnd <= 0) return;
    const fileCtx = getFileCtx(filePath, 'codex');
    const fd = openSync(filePath, 'r');
    try {
      const buf = Buffer.allocUnsafe(headEnd);
      const bytesRead = readSync(fd, buf, 0, headEnd, 0);
      if (bytesRead <= 0) return;
      metrics.bytesRead += bytesRead;
      const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
      // 仅预读头部 session_meta / turn_context，不计入 token（避免与 backfill 重复）
      for (const line of lines) {
        if (!line || (!line.includes('session_meta') && !line.includes('turn_context'))) continue;
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'session_meta' || obj.type === 'turn_context') {
            parseJsonlLine(line, 'codex', filePath, machine, fileCtx);
          }
        } catch {}
      }
    } finally {
      closeSync(fd);
    }
  }

  function readIncrementalJsonl(filePath, sourceId, machine = 'local') {
    let st;
    try { st = statSync(filePath); } catch { return 0; }
    const prev = fileMeta.get(filePath);
    let offset = (prev && prev.ino === st.ino && st.size >= prev.offset) ? prev.offset : 0;
    if (st.size === offset) return 0;
    if (offset === 0) fileCtxMap.delete(filePath);

    let added = 0;
    if (offset === 0 && st.size > HUGE_FILE_BYTES) {
      const tailStart = Math.max(0, st.size - TAIL_BYTES);
      if (sourceId === 'codex' && tailStart > 0) {
        primeCodexHeaderMeta(filePath, tailStart, machine);
      }
      added = readRangeJsonl(filePath, sourceId, tailStart, st.size, machine, tailStart > 0);
      backfillQueue.push({ filePath, sourceId, pos: 0, endPos: tailStart, machine });
    } else {
      added = readRangeJsonl(filePath, sourceId, offset, st.size, machine, false);
    }

    fileMeta.set(filePath, { ino: st.ino, offset: st.size, mtimeMs: st.mtimeMs, sourceId });
    hotPool.set(filePath, { sourceId, mtimeMs: st.mtimeMs });
    if (hotPool.size > HOT_POOL_MAX) {
      const oldest = [...hotPool.entries()].sort((a, b) => a[1].mtimeMs - b[1].mtimeMs)[0];
      if (oldest) hotPool.delete(oldest[0]);
    }
    return added;
  }

  function readGeminiJson(filePath) {
    let st;
    try { st = statSync(filePath); } catch { return 0; }
    const prev = fileMeta.get(filePath);
    if (prev && prev.mtimeMs === st.mtimeMs && prev.offset === st.size) return 0;
    let added = 0;
    try {
      const doc = JSON.parse(readFileSync(filePath, 'utf8'));
      const msgs = Array.isArray(doc?.messages) ? doc.messages : [];
      const chatsDir = dirname(filePath);
      const projDir = dirname(chatsDir);
      const rootFile = join(projDir, '.project_root');
      let cwd = '';
      if (existsSync(rootFile)) {
        try { cwd = readFileSync(rootFile, 'utf8').trim(); } catch {}
      }
      const dirName = basename(projDir);
      const projectFallback = /^[0-9a-f]{32,}$/i.test(dirName) ? `gemini-${dirName.slice(0, 6)}` : dirName;
      const sessionId = String(doc.sessionId || basename(filePath, '.json'));
      let prevTs = parseTsMs(doc.startTime, 0);

      for (let i = 0; i < msgs.length; i++) {
        const m = msgs[i];
        if (!m || typeof m !== 'object') continue;
        const msgTs = parseTsMs(m.timestamp, 0) || prevTs || Date.now();
        const durMs = prevTs && msgTs > prevTs && msgTs - prevTs < 600_000 ? msgTs - prevTs : 0;
        // 构造兼容 parseJsonlLine 的消息对象（优先支持 m.tokens，并保留 usageMetadata / 顶层字段兼容）
        const enriched = {
          ...m,
          id: m.id != null ? String(m.id) : String(i),
          timestamp: msgTs,
          sessionId,
          cwd: m.cwd || cwd,
          durationMs: Number(m.durationMs || m.duration_ms || durMs || 0)
        };
        const rec = parseJsonlLine(JSON.stringify(enriched), 'gemini', filePath, 'local', { cwd, sessionId });
        if (rec) {
          if (!cwd) rec.project = projectFallback;
          added += pushRecord(rec);
        }
        prevTs = msgTs;
      }
      fileMeta.set(filePath, { ino: st.ino, offset: st.size, mtimeMs: st.mtimeMs, sourceId: 'gemini' });
    } catch {}
    return added;
  }

  // Non-blocking history backfill sliced by time budget (default 5.5ms)
  function backfillStep(budgetMs = 5.5) {
    if (!backfillQueue.length) return 0;
    const t0 = performance.now();
    let totalAdded = 0;
    while (backfillQueue.length && (performance.now() - t0) < budgetMs) {
      const job = backfillQueue[0];
      const stepEnd = Math.min(job.endPos, job.pos + CHUNK_BYTES * 4);
      totalAdded += readRangeJsonl(job.filePath, job.sourceId, job.pos, stepEnd, job.machine, false);
      job.pos = stepEnd;
      metrics.backfillChunks++;
      if (job.pos >= job.endPos) backfillQueue.shift();
    }
    return totalAdded;
  }

  async function scan(settings = {}, options = {}) {
    const now = Date.now();
    const forceDiscovery = Boolean(options.forceDiscovery);
    const hotOnly = !forceDiscovery && Boolean(options.hotOnly) && lastDiscoveryAt > 0 && (now - lastDiscoveryAt) < DISCOVERY_INTERVAL_MS;
    let totalAdded = 0;

    if (hotOnly) {
      metrics.hotPolls++;
      totalAdded += await syncAlmaSource(settings, now, false, { minIntervalMs: options.almaMinIntervalMs ?? 1500 });
      for (const [fp, info] of hotPool.entries()) {
        totalAdded += fp.endsWith('.json') ? readGeminiJson(fp) : readIncrementalJsonl(fp, info.sourceId);
      }
      if (backfillQueue.length) totalAdded += backfillStep(5.5);
      return { added: totalAdded, total: records.length, hotOnly: true, pendingBackfill: backfillQueue.length, sources: [...sourceStats.values()] };
    }

    metrics.fullDiscoveries++;
    lastDiscoveryAt = now;
    totalAdded += await syncAlmaSource(settings, now, forceDiscovery, { minIntervalMs: 0 });
    const roots = getDefaultRoots(settings);
    const enabledIds = new Set(roots.map(r => r.id));

    for (const r of roots) {
      let files;
      if (typeof r.discover === 'function') {
        files = r.discover();
      } else if (Array.isArray(r.dirs)) {
        files = r.dirs.flatMap(d => walkFiles(d, r.exts));
        if (r.dedupeCodex) files = dedupeCodexSessionFiles(files);
      } else {
        files = walkFiles(r.dir, r.exts);
      }
      for (const f of files) {
        totalAdded += f.endsWith('.json') ? readGeminiJson(f) : readIncrementalJsonl(f, r.id);
      }
      sourceStats.set(r.id, {
        id: r.id,
        name: r.name,
        path: r.dir,
        files: files.length,
        turns: sourceTurnCounts.get(r.id) || 0,
        enabled: true,
        updatedAt: now
      });
    }

    // 保留关闭源的状态条目以便设置页开关切换
    const allDefaults = [
      ['claude', 'Claude Code', join(home, '.claude', 'projects')],
      ['codex', 'Codex CLI', join(home, '.codex', 'sessions')],
      ['antigravity', 'Antigravity', join(home, '.gemini', 'antigravity-cli', 'brain')],
      ['gemini', 'Gemini CLI', join(home, '.gemini', 'tmp')],
      ['pi', 'Pi Agent', join(home, '.pi', 'agent', 'sessions')]
    ];
    for (const [id, name, dir] of allDefaults) {
      if (!enabledIds.has(id)) {
        const prev = sourceStats.get(id);
        sourceStats.set(id, {
          id,
          name: prev?.name || name,
          path: prev?.path || dir,
          files: prev?.files || 0,
          turns: sourceTurnCounts.get(id) || 0,
          enabled: false,
          updatedAt: now
        });
      }
    }

    if (backfillQueue.length) {
      totalAdded += backfillStep(5000);
      for (const [id, st] of sourceStats.entries()) {
        st.turns = sourceTurnCounts.get(id) || 0;
      }
    }
    if (totalAdded > 0) saveCheckpoint();
    return { added: totalAdded, total: records.length, hotOnly: false, pendingBackfill: backfillQueue.length, sources: [...sourceStats.values()] };
  }

  return {
    scan,
    scanAsync: scan,
    dispose: () => almaScanner.dispose?.(),
    backfillStep,
    saveCheckpoint,
    getRecords: () => records,
    getSources: () => [...sourceStats.values()],
    getAlmaStats: () => almaScanner.getStats(),
    getAlmaPricingCatalog: () => almaScanner.getPricingCatalog(),
    resolveContextWindow: (model, providerId) => almaScanner.resolveContextWindow(model, providerId),
    getVersion: () => mutationSeq,
    getMetrics: () => ({ ...metrics, hotPoolSize: hotPool.size, pendingBackfill: backfillQueue.length })
  };
}
