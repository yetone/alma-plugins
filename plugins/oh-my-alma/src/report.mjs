import { evaluateContextWater } from './context-water.mjs';

const DAY_MS = 86_400_000;
const MIN_DECODE_WINDOW_MS = 100;
const MAX_PLAUSIBLE_TPS = 10_000;
const HELD_WINDOW_MS = 1000;
const HELD_TTFT_SHARE = 4;
const SHORT_WINDOW_MS = 1000;
const SHORT_WINDOW_MIN_OUTPUT = 100;

function localDayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function localDayStartTs(ts) {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function isErrorRecord(r) {
  return Boolean(r.isError || (r.status && r.status !== 'ok') || r.error);
}

// 速度计算：对齐 ai-usage query.ts，失败请求不计入，扣除 TTFT（若有），并过滤 >10,000 tok/s 异常值
export function calcRecordSpeed(r) {
  if (isErrorRecord(r)) return 0;
  const out = Number(r.outputTokens || 0);
  const durMs = Number(r.durationMs || 0);
  if (!(out > 0) || !(durMs > 0)) return 0;

  const ttftMs = Number(r.ttftMs || 0);
  if (ttftMs > 0) {
    const win = durMs - ttftMs;
    if (win >= MIN_DECODE_WINDOW_MS) {
      const heldBurst = win < HELD_WINDOW_MS && ttftMs > HELD_TTFT_SHARE * win;
      const tinySample = win < SHORT_WINDOW_MS && out < SHORT_WINDOW_MIN_OUTPUT;
      if (!heldBurst && !tinySample) {
        const tps = out / (win / 1000);
        if (tps <= MAX_PLAUSIBLE_TPS) return Math.round(tps);
      }
    }
  }

  // 保底总耗时下界（要求真实耗时 > 200ms 且不超过 10,000 tok/s）
  if (durMs > 200) {
    const floorTps = out / (durMs / 1000);
    if (floorTps <= MAX_PLAUSIBLE_TPS) return Math.round(floorTps);
  }
  return 0;
}

function addBucketBreakdown(target, key, tok, usd, speed) {
  const k = key || 'unknown';
  let entry = target[k];
  if (!entry) {
    entry = { tokens: 0, usd: 0, reqs: 0, speeds: [] };
    target[k] = entry;
  }
  entry.tokens += tok;
  entry.usd += usd;
  entry.reqs += 1;
  if (speed > 0) entry.speeds.push(speed);
}

function normalizeFilter(query = {}) {
  const excludeCache = Boolean(query.excludeCache ?? query.noCache);
  const provider = query.provider && query.provider !== 'all' ? query.provider : null;
  const sources = Array.isArray(query.sources) && query.sources.length
    ? new Set(query.sources.filter(Boolean))
    : (provider ? new Set([provider]) : null);
  const machine = query.machine && query.machine !== 'all' ? query.machine : null;
  const modelsList = Array.isArray(query.models) && query.models.length
    ? query.models.filter(Boolean)
    : (query.model && query.model !== 'all' ? [query.model] : []);
  const models = modelsList.length ? new Set(modelsList) : null;
  const project = query.project && query.project !== 'all' ? query.project : null;
  const session = query.session && query.session !== 'all' ? query.session : null;
  const worktreeRoots = Array.isArray(query.worktreeRoots) ? query.worktreeRoots : null;
  return {
    excludeCache,
    sources,
    machine,
    models,
    project,
    session,
    worktreeOnly: Boolean(query.worktreeOnly),
    worktreeRoots
  };
}

function matchesCommonFilter(r, f) {
  if (f.sources && !f.sources.has(r.source)) return false;
  if (f.machine && r.machine !== f.machine) return false;
  if (f.models && !f.models.has(r.model)) return false;
  if (f.project && r.project !== f.project) return false;
  if (f.session && r.sessionId !== f.session && `${r.source}:${r.sessionId}` !== f.session) return false;
  if (f.worktreeOnly && f.worktreeRoots && f.worktreeRoots.length) {
    if (!r.cwd || !f.worktreeRoots.some(root => r.cwd.startsWith(root))) return false;
  }
  return true;
}

function computeStreak(dayMapOrSet, todayStart) {
  let streak = 0;
  let cursor = todayStart;
  // 若今天暂无活动，允许从昨天开始计算连续活跃天数
  const hasDay = (k) => dayMapOrSet instanceof Map ? ((dayMapOrSet.get(k)?.tokens || 0) > 0) : dayMapOrSet.has(k);
  if (!hasDay(localDayKey(cursor))) cursor -= DAY_MS;
  for (let i = 0; i < 365; i++) {
    if (hasDay(localDayKey(cursor))) {
      streak++;
      cursor -= DAY_MS;
    } else break;
  }
  return streak;
}

function buildHeatmap(records, priceBook, query, now) {
  const f = normalizeFilter(query);
  const todayStart = localDayStartTs(now);
  const todayDate = new Date(todayStart);
  const todayKey = localDayKey(todayStart);
  // Monday-first week offset (Mon=0 .. Sun=6)
  const monOffset = (todayDate.getDay() + 6) % 7;
  const thisWeekMon = todayStart - monOffset * DAY_MS;
  const startMon = thisWeekMon - 25 * 7 * DAY_MS;

  const dayMap = new Map();
  for (const r of records) {
    if (r.ts < startMon || r.ts > todayStart + DAY_MS - 1) continue;
    if (!matchesCommonFilter(r, f)) continue;
    const day = localDayKey(r.ts);
    const tok = (r.inputTokens || 0) + (r.outputTokens || 0) + (f.excludeCache ? 0 : ((r.cacheReadTokens || 0) + (r.cacheWriteTokens || 0)));
    const costInfo = priceBook.estimateTurnCost(r);
    let agg = dayMap.get(day);
    if (!agg) {
      agg = { day, tokens: 0, usd: 0, reqs: 0 };
      dayMap.set(day, agg);
    }
    agg.tokens += tok;
    agg.usd += costInfo.usd || 0;
    agg.reqs += 1;
  }

  // 相对 max 5 阶等级，对齐 ai-usage query-views.ts
  let maxVal = 0;
  for (const agg of dayMap.values()) {
    if (agg.tokens > maxVal) maxVal = agg.tokens;
  }
  const safeMax = Math.max(1, maxVal);

  const days = [];
  let totalTokens = 0;
  let totalUsd = 0;
  let activeDays = 0;
  let bestDay = null;
  for (let i = 0; i < 26 * 7; i++) {
    const ts = startMon + i * DAY_MS;
    const key = localDayKey(ts);
    const future = ts > todayStart;
    const agg = dayMap.get(key);
    const tokens = agg ? agg.tokens : 0;
    const usd = agg ? +agg.usd.toFixed(4) : 0;
    const reqs = agg ? agg.reqs : 0;
    let level = 0;
    if (!future && tokens > 0) {
      activeDays++;
      totalTokens += tokens;
      totalUsd += agg.usd;
      level = Math.min(4, Math.ceil((tokens / safeMax) * 4));
      if (!bestDay || tokens > bestDay.tokens) {
        bestDay = { day: key, tokens, usd, reqs };
      }
    }
    days.push({ day: key, tokens, usd, reqs, level, future });
  }

  const streak = computeStreak(dayMap, todayStart);

  return {
    today: todayKey,
    totalTokens,
    totalUsd: +totalUsd.toFixed(2),
    activeDays,
    streak,
    bestDay,
    days
  };
}

export function rangeBounds(range, now = Date.now(), customStart, customEnd) {
  const d = new Date(now);
  const startToday = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (range === 'today') return [startToday, now];
  if (range === 'yesterday') return [startToday - DAY_MS, startToday - 1];
  if (range === '7d') return [startToday - 6 * DAY_MS, now];
  if (range === '30d') return [startToday - 29 * DAY_MS, now];
  if (range === 'month') return [new Date(d.getFullYear(), d.getMonth(), 1).getTime(), now];
  if (range === '90d') return [startToday - 89 * DAY_MS, now];
  if (range === 'custom' && customStart && customEnd) {
    const s = Date.parse(String(customStart).slice(0, 10) + 'T00:00:00');
    const e = Date.parse(String(customEnd).slice(0, 10) + 'T23:59:59.999');
    if (Number.isFinite(s) && Number.isFinite(e)) {
      return [Math.min(s, e), Math.max(s + 1, e)];
    }
  }
  return [0, now];
}

function resolvePrevBounds(range, fromTs, toTs) {
  if (range === 'all' || fromTs <= 0) return null;
  let spanMs;
  if (range === 'today' || range === 'yesterday') spanMs = DAY_MS;
  else if (range === '7d') spanMs = 7 * DAY_MS;
  else if (range === '30d') spanMs = 30 * DAY_MS;
  else if (range === '90d') spanMs = 90 * DAY_MS;
  else spanMs = Math.max(DAY_MS, toTs - fromTs + 1);
  return [fromTs - spanMs, fromTs - 1];
}

function computeDeltaPct(cur, prev) {
  if (prev > 0) return +(((cur - prev) / prev) * 100).toFixed(1);
  if (cur > 0) return null; // 上周期为 0，无百分比环比基准
  return 0;
}

export function evaluateContextWatermark(records, now = Date.now(), warnK = 400, dangerK = 500, extra = {}) {
  return evaluateContextWater({
    records,
    now,
    warnK,
    dangerK,
    enabledSources: extra.enabledSources,
    homeDir: extra.homeDir,
    scanAntigravity: Boolean(extra.scanAntigravity),
    resolveWorktree: extra.resolveWorktree,
    agentSnapshot: extra.agentSnapshot,
    activeThreadId: extra.activeThreadId,
    almaActiveThreads: extra.almaActiveThreads,
    activeThreadContext: extra.activeThreadContext
  });
}

export function filterAndPriceRecords(records, priceBook, query = {}, now = Date.now()) {
  const range = query.range || '7d';
  const customStart = query.customStart || query.customFrom;
  const customEnd = query.customEnd || query.customTo;
  const [fromTs, toTs] = rangeBounds(range, now, customStart, customEnd);
  const f = normalizeFilter(query);

  const filtered = [];
  for (const r of records) {
    if (r.ts < fromTs || r.ts > toTs) continue;
    if (!matchesCommonFilter(r, f)) continue;
    const costInfo = priceBook.estimateTurnCost(r);
    const speed = calcRecordSpeed(r);
    const isErr = isErrorRecord(r);
    filtered.push({
      ...r,
      ...costInfo,
      speed,
      isError: isErr,
      status: isErr ? (r.status || 'error') : 'ok'
    });
  }
  return { filtered, fromTs, toTs, filter: f, range };
}

function summarizeSimple(list, excludeCache) {
  let totalIn = 0, totalOut = 0, totalCR = 0, totalCW = 0, totalUsd = 0, savedUsd = 0;
  for (const r of list) {
    totalIn += r.inputTokens || 0;
    totalOut += r.outputTokens || 0;
    totalCR += r.cacheReadTokens || 0;
    totalCW += r.cacheWriteTokens || 0;
    totalUsd += r.usd || 0;
    savedUsd += r.savedUsd || 0;
  }
  const totalTokens = totalIn + totalOut + (excludeCache ? 0 : totalCR + totalCW);
  // 对齐 ai-usage query.ts:157，缓存命中率分母不含 cacheWrite（仅 input + cacheRead）
  const cacheDenom = totalIn + totalCR;
  const cacheHitRate = cacheDenom > 0 ? +(totalCR / cacheDenom * 100).toFixed(1) : 0;
  return {
    totalTokens,
    totalIn,
    totalOut,
    totalCR,
    totalCW,
    totalUsd: +totalUsd.toFixed(2),
    savedUsd: +savedUsd.toFixed(2),
    cacheHitRate,
    requests: list.length
  };
}

export function buildReport(records, priceBook, query = {}, now = Date.now()) {
  const { filtered, fromTs, toTs, filter: f, range } = filterAndPriceRecords(records, priceBook, query, now);
  const excludeCache = f.excludeCache;

  // 收集全量可用模型与机器列表供前端动态渲染筛选下拉
  const modelCountMap = new Map();
  const machineSet = new Set();
  for (const r of records) {
    if (r.model && r.model !== 'unknown') {
      modelCountMap.set(r.model, (modelCountMap.get(r.model) || 0) + 1);
    }
    if (r.machine) machineSet.add(r.machine);
  }
  const availableModels = [...modelCountMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([m]) => m);
  const availableMachines = [...machineSet].sort();

  // 计算上一周期对比数据（delta 环比）
  let prevKpis = null;
  let deltas = null;
  const prevBounds = resolvePrevBounds(range, fromTs, toTs);
  if (prevBounds) {
    const [pFrom, pTo] = prevBounds;
    const prevList = [];
    for (const r of records) {
      if (r.ts < pFrom || r.ts > pTo) continue;
      if (!matchesCommonFilter(r, f)) continue;
      const costInfo = priceBook.estimateTurnCost(r);
      prevList.push({ ...r, ...costInfo });
    }
    prevKpis = summarizeSimple(prevList, excludeCache);
    const curSum = summarizeSimple(filtered, excludeCache);
    deltas = {
      tokensPct: computeDeltaPct(curSum.totalTokens, prevKpis.totalTokens),
      usdPct: computeDeltaPct(curSum.totalUsd, prevKpis.totalUsd),
      requestsPct: computeDeltaPct(curSum.requests, prevKpis.requests),
      cacheHitRateDiff: +(curSum.cacheHitRate - prevKpis.cacheHitRate).toFixed(1)
    };
  }

  let totalIn = 0, totalOut = 0, totalCR = 0, totalCW = 0, totalUsd = 0, savedUsd = 0;
  let hasOver200k = false;
  const unpricedModelsSet = new Set();
  let unpricedCount = 0;
  const sessions = new Set();
  const byDay = new Map();
  const byHour = Array.from({ length: 24 }, (_, h) => ({
    hour: `${String(h).padStart(2, '0')}:00`,
    hourIndex: h,
    tokens: 0,
    usd: 0,
    reqs: 0,
    speeds: [],
    byModel: {},
    bySource: {}
  }));
  const byModel = new Map();
  const bySource = new Map();
  const byProject = new Map();
  const byMachine = new Map();
  const bySession = new Map();
  const dateModel = new Map();
  const speeds = [];
  const ttfts = [];
  const filteredDays = new Set();
  let errorCount = 0;
  let minFilteredTs = Infinity;
  let maxFilteredTs = 0;

  if (range === '7d' || range === '30d' || range === 'month') {
    const startDay = localDayStartTs(fromTs);
    const endDay = localDayStartTs(toTs);
    for (let ts = startDay; ts <= endDay; ts += DAY_MS) {
      const key = localDayKey(ts);
      byDay.set(key, { day: key, tokens: 0, usd: 0, reqs: 0, speeds: [], byModel: {}, bySource: {} });
    }
  }

  for (const r of filtered) {
    if (r.ts < minFilteredTs) minFilteredTs = r.ts;
    if (r.ts > maxFilteredTs) maxFilteredTs = r.ts;
    totalIn += r.inputTokens;
    totalOut += r.outputTokens;
    totalCR += r.cacheReadTokens;
    totalCW += r.cacheWriteTokens;
    totalUsd += r.usd;
    savedUsd += r.savedUsd;
    if (r.over200k) hasOver200k = true;
    if (r.unpriced && !r.isError) {
      unpricedCount += 1;
      if (r.model && r.model !== 'unknown') unpricedModelsSet.add(r.model);
    }
    sessions.add(`${r.source}:${r.sessionId}`);
    if (r.isError) {
      errorCount += 1;
    } else {
      if (r.speed > 0) speeds.push(r.speed);
      if (r.ttftMs > 0) ttfts.push(Number(r.ttftMs));
    }

    const tok = r.inputTokens + r.outputTokens + (excludeCache ? 0 : (r.cacheReadTokens + r.cacheWriteTokens));
    const day = localDayKey(r.ts);
    filteredDays.add(day);
    const dAgg = byDay.get(day) || { day, tokens: 0, usd: 0, reqs: 0, speeds: [], byModel: {}, bySource: {} };
    dAgg.tokens += tok; dAgg.usd += r.usd; dAgg.reqs += 1; if (r.speed > 0) dAgg.speeds.push(r.speed);
    addBucketBreakdown(dAgg.byModel, r.model, tok, r.usd, r.speed);
    addBucketBreakdown(dAgg.bySource, r.source, tok, r.usd, r.speed);
    byDay.set(day, dAgg);

    const hIdx = new Date(r.ts).getHours();
    const hAgg = byHour[hIdx];
    if (hAgg) {
      hAgg.tokens += tok;
      hAgg.usd += r.usd;
      hAgg.reqs += 1;
      if (r.speed > 0) hAgg.speeds.push(r.speed);
      addBucketBreakdown(hAgg.byModel, r.model, tok, r.usd, r.speed);
      addBucketBreakdown(hAgg.bySource, r.source, tok, r.usd, r.speed);
    }

    const sessKey = `${r.source}:${r.sessionId}`;
    for (const [map, key] of [[byModel, r.model], [bySource, r.source], [byMachine, r.machine]]) {
      const a = map.get(key) || { name: key, tokens: 0, usd: 0, reqs: 0, _sessions: new Set(), _speeds: [] };
      a.tokens += tok; a.usd += r.usd; a.reqs += 1;
      a._sessions.add(sessKey);
      if (r.speed > 0) a._speeds.push(r.speed);
      map.set(key, a);
    }

    const projName = r.project || 'unknown';
    const branchName = r.branch || '';
    const projKey = branchName ? `${projName}::${branchName}` : projName;
    const pAgg = byProject.get(projKey) || {
      key: projKey,
      name: projName,
      project: projName,
      branch: branchName,
      tokens: 0,
      usd: 0,
      reqs: 0,
      _sessions: new Set(),
      _speeds: []
    };
    pAgg.tokens += tok; pAgg.usd += r.usd; pAgg.reqs += 1;
    pAgg._sessions.add(sessKey);
    if (r.speed > 0) pAgg._speeds.push(r.speed);
    byProject.set(projKey, pAgg);

    const sAgg = bySession.get(sessKey) || {
      key: sessKey,
      name: `${projName} · ${String(r.sessionId || '').slice(0, 10)}`,
      sessionId: r.sessionId || '',
      source: r.source || '',
      project: projName,
      branch: branchName,
      model: r.model || 'unknown',
      latestTs: r.ts || 0,
      tokens: 0,
      usd: 0,
      reqs: 0,
      _speeds: []
    };
    sAgg.tokens += tok; sAgg.usd += r.usd; sAgg.reqs += 1;
    if ((r.ts || 0) >= sAgg.latestTs) {
      sAgg.latestTs = r.ts || 0;
      if (r.model) sAgg.model = r.model;
      if (branchName) sAgg.branch = branchName;
    }
    if (r.speed > 0) sAgg._speeds.push(r.speed);
    bySession.set(sessKey, sAgg);

    const dmKey = `${day}|${r.model}`;
    const dm = dateModel.get(dmKey) || { date: day, model: r.model, inTok: 0, outTok: 0, crTok: 0, cwTok: 0, usd: 0 };
    dm.inTok += r.inputTokens; dm.outTok += r.outputTokens; dm.crTok += r.cacheReadTokens; dm.cwTok += r.cacheWriteTokens; dm.usd += r.usd;
    dateModel.set(dmKey, dm);
  }

  const totalTokens = totalIn + totalOut + (excludeCache ? 0 : totalCR + totalCW);
  // 缓存命中率分母不含 cacheWrite（仅 input + cacheRead）
  const cacheDenom = totalIn + totalCR;
  const cacheHitRate = cacheDenom > 0 ? +(totalCR / cacheDenom * 100).toFixed(1) : 0;

  const calcMedian = arr => {
    if (!arr || !arr.length) return 0;
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  speeds.sort((a, b) => a - b);
  const medianSpeed = speeds.length ? speeds[Math.floor(speeds.length / 2)] : 0;
  const avgSpeed = speeds.length ? Math.round(speeds.reduce((s, v) => s + v, 0) / speeds.length) : 0;
  const p95Speed = speeds.length ? speeds[Math.min(speeds.length - 1, Math.floor(speeds.length * 0.95))] : 0;
  const peakSpeed = speeds.length ? speeds[speeds.length - 1] : 0;
  const avgTtftMs = ttfts.length ? Math.round(ttfts.reduce((s, v) => s + v, 0) / ttfts.length) : null;
  const failRate = filtered.length > 0 ? +(errorCount / filtered.length).toFixed(4) : 0;
  const speedStats = {
    p50: medianSpeed,
    avg: avgSpeed,
    p95: p95Speed,
    peak: peakSpeed,
    samples: speeds.length,
    avgTtftMs,
    failCount: errorCount,
    failRate
  };

  // 日均费用分母修正：支持 90d / all / custom 精确天数
  let rangeDays = 1;
  if (range === 'today' || range === 'yesterday') rangeDays = 1;
  else if (range === '7d') rangeDays = 7;
  else if (range === '30d') rangeDays = 30;
  else if (range === '90d') rangeDays = 90;
  else if (range === 'month') rangeDays = Math.max(1, byDay.size);
  else if (range === 'custom') rangeDays = Math.max(1, Math.round((localDayStartTs(toTs) - localDayStartTs(fromTs)) / DAY_MS) + 1);
  else if (range === 'all') {
    if (Number.isFinite(minFilteredTs) && maxFilteredTs >= minFilteredTs) {
      rangeDays = Math.max(1, Math.round((localDayStartTs(maxFilteredTs) - localDayStartTs(minFilteredTs)) / DAY_MS) + 1);
    } else {
      rangeDays = Math.max(1, filteredDays.size || 1);
    }
  } else {
    rangeDays = Math.max(1, byDay.size || filteredDays.size || 1);
  }

  const avgTokensPerReq = filtered.length > 0 ? Math.round(totalTokens / filtered.length) : 0;
  const avgUsdPerDay = +(totalUsd / rangeDays).toFixed(2);

  // Streak across full history
  const activeDaysSet = new Set(records.map(r => localDayKey(r.ts)));
  const streak = computeStreak(activeDaysSet, localDayStartTs(now));

  const finalizeRank = m => [...m.values()]
    .map(({ _sessions, _speeds, ...rest }) => ({
      ...rest,
      usd: +rest.usd.toFixed(4),
      ...(_sessions ? { sessions: _sessions.size } : {}),
      ...(_speeds ? { p50Speed: calcMedian(_speeds) } : {})
    }))
    .sort((a, b) => b.usd - a.usd || b.tokens - a.tokens);

  return {
    range,
    rangeBounds: { fromTs, toTs },
    availableModels,
    availableMachines,
    prevKpis,
    deltas,
    kpis: {
      totalTokens,
      totalIn,
      totalOut,
      totalCR,
      totalCW,
      totalUsd: +totalUsd.toFixed(2),
      savedUsd: +savedUsd.toFixed(2),
      cacheHitRate,
      medianSpeed,
      sessions: sessions.size,
      requests: filtered.length,
      avgTokensPerReq,
      avgUsdPerDay,
      errorCount,
      unpricedCount,
      unpricedModels: [...unpricedModelsSet].slice(0, 12),
      activeDays: filteredDays.size,
      modelCount: byModel.size,
      rangeDays,
      streak,
      hasOver200k
    },
    speedStats,
    hourly: byHour,
    daily: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)),
    heatmap: buildHeatmap(records, priceBook, query, now),
    rankings: {
      model: finalizeRank(byModel),
      source: finalizeRank(bySource),
      project: finalizeRank(byProject),
      session: finalizeRank(bySession),
      machine: finalizeRank(byMachine)
    },
    dateModel: [...dateModel.values()].sort((a, b) => b.date.localeCompare(a.date)),
    totalFilteredCount: filtered.length,
    live: filtered.slice(-100).reverse(),
    contextWatermark: evaluateContextWatermark(records, now, query.warnK, query.dangerK, {
      enabledSources: query.enabledSources,
      homeDir: query.homeDir,
      scanAntigravity: Boolean(query.scanAntigravity),
      resolveWorktree: query.resolveWorktree,
      agentSnapshot: query.agentSnapshot,
      activeThreadId: query.activeThreadId,
      almaActiveThreads: query.almaActiveThreads,
      activeThreadContext: query.activeThreadContext
    })
  };
}

export function buildCsv(rows) {
  const header = ['timestamp', 'source', 'model', 'project', 'branch', 'session', 'input', 'output', 'cache_write', 'cache_read', 'total', 'speed_tok_s', 'ttft_ms', 'duration_ms', 'cost_usd', 'status'];
  const lines = [header.join(',')];
  for (const r of rows) {
    const tot = (r.inputTokens || 0) + (r.outputTokens || 0) + (r.cacheWriteTokens || 0) + (r.cacheReadTokens || 0);
    lines.push([
      new Date(r.ts).toISOString(),
      r.source,
      r.model,
      `"${String(r.project || '').replace(/"/g, '""')}"`,
      `"${String(r.branch || '').replace(/"/g, '""')}"`,
      r.sessionId || '',
      r.inputTokens || 0,
      r.outputTokens || 0,
      r.cacheWriteTokens || 0,
      r.cacheReadTokens || 0,
      tot,
      r.speed || 0,
      r.ttftMs || 0,
      r.durationMs || 0,
      (r.usd || 0).toFixed(4),
      r.status || (r.isError ? 'error' : 'ok')
    ].join(','));
  }
  return lines.join('\n');
}
