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
  const input = Math.max(0, Number(rec.inputTokens ?? rec.input ?? 0));
  const cached = Math.max(0, Number(rec.cacheReadTokens ?? rec.cached ?? 0));
  const cacheWrite = Math.max(0, Number(rec.cacheWriteTokens ?? rec.cacheWrite ?? 0));
  if (rec.source === 'claude' || rec.source === 'alma') return input + cached + cacheWrite;
  return input + cached;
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
  if (ws) return ws;
  if (title) return title;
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
          label: formatSessionLabel(wt.project, wt.branch, title, session),
          ts: rowTs,
          contextTokens: ctxTokens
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

  // 遍历所有记录并按 source:sessionPrefix 保留近 15 分钟内最新一条有效成功记录（避免与 Antigravity 12 位短 ID 重复）
  for (const ev of records) {
    if (!ev || (ev.ts || 0) < cutoff) continue;
    const src = ev.source || 'unknown';
    if (!isEnabled(src)) continue;
    if (ev.isError || (ev.status && ev.status !== 'ok')) continue;
    const sess = String(ev.sessionId || ev.session || 'default');
    const key = `${src}:${sessionPrefix(sess) || sess}`;
    const ctxTokens = singleTurnContextTokens(ev);
    if (ctxTokens <= 0) continue;
    const prev = bySession.get(key);
    if (prev && prev.ts >= ev.ts) continue;
    const srcName = SOURCE_LABELS[src] || src;
    const wt = (!ev.project || ev.project === 'unknown') ? resolveWorktree(ev.cwd) : { project: ev.project, branch: ev.branch };
    const title = ev.sessionTitle || prev?.title;
    bySession.set(key, {
      key,
      source: src,
      session: prev?.session || sess,
      title,
      model: ev.model || prev?.model || undefined,
      project: wt.project || ev.project || prev?.project || 'unknown',
      branch: wt.branch || ev.branch || prev?.branch || undefined,
      cwd: ev.cwd || prev?.cwd || undefined,
      label: prev?.source === 'antigravity' && prev?.label
        ? prev.label
        : `${srcName} · ${formatSessionLabel(wt.project || ev.project, wt.branch || ev.branch, title, sess)}`,
      ts: ev.ts,
      contextTokens: ctxTokens
    });
  }

  const activeThreadId = String(opts.activeThreadId || '').trim();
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
  const top = active[0] || null;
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
    const pct = ((s.contextTokens / CONTEXT_BASE_1M) * 100).toFixed(0);
    return `${s.label} ${fmtContextK(s.contextTokens)} (${pct}%/1M)`;
  });
  if (list.length > 3) items.push(`+${list.length - 3}个`);
  return `ctx 预警 (高危≥${dangerK}k) ｜ ${items.join(' · ')}`.slice(0, 256);
}
