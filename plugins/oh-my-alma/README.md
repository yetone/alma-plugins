<p align="center">
  <img src="./assets/icon.png" alt="OhMyAlma icon" width="112" height="112" />
</p>

<h1 align="center">OhMyAlma</h1>

<p align="center">
  <strong>Local-first console for Alma: Token &amp; cost monitor · One-click energy saving · Scheduled patrol · 16 curated themes</strong><br/>
  <sub>100% local read-only · 0 runtime deps · 12 minimal permissions · Alma native + Claude Code · Codex · Antigravity · Gemini CLI · Pi Agent</sub>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-v1.2.0-126e82?style=flat-square" />
  <a href="./README.zh-CN.md"><img alt="简体中文" src="https://img.shields.io/badge/简体中文-8b5cf6?style=flat-square" /></a>
  <img alt="English" src="https://img.shields.io/badge/English-2563eb?style=flat-square" />
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square" /></a>
  <img alt="Themes" src="https://img.shields.io/badge/themes-16%20WCAG-126e82?style=flat-square" />
  <img alt="Permissions" src="https://img.shields.io/badge/permissions-12%20minimal-0f59a4?style=flat-square" />
  <img alt="Runtime deps" src="https://img.shields.io/badge/runtime%20deps-0-brightgreen?style=flat-square" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-59%20passing-1a6840?style=flat-square" />
</p>

<p align="center">
  <a href="#-whats-new-in-v120">Highlights</a> ·
  <a href="#-functions-tab-energy-saving--scheduled-patrol">Functions Tab</a> ·
  <a href="#-16-built-in-themes">16 Themes</a> ·
  <a href="#-installation">Install</a> ·
  <a href="#-architecture--security-details">Details &amp; Permissions</a>
</p>

<p align="center">
  <img src="./assets/screenshots/hero-overview.png" alt="OhMyAlma Xuanmo Dark and Qingci Light dual-theme dashboard preview with anonymized demo data" width="100%" />
  <br/>
  <sub>Xuanmo Dark (left) vs. Qingci Light (right) · Rendered with anonymized demo data</sub>
</p>

> **English** | [简体中文](./README.zh-CN.md)

---

## ✨ What's New in v1.2.0

| | |
| :--- | :--- |
| **⚡ One-click Energy Saving (Functions tab)**<br/>Big circular power switch to downgrade all bots to low-cost models; restores losslessly from snapshot with normal-state mirroring and drift checks. | **🛰 Scheduled Patrol (`room-watchdog`)**<br/>Zero LLM token idle checks, now built right into OhMyAlma (recursive `setTimeout`). Five-state badge, toggle, Run now, room multi-select &amp; live logs. |
| **📊 Unified Monitor &amp; herdr Turn Cards**<br/>Aggregates Alma (main + aux usage) and 5 local CLI sources; recognizes herdr chats with native-style 9-metric per-turn cards and `↗` deep-link jumps. | **🎨 16 WCAG 2.1 Themes**<br/>6 Chinese-ink **Inkstone** themes + 10 **Texzi Origami Glass** themes, wired into both Alma theme channels under an automated contrast gate. |

---

## ⚡ Functions Tab: Energy Saving &amp; Scheduled Patrol

The third top-level tab, **Functions** (`data-tab="modes"` kept for compatibility), brings cost control and multi-bot room patrol together — reusing existing grants so **`manifest.json` stays at 12 minimal permissions**.

<p align="center">
  <img src="./assets/screenshots/functions-tab.png" alt="OhMyAlma Functions tab: Energy-saving mode and room-watchdog patrol" width="100%" />
  <br/>
  <sub>Functions tab preview: Energy-saving mode &amp; normal-state mirror (left), room-watchdog patrol &amp; room multi-select (right) · Anonymized demo data</sub>
</p>

### 1. One-click Energy-saving Mode

- **Circular power switch**: 88–96 px (stays circular even under `square` host themes), paired with a three-state pill (`on` / `off` / `partial`) and a busy guard against concurrent operations.
- **Shared config, zero hardcoding**: reuses `~/.config/alma/skills/green/config.json` (v1 schema) with no shell spawn, no `green.sh` dependency, and no hardcoded bot slugs.
- **Normal-state mirroring**: the settings dialog lists every bot (including `@alma`) with its **normal (non-energy-saving) model** from `restore.bots` (falling back to `/api/bots` when missing), flags drift against Alma, and offers one-click **Sync from Alma**.
- **Atomic safe writes**: `tmp + rename` writes; corrupted JSON is rejected untouched. Saving while `off` writes config only; saving while `on` (`applyIfActive`) applies immediately via Alma's local API and re-reads state.

### 2. Scheduled Patrol (`room-watchdog`)

- **Built into the main plugin**: `room-watchdog.py` ships with this repo and resolves via `context.extensionPath` (never `import.meta.url`, which points into `plugin-cache/` after `bun build`) — no separate plugin folder needed.
- **Zero hardcoding, zero token waste**: recursive `setTimeout` (default 120 s, first run 15 s after startup, 90 s timeout with `SIGTERM` → `SIGKILL`). `python3` resolves via `ROOM_WATCHDOG_PYTHON` → `/usr/bin/python3`, `/opt/homebrew/bin/python3`, `/usr/local/bin/python3`, `~/.local/bin/python3` → `python3`.
- **In-panel settings dialog**: gear button configures 4 fields — interval (seconds, 30–3600), silence threshold (minutes, 1–1440), wake cooldown (minutes, 0–1440), max wakes per batch (1–10) — plus a **group-room multi-select list** (default all rooms, `rooms: []`) and a patrol scope textarea. Reschedules immediately **without restarting Alma**.
- **Legacy LaunchAgent guard**: shows a warning badge and hint row if `~/Library/LaunchAgents/com.alma.room-watchdog.plist` is still on disk to prevent double runs.

<details>
<summary>Expand room-watchdog env vars, group whitelist &amp; shared contract</summary>

- **Env injection**: `WATCHDOG_SCOPE_ROOTS` (`:`-separated absolute paths; empty disables scope filtering and logs a `warn`), `WATCHDOG_ROOM_IDS` (comma-separated; empty walks all group rooms), `WATCHDOG_ALMA_API`, `WATCHDOG_NATIVE_LOG` (skipped on non-macOS), `WATCHDOG_ALMA_DB`; `alma` resolves via `shutil.which("alma")` with a `~/.local/bin/alma` fallback.
- **Group whitelist**: only `mode === "group" && members.length >= 2` rooms are patrolled; DMs, empty lists and unknown modes are skipped and logged. If all selected rooms are filtered out, a `warn` is logged and written to the snapshot (exit code 0); if `/api/rooms` fails with no selection it logs error and exits 1.
- **Files &amp; RPC**: snapshot at `~/.config/alma/room-watchdog-plugin-state.json` (includes `targetRooms: {mode, count, targets, skipped} | null`), config at `~/.config/alma/room-watchdog-config.json` (precedence: config file &gt; env &gt; defaults), logs at `~/.config/alma/logs/room-watchdog-plugin.log` and `room-watchdog.log`. RPC: `watchdog.status` / `toggle` / `runNow` / `saveConfig` / `openLog` / `rooms`.

</details>

---

## 📊 Unified Usage Analytics &amp; Live View

- **Every local source in one view**: Alma's `chat_threads.db` (main turns **and** background aux usage) plus Claude Code, Codex CLI, Antigravity, Gemini CLI, Pi Agent and any extra local folders.
- **Live view &amp; herdr turn cards**: live tokens/sec, active generation state, true single-turn context water level (aligned with `/api/threads/:id/context-usage`, collapsed to one line at normal level and auto-expanded on yellow/red thresholds), plus native-style **per-turn 9-metric cards** (input, output, cache read, hit %, total tokens, TTFT, duration, avg/peak tok/s and cost) for Claude Code and Antigravity herdr chats.
- **Active-context row jump**: the `↗` button opens `alma://thread/<id>` for Alma threads (via detached `open` on macOS, `context.ui.openExternal` elsewhere) or the working directory for CLI sessions; failures surface the real exit code/reason in a toast.
- **Pricing priority**: `user override` → `Alma host pricing (capabilities.pricing)` → `online-synced cache (LiteLLM / models.dev)` → `built-in snapshot` → `fuzzy match`.
- **ACP de-duplication**: dynamically skips records already covered by real, enabled local CLI sources.

---

## 🎨 16 Built-in Themes

Every theme registers through **both** `custom-themes` (Base46) and `plugin-themes` (25 semantic slots), inherits host `square` corners and font settings, and passes an automated **WCAG 2.1 contrast gate** (body ≥ 7.0:1, semantic slots ≥ 4.5:1).

<p align="center">
  <img src="./assets/screenshots/themes-palette.png" alt="OhMyAlma 16 built-in themes real palette preview" width="100%" />
  <br/>
  <sub>Real colors read directly from <code>src/themes.mjs</code>: 6 Inkstone themes (square) + 10 Texzi Origami Glass themes (rounded)</sub>
</p>

<details>
<summary>Expand full 16-theme color table &amp; panel palette spec</summary>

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

- **Data palette**: 8-hue low-saturation categorical palette in OKLCH (`C=0.09`, 45° spacing; light `#904D49 / #AC7F49 / #626927 / #549A76 / #00717C / #5E8DBE / #675891 / #AE739A`, dark `#CA827C / #EABA83 / #969F5D / #8FD7B0 / #49A8B3 / #97C9FD / #9C8DCA / #ECAED7`; min Lab ΔE76 `25.07 / 26.01`). Semantic `--ok #065F46` stays distinct from categorical jade-green.
- **Icons**: Lucide-style 24px-grid line glyphs (`stroke-width 2`, round caps); `assets/icon.svg` is a `currentColor` vector matching `TOOLBAR_ICON_SVG`, and `assets/icon.png` is a 512×512 transparent-background single-ink bitmap (`#4B8288`).
- **Font scaling &amp; wide layout**: global font scale (`A-/A/A+`) lives in Settings → Appearance &amp; Language; wide panels lay out trend chart and rankings side by side.

</details>

---

## 📦 Installation

### 1. From Alma Plugin Store (recommended)

Search for **OhMyAlma** in Alma's plugin marketplace and click *Install*.

### 2. From GitHub URL (direct install)

In Alma: *Plugins → Install from URL* and paste:

```text
https://github.com/wahaha1024/OhMyAlma
```

Alma downloads the repository and loads `main.ts` directly via bundled `bun`.

### 3. Local development

```bash
git clone https://github.com/wahaha1024/OhMyAlma.git
cd OhMyAlma
npm test          # offline test suite (59 tests, no real data needed)
npm run sync      # copy into ~/.config/alma/plugins/oh-my-alma and hot-reload Alma
```

> `npm run sync` copies everything except `.git`, `.github`, `node_modules` and `tests`, then calls `POST http://127.0.0.1:23001/api/plugins/refresh`.

---

## 🛡 Architecture &amp; Security Details

<details>
<summary><b>Data sources</b></summary>

| Source | What is read | Notes |
| --- | --- | --- |
| **Alma** | `usage_records`, `aux_usage_records`, `model_capabilities_cache`, `provider_models_cache`, `providers` | Read-only, isolated subprocess, `rowid` incremental cursor, 5-dimension token split, live `is_generating` water level |
| **Claude Code** | Local JSONL transcripts | Configurable via `CLAUDE_CONFIG_DIR` |
| **Codex CLI** | Local session logs | Configurable via `CODEX_HOME` |
| **Antigravity** | Local SQLite usage stats | **Local read-only statistics only — no auth, no proxy, no network** |
| **Gemini CLI** | Local session files | — |
| **Pi Agent** | Local session files | — |
| **Extra folders** | User-defined local directories | One path per line in settings |

</details>

<details>
<summary><b>WAL-safe scanning architecture</b></summary>

```text
Alma host process (Node)                Isolated read-only subprocess (spawn)
┌───────────────────────────┐           ┌────────────────────────────────────┐
│ statSync() signature only │  spawn →  │ PRAGMA query_only = ON             │
│ single-flight coalescing  │  stdin →  │ PRAGMA busy_timeout = 2000         │
│ 8s timeout + cache fallback│  ← stdout │ rowid cursor query + JSON trimming │
│ dispose() cleanup         │           │ exit                               │
└───────────────────────────┘           └────────────────────────────────────┘
```

- No `worker_threads` (shares PID → still releases POSIX locks), no `immutable=1` (hides live WAL writes), no `execFileSync` / `spawnSync` (would block Alma's event loop).
- A guard in `src/sqlite-compat.mjs` blocks opening `chat_threads.db` from the host process; only the worker subprocess is allowed.
- On timeout or error, the last good snapshot is preserved with no uncaught exceptions.

</details>

<details>
<summary><b>Commands &amp; settings highlights</b></summary>

| Command ID | Title | What it does |
| --- | --- | --- |
| `oh-my-alma.openPanel` | Open / toggle usage panel | Opens the dashboard (Overview / Monitor / Breakdown / Live / Functions / Settings) |
| `oh-my-alma.refresh` | Refresh token data now | Full rescan of all enabled sources with a native progress indicator |
| `oh-my-alma.copyTodaySummary` | Copy today's summary | Copies today's usage &amp; cost summary (falls back to a selectable dialog if the panel is closed) |
| `oh-my-alma.switchInkstoneTheme` | Quick-switch theme | Native QuickPick over all 16 themes, incremental sync of the chosen theme |
| `oh-my-alma.syncInkstoneThemes` | Sync all 16 themes | Confirmation dialog, then safely merges all 16 themes into Alma's custom theme library |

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

</details>

<details>
<summary><b>Permissions (minimal, 12 entries)</b></summary>

Every permission has a real call site. Not requested: `tools:register`, `clipboard:write`.

| Permission | Used for |
| --- | --- |
| `notifications` | Toast notifications for refresh results, theme switches and alerts |
| `filesystem:read` | Reading local AI CLI transcripts and usage files |
| `filesystem:write` | Writing plugin-local cache / state files |
| `network:fetch` | Optional online pricing sync (LiteLLM / models.dev); never uploads data |
| `network:localhost` | Talking to Alma's local API (`127.0.0.1:23001`) for theme sync, context-usage calibration, and read-only herdr metadata |
| `settings:read` | Reading Alma settings and plugin configuration |
| `settings:write` | Updating plugin configuration from the panel |
| `chat:read` | Reading the active thread for the context-water status bar |
| `chat:write` | Creating a diagnostic thread when cost anomalies are detected |
| `system:openExternal` | Opening system URLs / folders on non-macOS platforms (macOS uses `process:spawn` `open`) |
| `ui:webview` | Rendering the plugin panel UI |
| `process:spawn` | Spawning the isolated read-only `chat_threads.db` reader and patrol script |

</details>

<details>
<summary><b>Privacy, safety &amp; measured performance</b></summary>

- **All data stays local.** No telemetry, no analytics, no remote upload.
- **No API keys or credential columns are read.** Only usage/token/cost rows and non-sensitive model metadata.
- **No Antigravity auth or reverse proxy.** Local read-only statistics only.
- **No SSH remote collection.** OpenCode usage is counted through Alma's `opencode-acp` bridge records.

| Scenario | Result |
| --- | --- |
| Full scan of a real 26 MB `chat_threads.db` (23 main + 1,426 aux rows, incl. subprocess spawn) | **176 ms** |
| Incremental refresh, DB unchanged (host-side `statSync` signature only) | **0.2 ms** |
| Offline test suite (v1.2.0: **59 tests**, SQLite fixtures, watchdog, herdr parsing &amp; WCAG gate) | **~2.1 s** |
| Single-file bundle — `bun build main.ts` (v1.2.0) | **~320 KB** |
| WCAG 2.1 audit — all 16 themes × 25 semantic slots | ~2.5 ms |

> Scan timings measured on macOS 15.8 (x86_64) / Node 26.15.1; test &amp; bundle figures match the v1.2.0 release run.

</details>

---

## Credits &amp; License

- **Origami Glass** palettes adapted from [AiurArtanis/texzi-origami-orca](https://github.com/AiurArtanis/texzi-origami-orca) (MIT, Copyright (c) 2026 AiurArtanis (Texzi)), whose design system lives in [AiurArtanis/texzi](https://github.com/AiurArtanis/texzi).
- **Inkstone** hierarchy inspired by [Konata9/inkstone](https://github.com/Konata9/inkstone) (MIT).
- Full third-party notices: [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md). Project layout &amp; guidelines: [CONTRIBUTING.md](./CONTRIBUTING.md).
- OhMyAlma itself is released under the [MIT License](./LICENSE), Copyright (c) 2026 wahaha1024.

<p align="center"><sub>Made with care for the Alma community · If OhMyAlma saves you a surprise bill, a ⭐ helps others find it.</sub></p>

[![Powered by Alma](https://alma.now/badge.svg)](https://alma.now)
