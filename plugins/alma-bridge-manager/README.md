# Alma Bridge Manager · 桥管理

[![CI](https://github.com/cuddlesgiggles/alma-bridge-manager/actions/workflows/ci.yml/badge.svg)](https://github.com/cuddlesgiggles/alma-bridge-manager/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

一个通用的 [Alma](https://alma.now) 插件：把分散在各处的 **MD 桥 / UI 桥（ACP 桥接脚本）** 统一发现、安装、幂等同步为 Alma 服务商，并一键验证每个 Agent 是否真的可用。

> Universal ACP bridge manager & agent verifier plugin for Alma. Discover or install bridges, sync them into Alma as ACP providers, then verify handshake / model list / real prompt round-trip.

- 插件 ID：`alma-bridge-manager`
- 类型：`ui` + `tool` + `integration` + `composite`
- 需要：Alma Desktop `>= 0.4.2985`（面板与工具栏按钮）；Node.js 18+（仅运行自测需要）
- 许可：MIT

---

## English overview

**Bridge Manager** manages ACP (Agent Client Protocol) bridge scripts — the small launchers that let Alma talk to locally installed agents such as SCNet, TeleAgent, ZCode, QwenWork, Raccoon, DevEco Code, Trae CN and others.

- **Self-contained pack** — bridges are installed into the plugin's own directory (`~/.alma-bridge-manager/pack`); no pre-existing toolchain or third-party folder is required. A custom pack directory can be configured if you want to reuse existing scripts.
- **Install bundled bridges** — copies the 15 launcher scripts shipped in `bridges/` into the pack and rewrites hard-coded user names, drive letters and desktop-app paths to match the current machine (existing files are never overwritten).
- **Idempotent provider sync** — builds ACP providers from a built-in adapter catalog (`lib/catalog.mjs` + the scripts actually present in the pack) and creates / updates / keeps them through the local Alma REST API (`http://127.0.0.1:23001`).
- **Agent verification** — *quick verify* runs the ACP handshake plus `models/fetch`; *deep verify* opens a temporary thread, asks the agent to answer `OK`, reads the real reply and deletes the thread afterwards.
- **UI** — a dock panel beside the chat, 6 commands, 3 AI tools, a status-bar entry, and a toolbar button.

**Quick start:** install the plugin (plugin marketplace, `scripts/install.ps1` / `install.sh`, or copy the folder into `<alma-config>/plugins/`) → open the panel from the status bar → *安装内置桥 / Install bridges* → *同步到 Alma / Sync* → *全部验证 / Verify all*.

---

## 功能

| 功能 | 说明 |
| --- | --- |
| **自带桥包（无外部依赖）** | 桥目录默认就是插件自己的 `~/.alma-bridge-manager/pack`，不扫描磁盘、不要求本机装过 T3Code；仅在手动填写 `packDir` 时才复用已有 T3Code 目录 |
| **一键安装内置桥** | 把仓库 `bridges/` 下的 15 个桥/启动器脚本复制进桥目录，并自动把脚本里写死的用户名/盘符/桌面端路径改写成当前机器的路径（不覆盖已有文件） |
| **幂等同步服务商** | 按内置适配目录（`lib/catalog.mjs` + 桥包内实际存在的脚本，自动跳过 `team/grok/traecn`）生成 ACP 服务商，调 Alma 本地 REST API 做 create / update / keep；自动给旧版豆包桥补上 Alma `clientInfo` 补丁并备份 |
| **验证 Agent** | 快速验证 = ACP 握手 + `models/fetch`；深度测试 = 新建临时会话发送「只回复 OK」，读回真实回复后自动删除会话 |
| **可视化管理面板** | 对话旁 dock 面板：按 MD 桥 / UI 桥 / 原生封装分组，展示接入状态、模型数、最近验证结果与日志 |
| **命令与工具** | 6 个命令面板命令 + 3 个供 AI 调用的工具（查询状态 / 同步 / 验证） |
| **状态栏 + 工具栏入口** | 状态栏显示 `桥 已接入/总数`，点击或点工具栏按钮打开面板 |

## 安装

### 方式 A：手动复制（通用）

把整个插件目录复制到 Alma 插件目录：

- Windows：`%USERPROFILE%\.config\alma\plugins\alma-bridge-manager`
- macOS：`~/Library/Application Support/Alma/plugins/alma-bridge-manager`（部分版本为 `~/.config/alma/plugins`）
- Linux：`~/.config/alma/plugins/alma-bridge-manager`

然后打开 Alma：**设置 → 插件 → 刷新**（或重启 Alma）。

### 方式 B：脚本安装

```powershell
# Windows PowerShell（在仓库根目录或任意位置）
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

```bash
# macOS / Linux
bash ./scripts/install.sh
```

脚本会复制文件并调用 `http://127.0.0.1:23001/api/plugins/refresh` 让插件立即加载。

### 方式 C：从官方插件市场

如果本插件已收录进 [yetone/alma-plugins](https://github.com/yetone/alma-plugins) 的 registry，可在 **设置 → 插件 → 市场** 搜索 “Bridge Manager” 安装。

## 使用

1. 打开任意一个对话（面板依附于对话），点击输入框工具栏里的桥图标，或点击状态栏 `桥 x/y`，或在命令面板执行 **打开桥管理面板**。
2. 面板顶部四个按钮：
   - **同步到 Alma**：读取桥目录 → 创建/更新/保留 Alma 里的 ACP 服务商；
   - **安装内置桥**：把本插件自带的桥脚本安装到桥目录并自动改写路径；
   - **全部验证**：对每个已接入的托管桥执行 ACP 握手 + 拉取模型；
   - **刷新**：重新扫描状态。
3. 每一行可单独 **验证**（握手/模型）或 **深度**（真实发一条「只回复 OK」，验证登录态与额度链路）。
4. 面板底部日志区显示每一步结果；验证结果会缓存到插件本地存储并在下次启动时恢复显示。

### 命令面板

| 命令 ID | 说明 |
| --- | --- |
| `alma-bridge-manager.openPanel` | 打开/关闭桥管理面板 |
| `alma-bridge-manager.sync` | 同步桥到 Alma |
| `alma-bridge-manager.verifyAll` | 验证全部桥（模型列表） |
| `alma-bridge-manager.verifyAllDeep` | 深度测试全部桥（真实对话，较慢） |
| `alma-bridge-manager.installBridges` | 安装内置桥到桥目录 |
| `alma-bridge-manager.deepTest` | 选择一个 Agent 做深度测试 |

### 给 AI 用的工具

| 工具 | 参数 | 说明 |
| --- | --- | --- |
| `alma-bridge-manager.status` | 无 | 返回桥目录、运行环境、每个桥的接入/模型/最近验证状态 |
| `alma-bridge-manager.sync` | `{ dryRun?: boolean }` | 预览或执行同步 |
| `alma-bridge-manager.verify` | `{ id?: string, deep?: boolean, model?: string }` | 省略 `id` 表示验证全部 |

### 设置项

在 **设置 → 插件 → Bridge Manager** 中可配置：

| 配置键 | 默认值 | 说明 |
| --- | --- | --- |
| `bridgeManager.packDir` | 空 | 桥目录；留空使用插件自带目录 `~/.alma-bridge-manager/pack`（推荐）。仅当想复用已有 T3Code 目录时填写，如 `E:/T3Code` |
| `bridgeManager.apiBase` | `http://127.0.0.1:23001` | Alma 本地 REST API 地址 |
| `bridgeManager.nodePath` | 空 | 运行 Node 桥的 node；留空自动探测（桥目录 `runtime/node.exe`、PATH） |
| `bridgeManager.pythonPath` | 空 | 运行 Python UI 桥（phanthy）的解释器；留空自动探测 |
| `bridgeManager.skipIds` | `team,grok,traecn` | 同步时跳过的服务商 id |
| `bridgeManager.prompt` | `只回复 OK` | 深度测试提示词 |
| `bridgeManager.deepTimeoutMs` | `90000` | 单次深度测试超时（毫秒） |

## 内置适配目录

`lib/catalog.mjs` 内置 15 个条目的适配表（`workbuddy` / `workbuddyai` 共用同一启动器）：

| id | 名称 | 类型 | 桥脚本（桥包内路径） | 运行前提 |
| --- | --- | --- | --- | --- |
| `scnet` | SCnet (超算互联网) | MD 桥 | `bridges/scnet-acp.mjs` | SCnet 桌面端已安装并登录 |
| `teleagent` | TeleAgent (星辰) | MD 桥 | `bridges/teleagent-acp.mjs` | TeleAgent 桌面端已登录，存在内核与 `.oscrypt-key` |
| `zcode` | ZCode (GLM) | MD 桥 | `bridges/zcode-acp.mjs` | ZCode CLI/桌面端已登录 |
| `doubao` | 豆包 | MD 桥 | `providers/doubao-acp-proxy.mjs` | 豆包 CLI 已登录；旧桥会自动补 `clientInfo` 补丁 |
| `dsh` | DeepSeek Harness | MD 桥 | `providers/dsh-acp-launcher.mjs` | 全局安装 `@deepseek-ai/dsh` |
| `workbuddy` | WorkBuddy 国内版 | MD 桥 | `providers/codebuddy-edition-launcher.mjs cn` | WorkBuddy 已登录 |
| `workbuddyai` | WorkBuddy 国际版 | MD 桥 | `providers/codebuddy-edition-launcher.mjs ai` | WorkBuddy AI 已登录 |
| `raccoon` | 商汤小浣熊 | MD 桥 | `providers/raccoon-acp-launcher.mjs` | 小浣熊桌面端已安装并登录 |
| `qwenwork` | 千问 Work | MD 桥 | `providers/qwenwork-acp.mjs` | 千问 Work 已登录且账号有额度 |
| `deveco` | DevEco Code | 原生封装 | `providers/deveco-acp-launcher.mjs` | DevEco Code CLI 已登录 |
| `antigravity` | Antigravity | 原生封装 | `providers/antigravity-acp-launcher.mjs` | Antigravity CLI (agy) 已登录 |
| `zhipu` | 智谱清言 | UI 桥 | `bridges/zhipu-ui-acp.mjs` | 智谱清言桌面端已登录 |
| `traecnui` | Trae CN SOLO | UI 桥 | `bridges/traecn-ui-acp.mjs` | Trae CN 桌面端已登录 |
| `phanthy` | PhanthyWork | UI 桥 | `bridges/phanthy-ui-acp.py` | PhanthyWork 桌面端已登录 + Python 3.10+ |
| `traecn` | Trae CN（旧版） | MD 桥 | `bridges/trae-cn-acp.mjs` | 默认在跳过列表里，不参与同步 |

> 同步默认只依据内置适配目录与桥包里的脚本：`packDir` 留空时桥目录就是 `~/.alma-bridge-manager/pack`，不存在任何“自动发现 / 扫描磁盘”的行为。只有当你**主动**把 `packDir` 指向一个带 `home/userdata/settings.json` 的 T3Code 目录时，才会优先按其中的 `providerInstances` 生成服务商（方便迁移时覆盖自己新增的非内置桥）。

## 工作原理

1. **本地环境发现**（`lib/discover.mjs`）：只解析桥目录（默认 `~/.alma-bridge-manager/pack`，或手动指定的 `packDir`）、Node/Python 运行时，以及安装内置桥时需要的桌面端位置（SCnet / 小浣熊 / 千问 Work / Trae CN / 智谱清言 / PhanthyWork / ZCode / TeleAgent）。不做 T3Code 目录的自动扫描。
2. **桥安装**（`lib/installer.mjs`）：复制插件自带桥脚本到 `<桥目录>/bridges` 与 `<桥目录>/providers`，并把脚本里出厂的默认路径改写到本机：桌面端位置用探测到的真实安装目录替换；其余 `X:/Users/<任意用户名>` 统一改写为当前用户目录，`X:/T3Code` 统一改写为桥目录；已存在文件默认跳过，`overwrite` 时先备份 `.bak-bridge-manager`。
3. **同步**（`lib/sync.mjs`）：生成目标 ACP 服务商，对比 Alma 现有服务商做 `create / update / keep`；更新时保留已有 `acpEnv` 自定义变量；旧版豆包桥自动打补丁（备份 `.bak-alma`）。
4. **验证**（`lib/verifier.mjs`）：通过 Alma 本地 REST API（`/api/providers/{id}/models/fetch` 与 `/api/threads` + `run-status`）完成握手/模型抓取/真实对话测试，临时会话用完即删。
5. **界面**（`lib/ui-page.mjs` + `main.mjs`）：使用 Alma 文档化的 `window.alma` 面板消息协议与主题 CSS 变量，无任何外部前端依赖。

## 自测与开发

仓库零运行时依赖（纯 ESM），插件代码直接由 Alma 加载：

```bash
npm run check   # node --check 全部脚本
npm test        # 运行 test/selftest.mjs（内置 mock Alma REST：同步/安装/验证/插件激活全流程）
```

目录结构：

```
alma-bridge-manager/
├── manifest.json        # 插件清单（命令/工具/权限/配置）
├── main.mjs             # 插件入口：面板、命令、工具栏、状态栏、工具
├── icon.svg
├── lib/
│   ├── catalog.mjs      # 15 个内置桥适配器定义
│   ├── discover.mjs     # 桥目录 / 运行时 / 桌面端路径探测
│   ├── installer.mjs    # 桥脚本安装与路径改写、豆包补丁
│   ├── sync.mjs         # 桥包/内置目录 → Alma 服务商幂等同步
│   ├── alma-api.mjs     # Alma 本地 REST 客户端
│   ├── verifier.mjs     # 快速验证 + 真实对话深度测试
│   └── ui-page.mjs      # 桥管理面板 HTML/JS
├── bridges/             # 随插件分发 15 个桥/启动器脚本
├── scripts/             # install.ps1 / install.sh
├── test/selftest.mjs    # 无依赖自测（mock REST）
└── .github/workflows/ci.yml
```

## 注意事项

- 桥脚本只是“转接层”，真正的能力仍依赖各桌面端/CLI 的安装与登录态；未登录、无额度、缺少内核等会体现在验证结果里（例如千问 Work `quota.remaining=0`、SCnet 余额不足、Antigravity 未登录）。
- 插件自带桥脚本不依赖 T3Code 存在；但包含桌面端二进制的桥（TeleAgent 内核、豆包 CLI、小浣熊 Desktop、WorkBuddy 等）仍需要用户自行安装并登录对应客户端。想复用已有的 T3Code 目录时，把 `bridgeManager.packDir` 手动指向它即可。
- 同步 **不会删除** Alma 中已有的其他服务商；`team`、`grok`、`traecn` 默认跳过，可在设置里修改。
- 除 `antigravity` 在三机环境都返回 500 外，其余桥的验证与真实对话测试均已通过。

## 发布到官方市场（可选）

1. Fork [yetone/alma-plugins](https://github.com/yetone/alma-plugins)。
2. 把本仓库内容放到 `plugins/alma-bridge-manager/`。
3. 在 `registry.json` 的 `plugins` 数组中加入条目：

```json
{
  "id": "alma-bridge-manager",
  "name": "Bridge Manager",
  "version": "1.0.0",
  "description": "Universal MD/UI ACP bridge manager and agent verifier for Alma",
  "author": { "name": "cuddlesgiggles" },
  "type": ["ui", "tool", "integration", "composite"],
  "tags": ["acp", "bridge", "provider", "agent", "verify"],
  "repository": "https://github.com/cuddlesgiggles/alma-bridge-manager",
  "path": "plugins/alma-bridge-manager",
  "downloads": 0,
  "rating": 0,
  "featured": false
}
```

4. 提 PR 即可。

## License

MIT
