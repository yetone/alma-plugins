# Changelog

All notable changes to **OhMyAlma** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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

[1.0.0]: https://github.com/wahaha1024/OhMyAlma/releases/tag/v1.0.0
