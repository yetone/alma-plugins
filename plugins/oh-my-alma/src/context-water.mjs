import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path, { join } from 'node:path';
import { readAntigravityDb } from './antigravity-db.mjs';

export const ACTIVE_CONTEXT_WINDOW_MS = 15 * 60_000;
const CONTEXT_BASE_1M = 1_000_000;
const HEAD_READ_BYTES = 64 * 1024;
const TAIL_READ_BYTES = 256 * 1024;

const SOURCE_LABELS = {
  alma: 'Alma',
  claude: 'Claude Code',
  codex: 'Codex',
  antigravity: 'Antigravity',
  gemini: 'Gemini',
  pi: 'Pi',
  extra: 'Extra'
};

export function sessionPrefix(id) {
  return String(id || '').trim().slice(0, 12).toLowerCase();
}

export function normFsPath(p) {
  return String(p || '').replace(/^file:\/\//, '').replace(/\\/g, '/').replace(/\/+$/, '');
}

export function isPathInside(target, root) {
  if (!target || !root) return false;
  return target === root || target.startsWith(`${root}/`);
}

export function fmtContextK(tokens) {
  const k = Number(tokens || 0) / 1000;
  if (k >= 10) return `${Math.round(k)}k`;
  if (k >= 1) return `${Number(k.toFixed(1))}k`;
  return `${Math.max(0, Math.round(Number(tokens || 0)))}`;
}

export function singleTurnContextTokens(rec) {
  if (!rec) return 0;
  // 真实单步上下文优先（Alma agent_op_traces.context_tokens / metadata.usage / Antigravity 日志），
  // 缺失时才回退按整轮累计输入估算，避免多步工具调用累计值被误当窗口占用。
  const explicit = Math.max(0, Number(rec.contextTokens ?? 0));
  if (explicit > 0) return explicit;
  const input = Math.max(0, Number(rec.inputTokens ?? rec.input ?? 0));
  const cached = Math.max(0, Number(rec.cacheReadTokens ?? rec.cached ?? 0));
  const cacheWrite = Math.max(0, Number(rec.cacheWriteTokens ?? rec.cacheWrite ?? 0));
  if (rec.source === 'claude' || rec.source === 'alma') return input + cached + cacheWrite;
  return input + cached;
}

// Alma 的 usage_records.input_tokens 是整条消息内多次请求的累计值（会虚高十几倍）；
// 真实单步上下文优先（agent_op_traces.context_tokens / metadata.usage / 日志），缺失才回退累计估算。
export function recordContextTokens(rec) {
  return singleTurnContextTokens(rec);
}

function buildSessionLabel(srcName, project, branch, title, session) {
  return `${srcName} · ${formatSessionLabel(project, branch, title, session)}`;
}

function readSliceUtf8(fd, pos, len) {
  if (len <= 0) return '';
  const buf = Buffer.allocUnsafe(len);
  const n = readSync(fd, buf, 0, len, pos);
  return buf.subarray(0, n).toString('utf8');
}

function unescapeLogText(raw) {
  return String(raw || '')
    .replace(/\\r/g, '')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, ' ')
    .replace(/\\"/g, '"');
}

function extractShortTitle(headText) {
  const unescaped = unescapeLogText(headText);
  const m = unescaped.match(/<USER_REQUEST>\s*([^\r\n<]+)/);
  if (!m?.[1]) return undefined;
  const clean = m[1]
    .replace(/\/(?:Users|home)\/[^\s，)）"']+/g, p => path.posix.basename(p))
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return undefined;
  return clean.length > 18 ? `${clean.slice(0, 18)}…` : clean;
}

function extractHeadWorkspace(headText) {
  const unescaped = unescapeLogText(headText);
  const m1 = unescaped.match(/Active Workspaces:\s*\n-\s*([^\r\n"<]+)/);
  if (m1?.[1]) return m1[1].trim();
  const m2 = unescaped.match(/Command Working Directory:\s*([^\r\n"<]+)/);
  return m2?.[1]?.trim();
}

function defaultResolveWorktree(cwd) {
  const norm = normFsPath(cwd);
  if (!norm) return { project: 'unknown', branch: undefined };
  return { project: path.posix.basename(norm) || 'unknown', branch: undefined };
}

function formatSessionLabel(project, branch, title, session) {
  const ws = project && project !== 'unknown'
    ? (branch && branch !== 'main' && branch !== 'master' ? `${project}/${branch}` : project)
    : '';
  const cleanTitle = title ? String(title).replace(/\s+/g, ' ').trim() : '';
  const shortTitle = cleanTitle.length > 22 ? `${cleanTitle.slice(0, 22)}…` : cleanTitle;
  if (ws && shortTitle) return `${shortTitle} · ${ws}`;
  if (shortTitle) return shortTitle;
  if (ws) return ws;
  return session ? String(session).slice(0, 8) : '未知会话';
}

function parseIsoMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === 'string' && v) {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return 0;
}

function statFileSafe(p) {
  try {
    const st = statSync(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function discoverActiveAgyCandidates(homeDir, minMtimeMs) {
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

  pushBrainDir(join(homeDir, '.gemini', 'antigravity-cli', 'brain'));

  const bestByConv = new Map();
  for (const brainDir of brainDirs) {
    let entries;
    try { entries = readdirSync(brainDir, { withFileTypes: true }); } catch { continue; }
    for (const d of entries) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const logsDir = join(brainDir, d.name, '.system_generated', 'logs');
      // 优先选择 compact 主文件 transcript.jsonl，缺失时回退 transcript_full.jsonl
      let targetFile = join(logsDir, 'transcript.jsonl');
      let st = statFileSafe(targetFile);
      if (!st) {
        targetFile = join(logsDir, 'transcript_full.jsonl');
        st = statFileSafe(targetFile);
      }
      if (!st || st.size <= 0) continue;
      if (minMtimeMs && st.mtimeMs < minMtimeMs) continue;
      const cand = { convId: d.name, filePath: targetFile, size: st.size, mtimeMs: st.mtimeMs };
      const key = d.name.toLowerCase();
      const prev = bestByConv.get(key);
      if (!prev || cand.mtimeMs > prev.mtimeMs || (cand.mtimeMs === prev.mtimeMs && cand.size > prev.size)) {
        bestByConv.set(key, cand);
      }
    }
  }
  return [...bestByConv.values()];
}

const agySessionCache = new Map();

function scanAntigravityActiveSessions(homeDir, cutoffTs, resolveWorktree) {
  const out = [];
  const candidates = discoverActiveAgyCandidates(homeDir, cutoffTs);
  for (const cand of candidates) {
    const targetFile = cand.filePath;
    const hit = agySessionCache.get(targetFile);
    if (hit && hit.mtimeMs === cand.mtimeMs && hit.size === cand.size) {
      if (hit.item && hit.item.ts >= cutoffTs) out.push(hit.item);
      continue;
    }

    let found = null;
    let fd = -1;
    try {
      fd = openSync(targetFile, 'r');
      const head = readSliceUtf8(fd, 0, Math.min(cand.size, HEAD_READ_BYTES));
      const tailOffset = Math.max(0, cand.size - TAIL_READ_BYTES);
      const tail = readSliceUtf8(fd, tailOffset, cand.size - tailOffset);
      const lines = tail.split('\n');
      if (tailOffset > 0 && lines.length > 1) lines.shift();

      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();
        if (!line) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const isPlanner = row.type === 'PLANNER_RESPONSE';
        const hasTokens = row.input_tokens != null || row.cache_read_tokens != null;
        if (!isPlanner && !hasTokens) continue;

        const rowTs = parseIsoMs(row.created_at) || cand.mtimeMs;
        if (rowTs < cutoffTs) break;
        const ctxTokens = Math.max(0, Number(row.input_tokens || 0)) + Math.max(0, Number(row.cache_read_tokens || 0));
        if (ctxTokens <= 0) continue;

        let cwd = extractHeadWorkspace(head);
        if (!cwd) {
          try { cwd = readAntigravityDb(targetFile, cand.convId)?.cwd || undefined; } catch {}
        }
        const wt = resolveWorktree(cwd);
        const title = extractShortTitle(head);
        const session = cand.convId.slice(0, 12);
        found = {
          key: `antigravity:${session}`,
          source: 'antigravity',
          session,
          title,
          project: wt.project,
          branch: wt.branch,
          cwd,
          label: buildSessionLabel('Antigravity', wt.project, wt.branch, title, session),
          ts: rowTs,
          contextTokens: ctxTokens,
          contextWindow: 1_000_000
        };
        out.push(found);
        break;
      }
      if (agySessionCache.size > 256) agySessionCache.clear();
      agySessionCache.set(targetFile, { mtimeMs: cand.mtimeMs, size: cand.size, item: found });
    } catch {
      // 忽略写入中的瞬态读取异常
    } finally {
      if (fd >= 0) {
        try { closeSync(fd); } catch {}
      }
    }
  }
  return out;
}

export function evaluateContextWater(opts = {}) {
  const records = Array.isArray(opts.records) ? opts.records : [];
  const enabledSources = opts.enabledSources || null;
  const resolveWorktree = typeof opts.resolveWorktree === 'function' ? opts.resolveWorktree : defaultResolveWorktree;
  const warnK = Math.max(1, Number(opts.warnK || 400));
  const dangerK = Math.max(warnK, Number(opts.dangerK || 500));
  const now = opts.now ?? Date.now();
  const cutoff = now - ACTIVE_CONTEXT_WINDOW_MS;
  const bySession = new Map();

  const isEnabled = (src) => !enabledSources || enabledSources.has(src);

  if (opts.scanAntigravity && isEnabled('antigravity')) {
    const agyList = scanAntigravityActiveSessions(opts.homeDir || homedir(), cutoff, resolveWorktree);
    for (const item of agyList) {
      const normKey = `${item.source}:${sessionPrefix(item.session)}`;
      bySession.set(normKey, { ...item, key: normKey });
    }
  }

  // 遍历所有记录并按会话保留近 15 分钟内最新一条有效成功记录（Alma 用完整 thread ID，避免跨会话误标当前对话）
  for (const ev of records) {
    if (!ev || (ev.ts || 0) < cutoff) continue;
    const src = ev.source || 'unknown';
    if (!isEnabled(src)) continue;
    // aux / 子代理后台请求不代表用户会话的上下文窗口，排除在活跃水位之外
    if (ev.isSubagent || ev.isAux) continue;
    if (ev.isError || (ev.status && ev.status !== 'ok')) continue;
    const sess = String(ev.sessionId || ev.session || 'default');
    const key = src === 'alma' ? `${src}:${sess}` : `${src}:${sessionPrefix(sess) || sess}`;
    const ctxTokens = recordContextTokens(ev);
    if (ctxTokens <= 0) continue;
    const prev = bySession.get(key);
    if (prev && prev.ts >= ev.ts) continue;
    const srcName = SOURCE_LABELS[src] || src;
    const wt = (!ev.project || ev.project === 'unknown') ? resolveWorktree(ev.cwd) : { project: ev.project, branch: ev.branch };
    const title = ev.sessionTitle || prev?.title;
    bySession.set(key, {
      key,
      source: src,
      session: sess,
      title,
      model: ev.model || prev?.model || undefined,
      project: wt.project || ev.project || prev?.project || 'unknown',
      branch: wt.branch || ev.branch || prev?.branch || undefined,
      cwd: ev.cwd || prev?.cwd || undefined,
      contextWindow: Number(ev.contextWindow) > 0 ? Number(ev.contextWindow) : undefined,
      label: prev?.source === 'antigravity' && prev?.label
        ? prev.label
        : buildSessionLabel(srcName, wt.project || ev.project, wt.branch || ev.branch, title, sess),
      ts: ev.ts,
      contextTokens: ctxTokens
    });
  }

  const activeThreadId = String(opts.activeThreadId || '').trim();
  // 当前会话优先采用 Alma 原生 /api/threads/:id/context-usage 的真值，
  // 解决房间主线程无 usage_records 行或压缩后旧值过时的问题。
  const native = opts.activeThreadContext;
  const nativeThreadId = String(native?.threadId || activeThreadId || '').trim();
  const nativeTokens = Math.max(0, Number(native?.contextTokens || 0));
  if (nativeThreadId && nativeTokens > 0) {
    const key = `alma:${nativeThreadId}`;
    const prev = bySession.get(key);
    const wtProject = prev?.project || native?.project;
    const title = native?.title || prev?.title;
    bySession.set(key, {
      key,
      source: 'alma',
      session: nativeThreadId,
      title,
      model: native?.model || prev?.model || undefined,
      project: wtProject || 'unknown',
      branch: prev?.branch || native?.branch || undefined,
      cwd: prev?.cwd || native?.cwd || undefined,
      contextWindow: Number(native?.contextWindow) > 0 ? Number(native.contextWindow) : prev?.contextWindow,
      label: buildSessionLabel('Alma', wtProject, prev?.branch || native?.branch, title, nativeThreadId),
      ts: Math.max(prev?.ts || 0, now),
      contextTokens: nativeTokens,
    });
  }
  const almaActiveIds = new Set(
    (Array.isArray(opts.almaActiveThreads) ? opts.almaActiveThreads : [])
      .map(t => String(t?.id || '').trim())
      .filter(Boolean)
  );
  const snap = opts.agentSnapshot || null;
  const filtered = [];
  for (const item of bySession.values()) {
    const pfx = sessionPrefix(item.session);
    const live = snap?.runningByPrefix?.get?.(pfx);
    if (item.source === 'alma') {
      const isCur = Boolean(activeThreadId && item.session === activeThreadId);
      const isGen = isCur || almaActiveIds.has(item.session);
      filtered.push({
        ...item,
        ...(isCur ? { isActiveThread: true } : {}),
        ...(isGen ? { running: true } : {})
      });
      continue;
    }
    if (live) {
      filtered.push({ ...item, terminalId: live.terminalId, workspaceId: live.workspaceId, running: true });
      continue;
    }
    if (snap?.closedPrefixes?.has?.(pfx)) continue;
    if (snap?.emptyWorkspacePaths?.length && item.cwd) {
      const nc = normFsPath(item.cwd);
      if (snap.emptyWorkspacePaths.some(wp => isPathInside(nc, wp))) continue;
    }
    filtered.push(item);
  }

  const active = filtered.sort(
    (a, b) => Number(Boolean(b.isActiveThread)) - Number(Boolean(a.isActiveThread)) || b.contextTokens - a.contextTokens || b.ts - a.ts
  );
  // 展示顺序把当前对话置顶，但水位/top 必须按真实最大上下文判定，避免低占用的当前对话掩盖高危会话
  const top = active.reduce((best, s) => (!best || s.contextTokens > best.contextTokens ? s : best), null);
  const warnTokens = warnK * 1000;
  const dangerTokens = dangerK * 1000;
  const exceeded = active.filter(s => s.contextTokens >= warnTokens);
  const level = !top || top.contextTokens < warnTokens
    ? 'normal'
    : top.contextTokens >= dangerTokens
      ? 'danger'
      : 'warn';

  return { active, top, exceeded, level, warnK, dangerK };
}

export function buildContextAlertTooltip(exceeded, dangerK = 500) {
  const list = Array.isArray(exceeded) ? exceeded : [];
  if (!list.length) return '活跃上下文水位正常';
  const items = list.slice(0, 3).map(s => {
    const base = Math.max(1000, Number(s.contextWindow) || CONTEXT_BASE_1M);
    const pct = ((s.contextTokens / base) * 100).toFixed(0);
    return `${s.label} ${fmtContextK(s.contextTokens)} (${pct}%)`;
  });
  if (list.length > 3) items.push(`+${list.length - 3}个`);
  return `ctx 预警 (高危≥${dangerK}k) ｜ ${items.join(' · ')}`.slice(0, 256);
}
