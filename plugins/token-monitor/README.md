# Context Meter · 上下文仪表

An Alma plugin that shows **how full your context window is, what it is made of, and how your prompt cache is doing** — in the status bar and in a full panel.

一个给 Alma 用的上下文仪表面板 + 状态栏：当前会话窗口占用、逐轮缓存命中、输出速度、上下文组成、跨会话总览，以及一键调用 Alma 原生压缩。

![license](https://img.shields.io/badge/license-MIT-blue.svg)

## Features

- **Status bar** — live context occupancy (`上下文 42.5% · 缓存 98%`), one click opens the panel.
- **Window occupancy** — `totalTokens / contextWindow` straight from Alma's `/api/threads/:id/context-usage`, with the auto-compact threshold line, output reserve, turns-left estimate.
- **Measured vs estimated** — when no provider usage has been reported for the current turn yet, the number is marked `· 估算` and never raises a danger alert.
- **Live cache hit for running turns** — a brand-new thread has no `usage` in its messages until the turn ends; the panel then reads the live totals from `/api/threads/:id/traces` so the cache-hit bar is not empty (2.2.4).
- **Per-round cache timeline** — every reported round is one full-width bar: dark = cached input, light = uncached input; rounds from before the last compaction are dimmed and tagged `pre`.
- **Composition breakdown** — user / assistant / reasoning / tool-call arguments / tool results / summary / images, by character-based estimate (see *Accuracy* below).
- **Cost columns** — estimated cost (Alma's model pricing) per provider, per model and per day, on top of the total and 7-day cost.
- **Cross-session overview** — usage & cache rate by provider/model/day, context composition across all threads, tool consumption leaderboard (calls / args / results), heaviest threads.
- **Speed** — output tokens/s and TTFT from the bridge metrics when available.
- **Manual compaction** — a button that calls Alma's native `POST /api/threads/:id/compact` (the plugin never rewrites context by itself).
- **Follows Alma's theme** — consumes the host-injected `--alma-*` variables and switches its own palette with `<style id="alma-theme">` (`color-scheme` light/dark), live.
- **Per-turn delta** — each timeline row also shows how much the input grew vs the previous round (context diff).
- **Tips** — automatic findings: the largest single tool result, files read repeatedly, commands run repeatedly, low cache hit.
- **Most expensive prompts** — the overview ranks user prompts by the estimated tokens of the turn that followed them.
- **Export** — copy a plain-text health report for pasting to an AI or archiving.

## Accuracy — what is real and what is estimated

The plugin is strict about this and labels each kind of number:

| Number | Source |
|---|---|
| Occupancy %, `totalTokens`, context window, threshold | Alma server `/api/threads/:id/context-usage` verbatim — never replaced by a local guess. Tagged **估算** when the server value is itself an estimate (no provider usage after the last compaction yet). |
| Cache-hit % per round, tokens/s, TTFT, reasoning share | Provider-reported `usage` of each assistant message. While a turn is still running its `usage` has not been written to the message yet — the plugin then falls back to Alma's `GET /api/threads/:id/traces` (the live `agent_op_traces` totals: input / cached input / steps) and labels the number “traces 实时” in the report and diagnostics. Once the turn ends the message `usage` takes over. (2.2.4) |
| Composition shares (per thread and cross-session) | **Character-based estimate** (`CJK × 0.65 + other × 0.25`), shown only as *relative* shares next to exact character counts. |
| Calibration | The overview computes `estimate ÷ measured inputTokens` over every measured `usage` point in your threads and prints p10/p50/p90, so you can see how rough the shares are (typically median ≈ 0.5). |
| Cross-session total | Sum of each thread's server `context-usage` `totalTokens` (measured + estimated threads counted separately). |

Composition is an estimate because Alma's API does not expose a per-category token breakdown; system prompt and tool definitions fall into *未归类* (server total − estimate).

## Data & privacy

Everything is local: the plugin talks only to the Alma server on `http://127.0.0.1:23001` (and optionally `http://127.0.0.1:23789/bridge/metrics` if a local bridge is running). Nothing is sent anywhere.

## Commands

| Command | What it does |
|---|---|
| `token-monitor.openPanel` | Open the context panel |
| `token-monitor.contextReport` | Show the text report |
| `token-monitor.contextOverview` | Cross-session usage overview |
| `token-monitor.compactContext` | Run Alma's native compaction on the current thread |

## Settings

| Key | Default | Meaning |
|---|---|---|
| `tokenMonitor.intervalMs` | `1500` | Refresh interval in ms (min 1000) |
| `tokenMonitor.thresholdRatio` | `0.8` | Fallback warning ratio when Alma's auto-compact setting is unavailable |
| `tokenMonitor.apiBase` | `http://127.0.0.1:23001` | Alma local server base URL (also `ALMA_API_BASE` env) |

## Install

- **Marketplace**: search `Context Meter` in Alma's plugin marketplace (once listed in `yetone/alma-plugins`).
- **Manual**: copy this folder to `%APPDATA%/Alma/plugins/token-monitor` (Windows), `~/Library/Application Support/Alma/plugins/token-monitor` (macOS) or `~/.config/Alma/plugins/token-monitor` (Linux), then `POST /api/plugins/refresh` or restart Alma.

## Permissions

`ui:webview`, `notifications`, `chat:read`.

## License

MIT
