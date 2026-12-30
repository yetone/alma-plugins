// 只读解析 herdr 会话底层日志（Claude Code / Antigravity），按「用户提问 → Agent 回复完」逐轮聚合，
// 复刻 Alma 原生聊天页 9 项用量口径。严守只读：绝不写任何第三方 JSONL 或数据库。
import { closeSync, fstatSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { singleTurnContextTokens } from './context-water.mjs';
import { parseJsonlLine } from './scanner.mjs';

const MAX_FULL_BYTES = 32 * 1024 * 1024;
const TAIL_BYTES = 16 * 1024 * 1024;
const CACHE_MAX = 24;
const CHUNK_BYTES = 1024 * 1024;

// 仅缓存与 turnsMeta/priceBook 无关的 rawTurns；标题、TTFT 与费用每次按当前入参重算
const statsCache = new Map(); // cacheKey -> rawTurns

function readJsonlLines(filePath) {
  const st = statSync(filePath);
  if (st.size <= MAX_FULL_BYTES) {
    return readFileSync(filePath, 'utf8').split(/\r?\n/);
  }
  const fd = openSync(filePath, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const len = size - start;
    const buf = Buffer.allocUnsafe(len);
    let offset = 0;
    while (offset < len) {
      const n = readSync(fd, buf, offset, Math.min(CHUNK_BYTES, len - offset), start + offset);
      if (n <= 0) break;
      offset += n;
    }
    const lines = buf.subarray(0, offset).toString('utf8').split(/\r?\n/);
    if (start > 0 && lines.length > 1) lines.shift(); // 丢弃被截断的首行
    return lines;
  } finally {
    closeSync(fd);
  }
}

function parseTsMs(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number') return raw > 1e12 ? raw : raw * 1000;
  const n = Number(raw);
  if (Number.isFinite(n) && n > 1e9) return n > 1e12 ? n : n * 1000;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : 0;
}

function isClaudeCommandPseudo(content) {
  return typeof content === 'string' && /<(command-name|local-command-stdout|local-command-caveat)\b/.test(content);
}

function cleanClaudePrompt(content) {
  let parts = [];
  if (typeof content === 'string') parts = [{ type: 'text', text: content }];
  else if (Array.isArray(content)) parts = content;
  const texts = [];
  for (const part of parts) {
    if (typeof part === 'string') texts.push(part);
    else if (part && part.type === 'text' && typeof part.text === 'string') texts.push(part.text);
  }
  const raw = texts.join('\n');
  // 斜杠命令的 <command-args> 才是用户真实提问，其余命令包装标签一律不进标题
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw);
  if (args) return args[1].trim();
  if (isClaudeCommandPseudo(raw)) return '';
  return raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<\/?system-reminder>/g, '')
    .trim();
}

// 对齐 Alma 宿主 X8a：剥离 Antigravity USER_INPUT 的包装标签
function cleanAgyPrompt(content) {
  const raw = String(content ?? '');
  const req = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>/.exec(raw);
  if (req) return req[1].trim();
  let out = raw.replace(/^\s*<USER_REQUEST>\r?\n?/, '');
  out = out.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?(<\/\1>|$)/g, '');
  return out.replace(/<\/USER_REQUEST>/g, '').trim();
}

function findTurnMetaById(turnsMeta, id) {
  if (!Array.isArray(turnsMeta) || !id) return null;
  return turnsMeta.find(t => t && t.id === id) || null;
}

function summarizeTurn(raw, { priceBook, turnsMeta = [], index } = {}) {
  const steps = raw.steps || [];
  const meta = findTurnMetaById(turnsMeta, raw.id);
  let inFresh = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let out = 0;
  let think = 0;
  let usd = 0;
  let savedUsd = 0;
  let unpriced = false;
  let over200k = false;
  let peakContextTokens = 0;
  let firstStepTs = 0;
  let lastStepTs = 0;

  for (const step of steps) {
    inFresh += Number(step.inputTokens || 0);
    cacheRead += Number(step.cacheReadTokens || 0);
    cacheWrite += Number(step.cacheWriteTokens || 0);
    out += Number(step.outputTokens || 0);
    think += Number(step.thinkingTokens || 0);
    peakContextTokens = Math.max(peakContextTokens, singleTurnContextTokens(step));
    const ts = Number(step.ts || 0);
    if (ts > 0) {
      if (!firstStepTs || ts < firstStepTs) firstStepTs = ts;
      if (ts > lastStepTs) lastStepTs = ts;
    }
    if (priceBook && typeof priceBook.estimateTurnCost === 'function') {
      const cost = priceBook.estimateTurnCost(step);
      usd += Number(cost?.usd || 0);
      savedUsd += Number(cost?.savedUsd || 0);
      if (cost?.unpriced) unpriced = true;
      if (cost?.over200k) over200k = true;
    } else {
      unpriced = true;
    }
  }

  const totalInputTokens = inFresh + cacheRead + cacheWrite;
  const totalTokens = totalInputTokens + out;
  const cacheDenom = inFresh + cacheRead;
  const cacheHitRate = cacheDenom > 0 ? +((cacheRead / cacheDenom) * 100).toFixed(1) : 0;
  let durationMs = Number(raw.durationMs || 0);
  let durationEstimated = Boolean(raw.durationEstimated);
  // agy 实测耗时按去重后的步骤求和，避免重复 step_index 双倍累计
  if (raw.agent === 'agy') {
    const agyDur = steps.reduce((s, step) => s + Math.max(0, Number(step.durationMs || 0)), 0);
    if (agyDur > 0) {
      durationMs = agyDur;
      durationEstimated = false;
    }
  }
  if (durationMs <= 0 && firstStepTs > 0 && lastStepTs > firstStepTs) {
    durationMs = lastStepTs - firstStepTs;
    durationEstimated = true;
  }
  if (durationMs <= 0) durationEstimated = true;
  const rawSpeed = durationMs > 0 ? +((out / (durationMs / 1000))).toFixed(1) : null;
  const avgTokPerSec = rawSpeed != null && Number.isFinite(rawSpeed) && rawSpeed <= 10_000 ? rawSpeed : null;
  const ttftMs = Number(raw.ttftMs) > 0 ? Math.round(Number(raw.ttftMs)) : null;
  const prompt = String(meta?.text || raw.prompt || '').trim();

  return {
    id: raw.id,
    index,
    ts: raw.ts || firstStepTs || 0,
    endTs: raw.endTs || lastStepTs || raw.ts || 0,
    agent: raw.agent,
    sessionId: raw.sessionId || '',
    title: String(meta?.text || raw.title || prompt.slice(0, 80) || '（未识别提问）').slice(0, 120),
    prompt,
    model: raw.model || 'unknown',
    inputTokens: inFresh,
    totalInputTokens,
    outputTokens: out,
    thinkingTokens: think,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    cacheHitRate,
    totalTokens,
    ttftMs,
    durationMs: durationMs > 0 ? Math.round(durationMs) : 0,
    durationEstimated,
    avgTokPerSec,
    peakTokPerSec: null,
    peakContextTokens,
    usd: +usd.toFixed(6),
    savedUsd: +savedUsd.toFixed(6),
    unpriced,
    over200k,
    stepCount: steps.length,
    missingMetrics: [ttftMs == null ? 'ttftMs' : null, 'peakTokPerSec'].filter(Boolean)
  };
}

function createTurn(partial) {
  return {
    id: partial.id,
    ts: partial.ts || 0,
    endTs: partial.endTs || 0,
    agent: partial.agent,
    sessionId: partial.sessionId || '',
    prompt: partial.prompt || '',
    title: partial.title || '',
    model: partial.model || 'unknown',
    durationMs: 0,
    durationEstimated: true,
    ttftMs: 0,
    stepsMap: new Map(),
    stepOrder: []
  };
}

function addStep(turn, key, step) {
  if (!turn.stepOrder.includes(key)) turn.stepOrder.push(key);
  turn.stepsMap.set(key, step); // last-wins 去重（同 message.id 分块写多行）
  if (!turn.ttftMs && Number(step.ttftMs) > 0) turn.ttftMs = Number(step.ttftMs);
  if (step.model && step.model !== 'unknown') turn.model = step.model;
}

function finalizeRawTurns(turns) {
  return turns
    .map(t => ({ ...t, steps: stepsOf(t) }))
    .sort((a, b) => b.ts - a.ts || b.endTs - a.endTs);
}

function stepsOf(turn) {
  // Map 保持插入序，last-wins 覆盖值不会打乱步骤顺序
  return turn.stepOrder.map(k => turn.stepsMap.get(k)).filter(Boolean);
}

function parseClaudeRaw(lines, { filePath, sessionId }) {
  const turns = [];
  const fileCtx = { sessionId };
  let current = null;
  let pendingCommandTitle = '';
  const ensureTurn = (ts) => {
    if (!current) {
      current = createTurn({
        id: `claude-turn-implicit-${ts}-${turns.length}`,
        ts,
        agent: 'claude',
        sessionId,
        prompt: pendingCommandTitle,
        title: pendingCommandTitle || '（日志截断，缺少用户轮次起点）'
      });
      turns.push(current);
      pendingCommandTitle = '';
    }
    return current;
  };

  for (const line of lines) {
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (!obj || typeof obj !== 'object' || obj.isSidechain === true) continue;
    const ts = parseTsMs(obj.timestamp);

    if (obj.type === 'user') {
      if (ts) fileCtx.lastReqTs = ts;
      if (obj.isMeta || obj.isCompactSummary || obj.subtype === 'compact_summary') continue;
      const rawContent = obj.message?.content;
      const prompt = cleanClaudePrompt(rawContent);
      // 斜杠命令与本地命令回显不单独切轮；命令参数仅作为紧随其后的真实步骤的标题
      if (isClaudeCommandPseudo(rawContent)) {
        if (prompt) pendingCommandTitle = prompt;
        continue;
      }
      if (!prompt) continue;
      current = createTurn({
        id: obj.uuid || `claude-turn-${ts}-${turns.length}`,
        ts,
        agent: 'claude',
        sessionId: sessionId || obj.sessionId || '',
        prompt,
        title: prompt.slice(0, 80)
      });
      turns.push(current);
      pendingCommandTitle = '';
      continue;
    }

    if (obj.type === 'api-request' && ts) {
      fileCtx.lastReqTs = ts;
      continue;
    }

    if (obj.type === 'system' && obj.subtype === 'turn_duration' && current) {
      const d = Number(obj.durationMs || 0);
      if (d > 0) {
        current.durationMs = d;
        current.durationEstimated = false;
        if (ts) current.endTs = ts;
      }
      continue;
    }

    if (obj.type !== 'assistant') continue;
    const msg = obj.message;
    const usage = msg?.usage;
    if (!usage || typeof usage !== 'object') continue;
    const rec = parseJsonlLine(line, 'claude', filePath, 'local', fileCtx);
    if (!rec) continue;
    const msgId = String(msg.id || '');
    const reqId = String(obj.requestRef || obj.requestId || '');
    const key = msgId ? `${msgId}:${reqId}` : String(obj.uuid || ts || rec.id);
    const turn = ensureTurn(ts || rec.ts);
    addStep(turn, key, rec);
    if (ts) turn.endTs = Math.max(turn.endTs, ts);
  }

  return finalizeRawTurns(turns);
}

// 对齐 Alma 宿主 Fln 的 step_index 从后向前单调过滤，剔除 rewind 废弃分支
function filterAgyMonotonic(objs) {
  let ceiling = Infinity;
  const kept = [];
  for (let i = objs.length - 1; i >= 0; i--) {
    const step = objs[i].step_index;
    if (step >= 0 && step < ceiling) kept.push(objs[i]);
    if (step >= 0) ceiling = Math.min(ceiling, step);
  }
  return kept.reverse();
}

function parseAgyRaw(lines, { filePath, sessionId, agyDb }) {
  const objs = [];
  for (const line of lines) {
    if (!line || line.indexOf('"step_index"') < 0) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj && typeof obj.step_index === 'number') objs.push(obj);
  }
  const chrono = filterAgyMonotonic(objs);
  const turns = [];
  const fileCtx = { agyDb };
  let current = null;
  const ensureTurn = (ts) => {
    if (!current) {
      current = createTurn({
        id: `agy-turn-implicit-${ts}-${turns.length}`,
        ts,
        agent: 'agy',
        sessionId,
        title: '（日志截断，缺少用户轮次起点）'
      });
      turns.push(current);
    }
    return current;
  };

  for (const obj of chrono) {
    const ts = parseTsMs(obj.created_at);
    if (obj.type === 'USER_INPUT') {
      const key = `agy:${obj.step_index}`;
      const prompt = cleanAgyPrompt(obj.content);
      if (!prompt) continue;
      current = createTurn({
        id: key,
        ts,
        agent: 'agy',
        sessionId,
        prompt,
        title: prompt.slice(0, 80)
      });
      turns.push(current);
      continue;
    }
    if (obj.type !== 'PLANNER_RESPONSE') continue;
    const rec = parseJsonlLine(JSON.stringify(obj), 'antigravity', filePath, 'local', fileCtx);
    if (!rec) continue;
    const turn = ensureTurn(ts || rec.ts);
    addStep(turn, `agy:${obj.step_index}`, rec);
    if (ts) turn.endTs = Math.max(turn.endTs, ts);
  }

  return finalizeRawTurns(turns);
}

function agyDbSignature(agyDb) {
  const timings = agyDb?.timings;
  if (!(timings instanceof Map)) return 'none';
  let hash = 2166136261;
  const text = [...timings.entries()]
    .map(([idx, t]) => `${idx}:${t?.startMs || 0}:${t?.ttftMs || 0}:${t?.durMs || 0}`)
    .join('|');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${timings.size}:${(hash >>> 0).toString(16)}:${agyDb?.cwd || ''}`;
}

/**
 * 只读解析 herdr 会话底层 JSONL 并聚合逐轮 9 项用量。
 * 仅缓存与 turnsMeta/priceBook 无关的 rawTurns（缓存签名含 filePath + mtimeMs + size + agent + agyDb）；
 * 标题、TTFT 与费用每次按当前入参重算，>32MB 只读尾 16MB。
 */
export function parseHerdrTurnsFromFile(filePath, opts = {}) {
  const {
    agent = 'claude',
    sessionId = '',
    turnsMeta = [],
    priceBook = null,
    agyDb = null
  } = opts;
  if (!filePath) return [];
  let st;
  try { st = statSync(filePath); } catch { return []; }
  if (!st.isFile()) return [];
  const dbSig = agent === 'agy' ? agyDbSignature(agyDb) : 'none';
  const cacheKey = `${filePath}|${agent}|${st.mtimeMs}:${st.size}|${dbSig}`;
  let rawTurns = statsCache.get(cacheKey);
  if (!rawTurns) {
    const lines = readJsonlLines(filePath);
    rawTurns = agent === 'agy'
      ? parseAgyRaw(lines, { filePath, sessionId, agyDb })
      : parseClaudeRaw(lines, { filePath, sessionId });
    if (statsCache.size >= CACHE_MAX) statsCache.delete(statsCache.keys().next().value);
    statsCache.set(cacheKey, rawTurns);
  }
  return rawTurns
    .map((t, idx) => summarizeTurn(t, { priceBook, turnsMeta, index: idx }))
    .sort((a, b) => b.ts - a.ts || b.endTs - a.endTs)
    .map((t, idx) => ({ ...t, index: idx }));
}

/**
 * 兜底：当原始 JSONL 不可读（远端 pane / 文件被轮转）时，从扫描器记录按会话与时间邻近度聚合逐轮用量。
 */
export function buildTurnsFromRecords(records, opts = {}) {
  const { turnsMeta = [], priceBook = null } = opts;
  const ordered = (Array.isArray(records) ? records : [])
    .filter(Boolean)
    .slice()
    .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
  const groups = [];
  let current = null;
  for (const rec of ordered) {
    const ts = Number(rec.ts || 0);
    const sid = rec.sessionId || rec.session || '';
    const breakByGap = current && ts - current.endTs > 10 * 60_000;
    if (!current || current.sessionId !== sid || breakByGap) {
      current = {
        id: rec.id || `herdr-turn-${ts || 0}-${groups.length}`,
        ts,
        endTs: ts,
        agent: rec.source || 'claude',
        sessionId: sid,
        prompt: '',
        title: '',
        model: rec.model || 'unknown',
        durationMs: Number(rec.durationMs || 0),
        durationEstimated: !rec.durationMs,
        ttftMs: Number(rec.ttftMs || 0),
        stepsMap: new Map(),
        stepOrder: []
      };
      groups.push(current);
    }
    current.endTs = Math.max(current.endTs, ts);
    const key = String(rec.id || `step-${ts}-${groups.length}-${current.stepOrder.length}`);
    current.stepsMap.set(key, rec);
    if (!current.stepOrder.includes(key)) current.stepOrder.push(key);
  }
  const turns = groups.map((g, idx) => {
    const meta = turnsMeta[idx] || turnsMeta[turnsMeta.length - 1 - idx] || null;
    if (meta?.text) {
      g.prompt = meta.text;
      g.title = String(meta.text).slice(0, 80);
    }
    return summarizeTurn({ ...g, steps: stepsOf(g) }, { priceBook, turnsMeta, index: idx });
  });
  return turns.sort((a, b) => b.ts - a.ts || b.endTs - a.endTs).map((t, idx) => ({ ...t, index: idx }));
}

export function clearHerdrTurnsCache() {
  statsCache.clear();
}
