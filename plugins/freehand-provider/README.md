# Freehand 智能体（Alma 插件）

把本机的 [Freehand](https://github.com/microsoft/FreeHand) CLI 接进 [Alma](https://alma.now)。在普通对话里点「交给 Freehand」按钮，就能把最近对话和项目目录交过去接着处理。

> Bridge the [Freehand](https://github.com/microsoft/FreeHand) CLI into [Alma](https://alma.now). Pick it as a chat model provider, or click a status-bar button to hand the current conversation and workspace off to a dedicated Freehand thread.

## 功能

- **提供商接入**：在 Alma「设置 → 提供商」中注册 `Freehand` provider。中文界面下模型名显示为「Freehand 智能体（CLI）」，非中文界面显示为「Freehand Agent (CLI)」。对话交给本机 Freehand 跑，结果回到聊天里。
- **一键上下文接力**：普通对话的输入框下方显示「交给 Freehand」按钮。点击后读取当前对话最近内容和所属项目目录，创建或复用一个 `Freehand · ...` 会话，交接上下文并自动跳转过去。
- **避免重复入口**：在 Freehand 会话内按钮会自动隐藏（切回普通会话自动恢复），并做了并发防重，重复点同一个会话的交接按钮会合并请求。

## 前置条件

1. 已安装 `freehand` 命令行工具，并确认在终端里可以直接运行：
   ```bash
   freehand --help
   ```
2. Freehand 本身已配置好可用的模型或服务（例如 Freehand 官方登录，或 `~/.freehand/config.json` 里配好的自定义接口）。本插件只负责调起 Freehand CLI，不替你配置 Freehand 的模型密钥。
3. 如果你要用 Magpie 的模型组，在插件设置 `model` 里填对应的组名（如 `group/daily`），并确保 Magpie 处于运行状态；留空则使用 Freehand 自身的默认模型。

## 安装

方式一：从 GitHub 地址安装（本仓库根目录即插件目录）：
在 Alma「设置 → 插件 → 安装插件」中填入 `https://github.com/a1121611810/alma-freehand-provider`。

方式二：手动放置：
把整个文件夹放到 `~/.config/alma/plugins/freehand-provider/`，然后在 Alma 插件页点刷新。

## 配置项

在「设置 → 插件 → Freehand Agent → 设置」中修改：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `freehandPath` | `freehand` | freehand 命令或绝对路径。插件会自动在 PATH 前补 `~/.local/bin` 和常见 Homebrew 路径 |
| `model` | 空 | 传给 `freehand --model` 的模型名；留空使用 Freehand 自身默认模型 |
| `cwd` | 空（用户主目录） | 兜底工作目录。「交给 Freehand」按钮会自动使用当前对话绑定的项目目录 |
| `timeoutMs` | `600000` | 单次 Freehand 任务超时时间（毫秒） |
| `language` | `auto` | 插件界面语言：`auto` 跟随 Alma（Alma 为中文时显示中文，否则显示英文），也可指定 `zh` 或 `en` |

插件卡片名称、设置页字段说明来自静态 `manifest.json`，Alma 不支持按语言动态改写，默认显示英文；按钮、悬浮提示、通知、模型名称与交接提示词都会跟随语言实时切换。

## 权限说明

本插件声明以下权限：

- `providers:manage`：注册自定义模型 provider
- `process:spawn`：启动 `freehand -p -` 子进程执行任务
- `chat:read`：读取当前会话 ID 以获取项目目录和最近对话记录，用于上下文交接

插件不会读取或保存任何模型 API Key，也不会向外部发送遥测数据。

## 安全提示

Freehand 本身没有沙箱，执行 bash 命令时不会逐条弹确认。本插件通过 `freehand -p -` 非交互模式运行任务，请在可信项目目录中使用。若让 Freehand 修改了本插件自身的代码，插件重载不会中断正在运行的 Freehand 任务。

## English

### Features

- **Model provider**: registers a `Freehand` provider in Alma so you can pick `Freehand Agent (CLI)` in the chat model picker. Prompts run through your local Freehand CLI and the final result is returned to the chat.
- **Context handoff**: click the `Hand to Freehand` button under the composer in a regular chat. It reads recent messages and the workspace path, creates or reuses a dedicated `Freehand · ...` thread, sends the handoff, and switches to that thread.
- **Handoff button behavior**: the button hides inside Freehand chats and reappears elsewhere. Concurrent clicks in the same source chat are merged, while different chats never block each other.

### Requirements

1. `freehand` CLI installed and runnable (`freehand --help` in a terminal).
2. A working model configured inside Freehand itself (official sign-in, or a custom endpoint in `~/.freehand/config.json`). This plugin invokes Freehand; it does not store your API keys.
3. Optional: if you use [Magpie](https://usemagpie.ai) routing groups, set the plugin's `model` option (for example `group/daily`) and keep Magpie running. Leave `model` empty to use Freehand's own default model.

### Install

From GitHub (repo root is the plugin folder): in Alma go to Settings → Plugins → Install and enter `https://github.com/a1121611810/alma-freehand-provider`. Or copy this folder to `~/.config/alma/plugins/freehand-provider/` and click Refresh on the Plugins page.

### Settings

Edit under Settings → Plugins → Freehand Agent → Settings:

| Option | Default | Description |
|---|---|---|
| `freehandPath` | `freehand` | Freehand binary or absolute path. `~/.local/bin` and common Homebrew paths are prepended to `PATH` |
| `model` | empty | Model passed to `freehand --model`; empty uses Freehand's own default model |
| `cwd` | empty (home dir) | Fallback working directory. The handoff button uses the current chat's workspace automatically |
| `timeoutMs` | `600000` | Per-run timeout in milliseconds |
| `language` | `auto` | Plugin UI language: `auto` follows Alma (Chinese when Alma is set to Chinese, English otherwise), or force `zh` / `en` |

The plugin card and settings labels come from static `manifest.json`, which Alma does not localize at runtime, so they stay in English. Buttons, tooltips, notifications, model names, and handoff prompts switch dynamically.

### Permissions and security

Declared permissions: `providers:manage` (register the provider), `process:spawn` (run `freehand -p -`), and `chat:read` (read recent messages and workspace for handoff). The plugin does not read or store API keys and sends no telemetry.

Freehand has no sandbox and runs bash commands without per-command prompts. Run it only in directories you trust.

## License

MIT
