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

- **Live view**: tokens/sec, active generation state, context-window water level (yellow / red
  thresholds), today's spend, and per-model breakdown.
- **Pricing priority**: `user override` → `Alma host pricing (capabilities.pricing)` →
  `online-synced cache (LiteLLM / models.dev)` → `built-in snapshot` → `fuzzy match`.
- **ACP de-duplication**: records already covered by a local CLI source are de-duplicated via the
  dynamic ACP mapping (only real, enabled local CLI sources are considered).
- **Alma-native integration**: panel follows Alma's `--alma-*` theme variables, settings live in
  Alma's settings store, status bar items, budget strip, context alerts, quick theme picker.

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
| `network:localhost` | Talking to Alma's local API (`127.0.0.1:23001`) for theme sync |
| `settings:read` | Reading Alma settings and plugin configuration |
| `settings:write` | Updating plugin configuration from the panel |
| `chat:read` | Reading the active thread for the context-water status bar |
| `chat:write` | Creating a diagnostic thread when cost anomalies are detected |
| `system:openExternal` | Opening workspace folders in Finder from the panel |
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
| Offline test suite — 19 tests with temporary SQLite fixtures and the WCAG gate | **~1.4 s** |
| Single-file bundle — `bun build main.ts` (14 modules) | **222.9 KB**, ~11 ms |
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
- Pricing resolution order, incremental cursors, ACP de-duplication, active-thread water level.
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
