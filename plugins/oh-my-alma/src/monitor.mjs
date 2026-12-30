// Event-time real-time throughput, area-true request bars, unified token accounting,
// and agent/subagent attribution engine (inspired by ccyet/orca-token-monitor).

import { singleTurnContextTokens } from './context-water.mjs';

const AGENT_LABELS = {
  alma: 'Alma',
  claude: 'Claude Code',
  codex: 'Codex CLI',
  antigravity: 'Antigravity',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  pi: 'Pi Agent',
  extra: 'Custom Agent'
};

const WINDOW_MS = 10_000; // 10-second sliding event-time window
const LIVE_RECENCY_MS = 20_000; // Consider agent live if step ended within 20s

function safeDurationMs(rec) {
  if (rec.durationMs && rec.durationMs > 0) return rec.durationMs;
  // 绘图宽度兜底估算（不作为真实速度采样；真实速度仅来自 durationMs > 0 且 !estimated）
  return Math.max(800, Math.round(((rec.outputTokens || 0) / 55) * 1000));
}

function canonicalSessionId(rec) {
  return rec.parentSessionId || rec.sessionId || 'default';
}

/**
 * Compute proportional event-time throughput (tok/s) over [windowStart, windowEnd].
 * Prevents 110s long-thinking steps from inflating 10s window speed by 11x, and
 * naturally sums concurrent subagent streams without read-time cold-start spikes.
 */
export function computeWindowTokPerSec(records, windowEnd, windowMs = WINDOW_MS) {
  const windowStart = windowEnd - windowMs;
  let tokensInWindow = 0;
  for (const r of records) {
    const dur = safeDurationMs(r);
    const stepEnd = r.ts;
    const stepStart = stepEnd - dur;
    const overlapStart = Math.max(stepStart, windowStart);
    const overlapEnd = Math.min(stepEnd, windowEnd);
    if (overlapEnd > overlapStart) {
      const share = (overlapEnd - overlapStart) / dur;
      tokensInWindow += (r.outputTokens || 0) * share;
    }
  }
  return +(tokensInWindow / (windowMs / 1000)).toFixed(1);
}

export function buildMonitorSnapshot(records, options = {}) {
  const now = options.now ?? Date.now();
  const maxBars = options.maxBars || 32;
  const herdrSessions = Array.isArray(options.herdrSessions) ? options.herdrSessions : [];
  const herdrBySession = new Map();
  for (const h of herdrSessions) {
    if (h?.sessionId) herdrBySession.set(String(h.sessionId), h);
  }
  const sessionMeta = options.sessionMeta && typeof options.sessionMeta === 'object' ? options.sessionMeta : {};
  const activeThreadId = options.activeThreadId ? String(options.activeThreadId) : '';
  const lastAlmaActivatedAt = Number(options.lastAlmaActivatedAt || 0);

  // Build workspace sessions list across all records first
  const sessionMap = new Map();
  for (const r of records) {
    const sid = canonicalSessionId(r);
    const existing = sessionMap.get(sid) || {
      sessionId: sid,
      project: r.project || 'workspace',
      agents: new Set(),
      totalTokens: 0,
      outTokens: 0,
      contextPeak: 0,
      contextWindow: r.contextWindow || 200_000,
      lastTs: 0,
      turns: []
    };
    if (r.title && !existing.title) existing.title = r.title;
    existing.agents.add(r.source || 'claude');
    const turnTotal = (r.inputTokens || 0) + (r.outputTokens || 0) + (r.cacheReadTokens || 0) + (r.cacheWriteTokens || 0);
    existing.totalTokens += turnTotal;
    existing.outTokens += (r.outputTokens || 0);
    if (!r.isSubagent) {
      const ctx = singleTurnContextTokens(r);
      if (ctx > existing.contextPeak) {
        existing.contextPeak = ctx;
        if (r.contextWindow) existing.contextWindow = r.contextWindow;
      }
    }
    if (r.ts > existing.lastTs) existing.lastTs = r.ts;
    existing.turns.push(r);
    sessionMap.set(sid, existing);
  }

  // Include catalogued herdr sessions even before any scanner records arrive
  for (const h of herdrSessions) {
    const sid = h?.sessionId ? String(h.sessionId) : '';
    if (!sid || sessionMap.has(sid)) continue;
    sessionMap.set(sid, {
      sessionId: sid,
      project: h.cwd ? h.cwd.split('/').pop() : (h.tab || 'workspace'),
      title: h.title || '',
      agents: new Set([h.agent || 'herdr']),
      totalTokens: 0,
      outTokens: 0,
      contextPeak: 0,
      contextWindow: 200_000,
      lastTs: 0,
      turns: []
    });
  }

  const sessions = [...sessionMap.values()]
    .map(s => {
      const isLive = (now - s.lastTs) <= LIVE_RECENCY_MS;
      const tokPerSec = s.lastTs ? computeWindowTokPerSec(s.turns, s.lastTs) : 0;
      const h = herdrBySession.get(s.sessionId) || null;
      const meta = sessionMeta[s.sessionId] || null;
      const kind = h ? 'herdr' : ((meta?.kind === 'alma' || s.sessionId === activeThreadId) ? 'alma' : 'cli');
      const label = h
        ? (h.tab || h.title || s.project)
        : (kind === 'alma' ? (meta?.title || s.title || s.project) : s.project);
      return {
        sessionId: s.sessionId,
        project: s.project,
        kind,
        label,
        paneId: h?.paneId || null,
        herdrAgent: h?.agent || null,
        herdrStatus: h?.status || null,
        herdrFile: h?.file || null,
        isActiveThread: kind === 'alma' && s.sessionId === activeThreadId,
        status: isLive ? 'live' : 'idle',
        agentCount: s.agents.size,
        agents: [...s.agents],
        tokPerSec,
        totalTokens: s.totalTokens,
        contextPeak: s.contextPeak,
        contextWindow: s.contextWindow,
        contextPct: s.contextWindow > 0 ? Math.min(100, Math.round((s.contextPeak / s.contextWindow) * 100)) : 0,
        lastTs: s.lastTs
      };
    })
    .sort((a, b) => b.lastTs - a.lastTs);

  const RUNNING_HERDR = new Set(['running', 'working', 'streaming']);
  const herdrList = sessions.filter(s => s.kind === 'herdr');
  const detectedSession =
    // 1) Actively running herdr pane
    herdrList.find(s => RUNNING_HERDR.has(String(s.herdrStatus || '').toLowerCase())) ||
    // 2) Herdr pane that produced newer records than the last Alma activation (within 120s)
    herdrList.find(s =>
      s.lastTs > lastAlmaActivatedAt && s.lastTs > 0 && (now - s.lastTs) <= 120_000
    ) ||
    // 3) Current Alma thread
    (activeThreadId ? (sessions.find(s => s.sessionId === activeThreadId) || {
      sessionId: activeThreadId,
      kind: 'alma',
      label: sessionMeta[activeThreadId]?.title || activeThreadId,
      isActiveThread: true,
      lastTs: 0
    }) : null) ||
    // 4) Most recent herdr or any session
    herdrList[0] || sessions[0] || null;

  const selectedSession = options.sessionId === 'auto'
    ? (detectedSession?.sessionId || 'all')
    : (options.sessionId || 'all');

  // Scope records by selectedSession
  const scoped = (selectedSession === 'all'
    ? records
    : records.filter(r => canonicalSessionId(r) === selectedSession)
  ).slice().sort((a, b) => a.ts - b.ts);

  // Unified Token Accounting
  let inFresh = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let out = 0;
  let think = 0;
  let contextPeak = 0;
  let contextWindow = 200_000;

  for (const r of scoped) {
    inFresh += (r.inputTokens || 0);
    cacheRead += (r.cacheReadTokens || 0);
    cacheWrite += (r.cacheWriteTokens || 0);
    out += (r.outputTokens || 0);
    think += (r.thinkingTokens || 0);
    if (!r.isSubagent) {
      const ctx = singleTurnContextTokens(r);
      if (ctx > contextPeak) {
        contextPeak = ctx;
        if (r.contextWindow) contextWindow = r.contextWindow;
      }
    }
  }

  const totalInput = inFresh + cacheRead + cacheWrite;
  const total = totalInput + out;
  // 对齐统一缓存命中率分母：仅 fresh input + cacheRead，不含 cacheWrite
  const cacheDenom = inFresh + cacheRead;
  const cacheHitRate = cacheDenom > 0 ? +((cacheRead / cacheDenom) * 100).toFixed(1) : 0;
  const thinkPct = out > 0 ? +((think / out) * 100).toFixed(1) : 0;
  const contextPct = contextWindow > 0 ? Math.min(100, Math.round((contextPeak / contextWindow) * 100)) : 0;

  // Area-true request bars (width = durationMs, height = tokPerSec, area = outTokens)
  const recentTurns = scoped.slice(-maxBars);
  let peakTokPerSec = 0;
  let totalBarOut = 0;
  let totalBarSec = 0;

  const bars = recentTurns.map(r => {
    const durationMs = safeDurationMs(r);
    const durSec = durationMs / 1000;
    const rawTps = durSec > 0 ? +((r.outputTokens || 0) / durSec).toFixed(1) : 0;
    const isOutlier = rawTps > 10_000;
    const tokPerSec = isOutlier ? 0 : rawTps;
    const estimated = Boolean(r.estimated || !r.durationMs);
    if (!estimated && !isOutlier && tokPerSec > peakTokPerSec) peakTokPerSec = tokPerSec;
    if (!isOutlier) {
      totalBarOut += (r.outputTokens || 0);
      totalBarSec += durSec;
    }
    return {
      id: r.id,
      ts: r.ts,
      durationMs,
      tokPerSec,
      outlier: isOutlier,
      outTokens: r.outputTokens || 0,
      thinkTokens: r.thinkingTokens || 0,
      inFresh: r.inputTokens || 0,
      cacheRead: r.cacheReadTokens || 0,
      cacheWrite: r.cacheWriteTokens || 0,
      agentId: r.source || 'claude',
      agentName: AGENT_LABELS[r.source] || r.source || 'Agent',
      model: r.model || 'unknown',
      sessionId: canonicalSessionId(r),
      isSubagent: Boolean(r.isSubagent),
      subagentName: r.subagentName || null,
      estimated
    };
  });

  if (peakTokPerSec === 0 && bars.length > 0) {
    peakTokPerSec = Math.max(0, ...bars.filter(b => b.tokPerSec <= 10_000).map(b => b.tokPerSec));
  }
  const avgTokPerSec = totalBarSec > 0 ? +(totalBarOut / totalBarSec).toFixed(1) : 0;

  const latestTurn = scoped[scoped.length - 1] || null;
  let status = 'idle';
  let mainTokPerSec = 0;
  let elapsedSec = 0;

  if (latestTurn) {
    const ageMs = Math.max(0, now - latestTurn.ts);
    if (ageMs <= LIVE_RECENCY_MS) {
      status = 'live';
      mainTokPerSec = computeWindowTokPerSec(scoped, latestTurn.ts);
      elapsedSec = +(safeDurationMs(latestTurn) / 1000).toFixed(1);
    } else {
      status = 'last_turn';
      const durSec = safeDurationMs(latestTurn) / 1000;
      mainTokPerSec = durSec > 0 ? +((latestTurn.outputTokens || 0) / durSec).toFixed(1) : 0;
      elapsedSec = +durSec.toFixed(1);
    }
  }

  // Per-agent & subagent attribution
  const agentMap = new Map();
  for (const r of scoped) {
    const aid = r.source || 'claude';
    const entry = agentMap.get(aid) || {
      agentId: aid,
      agentName: AGENT_LABELS[aid] || aid,
      model: r.model || 'unknown',
      inFresh: 0,
      cacheRead: 0,
      cacheWrite: 0,
      out: 0,
      think: 0,
      total: 0,
      lastTs: 0,
      turns: [],
      subagentsMap: new Map()
    };
    const turnTotal = (r.inputTokens || 0) + (r.outputTokens || 0) + (r.cacheReadTokens || 0) + (r.cacheWriteTokens || 0);
    entry.inFresh += (r.inputTokens || 0);
    entry.cacheRead += (r.cacheReadTokens || 0);
    entry.cacheWrite += (r.cacheWriteTokens || 0);
    entry.out += (r.outputTokens || 0);
    entry.think += (r.thinkingTokens || 0);
    entry.total += turnTotal;
    if (r.ts >= entry.lastTs) {
      entry.lastTs = r.ts;
      entry.model = r.model || entry.model;
    }
    entry.turns.push(r);

    if (r.isSubagent) {
      const subId = r.subagentName || r.sessionId;
      const sub = entry.subagentsMap.get(subId) || {
        id: subId,
        model: r.model || 'unknown',
        out: 0,
        total: 0,
        turns: 0,
        lastTs: 0
      };
      sub.out += (r.outputTokens || 0);
      sub.total += turnTotal;
      sub.turns += 1;
      sub.lastTs = Math.max(sub.lastTs, r.ts);
      sub.model = r.model || sub.model;
      entry.subagentsMap.set(subId, sub);
    }
    agentMap.set(aid, entry);
  }

  const agents = [...agentMap.values()]
    .map(a => {
      const isLive = (now - a.lastTs) <= LIVE_RECENCY_MS;
      const tokPerSec = a.lastTs ? computeWindowTokPerSec(a.turns, a.lastTs) : 0;
      const sharePct = total > 0 ? +((a.total / total) * 100).toFixed(1) : 0;
      return {
        agentId: a.agentId,
        agentName: a.agentName,
        model: a.model,
        status: isLive ? 'live' : 'idle',
        tokPerSec,
        inFresh: a.inFresh,
        cacheRead: a.cacheRead,
        cacheWrite: a.cacheWrite,
        out: a.out,
        think: a.think,
        total: a.total,
        sharePct,
        subagentCount: a.subagentsMap.size,
        subagents: [...a.subagentsMap.values()].sort((x, y) => y.total - x.total)
      };
    })
    .sort((a, b) => b.total - a.total);

  const activeAgentCount = agents.filter(a => a.status === 'live').length;

  return {
    updatedAt: now,
    selectedSession,
    detectedSession,
    status,
    mainTokPerSec,
    peakTokPerSec,
    avgTokPerSec,
    elapsedSec,
    activeAgentCount,
    totals: {
      inFresh,
      cacheRead,
      cacheWrite,
      out,
      think,
      thinkPct,
      total,
      cacheHitRate,
      contextPeak,
      contextWindow,
      contextPct
    },
    bars,
    agents,
    sessions
  };
}

export function nextPollIntervalMs(snapshot, idleSinceMs = 0) {
  if (snapshot.status === 'live' || snapshot.activeAgentCount > 0) return 350;
  if (idleSinceMs < 30_000) return 1500;
  if (idleSinceMs < 180_000) return 10_000;
  return 30_000;
}

export function buildMonitorMarkdown(snapshot, lang = 'zh') {
  const fmt = n => n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n));
  const t = snapshot.totals;
  const statusLabel = lang === 'zh'
    ? ({ live: '实时', last_turn: '上一轮', idle: '空闲' }[snapshot.status] || '空闲')
    : ({ live: 'LIVE', last_turn: 'LAST TURN', idle: 'IDLE' }[snapshot.status] || 'IDLE');

  const lines = lang === 'zh'
    ? [
        `### OhMyAlma 实时监控摘要 (${statusLabel})`,
        `- **输出速率**: \`${snapshot.mainTokPerSec} tok/s\`（峰值 \`${snapshot.peakTokPerSec}\` · 均值 \`${snapshot.avgTokPerSec}\` · 耗时 \`${snapshot.elapsedSec}s\`）`,
        `- **统一口径 Token**: 总计 \`${fmt(t.total)}\` ｜ 新输入 \`${fmt(t.inFresh)}\` ｜ 缓存读 \`${fmt(t.cacheRead)}\` ｜ 缓存写 \`${fmt(t.cacheWrite)}\` ｜ 输出 \`${fmt(t.out)}\`（思考 \`${t.thinkPct}%\`）`,
        `- **缓存命中率 / 上下文占用**: \`${t.cacheHitRate}%\` / \`${fmt(t.contextPeak)} / ${fmt(t.contextWindow)} (${t.contextPct}%)\``,
        '',
        '| 智能体 | 模型 | 速率 | 总 Token | 占比 | 子任务 |',
        '| :--- | :--- | ---: | ---: | ---: | ---: |',
        ...snapshot.agents.map(a => `| ${a.agentName} | \`${a.model}\` | ${a.tokPerSec} tok/s | ${fmt(a.total)} | ${a.sharePct}% | ${a.subagentCount} |`)
      ]
    : [
        `### OhMyAlma Live Monitor Summary (${statusLabel})`,
        `- **Throughput**: \`${snapshot.mainTokPerSec} tok/s\` (Peak \`${snapshot.peakTokPerSec}\` · Avg \`${snapshot.avgTokPerSec}\` · Elapsed \`${snapshot.elapsedSec}s\`)`,
        `- **Unified Tokens**: Total \`${fmt(t.total)}\` | Fresh In \`${fmt(t.inFresh)}\` | Cache Read \`${fmt(t.cacheRead)}\` | Cache Write \`${fmt(t.cacheWrite)}\` | Out \`${fmt(t.out)}\` (Think \`${t.thinkPct}%\`)`,
        `- **Cache Hit / Context**: \`${t.cacheHitRate}%\` / \`${fmt(t.contextPeak)} / ${fmt(t.contextWindow)} (${t.contextPct}%)\``,
        '',
        '| Agent | Model | Speed | Total | Share | Subagents |',
        '| :--- | :--- | ---: | ---: | ---: | ---: |',
        ...snapshot.agents.map(a => `| ${a.agentName} | \`${a.model}\` | ${a.tokPerSec} tok/s | ${fmt(a.total)} | ${a.sharePct}% | ${a.subagentCount} |`)
      ];

  return lines.join('\n');
}
