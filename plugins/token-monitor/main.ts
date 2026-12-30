// 上下文仪表 Context Meter
// 数据口径：上下文组成、计费缓存命中、输出预留、压缩触发线、逐轮演进，
// 自动压缩完全交给 Alma 原生引擎（本插件绝不自动改写上下文，手动按钮调用 /api/threads/:id/compact）。
// 视觉对齐 Alma 宿主原生设计系统：只消费宿主注入的 var(--alma-background/--card/--border/--primary/--chart-1~5/--radius/--font-sans) 主题变量，
// 自动跟随宿主 <style id="alma-theme"> 与 data-theme/.dark 的实时切换（含自定义主题皮肤），无硬编码底色覆盖。

const DEFAULT_API = "http://127.0.0.1:23001";
// 服务地址可由设置 tokenMonitor.apiBase 或环境变量 ALMA_API_BASE 覆盖（默认 Alma 的 23001）
let API = (typeof process !== "undefined" && process.env && process.env.ALMA_API_BASE) || DEFAULT_API;
const BRIDGE_METRICS_URL = "http://127.0.0.1:23789/bridge/metrics";

// 分类颜色：宿主只注入 --alma-* 中性色（background/foreground/card/muted/border/primary/accent/destructive），
// 不注入 --chart-*，所以分类色板是本插件自带的一对浅/深皮肤（--pm-1..8，见面板 CSS 的 :root 与 html.pm-dark）。
const CAT_META = {
  overhead:  { label: "系统提示词与工具开销", color: "var(--pm-8, #85858d)" },
  user:      { label: "用户消息", color: "var(--pm-1, #c96a4e)" },
  assistant: { label: "助手回答", color: "var(--pm-2, #3d8f92)" },
  reasoning: { label: "模型思考", color: "var(--pm-3, #5b7fa8)" },
  toolCall:  { label: "工具调用参数", color: "var(--pm-4, #b98c2e)" },
  toolResult:{ label: "工具结果", color: "var(--pm-5, #a8794f)" },
  summary:   { label: "压缩摘要", color: "var(--pm-6, #7a6aa0)" },
  image:     { label: "图片与附件", color: "var(--pm-7, #5aa06a)" }
};

const ICON_SVG = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><rect x="2" y="9" width="3" height="5" rx="0.8" opacity="0.55"/><rect x="6.5" y="5" width="3" height="9" rx="0.8" opacity="0.8"/><rect x="11" y="2" width="3" height="12" rx="0.8"/></svg>';

function estTokens(str) {
  const s = String(str || "");
  if (!s) return 0;
  let cjk = 0, other = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0x2e80 && code <= 0x9fff) cjk++;
    else if (code > 32) other++;
  }
  return cjk * 0.65 + other * 0.25;
}

function partText(v) {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  try { return JSON.stringify(v); } catch { return String(v); }
}

function fmtNum(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
  if (v >= 1e3) return (v / 1e3).toFixed(1) + "k";
  return String(Math.round(v));
}

async function apiJson(path, options = {}, timeoutMs = 4000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(API + path, { ...options, signal: ctrl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function unwrapRows(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.messages) ? raw.messages : [];
  return list.map((row) => {
    const inner = row && row.message && typeof row.message === "object" ? row.message : row;
    const role = inner?.role || row?.role || "";
    const parts = Array.isArray(inner?.parts) ? inner.parts : Array.isArray(row?.parts) ? row.parts : [];
    return {
      id: row?.id || inner?.id || "",
      role,
      parts,
      content: inner?.content,
      metadata: row?.metadata || inner?.metadata || {},
      ts: row?.createdAt || row?.timestamp || inner?.createdAt || ""
    };
  });
}

let panel = null;
let item = null;
let ctx = null;
let pinnedThreadId = "";
let lastSnapshot = null;
let collecting = false;
// 单会话 messages 缓存（见 collect 里的 msgCacheHit）；线程更新/收到消息/执行工具/压缩后清空
let msgCache = { key: "", rows: null };
let threadsCache = { at: 0, list: null };
let settingsCache = { at: 0, data: null };
let usageCache = { key: "", data: null };
let pendingTimer = null;
let bridgeCache = { at: 0, data: null };

function isSummaryRow(r) {
  if (r.metadata?.isCompactionSummary || r.metadata?.isCompactionIndicator) return true;
  const t = r.parts.map((p) => (p?.type === "text" ? String(p.text || "") : "")).join("\n").trim();
  return t.startsWith("<context_from_earlier_conversation") || t.startsWith("<context_summary");
}

// 活跃路径上的行（对齐上游 compaction-view.ts buildEffectiveMessages / server-go b49.go buildEffective）：
//   - isCompacted=true → 整行被压掉
//   - 带 compactedPartsBefore>0 的「部分压缩行」→ 只保留 parts[compactedPartsBefore:]（头已并进摘要）
//   - 注意：compactedMessageIds 也会把部分压缩行列进去，不能拿它当「整行压掉」的判据（那样会漏掉尾巴）。
function activeRowsOf(rows) {
  const out = [];
  for (const r of rows) {
    const md = r.metadata || {};
    if (md.isCompacted) continue;
    const before = Math.floor(Number(md.compactedPartsBefore) || 0);
    if (before > 0) {
      if (before >= r.parts.length) continue;
      out.push(Object.assign({}, r, { parts: r.parts.slice(before) }));
    } else out.push(r);
  }
  return out;
}

// 统一的「上下文组成」估算：单会话面板与跨会话总览共用同一口径，两处数字能对上。
// est = 8 个分类的 token 估算（启发式：cjk×0.65 + 其他×0.25）；chars = 同一分类下的字符数（精确计数，实测值）。
// tools = 按工具名聚合的调用次数 / 参数与结果估算 token / 参数字符与结果字符。
function compositionOf(rows) {
  const est = { overhead: 0, user: 0, assistant: 0, reasoning: 0, toolCall: 0, toolResult: 0, summary: 0, image: 0 };
  const chars = { overhead: 0, user: 0, assistant: 0, reasoning: 0, toolCall: 0, toolResult: 0, summary: 0, image: 0 };
  const tools = {};
  for (const r of rows) {
    if (isSummaryRow(r)) {
      const sText = r.parts.map((p) => partText(p?.text)).join("\n");
      const base = sText || partText(r.content);
      est.summary += estTokens(base);
      chars.summary += base.length;
      continue;
    }
    const list = r.parts.length ? r.parts : [{ type: "text", text: partText(r.content ?? r) }];
    for (const p of list) {
      const t = String(p?.type || "text");
      if (t === "step-start" || t === "step-finish") continue;
      if (t === "reasoning") {
        const s = p?.text || "";
        est.reasoning += estTokens(s);
        chars.reasoning += s.length;
      } else if (t === "text") {
        const s = p?.text || "";
        if (r.role === "user") { est.user += estTokens(s); chars.user += s.length; }
        else { est.assistant += estTokens(s); chars.assistant += s.length; }
      } else if (t === "file" || t === "image" || t.startsWith("file")) {
        est.image += 1024;
      } else if (t.startsWith("tool") || t === "dynamic-tool") {
        const name = p?.toolName || (t.startsWith("tool-") ? t.slice(5) : "tool");
        const inStr = partText(p?.input ?? p?.args ?? p?.arguments);
        const outStr = partText(p?.output ?? p?.result ?? p?.content);
        const inTok = estTokens(inStr) + 24;
        const outTok = estTokens(outStr);
        est.toolCall += inTok;
        est.toolResult += outTok;
        chars.toolCall += inStr.length;
        chars.toolResult += outStr.length;
        let cur = tools[name];
        if (!cur) cur = tools[name] = { name, calls: 0, callTokens: 0, resultTokens: 0, callChars: 0, resultChars: 0 };
        if (inStr || outStr) cur.calls += 1;
        cur.callTokens += inTok;
        cur.resultTokens += outTok;
        cur.callChars += inStr.length;
        cur.resultChars += outStr.length;
      } else {
        const s = partText(p);
        est.toolCall += estTokens(s) * 0.3;
        chars.toolCall += s.length;
      }
    }
  }
  return { est, chars, tools };
}

// 服务端 context-usage 的 storedUsage 口径（server-go/internal/threadshttp/b49.go:633 的同一条规则）：
// 从末尾找第一条带 usage 的 assistant 行（跳过 isCompacted 行与压缩指示行，不看 compactedMessageIds）：
// 有 inputTokens 且（没有压缩 或 在最后一次压缩之后 或 正是 liveTurnMessageId 那一行）→ 服务端给的是实测数；否则是估算数。
function measureStateOf(rows) {
  let ind = -1;
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].metadata?.isCompactionIndicator) { ind = i; break; }
  const postCompact = ind >= 0;
  const liveId = postCompact ? (rows[ind].metadata?.liveTurnMessageId || rows[ind].metadata?.liveTurnId || null) : null;
  let measured = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const md = r.metadata || {};
    if (md.isCompacted || md.isCompactionIndicator) continue;
    if (r.role !== "assistant") continue;
    const u = md.usage;
    if (!u) continue;
    const inTok = Number(u.inputTokens || 0);
    const isLive = liveId && (r.id === liveId || r.messageId === liveId || r.message?.id === liveId);
    measured = inTok > 0 && (!postCompact || i > ind || !!isLive);
    break;
  }
  return { lastIndicatorIdx: ind, postCompact, measured };
}

// 校准：字符估算到底准不准。逐行累计估算，在每条带 usage 的 assistant 行前记下「当时上下文的估算值 ÷ 服务端实测 inputTokens」。
// 比值越接近 1 越准；<1 = 估算偏低，>1 = 估算偏高。返回比值数组。
function calibrationOf(rows) {
  const out = [];
  let running = 0;
  for (const r of activeRowsOf(rows)) {
    const md = r.metadata || {};
    const u = md.usage;
    if (r.role === "assistant" && u && Number(u.inputTokens) > 0 && running > 500) out.push(running / Number(u.inputTokens));
    const c = compositionOf([r]);
    running += Object.values(c.est).reduce((a, b) => a + b, 0);
  }
  return out;
}

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)));
  return sorted[idx];
}

function baseNameOf(p) {
  const s = String(p || "");
  const a = s.lastIndexOf("\\");
  const b = s.lastIndexOf("/");
  return s.slice(Math.max(a, b) + 1);
}

// 优化建议（对标 context-lens 的 Findings / token-dashboard 的 Tips）：
// 从当前活跃行里找「哪条工具结果最大、哪个文件或命令被反复调用、缓存是否偏低」。
function buildTips(activeRows, cumCacheHit) {
  const tips = [];
  let maxRes = { name: "", chars: 0, est: 0 };
  const reads = {};
  const cmds = {};
  for (const r of activeRows) {
    for (const p of r.parts) {
      const t = String(p?.type || "");
      if (!(t.startsWith("tool") || t === "dynamic-tool")) continue;
      const name = p?.toolName || (t.startsWith("tool-") ? t.slice(5) : "tool");
      const out = partText(p?.output ?? p?.result ?? p?.content);
      if (out.length > maxRes.chars) maxRes = { name, chars: out.length, est: Math.round(estTokens(out)) };
      const inp = p?.input ?? p?.args ?? p?.arguments;
      if (inp && typeof inp === "object") {
        if (name === "Read") { const fp = String(inp.file_path || inp.path || ""); if (fp) reads[fp] = (reads[fp] || 0) + 1; }
        if (name === "Bash") { const c = String(inp.command || ""); if (c) cmds[c] = (cmds[c] || 0) + 1; }
      }
    }
  }
  if (maxRes.chars >= 8000) {
    tips.push({ level: "warn", text: "最大单条工具结果 " + maxRes.name + "：" + fmtNum(maxRes.chars) + " 字符（≈" + fmtNum(maxRes.est) + " tokens），可考虑裁剪或分页读取" });
  }
  const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 2);
  for (const [fp, n] of top(reads)) if (n >= 3) tips.push({ level: "hint", text: "同一文件读了 " + n + " 次：" + baseNameOf(fp) });
  for (const [c, n] of top(cmds)) if (n >= 4) tips.push({ level: "hint", text: "同一条命令跑了 " + n + " 次：" + String(c).replace(/\s+/g, " ").slice(0, 42) });
  if (cumCacheHit !== null && cumCacheHit < 60) tips.push({ level: "warn", text: "近 20 轮缓存命中仅 " + cumCacheHit.toFixed(0) + "%，前缀不稳定，很多 input 在付全价" });
  if (!tips.length) tips.push({ level: "ok", text: "没发现明显浪费：无超大工具结果、无重复读文件/重复命令" });
  return tips;
}

async function getBridgeMetrics() {
  const now = Date.now();
  if (bridgeCache.data && now - bridgeCache.at < 2000) return bridgeCache.data;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 1200);
    const r = await fetch(BRIDGE_METRICS_URL, { signal: ctrl.signal });
    clearTimeout(t);
    if (r.ok) bridgeCache = { at: now, data: await r.json() };
  } catch {}
  return bridgeCache.data;
}

function bridgeChannelFor(model) {
  const m = String(model || "");
  if (!m.includes("purge-bridge")) return "";
  if (m.includes("wb-cloud")) return "wb";
  if (m.includes("doubao-direct")) return "db-direct";
  if (m.includes("trae")) return "trae";
  return "db";
}

// ==================== 跨会话总览：用量、缓存命中、上下文组成、工具消耗榜 ====================
// 数据源：Alma 原生 /api/usage/stats（summary / byProvider / byModel / byDate / activityData）
let globalCache = { at: 0, data: null };

function buildGlobalInsight(raw) {
  if (!raw) return null;
  const sum = raw.summary || {};
  const inTok = Number(sum.totalInputTokens) || 0;
  const outTok = Number(sum.totalOutputTokens) || 0;
  const cached = Number(sum.totalCachedTokens) || 0;
  const reasoning = Number(sum.totalReasoningTokens) || 0;
  const cacheRate = inTok > 0 ? cached * 100 / inTok : 0;
  const byDate = (raw.byDate || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const byProvider = (raw.byProvider || []).slice().sort((a, b) => (Number(b.totalTokens) || 0) - (Number(a.totalTokens) || 0));
  const byModel = (raw.byModel || []).slice().sort((a, b) => (Number(b.totalTokens) || 0) - (Number(a.totalTokens) || 0));
  const activity = (raw.activityData || []).slice(-120);
  // 近 7 日
  const last7 = byDate.slice(-7);
  const d7 = {
    days: last7.length,
    inputTokens: last7.reduce((a, d) => a + (Number(d.inputTokens) || 0), 0),
    outputTokens: last7.reduce((a, d) => a + (Number(d.outputTokens) || 0), 0),
    cachedTokens: last7.reduce((a, d) => a + (Number(d.cachedTokens) || 0), 0),
    cost: last7.reduce((a, d) => a + (Number(d.cost) || 0), 0),
    messages: last7.reduce((a, d) => a + (Number(d.messageCount) || 0), 0),
  };
  d7.cacheRate = d7.inputTokens > 0 ? d7.cachedTokens * 100 / d7.inputTokens : 0;

  // 诊断：哪里在烧 token / 哪里缓存差
  const gdiag = [];
  if (cacheRate > 0 && cacheRate < 60) gdiag.push({ level: "warn", text: "全局缓存命中率仅 " + cacheRate.toFixed(1) + "%，大量 input 在重复付全价" });
  else if (cacheRate >= 85) gdiag.push({ level: "ok", text: "全局缓存命中率 " + cacheRate.toFixed(1) + "%，健康" });
  const badProv = byProvider.filter((p) => Number(p.inputTokens) > 1e6).map((p) => ({
    name: p.providerName || p.providerId,
    rate: Number(p.inputTokens) > 0 ? (Number(p.cachedTokens) || 0) * 100 / Number(p.inputTokens) : 0,
    input: Number(p.inputTokens) || 0,
  })).filter((p) => p.rate < 60).sort((a, b) => b.input - a.input).slice(0, 3);
  for (const bp of badProv) gdiag.push({ level: "warn", text: "渠道「" + bp.name + "」缓存命中 " + bp.rate.toFixed(1) + "%（输入 " + fmtNum(bp.input) + "）——该渠道前缀不稳定，优先查这里" });
  if (inTok > 0 && reasoning > 0 && reasoning / Math.max(1, outTok) > 0.5) {
    gdiag.push({ level: "hint", text: "思考 token 占输出的 " + (reasoning * 100 / Math.max(1, outTok)).toFixed(0) + "%（" + fmtNum(reasoning) + "），可考虑降 reasoning_effort" });
  }
  const cost = Number(sum.totalCost) || 0;
  if (cost > 0) gdiag.push({ level: "hint", text: "累计估算成本 $" + cost.toFixed(2) + "（按模型定价自动折算）" });
  if (!gdiag.length) gdiag.push({ level: "hint", text: "暂无异常" });

  return {
    summary: {
      inputTokens: inTok, outputTokens: outTok, cachedTokens: cached, reasoningTokens: reasoning,
      totalTokens: Number(sum.totalTokens) || 0, totalCost: cost, messageCount: Number(sum.messageCount) || 0,
      cacheRate, reasoningPct: outTok > 0 ? reasoning * 100 / outTok : 0,
    },
    byDate, byProvider: byProvider.slice(0, 12), byModel: byModel.slice(0, 12), activity, d7, gdiag
  };
}

// 跨会话「上下文组成」总览：把全部线程的活跃行按同一口径归类求和，给后续优化当切入点
// （哪类内容最占地方、哪个工具的结果最肥、哪个会话最重）。
// 口径（2026-12-29 晚重做，数据要真）：
//   - 总量 = 每个会话 /context-usage 的 totalTokens 之和（服务端数；实测/估算逐会话标注）；绝不拿字符估算冒充 token。
//   - 分类占比 = 按字符估算的相对份额（标注「估算」）；同时给字符数（精确计数）。
//   - calibration = 用全部实测 usage 点校准：估算 ÷ 实测 的分位数，直白告诉使用者估算差多少。
// 60 秒缓存。
let globalCompCache = { at: 0, data: null };
async function getGlobalComposition(force = false) {
  const now = Date.now();
  if (!force && globalCompCache.data && now - globalCompCache.at < 60000) return globalCompCache.data;
  const threadsRaw = await apiJson("/api/threads?limit=60", {}, 5000);
  const list = (Array.isArray(threadsRaw) ? threadsRaw : Array.isArray(threadsRaw?.threads) ? threadsRaw.threads : [])
    .filter((t) => t && t.id && !t.metadata?.isolated);
  const cats = { overhead: 0, user: 0, assistant: 0, reasoning: 0, toolCall: 0, toolResult: 0, summary: 0, image: 0 };
  const chars = { overhead: 0, user: 0, assistant: 0, reasoning: 0, toolCall: 0, toolResult: 0, summary: 0, image: 0 };
  const tools = {};
  const perThread = [];
  const ratios = [];
  const promptSegs = [];
  let scanned = 0, failed = 0, estThreads = 0, measuredThreads = 0, realTotal = 0;
  // 并发 12 路抓取（node 实测：并发 6 → 3.5s，并发 12 → 0.62s，24 无增益；原串行 6.4–6.9s）
  const scanOne = async (t) => {
    try {
      const enc = encodeURIComponent(t.model || "");
      const [raw, usage] = await Promise.all([
        apiJson("/api/threads/" + encodeURIComponent(t.id) + "/messages?limit=200", {}, 8000),
        apiJson("/api/threads/" + encodeURIComponent(t.id) + "/context-usage?model=" + enc, {}, 5000)
      ]);
      const rows = unwrapRows(raw);
      if (!rows.length) return;
      const st = measureStateOf(rows);
      const active = activeRowsOf(rows);
      const c = compositionOf(active);
      for (const k in c.est) { cats[k] += c.est[k]; chars[k] += c.chars[k] || 0; }
      for (const name in c.tools) {
        const src = c.tools[name];
        let dst = tools[name];
        if (!dst) dst = tools[name] = { name, calls: 0, callTokens: 0, resultTokens: 0, callChars: 0, resultChars: 0 };
        dst.calls += src.calls; dst.callTokens += src.callTokens; dst.resultTokens += src.resultTokens;
        dst.callChars += src.callChars; dst.resultChars += src.resultChars;
      }
      const sumEstThis = Object.values(c.est).reduce((a, b) => a + b, 0);
      const total = Number(usage?.totalTokens) || 0;
      const pct = Number(usage?.usagePercent) || 0;
      const estimated = !st.measured; // 服务端数来自 provider 实测 usage 还是 Alma 估算
      if (total > 0) {
        realTotal += total;
        if (estimated) estThreads++; else measuredThreads++;
        perThread.push({ id: t.id, title: t.title || "未命名", model: t.model || "", tokens: Math.round(total), pct: Math.round(pct * 10) / 10, estimated, estTokens: Math.round(sumEstThis), chars: Object.values(c.chars).reduce((a, b) => a + b, 0) });
      }
      // 最贵的提问（对标 token-dashboard 的 Prompts 页）：按「一条 user 消息 + 其后到下一个 user 之前的全部内容」分段估算
      let segTokens = 0, segText = "";
      const flushSeg = () => {
        if (segText && segTokens > 0) promptSegs.push({ threadId: t.id, title: t.title || "未命名", text: segText, tokens: Math.round(segTokens) });
        segTokens = 0; segText = "";
      };
      for (const r of active) {
        if (r.role === "user") {
          flushSeg();
          const txt = r.parts.map((p) => partText(p?.text)).join(" ").replace(/\s+/g, " ").trim().slice(0, 80);
          segText = txt;
        }
        const cc = compositionOf([r]);
        segTokens += Object.values(cc.est).reduce((a, b) => a + b, 0);
      }
      flushSeg();
      for (const r of calibrationOf(rows)) ratios.push(r);
      scanned++;
    } catch (e) { failed++; }
  };
  let scanIdx = 0;
  const worker = async () => { while (scanIdx < list.length) await scanOne(list[scanIdx++]); };
  await Promise.all(Array.from({ length: Math.min(12, list.length || 1) }, worker));
  const estTotal = Object.values(cats).reduce((a, b) => a + b, 0) || 1;
  const catList = Object.entries(cats).filter(([, v]) => v > 0.5).map(([k, v]) => ({
    key: k, label: CAT_META[k].label, color: CAT_META[k].color,
    tokens: Math.round(v),            // 估算 token（= 占比 × estTotal，未按实测缩放）
    chars: Math.round(chars[k] || 0), // 精确字符数（实测计数）
    pct: v / estTotal * 100
  })).sort((a, b) => b.tokens - a.tokens);
  // 四舍五入尾差补到最大类，保证分类之和严格等于 estTotal（面板显示的数能对上）
  if (catList.length) {
    const diff = Math.round(estTotal) - catList.reduce((a, x) => a + x.tokens, 0);
    if (diff) catList[0].tokens += diff;
  }
  const toolList = Object.values(tools)
    .map((t) => ({ name: t.name, calls: t.calls, callTokens: Math.round(t.callTokens), resultTokens: Math.round(t.resultTokens), total: Math.round(t.callTokens + t.resultTokens), callChars: Math.round(t.callChars), resultChars: Math.round(t.resultChars), pct: (t.callTokens + t.resultTokens) / estTotal * 100 }))
    .sort((a, b) => b.total - a.total).slice(0, 16);
  perThread.sort((a, b) => b.tokens - a.tokens);
  const sorted = ratios.slice().sort((a, b) => a - b);
  const calib = sorted.length ? {
    n: sorted.length,
    p10: Math.round(quantile(sorted, 0.1) * 100) / 100,
    p50: Math.round(quantile(sorted, 0.5) * 100) / 100,
    p90: Math.round(quantile(sorted, 0.9) * 100) / 100
  } : null;
  promptSegs.sort((a, b) => b.tokens - a.tokens);
  const topPrompts = promptSegs.slice(0, 8).map((x) => ({ threadId: x.threadId, title: x.title, text: x.text, tokens: x.tokens }));
  const data = {
    scannedAt: Date.now(), threads: scanned, failed, topPrompts,
    realTotal: Math.round(realTotal), estTotal: Math.round(estTotal),
    measuredThreads, estThreads,
    cats: catList, tools: toolList, topThreads: perThread.slice(0, 10), threadsDetail: perThread, calibration: calib
  };
  globalCompCache = { at: now, data };
  return data;
}

async function getGlobalInsight(force = false) {
  const now = Date.now();
  if (!force && globalCache.data && now - globalCache.at < 15000) return globalCache.data;
  const raw = await apiJson("/api/usage/stats", {}, 5000);
  const built = buildGlobalInsight(raw);
  if (built) {
    try { built.composition = await getGlobalComposition(force); } catch {}
    globalCache = { at: now, data: built };
  }
  return globalCache.data;
}

async function collect(forceThreadId) {
  if (collecting) return lastSnapshot;
  collecting = true;
  try {
    let active = null;
    try { active = await ctx?.chat?.getActiveThread?.(); } catch {}
    const targetId = forceThreadId || pinnedThreadId || active?.id || "";

    // threads 列表 92KB / settings 9KB：空闲时不必每 1.5s 重拉一遍（事件会立即清 threadsCache）
    const nowTs = Date.now();
    const threadsFresh = !threadsCache.list || nowTs - threadsCache.at > 3000;
    const settingsFresh = !settingsCache.data || nowTs - settingsCache.at > 30000;
    const [threadsRaw, settingsRaw] = await Promise.all([
      threadsFresh ? apiJson("/api/threads?limit=40") : Promise.resolve(null),
      settingsFresh ? apiJson("/api/settings") : Promise.resolve(null)
    ]);
    if (threadsFresh && threadsRaw) threadsCache = { at: nowTs, list: threadsRaw };
    if (settingsFresh && settingsRaw) settingsCache = { at: nowTs, data: settingsRaw };
    const tRaw = threadsRaw || threadsCache.list;
    const threadList = (Array.isArray(tRaw) ? tRaw : Array.isArray(tRaw?.threads) ? tRaw.threads : [])
      .filter((t) => t && t.id && !t.metadata?.isolated);
    let tid = targetId;
    if (!tid && threadList.length) {
      const busyOne = threadList.find((t) => t.is_generating || t.isGenerating);
      tid = (busyOne || threadList[0]).id;
    }

    const autoCompact = (settingsRaw || settingsCache.data || {})?.chat?.autoCompact || {};
    const acThreshold = Number.isFinite(Number(autoCompact.threshold)) ? Number(autoCompact.threshold) : 80;

    if (!tid) {
      return { ts: Date.now(), threadId: "", title: "暂无会话", model: "", recentThreads: threadList.slice(0, 25).map((t) => ({ id: t.id, title: t.title || "未命名" })), pinnedThreadId, categories: [], timeline: [], tools: [], events: [], reportMd: "当前没有可读取的会话" };
    }

    const threadMeta = threadList.find((t) => t.id === tid) || {};
    const model = threadMeta.model || active?.model || "";
    const title = threadMeta.title || active?.title || "未命名会话";
    const enc = encodeURIComponent(model || "");

    // /messages 一次就是 3.6MB（limit 参数服务端不认，limit=30 也一样大）；1.5s 轮询会一遍遍拉同一份。
    // 线程 updatedAt（最后一条消息时间，metadata 变更也会推它）+ isGenerating 没变、且不在生成中 → 复用上次的行。
    const generating = !!(threadMeta.isGenerating || threadMeta.is_generating);
    const msgKey = tid + "|" + (threadMeta.updatedAt || threadMeta.updated_at || "") + "|" + (generating ? "g" : "i");
    const msgCacheHit = !generating && msgCache.key === msgKey && !!msgCache.rows;

    // context-usage 每次要服务端现算（实测 ~0.3s）；消息没变（msgCacheHit）且模型没变 → 数字不会变，直接复用
    const usageKey = msgKey + "|" + model;
    const usageCached = msgCacheHit && usageCache.key === usageKey && !!usageCache.data;
    const [usage, msgsRaw, runStatus, settingsBridge] = await Promise.all([
      usageCached ? Promise.resolve(usageCache.data) : (model ? apiJson("/api/threads/" + encodeURIComponent(tid) + "/context-usage?model=" + enc, {}, 3500) : Promise.resolve(null)),
      msgCacheHit ? Promise.resolve(null) : apiJson("/api/threads/" + encodeURIComponent(tid) + "/messages?limit=80", {}, 4000),
      apiJson("/api/threads/" + encodeURIComponent(tid) + "/run-status", {}, 1500),
      getBridgeMetrics()
    ]);
    if (!usageCached && usage) usageCache = { key: usageKey, data: usage };

    const rows = msgCacheHit ? msgCache.rows : unwrapRows(msgsRaw);
    if (!msgCacheHit) msgCache = { key: msgKey, rows };

    // 2026-12-30 修「新会话不显示缓存」：turn 没结束时 usage 不写进 message.metadata
    // （实测：thread my9uyh0c7777f3t9nmq 跑了 156 步，消息里一条 usage 都没有 → 面板显示「—」）。
    // 实时数据在 /api/threads/<id>/traces 的 agent_op_traces 里（running 状态也每步更新）。
    // 只在消息里完全没有一条带 inputTokens 的 usage 时才回退，测得到就不动。
    let liveTrace = null;
    const _hasMsgUsage = rows.some((r) => r.role === "assistant" && r.metadata?.usage && Number(r.metadata.usage.inputTokens) > 0);
    if (!_hasMsgUsage) {
      const tracesRaw = await apiJson("/api/threads/" + encodeURIComponent(tid) + "/traces", {}, 2500);
      const tlist = tracesRaw ? (Array.isArray(tracesRaw) ? tracesRaw : Array.isArray(tracesRaw.traces) ? tracesRaw.traces : []) : [];
      const run = tlist.find((x) => x && x.status === "running" && Number(x.inputTokens) > 0) ||
                  tlist.find((x) => x && Number(x.inputTokens) > 0);
      if (run) liveTrace = {
        inputTokens: Number(run.inputTokens) || 0,
        cachedInputTokens: Number(run.cachedInputTokens) || 0,
        outputTokens: Number(run.outputTokens) || 0,
        reasoningTokens: Number(run.reasoningTokens) || 0,
        stepCount: Number(run.stepCount) || 0,
        status: run.status || "",
        startedAt: run.startedAt || ""
      };
    }
    // 最后一次压缩指示行的下标：压缩前的 usage 全部作废（压缩后上下文已经变小）。
    // 跟上游 storedUsage 一个口径：只看 lastIndicator 之后的行。
    const mstate = measureStateOf(rows);
    const lastIndicatorIdx = mstate.lastIndicatorIdx;
    const postCompact = mstate.postCompact;
    const measured = mstate.measured;
    // 活跃路径上的行（对齐上游 buildEffective：isCompacted 整行压掉；compactedPartsBefore 部分压缩只留尾巴）
    const activeRows = activeRowsOf(rows);
    const estimated = !measured;
    // 压缩后还没等到新测量：这时候那个估算值最不准（压缩前它是被压缩前的巨量消息撑出来的）
    const estimatedAfterCompact = estimated && postCompact;
    const contextWindow = Number(usage?.contextWindow) || 128000;
    const outputReserve = Number(usage?.outputReserve) || 0;
    const compactWindow = Number(usage?.compactWindow) || 0;
    let totalTokens = Number(usage?.totalTokens) || 0;
    let usagePercent = Number.isFinite(Number(usage?.usagePercent)) ? Number(usage.usagePercent) : (contextWindow > 0 ? totalTokens / contextWindow * 100 : 0);

    // 1. 组成拆解（启发式估算各分类，按 context-usage 实际上报总量对齐）
    const comp = compositionOf(activeRows);
    const estMap = comp.est;
    const toolCounts = {};
    for (const k in comp.tools) toolCounts[k] = comp.tools[k].calls;
    const sumEst = Object.values(estMap).reduce((a, b) => a + b, 0);
    // 总量一律用服务端 context-usage 的数（实测时是 provider 上报的 inputTokens；没有测量时是
    // Alma 自己的估算 (文本估算+固定开销)×wireRatio）。2026-12-29 晚实测发现：早先加的
    // 「服务端数 > 本地估算×1.5 就用本地估算顶替」是错的——小会话服务端 26,543 里大头是
    // 系统提示词+工具定义（本地字符估算只数消息文本 837），顶替后把真实开销也扣掉了。
    // 现在只在界面上标明「估算」，绝不改数。
    const estimatedVisible = estimated && totalTokens > 0;
    if (totalTokens > sumEst && totalTokens > 0) estMap.overhead = totalTokens - sumEst;
    const rawCats = Object.entries(estMap).filter(([, v]) => v > 0.5);
    const sumCats = rawCats.reduce((a, [, v]) => a + v, 0) || 1;
    const denom = totalTokens > 0 ? totalTokens : sumCats;
    const categories = rawCats.map(([k, v]) => {
      const tok = totalTokens > 0 ? Math.round(v / sumCats * denom) : Math.round(v);
      return { key: k, label: CAT_META[k].label, color: CAT_META[k].color, tokens: tok, pctWindow: contextWindow > 0 ? tok / contextWindow * 100 : 0 };
    }).sort((a, b) => b.tokens - a.tokens);
    // 修正四舍五入尾差，保证分类之和严格等于 totalTokens
    if (totalTokens > 0 && categories.length) {
      const diff = totalTokens - categories.reduce((a, c) => a + c.tokens, 0);
      categories[0].tokens += diff;
      categories[0].pctWindow = contextWindow > 0 ? categories[0].tokens / contextWindow * 100 : 0;
    }

    // 2. 缓存命中与速度（真实 metadata.usage）
    // 缓存命中率/速度只认「真实上报的 usage」，压缩前后都算数（都是当时的实测）；
    // 压缩只让「上下文占用」那个总数失真，不影响命中率口径。
    const usageRows = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const u = r.metadata?.usage;
      if (r.role === "assistant" && u && Number(u.inputTokens) > 0) usageRows.push({ r, u });
    }
    const lastU = usageRows.length ? usageRows[usageRows.length - 1].u : null;
    // 2026-12-30：本轮还在跑、消息里还没有 usage 时，用 traces 的实时累计代替
    // （不然新会话上「缓存命中」永远显示「—」/0%，看着像没命中）。
    const cacheFromTrace = !lastU && !!liveTrace && liveTrace.inputTokens > 0;
    const lastCacheHit = lastU
      ? Math.max(0, Math.min(100, Number(lastU.cachedInputTokens || 0) * 100 / Number(lastU.inputTokens)))
      : cacheFromTrace ? Math.max(0, Math.min(100, liveTrace.cachedInputTokens * 100 / liveTrace.inputTokens)) : null;
    const lastReasoning = lastU ? Number(lastU.reasoningTokens || 0) : (cacheFromTrace ? liveTrace.reasoningTokens : 0);
    const lastOutput = lastU ? Number(lastU.outputTokens || 0) : (cacheFromTrace ? liveTrace.outputTokens : 0);
    const reasoningRatio = lastOutput > 0 ? Math.round(lastReasoning * 1000 / lastOutput) / 10 : null;
    const recentU = usageRows.slice(-20);
    const sumIn = recentU.reduce((a, x) => a + Number(x.u.inputTokens || 0), 0);
    const sumCache = recentU.reduce((a, x) => a + Number(x.u.cachedInputTokens || 0), 0);
    const cumCacheHit = sumIn > 0 ? sumCache * 100 / sumIn : (cacheFromTrace ? lastCacheHit : null);
    const tps = lastU && Number(lastU.tokensPerSecond) > 0 && Number(lastU.tokensPerSecond) < 2000 ? Number(lastU.tokensPerSecond) : null;
    const peakTps = lastU && Number(lastU.peakTokensPerSecond) > 0 ? Number(lastU.peakTokensPerSecond) : null;
    const ttftMs = lastU && Number(lastU.timeToFirstTokenMs) > 0 ? Number(lastU.timeToFirstTokenMs) : null;

    // 逐轮时间线（按时间先后左旧右新展示最近 14 次上报）
    // 用全部带 usage 的行（压缩前的也画，标 pre），这样压缩前后的对比一眼能看到。
    const timelineSrc = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const u = r.metadata?.usage;
      if (r.role === "assistant" && u && Number(u.inputTokens) > 0) {
        timelineSrc.push({ r, u, pre: postCompact && i <= lastIndicatorIdx });
      }
    }
    const timeline = timelineSrc.slice(-14).map((x) => {
      const input = Number(x.u.inputTokens || 0);
      const cached = Math.min(input, Number(x.u.cachedInputTokens || 0));
      const out = Number(x.u.outputTokens || 0);
      const d = new Date(x.r.ts || Date.now());
      const hh = isNaN(d.getTime()) ? "" : String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
      return {
        time: hh,
        input, cached, output: out,
        pre: !!x.pre,
        hitPct: Math.round(cached * 1000 / input) / 10
      };
    });
    // 逐轮增量（context diff）：这一轮输入比上一轮多了多少
    for (let i = 0; i < timeline.length; i++) timeline[i].delta = i > 0 ? timeline[i].input - timeline[i - 1].input : null;

    // 3. bridge 上游真实速度补充（攒流导致 Alma 本地 streamingDurationMs 失真时用）
    const bChan = bridgeChannelFor(model);
    let bridge = null;
    if (bChan && Array.isArray(settingsBridge?.items)) {
      const found = settingsBridge.items.find((m) => m.channel === bChan && Date.now() - m.ts < 15 * 60 * 1000);
      if (found) bridge = { tps: found.upstreamTps || 0, cacheHitPct: found.cacheHitPct ?? null, ttftMs: found.ttftMs || null, ts: found.ts };
    }

    // 4. 工具排行与上下文事件
    const tools = Object.entries(toolCounts).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 8);
    const events = [];
    for (const r of activeRows.slice(-30).reverse()) {
      if (isSummaryRow(r)) events.push({ tag: "压缩", text: "上下文摘要已替换较早历史（Alma 原生压缩）", time: r.ts });
      else if (r.role === "user") {
        const txt = r.parts.map((p) => partText(p?.text)).join(" ").replace(/\s+/g, " ").slice(0, 40);
        if (txt) events.push({ tag: "输入", text: txt, time: r.ts });
      }
      if (events.length >= 5) break;
    }
    const tips = buildTips(activeRows, cumCacheHit);

    const busy = !!(runStatus?.busy || runStatus?.state === "running" || threadMeta.is_generating || threadMeta.isGenerating);
    const remainTokens = Math.max(0, contextWindow - totalTokens - outputReserve);

    // 缓存断崖：最近一次命中率比前几次均值低 30 个百分点以上
    let cacheDrop = null;
    if (usageRows.length >= 3) {
      const prev = usageRows.slice(-5, -1).map((x) => Math.max(0, Math.min(100, Number(x.u.cachedInputTokens || 0) * 100 / Math.max(1, Number(x.u.inputTokens || 0)))));
      const prevAvg = prev.reduce((a, b) => a + b, 0) / prev.length;
      if (lastCacheHit !== null && prevAvg - lastCacheHit >= 30) cacheDrop = { now: lastCacheHit, prevAvg };
    }
    // 健康诊断：一句话结论 + 可操作建议
    const diag = [];
    if (estimatedVisible) {
      // 还没有测量值：这份总数只是按字符估的，别拿它喊「快满了」
      diag.push({ level: "hint", text: (estimatedAfterCompact ? "压缩后还没有新的测量值" : "本轮还没有测量值（usage 未到）") + "，占用 " + usagePercent.toFixed(0) + "% 是 Alma 自己估算的（未含 tool-prune 等裁剪，可能偏高），下一轮拿到真实 usage 后会自动更新" });
    } else if (usagePercent >= 85) diag.push({ level: "danger", text: "上下文占用 " + usagePercent.toFixed(0) + "%，接近窗口上限，建议立即手动压缩" });
    else if (usagePercent >= (acThreshold || 80)) diag.push({ level: "warn", text: "上下文已过自动压缩阈值 " + acThreshold + "%，即将触发原生压缩" });
    else if (usagePercent >= 60) diag.push({ level: "hint", text: "上下文占用偏高，可考虑压缩以省 token" });
    if (cacheDrop) diag.push({ level: "warn", text: "缓存命中断崖：上一次 " + cacheDrop.prevAvg.toFixed(0) + "% → 本次 " + cacheDrop.now.toFixed(0) + "%，前缀可能变动或换了账号" });
    if (cacheFromTrace) diag.push({ level: "hint", text: "本轮还在跑（" + liveTrace.stepCount + " 步），缓存命中 " + lastCacheHit.toFixed(0) + "% 取自 traces 实时累计（" + fmtNum(liveTrace.inputTokens) + " input，未等 usage 落盘）" });
    if (lastCacheHit !== null && lastCacheHit < 50 && usageRows.length >= 2) diag.push({ level: "warn", text: "缓存命中偏低（" + lastCacheHit.toFixed(0) + "%），每轮在重复付全价 input" });
    if (reasoningRatio !== null && reasoningRatio >= 70 && lastOutput > 0) diag.push({ level: "hint", text: "思考 token 占输出 " + reasoningRatio.toFixed(0) + "%（" + fmtNum(lastReasoning) + " tokens），可把 reasoning_effort 调低省预算" });
    if (ttftMs !== null && ttftMs > 20000) diag.push({ level: "hint", text: "首 token 延迟 " + (ttftMs / 1000).toFixed(1) + "s 偏慢，可能模型负载高或思考过重" });
    if (!diag.length) diag.push({ level: "ok", text: "上下文健康，缓存命中与速度正常" });
    // 估算还能白话轮数：按最近 6 轮平均每轮消耗
    let turnsLeft = null;
    if (usageRows.length >= 3 && contextWindow > 0) {
      const ins = usageRows.slice(-6).map((x) => Number(x.u.inputTokens || 0));
      let sumDelta = 0, n = 0;
      for (let i = 1; i < ins.length; i++) { const d = ins[i] - ins[i - 1]; if (d > 0) { sumDelta += d; n++; } }
      const perTurn = n ? sumDelta / n : 0;
      if (perTurn > 200) turnsLeft = Math.floor(Math.max(0, (contextWindow - totalTokens - outputReserve)) / perTurn);
    }

    const reportLines = [
      "上下文报告 · " + title,
      "模型：" + (model || "未知"),
      "上下文占用：" + fmtNum(totalTokens) + " / " + fmtNum(contextWindow) + "（" + usagePercent.toFixed(1) + "%）" + (estimatedVisible ? "【估算值：还没有测量 usage" + (estimatedAfterCompact ? "，压缩后尚未更新" : "") + "】" : "") + "，输出预留 " + fmtNum(outputReserve) + "，空闲可用约 " + fmtNum(remainTokens),
      "自动压缩：Alma 原生（" + (autoCompact.enabled === false ? "已关闭" : "开启") + "，阈值 " + acThreshold + "%，保留最近 " + (autoCompact.keepRecentMessages ?? 4) + " 条）",
      "缓存命中：本轮 " + (lastCacheHit === null ? "—" : lastCacheHit.toFixed(1) + "%") + (cacheFromTrace ? "（traces 实时）" : "") + "，近20轮累计 " + (cumCacheHit === null ? "—" : cumCacheHit.toFixed(1) + "%"),
      "输出速度：" + (tps === null ? "—" : tps.toFixed(1) + " tok/s") + (bridge ? "（bridge 上游实测 " + bridge.tps.toFixed(1) + " tok/s）" : "") + "，首 token 延迟 " + (ttftMs === null ? "—" : (ttftMs / 1000).toFixed(2) + "s"),
      "组成拆解：" + categories.map((c) => c.label + " " + fmtNum(c.tokens) + "（占窗口 " + c.pctWindow.toFixed(1) + "%）").join("、"),
      "思考占比：" + (reasoningRatio === null ? "—" : reasoningRatio.toFixed(1) + "%（" + fmtNum(lastReasoning) + " tokens）"),
      "预估可续：" + (turnsLeft === null ? "—" : "约 " + turnsLeft + " 轮"),
      "健康诊断：" + diag.map((d) => d.text).join("；"),
      "优化建议：" + tips.map((d) => d.text).join("；")
    ];

    return {
      ts: Date.now(),
      threadId: tid, title, model,
      following: !pinnedThreadId,
      busy,
      usagePercent, totalTokens, contextWindow, outputReserve, compactWindow, remainTokens,
      postCompact, estimated, estimatedAfterCompact, estimatedVisible, msgCacheHit,
      autoCompactEnabled: autoCompact.enabled !== false,
      autoCompactThreshold: acThreshold,
      autoCompactKeep: Number(autoCompact.keepRecentMessages) || 4,
      lastCacheHit, cumCacheHit, cacheFromTrace, tps, peakTps, ttftMs, bridge,
      lastReasoning, reasoningRatio, cacheDrop, diag, turnsLeft,
      categories, timeline, tools, events, tips,
      // 跨会话总览（/api/usage/stats），异步取，失败不影响本会话部分
      global: await getGlobalInsight().catch(() => null),
      reportMd: reportLines.join("\n"),
      recentThreads: threadList.slice(0, 25).map((t) => ({ id: t.id, title: t.title || "未命名" })),
      pinnedThreadId
    };
  } finally {
    collecting = false;
  }
}

function iconDot() {
  return ICON_SVG;
}

async function pushSnapshot(s) {
  if (!s) return;
  lastSnapshot = s;
  if (item) {
    const pct = s.usagePercent || 0;
    const th = (s.autoCompactThreshold || 80);
    item.icon = iconDot();
    const cacheTxt = s.lastCacheHit === null ? "缓存 —" : "缓存 " + s.lastCacheHit.toFixed(0) + "%";
    item.text = "上下文 " + pct.toFixed(1) + "%" + (s.estimatedVisible ? "≈" : "") + " · " + cacheTxt;
    item.tooltip = [
      "会话：" + (s.title || "未知"),
      "模型：" + (s.model || "未知"),
      "上下文：" + fmtNum(s.totalTokens) + " / " + fmtNum(s.contextWindow) + "（" + pct.toFixed(1) + "%）" + (s.estimatedVisible ? " · 估算值（还没有真实 usage）" : ""),
      "缓存命中：本轮 " + (s.lastCacheHit === null ? "—" : s.lastCacheHit.toFixed(1) + "%") + " · 近20轮累计 " + (s.cumCacheHit === null ? "—" : s.cumCacheHit.toFixed(1) + "%"),
      "输出速度：" + (s.tps === null ? "—" : s.tps.toFixed(1) + " tok/s") + (s.bridge ? " · 上游实测 " + s.bridge.tps.toFixed(1) + " tok/s" : "") + " · TTFT " + (s.ttftMs === null ? "—" : (s.ttftMs / 1000).toFixed(2) + "s"),
      "原生自动压缩：" + (s.autoCompactEnabled ? "开启" : "关闭") + "（" + s.autoCompactThreshold + "% 触发）",
      "思考占比：" + (s.reasoningRatio == null ? "—" : s.reasoningRatio.toFixed(1) + "%") + " · 还能聊约 " + (s.turnsLeft == null ? "—" : s.turnsLeft + " 轮"),
      (s.diag && s.diag[0] ? "诊断：" + s.diag[0].text : ""),
      "点击查看上下文仪表详情"
    ].join("\n");
  }
  if (panel) {
    try { panel.postMessage({ type: "snapshot", data: s }); } catch {}
  }
}

async function refreshNow() {
  try {
    const s = await collect();
    await pushSnapshot(s);
  } catch (e) {
    try { ctx?.logger?.warn?.("[token-monitor] refresh error: " + String(e?.message || e)); } catch {}
  }
}

function scheduleRefresh(delayMs = 600) {
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    refreshNow();
  }, delayMs);
}

async function runManualCompact() {
  const tid = lastSnapshot?.threadId || (await ctx?.chat?.getActiveThread?.())?.id || "";
  if (!tid) return { ok: false, message: "当前没有可压缩的会话" };
  if (panel) panel.postMessage({ type: "compactState", state: "running", text: "正在调用 Alma 原生压缩…" });
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 120000);
    const r = await fetch(API + "/api/threads/" + encodeURIComponent(tid) + "/compact", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", signal: ctrl.signal
    });
    clearTimeout(timer);
    const j = await r.json().catch(() => ({}));
    const msg = r.ok
      ? (j.compactedCount > 0 ? "原生压缩完成：整理 " + j.compactedCount + " 条，释放约 " + fmtNum(j.savedTokens) + " tokens" : "当前无需压缩（" + (j.error || j.code || "上下文尚不紧张") + "）")
      : ("压缩未执行：" + (j.error || ("HTTP " + r.status)));
    if (panel) panel.postMessage({ type: "compactState", state: "done", text: msg });
    msgCache = { key: "", rows: null };
    threadsCache.at = 0;
    await refreshNow();
    return { ok: r.ok, message: msg };
  } catch (e) {
    const msg = "压缩请求失败：" + String(e?.message || e);
    if (panel) panel.postMessage({ type: "compactState", state: "error", text: msg });
    return { ok: false, message: msg };
  }
}

function ensurePanel() {
  if (panel) { try { panel.show?.(); } catch {} return panel; }
  if (!ctx?.ui?.createPanel) return null;
  panel = ctx.ui.createPanel({
    id: "token-monitor-panel",
    title: "上下文仪表",
    icon: ICON_SVG,
    html: PANEL_HTML
  });
  panel.onMessage(async (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "ready" || msg.type === "refresh") {
      await pushSnapshot(lastSnapshot || await collect());
      refreshNow();
    } else if (msg.type === "pinThread") {
      pinnedThreadId = String(msg.threadId || "");
      await refreshNow();
    } else if (msg.type === "compact") {
      await runManualCompact();
    } else if (msg.type === "refreshGlobal") {
      await getGlobalInsight(true);
      await refreshNow();
    }
  });
  panel.show?.();
  if (lastSnapshot) pushSnapshot(lastSnapshot);
  refreshNow();
  return panel;
}

function buildStatusBar() {
  if (item || !ctx?.ui?.createStatusBarItem) return;
  item = ctx.ui.createStatusBarItem({
    id: "token-monitor",
    alignment: "right",
    priority: 80,
    icon: ICON_SVG,
    text: "上下文 —",
    tooltip: "上下文仪表加载中",
    command: "token-monitor.openPanel"
  });
  item.text = "上下文 —";
  item.command = "token-monitor.openPanel";
  item.show?.();
}

export async function activate(context) {
  ctx = context;
  const cfg = context.config || {};
  const cfgApi = String(cfg["tokenMonitor.apiBase"] || "").trim().replace(/\/+$/, "");
  if (cfgApi) API = cfgApi;
  const intervalMs = Math.max(1000, Number(cfg["tokenMonitor.intervalMs"] || cfg.intervalMs || 1500));

  buildStatusBar();

  context.commands?.register?.("openPanel", () => { ensurePanel(); return { ok: true }; });
  context.commands?.register?.("compactContext", () => runManualCompact());
  context.commands?.register?.("contextReport", async () => {
    await pushSnapshot(lastSnapshot || await collect());
    if (panel) panel.postMessage({ type: "showReport" });
    return { ok: true, report: lastSnapshot?.reportMd || "" };
  });
  // 供外部验收自检读取最新快照
  context.commands?.register?.("debugSnapshot", async () => await refreshNow() || lastSnapshot || await collect());
  // 验收用：指定会话取一次快照（不改 pinned，不影响界面跟随）
  context.commands?.register?.("debugSnapshotThread", async (arg) => {
    const id = typeof arg === "string" ? arg : arg?.threadId || arg?.args?.[0] || "";
    if (!id) return { error: "threadId required" };
    // 定时刷新可能正占着 collecting 锁：等它放锁再取，不然会拿到上一次的快照
    const t0 = Date.now();
    while (collecting && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 60));
    return await collect(String(id));
  });
  context.commands?.register?.("debugSnapshotGet", async () => lastSnapshot);
  // 跨会话总览：用量、缓存命中、上下文组成、工具消耗榜
  context.commands?.register?.("contextOverview", async () => {
    const g = await getGlobalInsight(true);
    return { ok: true, global: g };
  });

  try {
    const dropCaches = () => { msgCache = { key: "", rows: null }; threadsCache.at = 0; };
    context.events?.on?.("thread.activated", () => { dropCaches(); scheduleRefresh(150); });
    context.events?.on?.("chat.message.didReceive", () => { dropCaches(); scheduleRefresh(500); });
    context.events?.on?.("tool.didExecute", () => { dropCaches(); scheduleRefresh(500); });
  } catch {}

  const timer = setInterval(refreshNow, intervalMs);
  setTimeout(refreshNow, 300);

  return {
    async dispose() {
      clearInterval(timer);
      if (pendingTimer) clearTimeout(pendingTimer);
      try { item?.dispose?.(); } catch {}
      try { panel?.dispose?.(); } catch {}
    }
  };
}

const PANEL_HTML = `<!doctype html>
<html lang="zh-Hans">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>上下文仪表</title>
<style>
/* 对齐 Alma 宿主插件面板主题：宿主在 <style id="alma-theme"> 里只注入 --alma-background/--alma-foreground/--alma-card/
   --alma-muted/--alma-muted-foreground/--alma-primary/--alma-primary-foreground/--alma-accent/--alma-border/
   --alma-destructive 这十个变量（见 yetone/alma desktop-native plp_panel.go plpThemeCSS），并带 color-scheme: light|dark。
   面板里所有颜色都走 --alma-*；分类色板 --pm-1..8 自带浅/深两套（html.pm-dark 由脚本按 color-scheme 切换）。 */
:root {
  --pm-1: #c96a4e; --pm-2: #3d8f92; --pm-3: #5b7fa8; --pm-4: #b98c2e;
  --pm-5: #a8794f; --pm-6: #7a6aa0; --pm-7: #5aa06a; --pm-8: #85858d;
}
html.pm-dark {
  --pm-1: #e08d72; --pm-2: #62b3b6; --pm-3: #7fa3c9; --pm-4: #dbb85c;
  --pm-5: #c79a70; --pm-6: #a294c9; --pm-7: #7dbd8c; --pm-8: #8b8b94;
}
* { box-sizing: border-box; }
html { background: var(--alma-background, #ffffff); }
html, body { margin: 0; padding: 0; color: var(--alma-foreground, #1a1a1a); font-family: var(--font-sans, system-ui, -apple-system, "Segoe UI", Roboto, "Microsoft YaHei", sans-serif); font-size: 14px; line-height: 1.6; }
body { padding: 16px; background: var(--alma-background, #ffffff); color: var(--alma-foreground, #1a1a1a); -webkit-font-smoothing: antialiased; }
button, select { font-family: inherit; }
button:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--alma-primary, #7299a0); outline-offset: 2px; }

.topbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 14px; }
.title-wrap { min-width: 0; flex: 1 1 180px; }
h1 { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.4; color: var(--alma-foreground, #1a1a1a); }
.thread-line { margin-top: 3px; font-size: 12px; color: var(--alma-muted-foreground, #64748b); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.dot { display: none; }

.controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
select, .btn {
  height: 32px; border-radius: var(--radius, 0.625rem); border: 1px solid var(--alma-border, #e2e8f0);
  background: var(--alma-background, #ffffff); color: var(--alma-foreground, #1a1a1a);
  font-size: 13px; font-weight: 400; padding: 0 10px; cursor: pointer;
  transition: background-color 0.15s, border-color 0.15s, opacity 0.15s;
}
select { max-width: 190px; font-weight: 400; }
select:hover, .btn:hover { background: var(--alma-muted, #f1f5f9); border-color: var(--alma-muted-foreground, #64748b); }
.btn:active { transform: scale(0.98); }
.btn-primary { background: var(--alma-primary, #7299a0); color: var(--alma-primary-foreground, #f8fafc); border-color: var(--alma-primary, #7299a0); font-weight: 500; }
.btn-primary:hover { background: var(--alma-primary, #7299a0); color: var(--alma-primary-foreground, #f8fafc); opacity: 0.9; }
.btn-primary:disabled { opacity: 0.6; cursor: default; }

.card {
  background: var(--alma-card, #ffffff); color: var(--alma-foreground, var(--alma-foreground, #1a1a1a));
  border: 1px solid var(--alma-border, #e2e8f0); border-radius: var(--radius, 0.625rem);
  padding: 14px 16px; margin-bottom: 12px;
}
.section-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
h2 { margin: 0; font-size: 13px; font-weight: 600; color: var(--alma-foreground, #1a1a1a); line-height: 1.5; }
.hint { font-size: 12px; color: var(--alma-muted-foreground, #64748b); font-family: var(--font-mono, monospace); font-variant-numeric: tabular-nums; }

.hero-grid { display: grid; grid-template-columns: minmax(170px, 1fr) 1.5fr; gap: 20px; align-items: start; margin-bottom: 14px; }
.big-label { font-size: 12px; color: var(--alma-muted-foreground, #64748b); margin-bottom: 2px; }
.big-num { font-family: var(--font-mono, monospace); font-variant-numeric: tabular-nums; font-size: 28px; font-weight: 600; line-height: 1.25; color: var(--alma-foreground, #1a1a1a); }
.big-meta { margin-top: 6px; font-family: var(--font-mono, monospace); font-size: 12px; color: var(--alma-muted-foreground, #64748b); font-variant-numeric: tabular-nums; line-height: 1.5; }

.stat-rows { display: grid; grid-template-columns: 1fr; gap: 6px; }
.stat-row { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; padding-bottom: 6px; border-bottom: 1px solid var(--alma-border, #e2e8f0); }
.stat-row:last-child { border-bottom: 0; padding-bottom: 0; }
.stat-name { font-size: 12px; color: var(--alma-muted-foreground, #64748b); white-space: nowrap; }
.stat-val { font-family: var(--font-mono, monospace); font-size: 13px; font-weight: 500; color: var(--alma-foreground, #1a1a1a); font-variant-numeric: tabular-nums; text-align: right; }
.stat-sub { font-family: var(--font-mono, monospace); font-size: 11px; font-weight: 400; color: var(--alma-muted-foreground, #64748b); margin-left: 8px; }

.chart-wrap { margin: 2px 0 10px; }
.chart-wrap svg { width: 100%; height: auto; display: block; overflow: visible; }

.legend-head, .legend-row { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto 56px; gap: 10px; align-items: center; }
.legend-head.crow, .legend-row.crow { grid-template-columns: 10px minmax(0, 1fr) auto auto auto; gap: 8px; }
.legend-head > *, .legend-row > * { min-width: 0; }
.legend-head { font-size: 11px; color: var(--alma-muted-foreground, #64748b); padding-bottom: 4px; border-bottom: 1px solid var(--alma-border, #e2e8f0); }
.legend-row { min-height: 26px; font-size: 12px; border-bottom: 1px solid var(--alma-border, #e2e8f0); }
.legend-row:last-child { border-bottom: 0; }
.legend-head.trow, .legend-row.trow { grid-template-columns: minmax(0, 1fr) 40px 54px 54px 58px; gap: 6px; }
.comp-sum { font-size: 12px; color: var(--alma-muted-foreground, #64748b); margin: 6px 0; }
.comp-sum b { font-family: var(--font-mono, monospace); color: var(--alma-foreground, #1a1a1a); font-weight: 600; }
.swatch { width: 8px; height: 8px; border-radius: 2px; display: block; }
.num { font-family: var(--font-mono, monospace); font-variant-numeric: tabular-nums; text-align: right; white-space: nowrap; }
.muted { color: var(--alma-muted-foreground, #64748b); }

.two-col { display: grid; grid-template-columns: 1.35fr 1fr; gap: 12px; align-items: start; }
.tl-head, .tl-row { display: grid; grid-template-columns: 44px minmax(0, 1fr) 48px 52px; gap: 10px; align-items: center; }
.tl-head > *, .tl-row > *, .card, .hero-grid > *, .two-col > * { min-width: 0; }
.tl-legend-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tl-head { font-size: 11px; color: var(--alma-muted-foreground, #64748b); padding-bottom: 4px; margin-bottom: 2px; border-bottom: 1px solid var(--alma-border, #e2e8f0); }
.tl-row { height: 25px; font-size: 12px; }
.track { height: 6px; background: var(--alma-muted, #f1f5f9); border-radius: 3px; overflow: hidden; }
.fill-cache { height: 100%; background: var(--alma-primary, #7299a0); }
.tool-row { display: flex; justify-content: space-between; align-items: center; height: 26px; font-size: 12px; border-bottom: 1px solid var(--alma-border, #e2e8f0); }
.tool-row:last-child { border-bottom: 0; }
.tool-name { font-family: var(--font-mono, monospace); font-size: 12px; color: var(--alma-foreground, #1a1a1a); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 78%; }

.event-list { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--alma-border, #e2e8f0); }
.event-item { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--alma-muted-foreground, #64748b); line-height: 1.5; padding: 3px 0; min-width: 0; }
.tag { font-size: 11px; color: var(--alma-muted-foreground, #64748b); background: var(--alma-muted, #f1f5f9); border: 1px solid var(--alma-border, #e2e8f0); border-radius: calc(var(--radius, 0.625rem) * 0.5); padding: 0 5px; line-height: 19px; flex-shrink: 0; }
.event-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; color: var(--alma-foreground, #1a1a1a); }

.foot { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 11px; color: var(--alma-muted-foreground, #64748b); margin-top: 2px; }
details { margin-top: 10px; background: var(--alma-card, #ffffff); border: 1px solid var(--alma-border, #e2e8f0); border-radius: var(--radius, 0.625rem); padding: 10px 14px; }
summary { cursor: pointer; font-size: 12px; font-weight: 500; color: var(--alma-foreground, #1a1a1a); }
pre { margin: 10px 0 2px; white-space: pre-wrap; word-break: break-word; font-family: var(--font-mono, monospace); font-size: 12px; line-height: 1.6; color: var(--alma-muted-foreground, #64748b); }
.msg-line { font-size: 12px; color: var(--alma-muted-foreground, #64748b); margin-top: 8px; min-height: 18px; }
.diag-box { display: flex; flex-direction: column; gap: 4px; margin: 4px 0 12px; }
.diag-item { font-size: 12px; line-height: 1.5; padding: 6px 10px; border-radius: calc(var(--radius, 0.625rem) * 0.7); border: 1px solid var(--alma-border, #e2e8f0); background: var(--alma-muted, #f1f5f9); color: var(--alma-foreground, #1a1a1a); }
.diag-item.warn { border-color: var(--pm-4, #d4a843); }
.diag-item.danger { border-color: var(--alma-destructive, #dc2626); color: var(--alma-destructive, #dc2626); }
.diag-item.ok { color: var(--alma-muted-foreground, #64748b); }
.diag-item.hint { color: var(--alma-muted-foreground, #64748b); }

@media (max-width: 560px) {
  body { padding: 12px; }
  .hero-grid, .two-col { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  .card { padding: 12px; }
  select { max-width: 145px; }
  .legend-head, .legend-row { grid-template-columns: 10px minmax(0, 1fr) auto auto; gap: 8px; }
  .section-head { flex-wrap: wrap; gap: 4px 10px; }
  .stat-row { flex-wrap: wrap; gap: 2px 10px; }
}</style>
</head>
<body>
<div class="topbar">
  <div class="title-wrap">
    <h1><span id="statusDot" class="dot"></span>上下文仪表</h1>
    <div class="thread-line" id="threadTitle" title="">加载中…</div>
  </div>
  <div class="controls">
    <select id="threadSelect" aria-label="选择会话"></select>
    <button class="btn" id="btnRefresh" type="button">刷新</button>
    <button class="btn btn-primary" id="btnCompact" type="button">手动压缩</button>
  </div>
</div>
<div class="msg-line" id="actionMsg"></div>

<section class="card" aria-label="上下文占用">
  <div class="hero-grid">
    <div>
      <div class="big-label">当前上下文占用</div>
      <div class="big-num" id="usagePct">—</div>
      <div class="big-meta" id="usageMeta">—</div>
    </div>
    <div class="stat-rows">
      <div class="stat-row"><span class="stat-name">缓存命中（本轮实时 / 近20轮累计）</span><span class="stat-val"><span id="cacheLast">—</span><span class="stat-sub" id="cacheCum">累计 —</span></span></div>
      <div class="stat-row"><span class="stat-name">输出速度</span><span class="stat-val" id="tpsVal">—</span></div>
      <div class="stat-row"><span class="stat-name">首 token 延迟 TTFT</span><span class="stat-val" id="ttftVal">—</span></div>
      <div class="stat-row"><span class="stat-name">自动压缩（Alma 原生）</span><span class="stat-val" id="acVal">—</span></div>
      <div class="stat-row"><span class="stat-name">思考 token 占比</span><span class="stat-val" id="reasonVal">—</span></div>
      <div class="stat-row"><span class="stat-name">按当前节奏还能聊</span><span class="stat-val" id="turnsVal">—</span></div>
    </div>
  </div>

  <div id="diagBox" class="diag-box"></div>

  <div class="chart-wrap">
    <svg viewBox="0 0 600 58" role="img" aria-label="上下文组成与压缩阈值图">
      <defs>
        <pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="4" stroke="var(--alma-muted-foreground, #64748b)" stroke-opacity="0.4" stroke-width="1.5"></line>
        </pattern>
      </defs>
      <rect x="0" y="18" width="600" height="22" rx="4" fill="var(--alma-muted, #f1f5f9)" stroke="var(--alma-border, #e2e8f0)"></rect>
      <g id="barSegs"></g>
      <rect id="reserveRect" x="0" y="18" width="0" height="22" fill="url(#hatch)"></rect>
      <line id="thLine" x1="480" x2="480" y1="8" y2="46" stroke="var(--alma-primary, #7299a0)" stroke-width="1.5" stroke-dasharray="3 3"></line>
      <text id="thLabel" x="480" y="8" text-anchor="middle" font-family="var(--font-mono, monospace)" font-size="10" fill="var(--alma-primary, #7299a0)">压缩线</text>
      <text x="0" y="54" font-family="var(--font-mono, monospace)" font-size="10" fill="var(--alma-muted-foreground, #64748b)">0</text>
      <text id="winLabel" x="600" y="54" text-anchor="end" font-family="var(--font-mono, monospace)" font-size="10" fill="var(--alma-muted-foreground, #64748b)">—</text>
    </svg>
  </div>

  <div class="legend-head"><span></span><span title="按字符估算的相对份额；绝对总量取上方实测占用">组成分类（按字符估算，看相对大小）</span><span class="num">tokens</span><span class="num">占窗口</span></div>
  <div id="legend"><div class="legend-row"><span></span><span class="muted">暂无组成数据</span><span class="num">—</span><span class="num">—</span></div></div>
</section>

<div class="two-col">
  <section class="card" aria-label="逐轮缓存命中">
    <div class="section-head"><h2>逐轮缓存命中</h2><span class="hint" id="tlHint">缓存读取 ÷ 输入</span></div>
    <div class="tl-head"><span>时间</span><span class="tl-legend-text">输入构成（深色=命中缓存，浅底=未缓存）</span><span class="num">命中率</span><span class="num">增量</span></div>
    <div id="timeline"><div class="tl-row"><span class="muted">—</span><div class="track"></div><span class="num muted">—</span><span class="num muted">—</span></div></div>
  </section>

  <section class="card" aria-label="工具与上下文事件">
    <div class="section-head"><h2>工具调用排行</h2><span class="hint" id="toolCountHint">—</span></div>
    <div id="tools"><div class="tool-row"><span class="muted">暂无工具调用</span><span class="num muted">0</span></div></div>
    <div class="event-list" id="events"></div>
    <div class="event-list" id="tips"></div>
  </section>
</div>

<details id="reportBox">
  <summary>上下文报告文本（供复制给模型或存档）</summary>
  <div style="margin-top:8px"><button class="btn" id="btnCopy" type="button">复制报告</button></div>
  <pre id="reportPre">—</pre>
</details>

<details id="globalBox" open>
  <summary>总览 · 全 Alma 跨会话用量、缓存与上下文组成</summary>
  <div style="margin-top:8px" class="controls">
    <button class="btn" id="btnGlobalRefresh" type="button">刷新总览</button>
    <button class="btn" id="btnDiagExport" type="button">导出体检报告（复制给 AI）</button>
  </div>
  <div id="globalKpi" class="stat-rows" style="margin-top:10px">
    <div class="stat-row"><span class="stat-name">累计输入 / 输出</span><span class="stat-val" id="gkInOut">—</span></div>
    <div class="stat-row"><span class="stat-name">全局缓存命中率</span><span class="stat-val" id="gkCache">—</span></div>
    <div class="stat-row"><span class="stat-name">思考 token 占比</span><span class="stat-val" id="gkReason">—</span></div>
    <div class="stat-row"><span class="stat-name">累计消息数 / 估算成本</span><span class="stat-val" id="gkMsgCost">—</span></div>
    <div class="stat-row"><span class="stat-name">近 7 天 tokens / 成本</span><span class="stat-val" id="gk7d">—</span></div>
  </div>
  <div id="globalDiagBox" class="diag-box"></div>
  <div id="globalComposition" style="margin-top:10px"></div>
  <div id="globalProviders" style="margin-top:10px"></div>
  <div id="globalModels" style="margin-top:10px"></div>
  <div id="globalDays" style="margin-top:10px"></div>
</details>

<div class="foot">
  <span id="scopeLabel">跟随当前激活会话</span>
  <span id="updatedLabel">—</span>
</div>

<script>
(function() {
  var latest = null;
  var threadSig = "";

  // ===== 主题跟随：宿主把 color-scheme: light|dark 写在 <style id="alma-theme"> 的 :root 上，
  // 切主题时只替换那段 textContent。读 color-scheme 给 html 挂/摘 pm-dark，分类色板（--pm-1..8）随之切换。 =====
  function syncScheme() {
    try {
      var cs = (getComputedStyle(document.documentElement).colorScheme || "") + " " + (document.documentElement.style.colorScheme || "");
      var dark = cs.toLowerCase().indexOf("dark") >= 0;
      document.documentElement.classList.toggle("pm-dark", dark);
    } catch (e) {}
  }
  syncScheme();
  (function watchScheme() {
    var thEl = document.getElementById("alma-theme");
    if (thEl && window.MutationObserver) {
      try { new MutationObserver(syncScheme).observe(thEl, { childList: true, characterData: true, subtree: true }); } catch (e) {}
    }
    if (window.matchMedia) {
      try { window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncScheme); } catch (e) {}
    }
  })();

  function $(id) { return document.getElementById(id); }
  function fmtNum(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(2) + "M";
    if (n >= 1000) return (n / 1000).toFixed(1) + "k";
    return String(Math.round(n));
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  // 复制文本到剪贴板（按钮短暂显示 okText），btnCopy 与 btnDiagExport 共用
  function copyText(txt, btnId, restoreText, okText) {
    var done = function() { var b = $(btnId); b.textContent = okText; setTimeout(function(){ b.textContent = restoreText; }, 1500); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, function() {});
    else {
      var ta = document.createElement("textarea");
      ta.value = txt; document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); } catch (e) {}
      document.body.removeChild(ta);
    }
  }
  function render(s) {
    if (!s) return;
    latest = s;
    var pct = Number(s.usagePercent) || 0;
    var th = Number(s.autoCompactThreshold) || 80;
    $("statusDot").className = "dot" + (s.busy ? " busy" : ((pct >= th && !s.estimatedVisible) ? " warn" : ""));
    $("threadTitle").textContent = (s.title || "未命名会话") + (s.model ? "  ·  " + s.model : "");
    $("threadTitle").title = s.model || "";

    // 会话下拉：只在列表签名变化时重建，保留用户选择
    var list = s.recentThreads || [];
    var sig = (s.pinnedThreadId || "") + "|" + list.map(function(t){ return t.id; }).join(",");
    if (sig !== threadSig) {
      threadSig = sig;
      var sel = $("threadSelect");
      var opts = '<option value="">跟随当前激活会话</option>';
      for (var i = 0; i < list.length; i++) {
        var t = list[i];
        opts += '<option value="' + esc(t.id) + '">' + esc(String(t.title || t.id).slice(0, 18)) + "</option>";
      }
      sel.innerHTML = opts;
      sel.value = s.pinnedThreadId || "";
    }
    $("scopeLabel").textContent = s.pinnedThreadId ? ("固定观察会话：" + (s.title || s.pinnedThreadId)) : "跟随当前激活会话（切换会话自动跟随）";

    $("usagePct").textContent = pct.toFixed(1) + "%" + (s.estimatedVisible ? " · 估算" : "");
    $("usagePct").title = s.estimatedVisible ? "还没有真实 usage 测量值，这个百分比是 Alma 的估算（可能偏高，未含 tool-prune 裁剪）" : "";
    $("usageMeta").textContent = fmtNum(s.totalTokens) + " / " + fmtNum(s.contextWindow) + " · 空闲可用 " + fmtNum(s.remainTokens) + (s.estimatedAfterCompact ? " · 压缩后待测量" : "");
    $("cacheLast").textContent = s.lastCacheHit === null ? "—" : s.lastCacheHit.toFixed(1) + "%";
    $("cacheCum").textContent = "近20轮 " + (s.cumCacheHit === null ? "—" : s.cumCacheHit.toFixed(1) + "%");

    if (s.bridge && s.bridge.tps > 0) {
      $("tpsVal").textContent = s.bridge.tps.toFixed(1) + " t/s";
      $("tpsVal").title = "bridge 上游实测解码速度";
    } else {
      $("tpsVal").textContent = s.tps === null ? "—" : s.tps.toFixed(1) + " t/s";
      $("tpsVal").title = "Alma 上报输出速度";
    }
    $("ttftVal").textContent = (s.bridge && s.bridge.ttftMs) ? (s.bridge.ttftMs / 1000).toFixed(2) + " s" : (s.ttftMs === null ? "—" : (s.ttftMs / 1000).toFixed(2) + " s");
    $("acVal").textContent = (s.autoCompactEnabled ? "开启 · " : "已关闭 · ") + th + "% 触发";
    $("acVal").title = "保留最近 " + (s.autoCompactKeep || 4) + " 条消息";
    $("reasonVal").textContent = s.reasoningRatio == null ? "—" : s.reasoningRatio.toFixed(1) + "%";
    $("reasonVal").title = "本轮思考 tokens：" + fmtNum(s.lastReasoning || 0);
    $("turnsVal").textContent = s.turnsLeft == null ? "—" : "约 " + s.turnsLeft + " 轮";
    $("turnsVal").title = "按最近几轮的平均上下文增速估算";
    var dg = s.diag || [];
    var dhtml = "";
    for (var di = 0; di < dg.length; di++) {
      dhtml += '<div class="diag-item ' + esc(dg[di].level || "hint") + '">' + esc(dg[di].text) + "</div>";
    }
    $("diagBox").innerHTML = dhtml;

    // SVG 主图：组成段宽度之和严格对齐 totalTokens 占窗口宽度
    var cw = Number(s.contextWindow) || 1;
    var usedPx = Math.max(0, Math.min(600, (Number(s.totalTokens) || 0) / cw * 600));
    var segs = "";
    var x = 0;
    var cats = s.categories || [];
    for (var j = 0; j < cats.length; j++) {
      var w = (Number(s.totalTokens) > 0) ? (cats[j].tokens / s.totalTokens * usedPx) : 0;
      if (w > 0.05) {
        segs += '<rect x="' + x.toFixed(2) + '" y="18" width="' + Math.max(0.5, w - 0.4).toFixed(2) + '" height="22" fill="' + esc(cats[j].color) + '"><title>' + esc(cats[j].label) + " " + fmtNum(cats[j].tokens) + "</title></rect>";
      }
      x += w;
    }
    $("barSegs").innerHTML = segs;
    var resPx = Math.min(600 - x, Math.max(0, (Number(s.outputReserve) || 0) / cw * 600));
    $("reserveRect").setAttribute("x", x.toFixed(2));
    $("reserveRect").setAttribute("width", resPx.toFixed(2));
    var tx = Math.max(4, Math.min(596, th / 100 * 600));
    $("thLine").setAttribute("x1", tx);
    $("thLine").setAttribute("x2", tx);
    var lbl = $("thLabel");
    lbl.setAttribute("x", tx);
    lbl.setAttribute("text-anchor", tx > 510 ? "end" : (tx < 60 ? "start" : "middle"));
    lbl.textContent = "自动压缩 " + th + "%";
    $("winLabel").textContent = "窗口 " + fmtNum(cw);

    if (cats.length) {
      var html = "";
      for (var k = 0; k < cats.length; k++) {
        var c = cats[k];
        html += '<div class="legend-row"><span class="swatch" style="background:' + esc(c.color) + '"></span><span>' + esc(c.label) + '</span><span class="num">' + fmtNum(c.tokens) + '</span><span class="num muted">' + c.pctWindow.toFixed(1) + '%</span></div>';
      }
      $("legend").innerHTML = html;
    } else {
      $("legend").innerHTML = '<div class="legend-row"><span></span><span class="muted">压缩后暂无组成数据</span><span class="num">—</span><span class="num">—</span></div>';
    }

    // 逐轮缓存命中（时间从上到下，最新在底）
    var tl = s.timeline || [];
    if (tl.length) {
      var tHtml = "";
      for (var m = 0; m < tl.length; m++) {
        var it = tl[m];
        // 条 = 本次输入的整体构成：深色 = 命中缓存，浅底 = 未命中。
        // 以前把条长再乘了一次「输入占窗口比」，窗口 1M 时 input 只占几个百分点，
        // 命中率 99% 也只画出细细一条深色，看着像没命中。
        var cwPct = it.input > 0 ? Math.max(0, Math.min(100, it.cached / it.input * 100)) : 0;
        var winPct = it.input > 0 ? Math.min(100, it.input / (s.contextWindow || 128000) * 100) : 0;
        var dim = it.pre ? " opacity:0.45" : "";
        tHtml += '<div class="tl-row" title="' + (it.pre ? "压缩前那一轮（当时上下文更小）· " : "") + '输入 ' + it.input + " tokens（占窗口 " + winPct.toFixed(1) + "%）· 缓存命中 " + it.cached + " · 未命中 " + (it.input - it.cached) + " · 输出 " + it.output + '"><span class="num muted" style="' + dim + '">' + esc(it.time || "—") + '</span><div class="track" style="width:100%;height:10px"><div class="fill-cache" style="width:' + cwPct.toFixed(1) + '%;' + dim + '"></div></div><span class="num" style="' + dim + '">' + it.hitPct.toFixed(0) + "%" + (it.pre ? "·前" : "") + '</span><span class="num muted" style="' + dim + '">' + (it.delta == null ? "—" : (it.delta >= 0 ? "+" : "−") + fmtNum(Math.abs(it.delta))) + "</span></div>";
      }
      $("timeline").innerHTML = tHtml;
      $("tlHint").textContent = "共 " + tl.length + " 次上报 · 深色=命中缓存 / 浅底=未缓存" + (tl.some(function(x){ return x.pre; }) ? " · 变暗=压缩前" : "");
    } else {
      $("timeline").innerHTML = '<div class="tl-row"><span class="muted">—</span><div class="track"></div><span class="num muted">—</span></div>';
      $("tlHint").textContent = s.postCompact ? "压缩后还没有新的 usage 上报" : "缓存读取 ÷ 输入";
    }

    var tools = s.tools || [];
    $("toolCountHint").textContent = tools.length ? "会话累计调用种类 " + tools.length + " 类" : "—";
    if (tools.length) {
      var thtml = "";
      for (var n = 0; n < tools.length; n++) {
        thtml += '<div class="tool-row"><span class="tool-name" title="' + esc(tools[n].name) + '">' + esc(tools[n].name) + '</span><span class="num">' + tools[n].count + "</span></div>";
      }
      $("tools").innerHTML = thtml;
    }

    var evs = s.events || [];
    var ehtml = "";
    for (var q = 0; q < evs.length; q++) {
      ehtml += '<div class="event-item"><span class="tag">' + esc(evs[q].tag) + '</span><span class="event-text" title="' + esc(evs[q].text) + '">' + esc(evs[q].text) + "</span></div>";
    }
    $("events").innerHTML = ehtml;
    var tips = s.tips || [];
    var tipHtml = "";
    for (var ti2 = 0; ti2 < tips.length; ti2++) {
      tipHtml += '<div class="event-item"><span class="tag">' + (tips[ti2].level === "warn" ? "注意" : (tips[ti2].level === "ok" ? "OK" : "提示")) + '</span><span class="event-text" title="' + esc(tips[ti2].text) + '">' + esc(tips[ti2].text) + "</span></div>";
    }
    $("tips").innerHTML = tipHtml;
    $("reportPre").textContent = s.reportMd || "";
    // ===== 跨会话总览渲染 =====
    renderGlobal(s.global);
    var d = new Date(s.ts || Date.now());
    $("updatedLabel").textContent = "更新于 " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0");
  }

  function renderGlobal(g) {
    if (!g || !g.summary) {
      $("gkInOut").textContent = "—"; $("gkCache").textContent = "—"; $("gkReason").textContent = "—";
      $("gkMsgCost").textContent = "—"; $("gk7d").textContent = "—";
      return;
    }
    var sm = g.summary;
    $("gkInOut").textContent = fmtNum(sm.inputTokens) + " / " + fmtNum(sm.outputTokens);
    $("gkCache").textContent = sm.cacheRate.toFixed(1) + "%";
    $("gkReason").textContent = sm.reasoningPct.toFixed(1) + "%";
    $("gkMsgCost").textContent = fmtNum(sm.messageCount) + " 条 / $" + (Number(sm.totalCost) || 0).toFixed(2);
    var d7 = g.d7 || {};
    $("gk7d").textContent = (d7.days || 0) + " 天 " + fmtNum((d7.inputTokens || 0) + (d7.outputTokens || 0)) + " / $" + (Number(d7.cost) || 0).toFixed(2) + "（命中 " + (d7.cacheRate || 0).toFixed(0) + "%）";

    var gd = g.gdiag || [];
    var gh = "";
    for (var i = 0; i < gd.length; i++) gh += '<div class="diag-item ' + esc(gd[i].level || "hint") + '">' + esc(gd[i].text) + "</div>";
    $("globalDiagBox").innerHTML = gh;

    // 渠道排行
    var pv = g.byProvider || [];
    var ph = '<div class="legend-head crow"><span></span><span>渠道</span><span class="num">命中率</span><span class="num">tokens</span><span class="num">成本</span></div>';
    for (var j = 0; j < Math.min(pv.length, 8); j++) {
      var p = pv[j];
      var rate = Number(p.inputTokens) > 0 ? (Number(p.cachedTokens) || 0) * 100 / Number(p.inputTokens) : 0;
      ph += '<div class="legend-row crow"><span></span><span title="' + esc(p.providerName || p.providerId) + '">' + esc(String(p.providerName || p.providerId).slice(0, 28)) + '</span><span class="num" style="color:' + (rate < 60 ? "var(--alma-destructive, #dc2626)" : "inherit") + '">' + rate.toFixed(0) + '%</span><span class="num">' + fmtNum(p.totalTokens) + '</span><span class="num">$' + (Number(p.cost) || 0).toFixed(2) + "</span></div>";
    }
    $("globalProviders").innerHTML = ph;

    // 模型排行
    var mv = g.byModel || [];
    var mh = '<div class="legend-head crow"><span></span><span>模型</span><span class="num">输出</span><span class="num">tokens</span><span class="num">成本</span></div>';
    for (var k = 0; k < Math.min(mv.length, 8); k++) {
      var mm = mv[k];
      mh += '<div class="legend-row crow"><span></span><span title="' + esc(mm.modelId) + '">' + esc(String(mm.modelId).slice(0, 30)) + '</span><span class="num">' + fmtNum(mm.outputTokens) + '</span><span class="num">' + fmtNum(mm.totalTokens) + '</span><span class="num">$' + (Number(mm.cost) || 0).toFixed(2) + "</span></div>";
    }
    $("globalModels").innerHTML = mh;

    // 近 7 天按日
    var days = (g.byDate || []).slice(-7);
    var dh = '<div class="legend-head crow"><span></span><span>按日</span><span class="num">命中</span><span class="num">tokens</span><span class="num">成本</span></div>';
    for (var x2 = 0; x2 < days.length; x2++) {
      var dd = days[x2];
      var dr = Number(dd.inputTokens) > 0 ? (Number(dd.cachedTokens) || 0) * 100 / Number(dd.inputTokens) : 0;
      dh += '<div class="legend-row crow"><span></span><span>' + esc(String(dd.date).slice(5)) + '</span><span class="num">' + dr.toFixed(0) + '%</span><span class="num">' + fmtNum(dd.totalTokens) + '</span><span class="num">$' + (Number(dd.cost) || 0).toFixed(2) + "</span></div>";
    }
    $("globalDays").innerHTML = dh;

    // ===== 上下文组成（跨会话合计）· 口径：总量=服务端 context-usage 实测，分类占比=按字符估算 =====
    var gc = g.composition;
    var cbox = $("globalComposition");
    if (!cbox) return;
    if (!gc || !gc.cats) { cbox.innerHTML = '<div class="hint">上下文组成：正在扫描全部会话…</div>'; return; }
    var ch = '<div class="legend-head"><span></span><span>上下文组成 · 跨会话 ' + gc.threads + ' 个会话' + (gc.failed ? '（' + gc.failed + ' 个取不到）' : '') + '</span><span class="num">占比(估)</span><span class="num">字符数</span></div>';
    ch += '<div class="comp-sum">服务端上下文合计 <b>' + fmtNum(gc.realTotal) + '</b> tokens（/context-usage 之和：' + gc.measuredThreads + ' 个会话是 provider 实测 usage，' + gc.estThreads + ' 个是 Alma 估算）</div>';
    for (var ci = 0; ci < gc.cats.length; ci++) {
      var cc = gc.cats[ci];
      ch += '<div class="legend-row"><span class="swatch" style="background:' + esc(cc.color) + '"></span><span title="估算 ' + fmtNum(cc.tokens) + ' tokens（按字符估算，只宜看相对大小）· 字符 ' + fmtNum(cc.chars) + '">' + esc(cc.label) + '</span><span class="num">' + cc.pct.toFixed(1) + '%</span><span class="num">' + fmtNum(cc.chars) + '</span></div>';
    }
    var otherTok = gc.realTotal - gc.estTotal;
    if (otherTok > 0) {
      ch += '<div class="comp-sum">未归类 <b>' + fmtNum(otherTok) + '</b> tokens = 服务端合计 − 字符估算合计（系统提示词、工具定义等固定开销 + 估算误差）</div>';
    }
    if (gc.calibration) {
      var cb = gc.calibration;
      ch += '<div class="hint" style="margin-top:6px">估算校准：' + cb.n + ' 个实测 usage 点，估算 ÷ 实测 = 中位 ' + cb.p50 + '（p10 ' + cb.p10 + ' · p90 ' + cb.p90 + '）——分项只宜看相对大小，绝对 token 以顶部「服务端上下文合计」为准</div>';
    }
    if (gc.tools && gc.tools.length) {
      ch += '<div class="legend-head trow" style="margin-top:10px"><span>工具（估算）</span><span class="num">调用</span><span class="num">参数</span><span class="num">结果</span><span class="num">合计</span></div>';
      for (var ti = 0; ti < Math.min(gc.tools.length, 12); ti++) {
        var tt = gc.tools[ti];
        ch += '<div class="legend-row trow"><span title="字符数：参数 ' + fmtNum(tt.callChars) + ' · 结果 ' + fmtNum(tt.resultChars) + ' · 占比 ' + tt.pct.toFixed(1) + '%">' + esc(String(tt.name).slice(0, 26)) + '</span><span class="num">' + tt.calls + '</span><span class="num">' + fmtNum(tt.callTokens) + '</span><span class="num">' + fmtNum(tt.resultTokens) + '</span><span class="num">' + fmtNum(tt.total) + "</span></div>";
      }
    }
    if (gc.topThreads && gc.topThreads.length) {
      ch += '<div class="legend-head" style="margin-top:10px"><span></span><span>最重的会话（按服务端占用）</span><span class="num">占窗口</span><span class="num">tokens</span></div>';
      for (var si = 0; si < gc.topThreads.length; si++) {
        var st = gc.topThreads[si];
        ch += '<div class="legend-row"><span></span><span title="' + esc(st.id) + '">' + esc(String(st.title).slice(0, 26)) + '</span><span class="num">' + (st.estimated ? "≈" : "") + st.pct.toFixed(1) + '%</span><span class="num">' + fmtNum(st.tokens) + "</span></div>";
      }
    }
    if (gc.topPrompts && gc.topPrompts.length) {
      ch += '<div class="legend-head" style="margin-top:10px"><span></span><span>最贵的提问（估算，含其后的回答与工具调用）</span><span class="num">会话</span><span class="num">tokens</span></div>';
      for (var pi = 0; pi < gc.topPrompts.length; pi++) {
        var pp = gc.topPrompts[pi];
        ch += '<div class="legend-row"><span></span><span title="' + esc(pp.text) + '">' + esc(String(pp.text || "").slice(0, 40)) + '</span><span class="num muted" title="' + esc(pp.title) + '">' + esc(String(pp.title).slice(0, 10)) + '</span><span class="num">' + fmtNum(pp.tokens) + "</span></div>";
      }
    }
    cbox.innerHTML = ch;
  }

  $("btnGlobalRefresh").addEventListener("click", function() {
    var b = $("btnGlobalRefresh"); b.disabled = true; b.textContent = "刷新中…";
    alma.postMessage({ type: "refreshGlobal" });
    setTimeout(function() { b.disabled = false; b.textContent = "刷新总览"; }, 1200);
  });

  $("btnDiagExport").addEventListener("click", function() {
    var s = latest || {};
    var lines = [];
    lines.push("# Alma 上下文体检报告");
    lines.push("生成时间：" + new Date().toISOString());
    lines.push("");
    lines.push("## 当前会话");
    lines.push("- 标题：" + (s.title || "—"));
    lines.push("- 模型：" + (s.model || "—"));
    lines.push("- 占用：" + fmtNum(s.totalTokens) + " / " + fmtNum(s.contextWindow) + "（" + (Number(s.usagePercent) || 0).toFixed(1) + "%）");
    lines.push("- 缓存命中（本轮实时/近20轮累计）：" + (s.lastCacheHit == null ? "—" : s.lastCacheHit.toFixed(1) + "%") + " / " + (s.cumCacheHit == null ? "—" : s.cumCacheHit.toFixed(1) + "%"));
    lines.push("- 思考占比：" + (s.reasoningRatio == null ? "—" : s.reasoningRatio.toFixed(1) + "%"));
    lines.push("- 输出速度：" + (s.tps == null ? "—" : s.tps.toFixed(1)) + " t/s，TTFT：" + (s.ttftMs == null ? "—" : (s.ttftMs / 1000).toFixed(2)) + "s");
    lines.push("- 诊断：" + (s.diag || []).map(function(d){ return "[" + d.level + "] " + d.text; }).join("；"));
    var cats = s.categories || [];
    if (cats.length) lines.push("- 组成：" + cats.map(function(c){ return c.label + " " + fmtNum(c.tokens); }).join("、"));
    var tl = (s.timeline || []).slice(-10);
    if (tl.length) lines.push("- 最近 10 次命中率：" + tl.map(function(t){ return (t.hitPct).toFixed(0) + "%"; }).join(" → "));
    var g = s.global;
    lines.push("");
    lines.push("## 全局（全 Alma 跨会话）");
    if (g && g.summary) {
      lines.push("- 累计输入/输出：" + fmtNum(g.summary.inputTokens) + " / " + fmtNum(g.summary.outputTokens));
      lines.push("- 全局缓存命中率：" + g.summary.cacheRate.toFixed(1) + "%");
      lines.push("- 思考占比：" + g.summary.reasoningPct.toFixed(1) + "%");
      lines.push("- 消息数 / 估算成本：" + fmtNum(g.summary.messageCount) + " / $" + (Number(g.summary.totalCost) || 0).toFixed(2));
      lines.push("- 近 7 天：" + JSON.stringify(g.d7));
      lines.push("- 全局诊断：" + (g.gdiag || []).map(function(d){ return "[" + d.level + "] " + d.text; }).join("；"));
      lines.push("- 渠道 Top：" + (g.byProvider || []).slice(0, 6).map(function(p){ var r = Number(p.inputTokens) > 0 ? (Number(p.cachedTokens) || 0) * 100 / Number(p.inputTokens) : 0; return (p.providerName || p.providerId) + "(" + r.toFixed(0) + "%, " + fmtNum(p.totalTokens) + ")"; }).join("；"));
      lines.push("- 模型 Top：" + (g.byModel || []).slice(0, 6).map(function(m){ return m.modelId + "(" + fmtNum(m.totalTokens) + " $" + (Number(m.cost) || 0).toFixed(2) + ")"; }).join("；"));
    } else {
      lines.push("- （未取到 /api/usage/stats 数据）");
    }
    lines.push("");
    lines.push("## 原始报告文本");
    lines.push(s.reportMd || "—");
    var txt = lines.join("\\n");
    copyText(txt, "btnDiagExport", "导出体检报告（复制给 AI）", "已复制体检报告");
  });

  $("threadSelect").addEventListener("change", function(e) {
    alma.postMessage({ type: "pinThread", threadId: e.target.value || "" });
  });
  $("btnRefresh").addEventListener("click", function() {
    alma.postMessage({ type: "refresh" });
  });
  $("btnCompact").addEventListener("click", function() {
    $("btnCompact").disabled = true;
    alma.postMessage({ type: "compact" });
  });
  $("btnCopy").addEventListener("click", function() {
    var txt = (latest && latest.reportMd) || "";
    copyText(txt, "btnCopy", "复制报告", "已复制");
  });

  alma.onMessage(function(msg) {
    if (!msg) return;
    if (msg.type === "snapshot") render(msg.data);
    else if (msg.type === "compactState") {
      $("actionMsg").textContent = msg.text || "";
      $("btnCompact").disabled = false;
      if (msg.text) setTimeout(function(){ if ($("actionMsg").textContent === msg.text) $("actionMsg").textContent = ""; }, 6000);
    } else if (msg.type === "showReport") {
      $("reportBox").open = true;
      $("reportBox").scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  });
  alma.postMessage({ type: "ready" });
})();
</script>
</body>
</html>`;
