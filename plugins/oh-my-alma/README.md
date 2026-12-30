<p align="center">
  <img src="./assets/icon.png" alt="OhMyAlma icon" width="128" height="128" />
</p>

<h1 align="center">OhMyAlma</h1>

<p align="center">
  <strong>Local-first AI token, live throughput &amp; cost monitor for Alma — plus 16 hand-tuned, WCAG-checked themes.</strong><br/>
  <sub>Alma native + Claude Code · Codex · Antigravity · Gemini CLI · Pi Agent · your own folders</sub>
</p>

<p align="center">
  <a href="./README.zh-CN.md"><img alt="简体中文" src="https://img.shields.io/badge/简体中文-8b5cf6?style=flat-square" /></a>
  <img alt="English" src="https://img.shields.io/badge/English-2563eb?style=flat-square" />
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square" /></a>
  <img alt="Alma plugin" src="https://img.shields.io/badge/Alma-plugin-0f59a4?style=flat-square" />
  <img alt="Themes" src="https://img.shields.io/badge/themes-16-126e82?style=flat-square" />
  <img alt="Runtime deps" src="https://img.shields.io/badge/runtime%20deps-0-brightgreen?style=flat-square" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-node%3Atest-1a6840?style=flat-square" />
</p>

> **English** | [简体中文](./README.zh-CN.md)

---

## Why OhMyAlma?

Alma is great at running AI agents — but knowing *how many tokens you burned, at what speed, and
what it cost* usually means digging through SQLite by hand. **OhMyAlma** puts a live, local-only
dashboard inside Alma and never touches the network to do it.

- 🔍 **One dashboard, every local source** — Alma's own `chat_threads.db` (main turns **and**
  background aux usage) plus Claude Code, Codex CLI, Antigravity, Gemini CLI, Pi Agent and any
  extra folders you point it at.
- 🛡️ **WAL-safe by design** — Alma's database is scanned from an **isolated read-only OS
  subprocess**, never from Alma's host process, so SQLite WAL/SHM locks are never disturbed and
  sessions keep working.
- 🎨 **16 themes, two Alma theme channels** — 6 Chinese-ink **Inkstone** themes + 10 **Texzi
  Origami Glass** themes, each shipping a full 25-slot semantic palette, Base46 syntax colors and
  a 3-color ribbon, all enforced by an automated **WCAG 2.1 contrast gate**.
- 🔒 **Privacy first, zero runtime dependencies** — no API keys, no conversation content, no
  telemetry, no remote upload. Just you, your local files and the numbers.

## Features

### 📊 Unified local usage analytics

| Source | What is read | Notes |
| --- | --- | --- |
| **Alma** | `usage_records`, `aux_usage_records`, `model_capabilities_cache`, `provider_models_cache`, `providers` | Read-only, isolated subprocess, `rowid` incremental cursor, 5-dimension token split, live `is_generating` water level |
| **Claude Code** | Local JSONL transcripts | Configurable via `CLAUDE_CONFIG_DIR` |
| **Codex CLI** | Local session logs | Configurable via `CODEX_HOME` |
| **Antigravity** | Local SQLite usage stats | **Local read-only statistics only — no auth, no proxy, no network** |
| **Gemini CLI** | Local session files | — |
| **Pi Agent** | Local session files | — |
| **Extra folders** | User-defined local directories | One path per line in settings |

- **Live view & herdr per-turn breakdown**: live tokens/sec, active generation state, true single-turn context-window water level (aligned with Alma's native `/api/threads/:id/context-usage`, yellow / red thresholds), today's spend, per-model breakdown, plus **automatic Alma / herdr / CLI session recognition** with native-style **per-turn 9-metric usage cards** (input, output, cache read, cache hit %, total tokens, TTFT, duration, avg/peak tok/s, plus cost) for Claude Code and Antigravity herdr chats — strictly read-only, zero new permissions.
- **Active-context row jump**: the `↗` button on an active-context row now really navigates — an Alma session opens the `alma://thread/<id>` deep link (macOS spawns a detached `open` child process because the plugin host's `ui.openExternal` is a no-op inside the bundled headless server; other platforms fall back to `context.ui.openExternal`), while a non-Alma session (Claude Code / Codex / …) opens its working directory in Finder / the system file manager. A failed jump surfaces the real cause (`open` exit code, stderr, errno) in the toast instead of silently degrading to "path copied only", and a deleted Alma thread or missing directory falls through to the next step with an explicit reason.
- **Pricing priority**: `user override` → `Alma host pricing (capabilities.pricing)` →
  `online-synced cache (LiteLLM / models.dev)` → `built-in snapshot` → `fuzzy match`.
- **ACP de-duplication**: records already covered by a local CLI source are de-duplicated via the
  dynamic ACP mapping (only real, enabled local CLI sources are considered).
- **Alma-native UI & icon**: flat hairline surface hierarchy driven by Alma's 10 `--alma-*` theme variables (no background color cast across light/dark/Inkstone/Origami themes), automatically following the host theme's `square` corners and `font`; native controls (selects, date inputs, checkboxes, segmented tabs) are flattened to 1px hairline borders with theme-aware custom arrows and solid popovers instead of OS highlights or glass blur, while cards and floating layers keep an 8px `--card-radius` even in `square` host themes; KPI cards use a compact typographic ladder with `tabular-nums` values and no title truncation, and semantic ok/danger colors meet WCAG AA contrast. Every icon is a Lucide-style 24px-grid line glyph (`stroke-width 2`, round caps — gauge arc + symmetric pulse), panel and KPI icons are pure strokes with the tinted chip backgrounds removed (KPI glyphs are picked by meaning: stacked coins for total tokens, banknote for cost, paper plane for requests, bullseye for cache hits, pie chart for token composition, trending-up arrow for usage trend, 2×2 heatmap grid for 26-week activity), and all data colors — KPI accents, model/provider colors, chart gradients, composition bars, heatmap scale and `--mon-*` series — use one 8-color low-saturation, multi-hue categorical palette in OKLCH (`C=0.09`, 45° hue spacing, alternating lightness tiers) spanning ochre-red, amber, moss-olive, jade-green, teal, sky-blue, perilla-purple and rosy-mauve (light `#904D49 / #AC7F49 / #626927 / #549A76 / #00717C / #5E8DBE / #675891 / #AE739A`, dark `#CA827C / #EABA83 / #969F5D / #8FD7B0 / #49A8B3 / #97C9FD / #9C8DCA / #ECAED7`); adjacent hues are 43.8–46.8° apart with minimum Lab ΔE76 25.07 (light) / 26.01 (dark), light hues reach ≥3.35:1 on white (≥3.07:1 on `#F4F5F7`) and dark hues ≥5.75:1 on `#161B24` (≥5.13:1 on `#1E2530`), with semantic `--ok` `#065F46` kept distinct from categorical jade-green. Mapping rules: KPI icons fix one hue each (tokens perilla-purple, cost amber, requests teal, cache jade-green); Token composition uses independent `--mon-fresh/write/read/out/think` hues (sky-blue / amber / jade-green / ochre-red / rosy-mauve); model series rotate through `SERIES_ORDER=[0,5,2,7,4,1,6,3]` with an `fnv1a` starting offset and a ΔE 25 collision threshold, while brand colors are reserved for the source dimension; active context waterlines take distinct hues per session key (`--ctx-c`, with warn/danger carried by card border, badge and value rather than flattening the bar); the heatmap uses a green ramp (`--hm-0..4`, light `#E7EBF0 → #5C8F62`, dark `#1E2530 → #8ABF90`); `assets/icon.svg` is a theme-adaptive `currentColor` vector (same path data as the toolbar `TOOLBAR_ICON_SVG`), and `assets/icon.png` is a 512×512 transparent-background bitmap with a single macaron tea-green ink (`#4B8288`, 4.3:1 on white / 4.2:1 on dark). The trend chart and rankings below it share the same per-key series colors; the active context waterline stays collapsed to a one-line summary at normal level and auto-expands on yellow/red thresholds; global font scaling (`A-/A/A+`) lives in Settings → Appearance & Language, and wide panels lay out the trend chart and rankings side by side. Also ships a native status bar item, budget strip, context alerts, and quick theme picker.

### ⚡ Energy-saving mode (Functions tab)

A third top-level tab, **Functions** (`data-tab="modes"` kept for compatibility, right of Overview / Live), manages a one-click
model downgrade for every bot in Alma, reusing the same config file as the `green` skill
(`~/.config/alma/skills/green/config.json`, v1 schema, shared — no shell spawn, no `green.sh`
dependency, no hardcoded bot slugs).

- **UI**: one large circular power switch (88–96 px, stays circular even under `square` host themes)
  with a state pill (on / off / partial), a settings button that opens a per-bot model picker
  (populated from Alma's own `/api/models` + `/api/providers` catalog, respecting each model's legal
  `reasoningLevels`), and a flat list showing each bot's **actual current model** that refreshes
  after every toggle or save.
- **Three-state detection**: `on` / `off` / `partial` is computed only over *switchable* bots
  (bots whose `green` target differs from their `restore` target), so bots pinned to the same model
  in both states can never make an idle mode look `partial`.
- **Safe writes**: config is written atomically (tmp + rename); a corrupted JSON file is rejected
  without overwriting it; turning the mode `on` snapshots the current per-bot models into
  `restore.bots` without overwriting entries that already exist.
- **Apply semantics**: saving while `off` only writes the config; saving while `on`
  (`applyIfActive`) writes and immediately applies via Alma's local API
  (`PUT /api/bots/:slug`, shallow-merged `chat` section in `PUT /api/settings`), then re-reads the
  status so the bot list matches reality. Concurrent operations are guarded by a busy flag.
- **Normal-state models**: the settings dialog lists every bot (including `@alma`) with the
  **normal (non-energy-saving) model** mirrored from `restore.bots`; a missing snapshot falls back
  to the model `/api/bots` currently reports, a mismatch between snapshot and Alma is flagged as
  drift with a one-click **Sync from Alma**, and saving writes the snapshot back — when the mode is
  `off` it also applies it to Alma via `PUT /api/bots/:slug` so the panel and Alma settings stay in
  step.
- **Zero new permissions**: everything goes through the existing `network:localhost` +
  `filesystem:read/write` grants — the manifest stays at 12 entries.

### 🛰 Scheduled patrol (room-watchdog)

The **Functions** tab drives a zero-token periodic room watchdog that is now built into the
OhMyAlma plugin itself (no LLM calls; `manifest.json` stays at 12 grants, reusing the existing
`process:spawn`, `filesystem:read/write` and `network:localhost`). `room-watchdog.py` ships with the
repository and is resolved through `context.extensionPath` (never `import.meta.url`, which points
into `plugin-cache/` after `bun build`); there is no separate room-watchdog plugin directory.

- **How it runs**: `src/watchdog.mjs` keeps a recursive `setTimeout` (120 s by default, first run
  15 s after startup; configurable from the panel) and spawns `room-watchdog.py` each cycle;
  `python3` resolves through `ROOM_WATCHDOG_PYTHON` → `/usr/bin/python3`,
  `/opt/homebrew/bin/python3`, `/usr/local/bin/python3`, `~/.local/bin/python3` → `python3`. A run
  is capped at 90 s (`SIGTERM`, then `SIGKILL` after 3 s) and a spawn error releases the running
  lock. All host-specific values are injected via environment variables (the script has no
  hardcoded paths or room IDs): `WATCHDOG_SCOPE_ROOTS` (`:`-separated absolute paths; when empty the
  scope filter is disabled and a `warn` is logged), `WATCHDOG_ROOM_IDS` (comma-separated; when empty
  the script walks every group room from `GET /api/rooms`), `WATCHDOG_ALMA_API`,
  `WATCHDOG_NATIVE_LOG` (skipped on non-macOS), `WATCHDOG_ALMA_DB`, and the `alma` binary through
  `shutil.which("alma")` with a `~/.local/bin/alma` fallback.
- **Room filtering**: the group whitelist is `mode === "group" && members.length >= 2`; DMs, empty
  member lists and unknown modes are skipped and logged as `skip non-group room <id> (mode=...,
  members=n)`. Non-empty `WATCHDOG_ROOM_IDS` selections are filtered through the same whitelist; if
  every selected room is skipped (e.g. a stale DM ID in config) the script logs
  `warn: all selected rooms skipped (non-group): ...` and records it in the run snapshot (exit code
  stays 0 — never silent). When `/api/rooms` is unavailable and nothing is selected it logs an error
  and exits 1; with selections it warns and continues with the selected IDs.
- **Shared contract**: every cycle writes a snapshot to
  `~/.config/alma/room-watchdog-plugin-state.json` (`cycles`, `lastRunAt`, `lastExitCode`,
  `lastDurationMs`, `lastError`, `launchAgentActive`, `config`, `targetRooms`) plus a log in
  `~/.config/alma/logs/room-watchdog-plugin.log` (the script logs to
  `~/.config/alma/logs/room-watchdog.log`). At the end the script prints one stdout marker line
  `WATCHDOG_RESULT {"rooms":{"mode":"all|selected","count":N,"targets":[...],"skipped":[...]}}`; the
  plugin parses it into `targetRooms: {mode, count, targets, skipped} | null` in the snapshot
  (`targets`/`skipped` capped at 50 entries; `null` before the first run, when the line is missing,
  or when JSON is broken — parse failures only log a warning and never change the exit code), so the
  effective selection of a run is inspectable without reading logs. RPC: `watchdog.status` /
  `toggle` / `runNow` / `saveConfig` / `openLog` / `rooms` (`watchdog.rooms` returns only group
  rooms with `memberCount`).
- **Panel block**: a flat card in the Functions tab with a five-state badge (running / paused /
  disabled / missing / error), an enable switch, a "Run now" button, last-run metadata (time,
  duration, exit code, cycles), the recent log tail with an "Open log" link, and a warning badge
  plus hint row whenever the legacy macOS LaunchAgent plist
  (`~/Library/LaunchAgents/com.alma.room-watchdog.plist`) is still on disk. Status is loaded when the
  tab opens and polling stops when you leave it.
- **Watch settings**: the gear button to the left of "Run now" opens a settings dialog with four
  numeric fields — interval (seconds, 30–3600), silence threshold (minutes, 1–1440), wake cooldown
  (minutes, 0–1440), max wakes per batch (1–10) — plus a room multi-select list: "All rooms
  (default)" is checked by default (`rooms: []`, patrol every group room); unchecking it loads the
  group rooms from `watchdog.rooms` (full-row clickable items showing member count and a "Paused"
  tag, with Select all / Clear) and at least one room is required to save. A "Patrol scope"
  textarea takes one absolute path per line (`scopeRoots`; empty lets the script skip filtering and
  log a warning). Settings persist to `~/.config/alma/room-watchdog-config.json` with schema
  `{enabled, intervalSec, silenceSec, cooldownSec, maxWakes, scopeRoots, rooms}` and precedence
  **config file > environment variables > defaults**. Out-of-range or invalid values show an inline
  error and disable Save; the plugin rejects them too without writing. Writes use an atomic
  `.tmp-<pid>-<ts>` + rename replace. After saving, the timer is rescheduled immediately — **no Alma
  restart needed** — and a running child process is not killed; the new settings apply from the next
  cycle.

### 🧱 WAL-safe scanning architecture

```
Alma host process (Node)                Isolated read-only subprocess (spawn)
┌───────────────────────────┐           ┌────────────────────────────────────┐
│ statSync() signature only │  spawn →  │ PRAGMA query_only = ON             │
│ single-flight coalescing  │  stdin →  │ PRAGMA busy_timeout = 2000         │
│ 8s timeout + cache fallback│  ← stdout │ rowid cursor query + JSON trimming │
│ dispose() cleanup         │           │ exit                               │
└───────────────────────────┘           └────────────────────────────────────┘
```

- No `worker_threads` (shares PID → still releases POSIX locks), no `immutable=1` (hides live WAL
  writes), no `execFileSync` / `spawnSync` (would block Alma's event loop).
- A guard in `src/sqlite-compat.mjs` blocks opening `chat_threads.db` from the host process
  altogether; only the worker subprocess is allowed to open it.
- If the subprocess times out or fails, the last good snapshot is kept and no uncaught error is
  thrown.

### 🎨 16 built-in themes

All themes are available through **both** Alma theme channels:

- `custom-themes` (Base46) — syntax highlighting, terminal ANSI, light/dark switching.
- `plugin-themes` — 25 semantic slots (`background`, `card`, `popover`, `input`, `sidebar*`,
  `chatUserBg`, `border`, `ring`, `muted`/`mutedForeground`, …) so light and dark both get real
  multi-level surfaces.

| Theme | Type | Canvas | Sidebar | Card | Accent | Ribbon |
| --- | --- | --- | --- | --- | --- | --- |
| **Inkstone Qingci (青瓷)** | light | ![](https://img.shields.io/badge/-e8f0ec-e8f0ec?style=flat-square) | ![](https://img.shields.io/badge/-e1eae4-e1eae4?style=flat-square) | ![](https://img.shields.io/badge/-f2f8f4-f2f8f4?style=flat-square) | ![](https://img.shields.io/badge/-126e82-126e82?style=flat-square) | ![](https://img.shields.io/badge/-126e82-126e82?style=flat-square) ![](https://img.shields.io/badge/-1a6840-1a6840?style=flat-square) ![](https://img.shields.io/badge/-495c69-495c69?style=flat-square) |
| **Inkstone Xuanmo (玄墨)** | dark | ![](https://img.shields.io/badge/-14131a-14131a?style=flat-square) | ![](https://img.shields.io/badge/-0c0b10-0c0b10?style=flat-square) | ![](https://img.shields.io/badge/-201f2b-201f2b?style=flat-square) | ![](https://img.shields.io/badge/-619ac3-619ac3?style=flat-square) | ![](https://img.shields.io/badge/-619ac3-619ac3?style=flat-square) ![](https://img.shields.io/badge/-57c3c2-57c3c2?style=flat-square) ![](https://img.shields.io/badge/-c08eaf-c08eaf?style=flat-square) |
| **Inkstone Xuanzhi (宣纸)** | light | ![](https://img.shields.io/badge/-f7f4ed-f7f4ed?style=flat-square) | ![](https://img.shields.io/badge/-f1ece2-f1ece2?style=flat-square) | ![](https://img.shields.io/badge/-fffdf8-fffdf8?style=flat-square) | ![](https://img.shields.io/badge/-0f59a4-0f59a4?style=flat-square) | ![](https://img.shields.io/badge/-0f59a4-0f59a4?style=flat-square) ![](https://img.shields.io/badge/-b14b28-b14b28?style=flat-square) ![](https://img.shields.io/badge/-806332-806332?style=flat-square) |
| **Inkstone Xuanzhi Dimmed (宣纸 Dimmed)** | light | ![](https://img.shields.io/badge/-e9e2d4-e9e2d4?style=flat-square) | ![](https://img.shields.io/badge/-e3dbcb-e3dbcb?style=flat-square) | ![](https://img.shields.io/badge/-f1ebdf-f1ebdf?style=flat-square) | ![](https://img.shields.io/badge/-144a74-144a74?style=flat-square) | ![](https://img.shields.io/badge/-144a74-144a74?style=flat-square) ![](https://img.shields.io/badge/-894276-894276?style=flat-square) ![](https://img.shields.io/badge/-66462a-66462a?style=flat-square) |
| **Inkstone Xuanmo Dimmed (玄墨 Dimmed)** | dark | ![](https://img.shields.io/badge/-19181e-19181e?style=flat-square) | ![](https://img.shields.io/badge/-111015-111015?style=flat-square) | ![](https://img.shields.io/badge/-24232d-24232d?style=flat-square) | ![](https://img.shields.io/badge/-66a9c9-66a9c9?style=flat-square) | ![](https://img.shields.io/badge/-66a9c9-66a9c9?style=flat-square) ![](https://img.shields.io/badge/-69a794-69a794?style=flat-square) ![](https://img.shields.io/badge/-bc84a8-bc84a8?style=flat-square) |
| **Inkstone Canghai (沧海)** | dark | ![](https://img.shields.io/badge/-0d1822-0d1822?style=flat-square) | ![](https://img.shields.io/badge/-070f16-070f16?style=flat-square) | ![](https://img.shields.io/badge/-162633-162633?style=flat-square) | ![](https://img.shields.io/badge/-63bbd0-63bbd0?style=flat-square) | ![](https://img.shields.io/badge/-63bbd0-63bbd0?style=flat-square) ![](https://img.shields.io/badge/-57c3c2-57c3c2?style=flat-square) ![](https://img.shields.io/badge/-1ba784-1ba784?style=flat-square) |
| **Texzi Soft Ribbon Light (柔光缎带·浅色)** | light | ![](https://img.shields.io/badge/-fcfcfe-fcfcfe?style=flat-square) | ![](https://img.shields.io/badge/-f1f2fa-f1f2fa?style=flat-square) | ![](https://img.shields.io/badge/-f6f7fb-f6f7fb?style=flat-square) | ![](https://img.shields.io/badge/-5b50e6-5b50e6?style=flat-square) | ![](https://img.shields.io/badge/-e6b09d-e6b09d?style=flat-square) ![](https://img.shields.io/badge/-8e84eb-8e84eb?style=flat-square) ![](https://img.shields.io/badge/-8eb2ec-8eb2ec?style=flat-square) |
| **Texzi Soft Ribbon Dark (柔光缎带·深色)** | dark | ![](https://img.shields.io/badge/-151923-151923?style=flat-square) | ![](https://img.shields.io/badge/-121520-121520?style=flat-square) | ![](https://img.shields.io/badge/-1b202d-1b202d?style=flat-square) | ![](https://img.shields.io/badge/-9b92ff-9b92ff?style=flat-square) | ![](https://img.shields.io/badge/-f2c2b0-f2c2b0?style=flat-square) ![](https://img.shields.io/badge/-aaa0ff-aaa0ff?style=flat-square) ![](https://img.shields.io/badge/-a6c5fa-a6c5fa?style=flat-square) |
| **Texzi Indigo Sea Light (靛蓝夜海·浅色)** | light | ![](https://img.shields.io/badge/-f9fbfe-f9fbfe?style=flat-square) | ![](https://img.shields.io/badge/-e9f0fa-e9f0fa?style=flat-square) | ![](https://img.shields.io/badge/-eff4fb-eff4fb?style=flat-square) | ![](https://img.shields.io/badge/-2552b8-2552b8?style=flat-square) | ![](https://img.shields.io/badge/-384c96-384c96?style=flat-square) ![](https://img.shields.io/badge/-528ae6-528ae6?style=flat-square) ![](https://img.shields.io/badge/-339c9b-339c9b?style=flat-square) |
| **Texzi Indigo Sea Dark (靛蓝夜海·深色)** | dark | ![](https://img.shields.io/badge/-0e1524-0e1524?style=flat-square) | ![](https://img.shields.io/badge/-0b1120-0b1120?style=flat-square) | ![](https://img.shields.io/badge/-141e33-141e33?style=flat-square) | ![](https://img.shields.io/badge/-74a9ff-74a9ff?style=flat-square) | ![](https://img.shields.io/badge/-6e8af2-6e8af2?style=flat-square) ![](https://img.shields.io/badge/-7bb8ff-7bb8ff?style=flat-square) ![](https://img.shields.io/badge/-4cd4ce-4cd4ce?style=flat-square) |
| **Texzi Autumn Glow Light (秋日暖照·浅色)** | light | ![](https://img.shields.io/badge/-fcfbf7-fcfbf7?style=flat-square) | ![](https://img.shields.io/badge/-f4f1e8-f4f1e8?style=flat-square) | ![](https://img.shields.io/badge/-f4f2ea-f4f2ea?style=flat-square) | ![](https://img.shields.io/badge/-356b52-356b52?style=flat-square) | ![](https://img.shields.io/badge/-e3b368-e3b368?style=flat-square) ![](https://img.shields.io/badge/-94b295-94b295?style=flat-square) ![](https://img.shields.io/badge/-6ea893-6ea893?style=flat-square) |
| **Texzi Autumn Glow Dark (秋日暖照·深色)** | dark | ![](https://img.shields.io/badge/-151815-151815?style=flat-square) | ![](https://img.shields.io/badge/-131613-131613?style=flat-square) | ![](https://img.shields.io/badge/-1c201b-1c201b?style=flat-square) | ![](https://img.shields.io/badge/-8cc9ac-8cc9ac?style=flat-square) | ![](https://img.shields.io/badge/-f0c886-f0c886?style=flat-square) ![](https://img.shields.io/badge/-adc8a6-adc8a6?style=flat-square) ![](https://img.shields.io/badge/-88c9b0-88c9b0?style=flat-square) |
| **Texzi Burgundy Amber Light (酒红琥珀·浅色)** | light | ![](https://img.shields.io/badge/-fdfbfa-fdfbfa?style=flat-square) | ![](https://img.shields.io/badge/-f8f0ef-f8f0ef?style=flat-square) | ![](https://img.shields.io/badge/-f8f2f0-f8f2f0?style=flat-square) | ![](https://img.shields.io/badge/-8f1d48-8f1d48?style=flat-square) | ![](https://img.shields.io/badge/-e59624-e59624?style=flat-square) ![](https://img.shields.io/badge/-8e1f4e-8e1f4e?style=flat-square) ![](https://img.shields.io/badge/-d96e24-d96e24?style=flat-square) |
| **Texzi Burgundy Amber Dark (酒红琥珀·深色)** | dark | ![](https://img.shields.io/badge/-181216-181216?style=flat-square) | ![](https://img.shields.io/badge/-181014-181014?style=flat-square) | ![](https://img.shields.io/badge/-21181e-21181e?style=flat-square) | ![](https://img.shields.io/badge/-ec7d9e-ec7d9e?style=flat-square) | ![](https://img.shields.io/badge/-f8c454-f8c454?style=flat-square) ![](https://img.shields.io/badge/-d95f8e-d95f8e?style=flat-square) ![](https://img.shields.io/badge/-f29c50-f29c50?style=flat-square) |
| **Texzi Mist White Light (素白微岚·浅色)** | light | ![](https://img.shields.io/badge/-ffffff-ffffff?style=flat-square) | ![](https://img.shields.io/badge/-f3f5f7-f3f5f7?style=flat-square) | ![](https://img.shields.io/badge/-f5f6f8-f5f6f8?style=flat-square) | ![](https://img.shields.io/badge/-394b61-394b61?style=flat-square) | ![](https://img.shields.io/badge/-d9d5d0-d9d5d0?style=flat-square) ![](https://img.shields.io/badge/-9eb0c5-9eb0c5?style=flat-square) ![](https://img.shields.io/badge/-c4cfd9-c4cfd9?style=flat-square) |
| **Texzi Mist White Dark (素白微岚·深色)** | dark | ![](https://img.shields.io/badge/-14161a-14161a?style=flat-square) | ![](https://img.shields.io/badge/-121519-121519?style=flat-square) | ![](https://img.shields.io/badge/-1b1e24-1b1e24?style=flat-square) | ![](https://img.shields.io/badge/-b8cbe0-b8cbe0?style=flat-square) | ![](https://img.shields.io/badge/-c9cdd6-c9cdd6?style=flat-square) ![](https://img.shields.io/badge/-8ea4bd-8ea4bd?style=flat-square) ![](https://img.shields.io/badge/-b2c2d2-b2c2d2?style=flat-square) |

- **Inkstone** (6 themes, square corners): Chinese traditional color palettes with a 10-level surface
  hierarchy and the "vermilion marks, cyan acts" role split (red reserved for keywords/errors/tags,
  interactive blue/cyan for buttons, focus, selection).
- **Origami Glass** (10 themes, 5 palettes × Light/Dark, rounded corners): layered glass surfaces
  with a signature 3-stop ribbon preview.
- **WCAG 2.1 gate**: body text ≥ 7.0:1; muted text, primary buttons, inline code, syntax palette
  and semantic slots ≥ 4.5:1 — enforced on every theme in `npm test`.

## Installation

### 1. From Alma Plugin Store (recommended)

Search for **OhMyAlma** in Alma's plugin marketplace and click *Install*.

### 2. From GitHub URL (direct install)

In Alma: *Plugins → Install from URL* and paste:

```
https://github.com/wahaha1024/OhMyAlma
```

Alma downloads the repository and loads `main.ts` directly (bundled `bun` compiles it on the fly).

### 3. Local development

```bash
git clone https://github.com/wahaha1024/OhMyAlma.git
cd OhMyAlma
npm test          # offline test suite (no real data needed)
npm run sync      # copy into ~/.config/alma/plugins/oh-my-alma and hot-reload Alma
```

> `npm run sync` copies everything except `.git`, `.github`, `node_modules` and `tests`, then calls
> `POST http://127.0.0.1:23001/api/plugins/refresh`.

## Commands

| Command ID | Title | What it does |
| --- | --- | --- |
| `oh-my-alma.openPanel` | Open / toggle usage panel | Opens the dashboard (Overview / Monitor / Breakdown / Live / Settings) |
| `oh-my-alma.refresh` | Refresh token data now | Full rescan of all enabled sources with a native progress indicator |
| `oh-my-alma.copyTodaySummary` | Copy today's summary | Copies today's usage & cost summary (falls back to a selectable dialog if the panel is closed) |
| `oh-my-alma.switchInkstoneTheme` | Quick-switch theme | Native QuickPick over all 16 themes, incremental sync of the chosen theme |
| `oh-my-alma.syncInkstoneThemes` | Sync all 16 themes | Confirmation dialog, then safely merges all 16 themes into Alma's custom theme library |

## Settings highlights

| Setting | Default | Description |
| --- | --- | --- |
| `defaultView` | `overview` | `overview` / `monitor` / `breakdown` / `live` / `settings` |
| `defaultRange` | `7d` | `today` / `7d` / `30d` / `month` / `90d` / `all` |
| `currency`, `usdToCny` | `USD`, `7.25` | Display currency and exchange rate |
| `refreshSec` | `60` | Auto-refresh interval (seconds, 0 = off) |
| `contextWarnK`, `contextDangerK` | `400`, `500` | Context-window yellow / red thresholds (k tokens) |
| `enableAlma`, `includeAlmaAux`, `dedupeAlmaAcp` | `true` | Alma native source, background aux usage, ACP de-duplication |
| `almaDbPath` | `""` | Custom `chat_threads.db` path (auto-detected when empty) |
| `enableClaude`, `enableCodex`, `enableAntigravity`, `enableGemini`, `enablePi` | `true` | Per-source toggles |
| `claudeDir`, `codexDir`, `extraFolders` | `""` | Custom config dirs / extra local folders (one per line) |
| `showBudgetStrip`, `dailyBudgetUsd`, `monthlyBudgetUsd` | `false`, `0`, `0` | Budget strip and daily / monthly alerts |

## Permissions (minimal, 12 entries)

Every permission has a real call site; none is speculative.

| Permission | Used for |
| --- | --- |
| `notifications` | Toast notifications for refresh results, theme switches and alerts |
| `filesystem:read` | Reading local AI CLI transcripts and usage files |
| `filesystem:write` | Writing plugin-local cache / state files |
| `network:fetch` | Optional online pricing sync (LiteLLM / models.dev); never uploads data |
| `network:localhost` | Talking to Alma's local API (`127.0.0.1:23001`) for theme sync, native thread context-usage calibration, and read-only herdr workspace/turn metadata |
| `settings:read` | Reading Alma settings and plugin configuration |
| `settings:write` | Updating plugin configuration from the panel |
| `chat:read` | Reading the active thread for the context-water status bar |
| `chat:write` | Creating a diagnostic thread when cost anomalies are detected |
| `system:openExternal` | Opening system URLs / folders on non-macOS platforms (macOS uses the `process:spawn` `open` path) |
| `ui:webview` | Rendering the plugin panel UI |
| `process:spawn` | Spawning the isolated read-only subprocess that queries `chat_threads.db` |

Not requested: `tools:register`, `clipboard:write`.

## Privacy & safety

- **All data stays on your machine.** No telemetry, no analytics, no remote upload.
- **No API keys or credential columns are read.** Only usage/token/cost rows and non-sensitive
  model metadata are queried.
- **No Antigravity auth or reverse proxy.** Antigravity support is purely local read-only usage
  statistics.
- **No SSH remote collection.** OpenCode usage is counted through Alma's `opencode-acp` bridge
  records rather than reading a separate local database.

## Performance (measured)

Measured locally on macOS 15.8 (x86_64) / Node 26.15.1. Your numbers scale with database
and transcript size — the point is that nothing blocks Alma's event loop.

| Scenario | Result |
| --- | --- |
| Full scan of a real 26 MB `chat_threads.db` (23 main + 1,426 aux usage rows, including the isolated subprocess spawn) | **176 ms** |
| Incremental refresh, DB unchanged (host-side `statSync` signature only — no subprocess) | **0.2 ms** |
| Offline test suite — 39 tests with temporary SQLite fixtures, herdr turn parsing, the WCAG gate and icon/palette consistency gates | **~1.9 s** |
| Single-file bundle — `bun build main.ts` (15 modules) | **~251 KB**, ~17 ms |
| WCAG 2.1 audit — all 16 themes × 25 semantic slots | ~2.5 ms |

## Development & testing

```bash
npm test
```

The offline suite (Node built-in test runner + temporary SQLite fixtures) covers:

- Manifest schema, minimal permission list, theme derivation drift, 25 semantic slots.
- WCAG 2.1 contrast gate for all 16 themes.
- WAL/SHM non-split regression, PID isolation (`workerPid !== hostPid`), concurrent `force: true`
  single-flight, timeout / failure fallback and `dispose()` cleanup.
- Pricing resolution order, incremental cursors, ACP de-duplication, true single-turn context water level, and herdr per-turn 9-metric parsing (Claude Code `message.id` last-wins dedupe & Antigravity `step_index` monotonic filtering).
- Release gates: version consistency (`manifest.json` / `package.json` / `CHANGELOG.md`), required
  metadata fields, no legacy brand assets, no private absolute paths.

See [CONTRIBUTING.md](./CONTRIBUTING.md) for project layout, hard rules and how to add themes.

## Credits & license

- **Origami Glass** palettes adapted from [AiurArtanis/texzi-origami-orca](https://github.com/AiurArtanis/texzi-origami-orca)
  (MIT, Copyright (c) 2026 AiurArtanis (Texzi)), whose design system lives in
  [AiurArtanis/texzi](https://github.com/AiurArtanis/texzi).
- **Inkstone** hierarchy inspired by [Konata9/inkstone](https://github.com/Konata9/inkstone) (MIT).
- Full third-party notices: [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
- OhMyAlma itself is released under the [MIT License](./LICENSE), Copyright (c) 2026 wahaha1024.

---

<p align="center"><sub>Made with care for the Alma community · If OhMyAlma saves you a surprise bill, a ⭐ helps others find it.</sub></p>

[![Powered by Alma](https://alma.now/badge.svg)](https://alma.now)
