// alma-token-speed — live tokens-per-second chip for Alma.
//
// Data source: the local Strata engine's /metrics endpoint (same idea as the
// orca-strata-tps and hermes-token-speed plugins, ported to the Alma SDK).
// The engine is the authoritative counter here, so no regex token estimation
// is needed: live decode speed comes from `live.tok_s`, per-turn averages are
// calibrated from deltas of `totals.output_tokens` / `totals.decode_ms` across
// chat.message.willSend → chat.message.didReceive, and TTFT comes from
// requests[0].first_engine_token_s. Tool time is excluded for free: the engine
// only decodes while generating, so tool wall time never enters decode_ms.

type Totals = { output_tokens: number; decode_ms: number };

type Snapshot = {
  reach: "pending" | "online" | "offline";
  state: string | null;
  phase: string | null;
  liveTokS: number | null;
  lastDecodeTokS: number | null;
  lastOutputTokens: number | null;
  ttftS: number | null;
  totalsOut: number | null;
  totalsDecodeMs: number | null;
  gpuUtil: number | null;
  polledAt: number | null;
  error: string | null;
};

type TurnStats = {
  outTokens: number;
  decodeSec: number;
  avgTokS: number;
  ttftS: number | null;
};

const EMPTY: Snapshot = {
  reach: "pending",
  state: null,
  phase: null,
  liveTokS: null,
  lastDecodeTokS: null,
  lastOutputTokens: null,
  ttftS: null,
  totalsOut: null,
  totalsDecodeMs: null,
  gpuUtil: null,
  polledAt: null,
  error: null,
};

/** Finite-number guard (matches orca-strata-tps's num()): rejects NaN/Inf. */
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

type QuotaWindow = { utilization: number; resetsAt: string | null };
type ClaudeQuota = {
  fiveHour: QuotaWindow | null;
  sevenDay: QuotaWindow | null;
  subscriptionType: string | null;
};

function fmtReset(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export async function activate(context: any) {
  const log = context.logger;

  let metricsUrl: string =
    context.settings.get("metricsUrl", "http://127.0.0.1:8080/metrics");
  let pollMs: number = Number(context.settings.get("pollMs", 1000)) || 1000;

  // Only local endpoints are allowed, matching the network:localhost permission.
  try {
    const host = new URL(metricsUrl).hostname;
    if (host !== "127.0.0.1" && host !== "localhost") {
      log.warn(`metricsUrl host "${host}" is not localhost; requests may be blocked`);
    }
  } catch {
    log.warn(`metricsUrl "${metricsUrl}" is not a valid URL`);
  }

  let snap: Snapshot = { ...EMPTY };
  let turnBase: Totals | null = null; // engine totals at message send
  let turnStats: TurnStats | null = null; // computed at message receive
  let sessionOutBase: number | null = await context.storage.local.get(
    "sessionOutBase",
    null,
  );
  let disposed = false;
  let polling = false; // skip overlapping polls when the endpoint is slow
  let lastReach: string | null = null; // log only on reach changes
  let pollAbort: AbortController | null = null;

  // Claude subscription quota (Alma's own localhost API), refreshed at most every 30s.
  const QUOTA_URL = `http://127.0.0.1:${process.env.ALMA_PORT ?? "23001"}/api/claude-subscription/quota`;
  let claudeQuota: ClaudeQuota | null = null;
  let lastQuotaAt = 0;
  async function refreshQuota(): Promise<void> {
    if (Date.now() - lastQuotaAt < 30_000) return;
    lastQuotaAt = Date.now();
    try {
      const res = await fetch(QUOTA_URL, { signal: AbortSignal.timeout(2500) });
      if (!res.ok) return; // keep the previous snapshot on errors
      const d: any = await res.json();
      const win = (w: any): QuotaWindow | null =>
        w && num(w.utilization) !== null
          ? { utilization: w.utilization, resetsAt: typeof w.resetsAt === "string" ? w.resetsAt : null }
          : null;
      claudeQuota = {
        fiveHour: win(d.fiveHour),
        sevenDay: win(d.sevenDay),
        subscriptionType:
          typeof d.subscriptionType === "string" ? d.subscriptionType : null,
      };
    } catch {
      // quota is optional garnish; never let it break the chip
    }
  }

  function quotaLines(): string[] {
    if (!claudeQuota) return [];
    const lines: string[] = [];
    const tier = claudeQuota.subscriptionType ? `Claude ${claudeQuota.subscriptionType}` : "Claude";
    for (const [label, w] of [
      ["5h", claudeQuota.fiveHour],
      ["7d", claudeQuota.sevenDay],
    ] as const) {
      if (!w) continue;
      const reset = fmtReset(w.resetsAt);
      lines.push(`${tier} ${label}: ${w.utilization.toFixed(0)}% used${reset ? ` · resets ${reset}` : ""}`);
    }
    return lines;
  }

  const item = context.ui.createStatusBarItem({
    id: "tps",
    alignment: "right",
    priority: 20,
  });
  item.command = `${context.id}.report`;
  item.show();

  function fmtCount(n: number | null): string {
    if (n === null) return "-";
    return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n));
  }

  function cumulativeOut(s: Snapshot): number | null {
    if (s.totalsOut === null) return null;
    return s.totalsOut - (sessionOutBase ?? 0);
  }

  function chipText(s: Snapshot): string {
    if (s.reach !== "online") return s.reach === "pending" ? "⚡ …" : "⚡ offline";
    if (s.liveTokS !== null && s.liveTokS > 0)
      return `⚡ ${s.liveTokS.toFixed(1)} tok/s`;
    // Busy but not yet decoding (e.g. prefill): show the state instead of "idle".
    if (s.state !== null && s.state !== "idle")
      return `⚡ ${[s.state, s.phase].filter(Boolean).join(" · ")}`.slice(0, 24);
    if (s.lastDecodeTokS !== null)
      return `⚡ idle · last ${s.lastDecodeTokS.toFixed(1)}`;
    return "⚡ idle";
  }

  function tooltipText(s: Snapshot): string {
    const lines: (string | null)[] = [
      `state: ${[s.state, s.phase].filter(Boolean).join(" / ") || "-"}`,
      s.liveTokS !== null ? `live: ${s.liveTokS.toFixed(1)} tok/s` : null,
      s.lastDecodeTokS !== null
        ? `last decode: ${s.lastDecodeTokS.toFixed(1)} tok/s (${fmtCount(s.lastOutputTokens)} tokens)`
        : null,
      s.ttftS !== null ? `TTFT: ${s.ttftS.toFixed(2)}s` : null,
      turnStats ? `turn avg: ${turnStats.avgTokS.toFixed(1)} tok/s` : null,
      `cumulative output: ${fmtCount(cumulativeOut(s))} tokens`,
      s.gpuUtil !== null ? `GPU: ${s.gpuUtil}%` : null,
      ...quotaLines(),
      s.polledAt !== null
        ? `polled ${new Date(s.polledAt).toLocaleTimeString()}`
        : "not polled yet",
      s.error ? `error: ${s.error}` : null,
      "click for turn report",
    ];
    return lines.filter(Boolean).join("\n");
  }

  function render(): void {
    item.text = chipText(snap);
    item.tooltip = tooltipText(snap);
  }

  async function pollOnce(): Promise<Snapshot> {
    pollAbort = new AbortController();
    const timeout = setTimeout(() => pollAbort?.abort(), 2500);
    try {
      const res = await fetch(metricsUrl, { signal: pollAbort.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const d: any = await res.json();
      const live = d.live ?? {};
      const req = (d.requests ?? [])[0] ?? {};
      const tot = d.totals ?? {};
      const hw = d.hardware ?? {};
      return {
        reach: "online",
        state: typeof live.state === "string" ? live.state : null,
        phase: typeof live.phase === "string" ? live.phase : null,
        liveTokS: num(live.tok_s),
        lastDecodeTokS: num(req.decode_tok_s),
        lastOutputTokens: num(req.output_tokens),
        ttftS: num(req.first_engine_token_s),
        totalsOut: num(tot.output_tokens),
        totalsDecodeMs: num(tot.decode_ms),
        gpuUtil: num(hw.gpu_util),
        polledAt: Date.now(),
        error: null,
      };
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      return {
        ...snap,
        reach: "offline",
        polledAt: Date.now(),
        error: msg.slice(0, 120),
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  async function loop(): Promise<void> {
    if (disposed || polling) return; // no writes after dispose; never pile up slow polls
    polling = true;
    try {
      const next = await pollOnce();
      if (disposed) return;
      void refreshQuota();
      // Engine restart detection: totals going backwards means Strata restarted.
      // Re-align baselines instead of computing silently wrong deltas.
      if (
        next.reach === "online" &&
        snap.reach === "online" &&
        next.totalsOut !== null &&
        snap.totalsOut !== null &&
        next.totalsOut < snap.totalsOut
      ) {
        turnBase = null;
        turnStats = null;
        sessionOutBase = next.totalsOut;
        void context.storage.local.set("sessionOutBase", sessionOutBase);
        log.info("Strata totals reset detected (engine restart?); baselines re-aligned");
      }
      if (next.reach !== lastReach) {
        lastReach = next.reach;
        log.info(`Strata reach: ${next.reach}${next.error ? ` (${next.error})` : ""}`);
      }
      snap = next;
      render();
    } finally {
      polling = false;
    }
  }
  function startPolling(): void {
    if (timer !== null) clearInterval(timer);
    timer = setInterval(loop, Math.max(500, pollMs));
    void loop();
  }
  startPolling();

  // Turn boundary: snapshot engine totals when a message is sent, calibrate at receive.
  // Guard: only trust a snapshot that is online and freshly polled — stale
  // pre-crash totals would mix counters across an outage.
  function snapIsFresh(): boolean {
    return (
      snap.reach === "online" &&
      snap.polledAt !== null &&
      Date.now() - snap.polledAt < 2 * Math.max(500, pollMs)
    );
  }

  const sendSub = context.events.on("chat.message.willSend", () => {
    turnBase =
      snapIsFresh() && snap.totalsOut !== null && snap.totalsDecodeMs !== null
        ? { output_tokens: snap.totalsOut, decode_ms: snap.totalsDecodeMs }
        : null;
    turnStats = null;
    render();
  });

  const recvSub = context.events.on("chat.message.didReceive", async () => {
    // Poll once more so the calibration sees the freshest engine totals.
    if (snapIsFresh()) {
      const fresh = await pollOnce();
      if (!disposed) snap = fresh;
    }
    if (
      turnBase !== null &&
      snapIsFresh() &&
      snap.totalsOut !== null &&
      snap.totalsDecodeMs !== null
    ) {
      const dOut = snap.totalsOut - turnBase.output_tokens;
      const dSec = (snap.totalsDecodeMs - turnBase.decode_ms) / 1000;
      if (dSec > 0.2 && dOut > 0) {
        turnStats = {
          outTokens: dOut,
          decodeSec: dSec,
          avgTokS: dOut / dSec,
          ttftS: snap.ttftS,
        };
      }
    }
    if (!disposed) render();
  });

  const reportCmd = context.commands.register("report", {
    title: "Token Speed: turn report",
    description: "Show the last turn's calibrated speed, TTFT and live rate",
    handler: async () => {
      const parts: string[] = [];
      if (turnStats) {
        parts.push(
          `last turn: ${fmtCount(turnStats.outTokens)} tokens in ${turnStats.decodeSec.toFixed(1)}s decode → ${turnStats.avgTokS.toFixed(1)} tok/s`,
        );
      } else {
        parts.push("last turn: no calibrated data (send a message while Strata is running)");
      }
      if (snap.reach === "online") {
        parts.push(
          `live: ${snap.liveTokS !== null ? `${snap.liveTokS.toFixed(1)} tok/s (${snap.state})` : "idle"}`,
        );
        if (snap.ttftS !== null) parts.push(`TTFT: ${snap.ttftS.toFixed(2)}s`);
        parts.push(`cumulative output: ${fmtCount(cumulativeOut(snap))} tokens`);
      } else {
        parts.push(`Strata offline (${snap.error ?? "not polled yet"})`);
      }
      const q = quotaLines();
      if (q.length) parts.push(q.join(" · "));
      context.ui.showNotification(parts.join(" · "), { type: "info", duration: 8000 });
      return { report: parts };
    },
  });

  const resetCmd = context.commands.register("reset", {
    title: "Token Speed: reset cumulative output",
    description: "Zero the cumulative output counter at the current engine total",
    handler: async () => {
      if (snap.reach !== "online" || snap.totalsOut === null) {
        context.ui.showNotification(
          "Token Speed: Strata is offline — nothing to reset against",
          { type: "warning" },
        );
        return { ok: false };
      }
      sessionOutBase = snap.totalsOut;
      await context.storage.local.set("sessionOutBase", sessionOutBase);
      turnBase = null;
      turnStats = null;
      render();
      context.ui.showNotification("Token Speed: cumulative output reset", {
        type: "success",
      });
      return { ok: true };
    },
  });

  const settingsSub =
    typeof context.settings.onDidChange === "function"
      ? context.settings.onDidChange((key: string) => {
          if (key === "metricsUrl") {
            metricsUrl = context.settings.get("metricsUrl", metricsUrl);
            startPolling();
          } else if (key === "pollMs") {
            pollMs = Number(context.settings.get("pollMs", pollMs)) || pollMs;
            startPolling();
          }
        })
      : null;

  log.info(`alma-token-speed active: polling ${metricsUrl} every ${pollMs}ms`);

  return {
    dispose() {
      disposed = true;
      pollAbort?.abort(); // cancel any in-flight poll so it cannot render after dispose
      if (timer !== null) clearInterval(timer);
      const steps: (() => void)[] = [
        () => sendSub?.dispose?.(),
        () => recvSub?.dispose?.(),
        () => reportCmd.dispose(),
        () => resetCmd.dispose(),
        () => settingsSub?.dispose?.(),
        () => item.dispose(),
      ];
      for (const step of steps) {
        try {
          step();
        } catch (e: any) {
          log.warn(`dispose step failed: ${String(e?.message ?? e)}`);
        }
      }
    },
  };
}