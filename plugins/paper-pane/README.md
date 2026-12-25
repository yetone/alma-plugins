# PaperPane for Alma

Turn Alma's built-in **Browser side pane** (`Artifacts -> Browser`) into a format-locked live paper editor and inline-diff review workbench for **Markdown (`.md`)**, **LaTeX (`.tex`)**, and **native Word (`.docx`)**.

## Why PaperPane in Alma?

- **1-Click Zero-Chat Launch**: Click **`PaperPane`** in Alma's right status bar, press `Cmd/Ctrl+K` -> **Pick & Open Paper in PaperPane**, or let chat call `paperpane_open` — PaperPane opens directly inside Alma's built-in sidebar browser in one step with zero auth token leaked to cloud LLMs.
- **Beyond read-only `.docx` previews**: Inspect and surgically edit native `.docx` paragraphs, headings, and tables while preserving headers, footers, TOC fields, bookmarks, and native OMML equations 100% intact.
- **Non-destructive inline-diff proposals**: Stage red-green paragraph diffs (or side-by-side figure comparisons) directly beneath target blocks for 1-click accept, dismiss, or reject — never silently overwriting your manuscript mid-read.
- **Pre-AI safety snapshots & progress bookmarks**: Pin text or byte-exact binary `.docx` snapshots into `~/.md-word-preview/history/` and track exact reading/editing checkpoints across sessions.
- **Zero external npm dependencies**: Pure Node ESM plugin (`node >= 18.17`), strictly loopback-only (`127.0.0.1` / `localhost` / `[::1]`) with shell-free Alma CLI invocation and per-session token authentication.

## Quick Setup (2 Steps)

1. **Install the plugin** from **Alma -> Settings -> Plugins -> Marketplace** (search `PaperPane`), or copy this folder to your local Alma plugins directory.
2. **Connect to a local PaperPane server** (pick one):
   - **Auto-start on demand (recommended)**: Clone [flycloudW/paper-pane](https://github.com/flycloudW/paper-pane) locally (`git clone https://github.com/flycloudW/paper-pane`) and set `paperPane.repoPath` in Alma plugin settings.
   - **Connect to an already running server**: Run `npm start` inside your local `paper-pane` clone (or launch PaperPane in VS Code / Cursor / CLI). This plugin automatically discovers active instances via `~/.md-word-preview/runtime.json`.

## Tools (10)

| Tool ID | Purpose |
| :--- | :--- |
| `paperpane_status` | Check server health, loopback URL, and local rendering capabilities (`Word`, `LibreOffice`, `XeLaTeX`, `Pandoc`, `Python`). |
| `paperpane_open` | Open a `.md`, `.tex`, or `.docx` paper directly inside Alma's built-in sidebar browser in 1 step (zero token exposure to LLM when Alma CLI succeeds; graceful fallback otherwise). |
| `paperpane_list_queue` | Aggregate open paragraph tags, figure tags, and rejected proposal feedback into a single revision queue. |
| `paperpane_submit_proposal` | Stage a non-destructive inline red-green diff (block) or side-by-side figure proposal without modifying the file on disk. |
| `paperpane_list_proposals` | List proposals and feedback threads for a paper (optionally filtered by status). |
| `paperpane_reply_feedback` | Append an agent note or clarifying question directly onto an active proposal card. |
| `paperpane_read_docx` | Read structured `.docx` blocks (`bodyIndex`, roles, editable/locked flags, compact inline math) without bloating model context. |
| `paperpane_patch_docx` | Auto-snapshot (`pre_ai`) and surgically update, insert, or delete a `.docx` block in-place while preserving OMML & layout. |
| `paperpane_create_snapshot` | Create a manual or `pre_ai` safety snapshot (text or binary `.docx`) in `~/.md-word-preview/history/`. |
| `paperpane_bookmark` | Get, set, or clear the per-document progress bookmark. |

## Commands & Status Bar

- **Status Bar Button (`PaperPane`)**: Persistent one-click button in Alma's right status bar (toggleable via `paperPane.showInStatusBar`) that runs `paper-pane.openSidebar` without starting a chat turn.
- **Open PaperPane Sidebar** (`paper-pane.openSidebar`): Starts/connects to the local PaperPane server and opens it directly in Alma's built-in sidebar browser.
- **Pick & Open Paper in PaperPane** (`paper-pane.pickAndOpenFile`): Opens a `Cmd/Ctrl+K` quick picker listing recent `.md` / `.tex` / `.docx` files plus manual path input, and launches the chosen paper directly in the sidebar.
- **Check PaperPane Server Status** (`paper-pane.openStatus`): Probes the local PaperPane server and shows a status notification with detected rendering engines.

## Configuration

| Setting | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `paperPane.serverUrl` | `string` | `""` | Optional fixed local loopback URL (`127.0.0.1`, `localhost`, or `[::1]` only). Leave empty for automatic `runtime.json` discovery. |
| `paperPane.token` | `string` | `""` | Optional auth token when `paperPane.serverUrl` is set manually (auto-discovery reads the token from `runtime.json`). |
| `paperPane.repoPath` | `string` | `""` | Local clone directory of `flycloudW/paper-pane` for on-demand auto-start (`core/server.mjs`). |
| `paperPane.dataDir` | `string` | `""` | Shared PaperPane data directory (defaults to `~/.md-word-preview`). |
| `paperPane.autoStart` | `boolean` | `true` | Automatically start `core/server.mjs` on demand when no active instance is running. |
| `paperPane.showInStatusBar` | `boolean` | `true` | Show the one-click `PaperPane` button in Alma's status bar. |

## Security Notes

- Strictly rejects any non-loopback `paperPane.serverUrl` before issuing network requests, and disables HTTP redirects (`redirect: 'error'`) on all loopback probes and API calls.
- Invokes `alma iab goto <url>` without a shell (`shell: false`): on Windows `.cmd` wrappers are parsed directly to their quoted `bun.exe` + CLI entry script so URL query characters (`&`, `?`) never pass through `cmd.exe`.
- Never terminates externally launched PaperPane servers on unload; only cleans up a child process spawned by this plugin.
- Auth tokens are sent via `X-Sidecar-Token` and redacted (raw, URL-encoded, and `?token=` query forms) from error messages.
- **Zero-token-leak `paperpane_open` path**: When `paperpane_open` directly opens Alma's sidebar (`sidebar_opened: true`), the authenticated loopback URL is passed locally to `alma iab goto` and only the clean `baseUrl` (`token_included_in_url: false`) is returned to the chat model. An authenticated loopback `?file=...&token=...` URL is returned only as a fallback when Alma CLI is unavailable (or `auto_open_sidebar: false`).

## 简明中文说明

本插件将 Alma 右侧内置浏览器（`Artifacts -> Browser`）扩展为 **PaperPane 论文格式锁定实时工作台**，支持 **状态栏 1 键直开 + `Cmd/Ctrl+K` 快捷选论文直开 + 对话 `paperpane_open` 一步直开（零冗余 Token 暴露）**：

1. 在 Alma 插件市场安装 **PaperPane**。
2. 本地克隆 `git clone https://github.com/flycloudW/paper-pane` 后，在插件设置中填写 `paperPane.repoPath` 即可按需自动拉起；或手动在该目录执行 `npm start`，插件将自动通过 `~/.md-word-preview/runtime.json` 发现并复用共享数据目录。
3. **免对话直开**：直接点击 Alma 右下角状态栏 **`PaperPane`** 按钮，或在 `Cmd/Ctrl+K` 命令面板选择 **Pick & Open Paper in PaperPane** 快速挑选 `.md` / `.tex` / `.docx` 论文秒开侧栏。
4. **对话一步直开与段内审阅**：在对话里调用 `paperpane_open` 时会自动直开侧栏且不向云端模型暴露 Token；改稿默认调用 `paperpane_submit_proposal` 发起段内红绿 Diff 提案，对原生 `.docx` 的直接修改（`paperpane_patch_docx`）会自动先拍 `pre_ai` 二进制快照。

## License

MIT — see [LICENSE](https://github.com/flycloudW/paper-pane/blob/main/LICENSE).
