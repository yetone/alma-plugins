# Changelog

All notable changes to **OhMyAlma** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-30

### Added

- **Report-forward insurance A+ (main path)**: `chat.system.transform` hook in `main.ts`
  appends a verbatim-stable (no timestamps/counters, prompt-cache safe) directive to bot lane
  threads' system prompt. Lane → room mapping is cached from `metadata.botLane.roomThreadId`
  (prewarmed on activate, refreshed every 60 s, detail-confirmed), the hook is synchronous and
  read-only with zero network calls, and conflicting mappings or failed refreshes with stale
  cache degrade that lane to the generic directive (no concrete room ID). Disposed with the plugin.
- **Report-forward insurance B-lite (default off)**: `reportGuard` boolean added to the watchdog
  config schema (false by default, checkbox in the settings dialog with zh/en i18n). Each patrol
  cycle, after spawning python, cross-checks each bot lane's last assistant text reply (turn
  ended, age 180–900 s) against room messages; if the bot never posted in `[reply − 60 s, now]`
  it posts a short `@slug` reminder (never copies the report body) to use `alma room post`.
  Dedupe key `laneId:messageId` (200-entry `unforwardedSeen`) and 15-minute per-bot cooldown live
  in the state file; at most one reminder per cycle; all network failures degrade silently and
  never alter `lastExitCode`.

### Changed

- **Room watchdog merged into the main plugin**: `src/watchdog.mjs` now owns the recursive
  `setTimeout` scheduler, config load/validate/atomic write, `python3` fallback chain, 90 s run
  timeout with `SIGTERM` → `SIGKILL`, snapshot/log writing and env injection; `room-watchdog.py`
  ships in the repository and no longer has any host-specific hardcoding (`WATCHDOG_SCOPE_ROOTS`,
  `WATCHDOG_ROOM_IDS`, `WATCHDOG_ALMA_API`, `WATCHDOG_NATIVE_LOG`, `WATCHDOG_ALMA_DB`). The old
  `POST /api/plugins/execute-command` bridge and `room-watchdog.*` command routes are removed;
  `manifest.json` stays at 12 grants.
- **Watchdog config schema**: `{enabled, intervalSec, silenceSec, cooldownSec, maxWakes,
  scopeRoots, rooms}` (legacy `roomId` removed). `rooms: []` means patrol every group room
  (`mode === "group" && members.length >= 2`); non-group rooms are skipped and logged. When every
  selected room is filtered out the script logs `warn: all selected rooms skipped (non-group)` and
  exits 0 instead of staying silent; an empty `WATCHDOG_SCOPE_ROOTS` also logs a real warning
  while disabling scope filtering.
- **Watchdog run snapshot**: the script emits a final stdout line `WATCHDOG_RESULT {"rooms":
  {"mode","count","targets","skipped"}}`; the plugin parses it into the snapshot field
  `targetRooms: {mode, count, targets, skipped} | null` (lists capped at 50; missing/broken lines
  leave `null` and only log a warning). New RPC `watchdog.rooms` returns only group rooms with
  `memberCount`.
- **Watchdog settings dialog**: room selection is now a multi-select list (default "All rooms",
  loaded from `watchdog.rooms`, with Select all / Clear, member count and Paused tag) plus a
  `scopeRoots` textarea (one absolute path per line); the old `roomId` read-only/manual input is
  gone.

## [1.1.0] - 2026-12-30

### Added

- **Functions tab** (formerly the Modes tab; `data-tab="modes"` kept for compatibility):
  one-click **energy-saving mode** that shares `~/.config/alma/skills/green/config.json` with the
  `green` skill (no shell spawn, no `green.sh`, no hardcoded bot slugs). Large circular power switch
  with `on` / `off` / `partial` state pill, a per-bot model picker built from Alma's own
  `/api/models` + `/api/providers` catalog (respecting each model's `reasoningLevels`), and a live
  list of every bot's actual current model. Three-state detection only counts switchable bots;
  config writes are atomic and corrupted JSON is rejected without overwrite; `on` snapshots the
  current models into `restore.bots` without overwriting existing entries; saving while `on`
  applies immediately via Alma's local API (`applyIfActive`), while saving while `off` only writes.
- **Normal-state model mirroring** in the energy-saving settings dialog: every bot (including
  `@alma`) shows its normal (non-energy-saving) model from `restore.bots`, falling back to
  `/api/bots` when the snapshot is missing, flagging drift with a one-click **Sync from Alma** and
  writing the snapshot back through `PUT /api/bots/:slug` when the mode is off.
- **Scheduled patrol (room-watchdog)** block in the Functions tab plus the standalone zero-token
  plugin at `~/.config/alma/plugins/room-watchdog/`: recursive `setTimeout` (120 s default, first
  run 15 s after startup) spawning the existing `room-watchdog.py` without touching its business
  logic; script resolved via `context.extensionPath`, `python3` resolved through a
  `ROOM_WATCHDOG_PYTHON` → common paths → `python3` fallback chain, 90 s per-run timeout with
  `SIGTERM` → `SIGKILL`, and a spawn error releases the running lock.
- **Watchdog settings dialog**: interval (30–3600 s), silence threshold (1–1440 min), wake cooldown
  (0–1440 min), max wakes per batch (1–10) and the room ID (read-only by default, manual input
  behind "Advanced" validated against `^[A-Za-z0-9_-]{6,64}$`). Config persists to
  `~/.config/alma/room-watchdog-config.json` with precedence config file > env > defaults, atomic
  tmp + rename writes, inline validation errors, and immediate timer rescheduling without an Alma
  restart.
- **Per-turn 9-metric usage cards** for herdr sessions (Claude Code and Antigravity), with
  automatic Alma / herdr / CLI session recognition, last-wins de-duplication of repeated
  `message.id` usage rows and monotonic `step_index` filtering for Antigravity.
- **Active-context row jump**: the `↗` button now really navigates — Alma sessions open the
  `alma://thread/<id>` deep link (macOS spawns a detached `open`, because the plugin host's
  `ui.openExternal` is a no-op in the bundled headless server), non-Alma sessions open their working
  directory, and failures surface the real `open` exit code / stderr instead of silently degrading.

### Changed

- **Panel polish**: rankings and the trend chart share one per-key series palette; up/down badges
  keep red/green only for cost and cache-hit rate (tokens and requests are neutral); `<1%` instead
  of a fake zero; the active-context waterline auto-collapses at normal level and expands on
  yellow/red thresholds; Y-axis labels drop trailing zeros, today's chart shows a current-time
  line, and the heatmap weekday labels follow i18n; herdr turn cards gained a hover state,
  `aria-expanded` and a rotating chevron; `Escape` closes dialog → filter popover → drawer in
  order; loading uses a static skeleton; global font scaling moved to Settings → Appearance &
  Language; wide panels lay out the trend chart and rankings side by side.
- `WATCHDOG_DEFAULT_CONFIG.roomId` is empty by default (no hardcoded room ID), and a
  release-gate test guards against a literal room ID creeping back into the source.

### Fixed

- Context-window water level no longer over-reports: true single-step context comes from
  `agent_op_traces.context_tokens` (scalar subquery) with `chat_messages.metadata.usage` fallback,
  aligned with Alma's native `/api/threads/:id/context-usage`, instead of summing whole-turn
  `usage_records.input_tokens`.
- herdr turn cost estimation no longer triggers the >200k double-price tier by feeding whole-turn
  cumulative input into `estimateTurnCost`.
- `usage.workspace.open` no longer silently swallows failures into a "path copied only" result.

## [1.0.0] - 2026-12-28

First public release.

### Added

- **Local-only AI usage analytics** for Alma (native `chat_threads.db`) and local AI CLIs:
  Claude Code, Codex CLI, Antigravity, Gemini CLI, Pi Agent, plus user-defined extra folders.
- **WAL-safe Alma data source**: `chat_threads.db` is queried exclusively from an isolated
  read-only OS subprocess (`child_process.spawn`, inline script, `PRAGMA query_only = ON`,
  `busy_timeout`), with single-flight coalescing, 8s timeout, cached fallback on failure,
  and `dispose()` cleanup. The host process only calls `statSync()` on the database file.
- **Incremental scanning** via `rowid` cursors over `usage_records` and `aux_usage_records`,
  5-dimension token breakdown, ACP bridge de-duplication, and live `is_generating` water level.
- **Pricing resolution chain**: user override > Alma host pricing (`capabilities.pricing`) >
  online-synced cache (LiteLLM / models.dev) > built-in snapshot > fuzzy match.
- **Panel UI** with Overview / Monitor / Breakdown / Live / Settings views, status bar items,
  budget strip, context-window alerts, and native Alma chat integration.
- **16 built-in themes** through both Alma theme channels (`custom-themes` Base46 and
  `plugin-themes` 25 semantic slots):
  - 6 Inkstone (墨观) themes: Qingci, Xuanmo, Xuanzhi, Xuanzhi Dimmed, Xuanmo Dimmed, Canghai.
  - 10 Texzi Origami Glass themes: Soft Ribbon, Indigo Sea, Autumn Glow, Burgundy Amber,
    Mist White (each in Light and Dark).
- **WCAG 2.1 contrast gate** (`auditThemeContrast`) run on all themes in `npm test`.
- **5 commands** and panel RPCs: open panel, full refresh, copy today's summary, quick theme
  switch (16 themes), sync all themes into Alma's custom theme library.
- **Offline test suite** (`npm test`, Node built-in test runner + temporary SQLite fixtures),
  including WAL/SHM non-split regression tests, concurrent `force: true` single-flight tests,
  and release gate checks (version consistency, metadata, no legacy assets).

### Security & Privacy

- Minimal permission set (12 entries), each with a documented purpose in `README.md`.
- No API key or credential columns are read; no conversation content leaves the machine;
  no telemetry and no remote upload.
- No Antigravity auth or reverse-proxy functionality: Antigravity support is local,
  read-only usage statistics only.

### Credits

- Origami Glass palettes adapted from [AiurArtanis/texzi-origami-orca](https://github.com/AiurArtanis/texzi-origami-orca) (MIT).
- Inkstone hierarchy inspired by [Konata9/inkstone](https://github.com/Konata9/inkstone) (MIT).
- Full third-party notices in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).

[1.1.0]: https://github.com/wahaha1024/OhMyAlma/releases/tag/v1.1.0
[1.0.0]: https://github.com/wahaha1024/OhMyAlma/releases/tag/v1.0.0
