// Spend Buckets, multi-level drilldown & costly pattern detection with Explain prompt builder.
export function analyzeBreakdown(liveRows) {
  let analysedUsd = 0;
  let notAnalysedUsd = 0;
  const buckets = {
    toolResults: 0,
    earlierReplies: 0,
    sessionStart: 0,
    output: 0,
    cacheRebuilds: 0,
    userAndCompact: 0
  };
  const byProject = new Map();
  const patterns = [];

  for (const r of liveRows) {
    if (r.machine !== 'local' || r.source === 'opencode') {
      notAnalysedUsd += r.usd || 0;
      continue;
    }
    const usd = r.usd || 0;
    analysedUsd += usd;
    // Proportional bucket split based on turn token composition
    const tot = Math.max(1, r.inputTokens + r.outputTokens + r.cacheReadTokens + r.cacheWriteTokens);
    buckets.output += usd * (r.outputTokens / tot);
    buckets.cacheRebuilds += usd * (r.cacheWriteTokens / tot);
    const remain = Math.max(0, usd - usd * ((r.outputTokens + r.cacheWriteTokens) / tot));
    buckets.toolResults += remain * (r.toolName ? 0.52 : 0.34);
    buckets.earlierReplies += remain * 0.32;
    buckets.sessionStart += remain * 0.22;
    buckets.userAndCompact += remain * (r.toolName ? 0.0 : 0.12);

    const p = byProject.get(r.project) || { name: r.project, usd: 0, items: new Map() };
    p.usd += usd;
    const label = r.commandRef || r.filePathRef || r.toolName || r.model;
    p.items.set(label, (p.items.get(label) || 0) + usd);
    byProject.set(r.project, p);
  }

  if (buckets.cacheRebuilds > 1) {
    patterns.push({
      id: 'cache-rebuild',
      titleZh: '缓存过期重建支出偏高',
      titleEn: 'Elevated Cache Rebuild Spend',
      detailZh: `当前筛选范围内缓存重建估算支出 $${buckets.cacheRebuilds.toFixed(2)}，建议减少长时间中断后的上下文重载。`,
      detailEn: `Cache rebuild spend reached $${buckets.cacheRebuilds.toFixed(2)} in this scope; avoid long idle gaps on large contexts.`,
      usd: +buckets.cacheRebuilds.toFixed(2),
      estTokens: '~1.8k'
    });
  }
  if (buckets.toolResults > 2) {
    patterns.push({
      id: 'large-tool',
      titleZh: '大体积工具输出常驻上下文',
      titleEn: 'Large Tool Output Retained in Context',
      detailZh: `工具输出估算占用 $${buckets.toolResults.toFixed(2)}，建议对长命令输出做管道限流（如 head/tail）。`,
      detailEn: `Tool outputs accounted for ~$${buckets.toolResults.toFixed(2)}; consider piping verbose command output.`,
      usd: +buckets.toolResults.toFixed(2),
      estTokens: '~3.2k'
    });
  }

  return {
    totalRows: liveRows.length,
    analysedUsd: +analysedUsd.toFixed(2),
    notAnalysedUsd: +notAnalysedUsd.toFixed(2),
    buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, +v.toFixed(2)])),
    projects: [...byProject.values()].sort((a, b) => b.usd - a.usd).map(p => ({
      name: p.name,
      usd: +p.usd.toFixed(2),
      children: [...p.items.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, usd]) => ({ name, usd: +usd.toFixed(2) }))
    })),
    patterns
  };
}

export function buildExplainPrompt(pattern, lang = 'zh') {
  if (lang === 'en') {
    return `Analyze the costly usage pattern "${pattern.titleEn}" (est. $${pattern.usd}) from local OhMyAlma metrics and suggest concrete workflow or CLAUDE.md optimizations to cut token overhead.`;
  }
  return `请根据 OhMyAlma 本地统计分析异常消耗模式「${pattern.titleZh}」（估算额外支出 $${pattern.usd}），结合当前仓库工作流给出精简上下文或优化 CLAUDE.md 的具体建议。`;
}
