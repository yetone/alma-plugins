# Contributing to OhMyAlma

Thanks for taking a look! Issues and pull requests are welcome.

## Requirements

- **Node.js >= 22** (the test suite uses the built-in `node:sqlite` module).
- Alma desktop app for manual / live testing.
- Optional: Alma's bundled `bun` for single-file bundle verification.

## Local development

```bash
git clone https://github.com/wahaha1024/OhMyAlma.git
cd OhMyAlma

# 1. Run the offline test suite (temporary SQLite fixtures, no real data needed)
npm test

# 2. Install into Alma and hot-reload the plugin
npm run sync
#   = rsync -a --delete --exclude '.git' --exclude '.github' --exclude 'node_modules' --exclude 'tests' ./ ~/.config/alma/plugins/oh-my-alma/
#     + POST http://127.0.0.1:23001/api/plugins/refresh
```

`npm run sync` expects a running Alma instance on the default local API port (`23001`).
If you only want to copy files, run the `rsync` part manually.

## Project layout

| Path | Purpose |
| --- | --- |
| `main.ts` | Alma plugin entry: commands, panel, RPC handlers, theme sync, lifecycle |
| `src/alma-source.mjs` | WAL-safe isolated read-only subprocess scanner for `chat_threads.db` |
| `src/sqlite-compat.mjs` | SQLite open wrapper + guard that blocks opening `chat_threads.db` in the host process |
| `src/scanner.mjs` | Unified multi-source scanner (Alma, Claude Code, Codex, Antigravity, Gemini, Pi, extra folders) |
| `src/pricing.mjs`, `src/pricing-data.mjs` | Pricing resolution chain and built-in snapshot |
| `src/inkstone-themes.mjs`, `src/texzi-origami-themes.mjs` | Theme color data (Base46 + 25 semantic slots) |
| `src/themes.mjs` | Single source of truth: derives manifest themes, panel items, WCAG 2.1 audit |
| `panel/` | Webview UI (HTML/CSS/JS) |
| `tests/oh-my-alma.test.mjs` | Offline unit + regression + release-gate tests |

## Hard rules (please don't break these)

1. **Never open `chat_threads.db` in Alma's host Node process.** Any SQLite access to Alma's
   database must go through an isolated OS subprocess (`child_process.spawn`). `worker_threads`
   shares the PID and still releases POSIX file locks; `immutable=1` hides live WAL writes;
   `execFileSync` / `spawnSync` block Alma's event loop. All three are forbidden.
2. **Do not add permissions without a real call site.** The permission list is intentionally
   minimal; `tests/oh-my-alma.test.mjs` asserts the current 12 entries.
3. **No hardcoded personal paths, API keys or tokens** in code, tests, docs or assets.
4. **Theme colors must pass the WCAG 2.1 gate.** After editing any theme, run `npm test`;
   `auditThemeContrast` must report 0 failures.
5. **Version consistency**: `manifest.json`, `package.json` and the top entry of `CHANGELOG.md`
   must carry the same SemVer version (the release gate test checks this).

## Adding or editing a theme

1. Edit color data in `src/inkstone-themes.mjs` or `src/texzi-origami-themes.mjs`
   (32 `base30` keys + 16 `base16` keys, lowercase `#rrggbb`, 3-color `ribbon`).
2. Regenerate the derived `contributes.themes` entries in `manifest.json` with
   `toManifestTheme()` from `src/themes.mjs` — never hand-edit theme colors in `manifest.json`.
3. Run `npm test` (WCAG audit + derivation drift check) and `npm run sync`.

## Pull requests

- Keep changes focused; one concern per PR.
- Describe what changed, why, and how you verified it (`npm test` output, manual steps).
- For UI changes, include a before/after note; for data-source changes, include a test fixture.
