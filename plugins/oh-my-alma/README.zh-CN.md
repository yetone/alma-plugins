<p align="center">
  <img src="./assets/icon.png" alt="OhMyAlma 图标" width="128" height="128" />
</p>

<h1 align="center">OhMyAlma</h1>

<p align="center">
  <strong>为 Alma 打造的本地优先 AI Token 用量、实时速率与费用监控 —— 外加 16 套精调并通过 WCAG 校验的主题。</strong><br/>
  <sub>Alma 原生 + Claude Code · Codex · Antigravity · Gemini CLI · Pi Agent · 自定义本地目录</sub>
</p>

<p align="center">
  <img alt="简体中文" src="https://img.shields.io/badge/简体中文-8b5cf6?style=flat-square" />
  <a href="./README.md"><img alt="English" src="https://img.shields.io/badge/English-2563eb?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square" /></a>
  <img alt="Alma plugin" src="https://img.shields.io/badge/Alma-plugin-0f59a4?style=flat-square" />
  <img alt="Themes" src="https://img.shields.io/badge/themes-16-126e82?style=flat-square" />
  <img alt="Runtime deps" src="https://img.shields.io/badge/runtime%20deps-0-brightgreen?style=flat-square" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-node%3Atest-1a6840?style=flat-square" />
</p>

> [English](./README.md) | **简体中文**

---

## 为什么选 OhMyAlma？

Alma 跑 AI Agent 很顺手，但想知道「今天烧了多少 Token、速度多快、花了多少钱」往往要自己翻 SQLite。
**OhMyAlma** 把一块实时、纯本地的仪表盘装进 Alma，全程不联网也能用。

- 🔍 **一个面板看全部本地来源**：Alma 自己的 `chat_threads.db`（主对话 **与** 后台辅助消耗），
  再加上 Claude Code、Codex CLI、Antigravity、Gemini CLI、Pi Agent 以及任意自定义本地目录。
- 🛡️ **天生 WAL 安全**：Alma 数据库由**独立只读 OS 子进程**扫描，绝不在宿主进程内打开，
  不干扰 SQLite WAL/SHM 锁，会话照常工作。
- 🎨 **16 套主题，双通道接入 Alma**：6 套中国风「墨观 Inkstone」+ 10 套「折纸玻璃 Texzi Origami Glass」，
  每套都带完整 25 槽语义色、Base46 语法配色与 3 色彩带，并受自动化 **WCAG 2.1 对比度门禁**约束。
- 🔒 **隐私优先、零运行时依赖**：不读 API Key、不读对话内容、不上报遥测、不上传任何数据。

## 核心能力

### 📊 统一本地用量分析

| 数据源 | 读取内容 | 说明 |
| --- | --- | --- |
| **Alma** | `usage_records`、`aux_usage_records`、`model_capabilities_cache`、`provider_models_cache`、`providers` | 只读、独立子进程、`rowid` 增量游标、5 维 Token 拆分、`is_generating` 活跃水位 |
| **Claude Code** | 本地 JSONL 会话记录 | 可用 `CLAUDE_CONFIG_DIR` 指定 |
| **Codex CLI** | 本地会话日志 | 可用 `CODEX_HOME` 指定 |
| **Antigravity** | 本地 SQLite 用量统计 | **仅本地只读统计，无 Auth、无反代、不联网** |
| **Gemini CLI** | 本地会话文件 | — |
| **Pi Agent** | 本地会话文件 | — |
| **额外目录** | 自定义本地目录 | 设置里每行一个路径 |

- **实时视图**：tokens/sec、当前生成状态、上下文水位（黄灯 / 红灯阈值）、今日花费、按模型拆分。
- **定价优先级**：`用户自定义单价` → `Alma 宿主定价（capabilities.pricing）` →
  `在线同步缓存（LiteLLM / models.dev）` → `内置快照` → `模糊匹配`。
- **ACP 防重**：已被本地 CLI 源覆盖的记录会通过动态 ACP 映射去重（仅针对真实存在且启用的本地 CLI 源）。
- **Alma 原生融合**：面板跟随 Alma `--alma-*` 主题变量，配置存在 Alma 设置里，支持状态栏项、预算条、
  上下文预警与快速主题切换。

### 🧱 WAL 安全扫描架构

```
Alma 宿主进程（Node）                  独立只读子进程（spawn）
┌───────────────────────────┐           ┌────────────────────────────────────┐
│ 仅 statSync() 取签名       │  spawn →  │ PRAGMA query_only = ON             │
│ 单飞合流（single-flight）  │  stdin →  │ PRAGMA busy_timeout = 2000         │
│ 8s 超时 + 失败保留缓存     │  ← stdout │ rowid 游标查询 + JSON 裁切回传      │
│ dispose() 回收             │           │ exit                               │
└───────────────────────────┘           └────────────────────────────────────┘
```

- 不用 `worker_threads`（共享 PID，仍会释放 POSIX 锁）、不用 `immutable=1`（读不到未 checkpoint 的 WAL 写入）、
  不用 `execFileSync` / `spawnSync`（会卡住 Alma 事件循环）。
- `src/sqlite-compat.mjs` 内的守卫会禁止宿主进程打开 `chat_threads.db`，只有子进程被放行。
- 子进程超时或失败时保留上一次有效快照，绝不抛未捕获异常。

### 🎨 内置 16 套主题

所有主题同时接入 Alma 的两条通道：

- `custom-themes`（Base46）—— 语法高亮、终端 ANSI、随系统明暗切换。
- `plugin-themes` —— 25 个语义槽（`background`、`card`、`popover`、`input`、`sidebar*`、
  `chatUserBg`、`border`、`ring`、`muted` / `mutedForeground` …），浅色深色都有真正的多阶表面。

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

- **墨观 Inkstone**（6 套，方角）：中国传统色，10 级表面层次，「红做记号、青做动作」（朱红留给关键字 / 错误 / 标签，
  交互蓝青用于按钮、焦点与选中态）。
- **折纸玻璃 Origami Glass**（10 套，5 色系 × 浅 / 深，圆角）：分层玻璃质感，带标志性 3 段彩带预览。
- **WCAG 2.1 门禁**：正文 ≥ 7.0:1；弱化文字、主按钮、行内代码、语法配色与语义槽 ≥ 4.5:1，全部在 `npm test` 中强制校验。

## 安装

### 1. Alma 插件商店（推荐）

在 Alma 插件市场搜索 **OhMyAlma**，点击安装即可。

### 2. 通过 GitHub 地址直装

Alma 中打开 *插件 → 从 URL 安装*，粘贴：

```
https://github.com/wahaha1024/OhMyAlma
```

Alma 会下载仓库并直接用内置 `bun` 加载 `main.ts`。

### 3. 本地开发

```bash
git clone https://github.com/wahaha1024/OhMyAlma.git
cd OhMyAlma
npm test          # 离线测试套件（不依赖真实数据）
npm run sync      # 复制到 ~/.config/alma/plugins/oh-my-alma 并热重载 Alma
```

> `npm run sync` 会复制除 `.git`、`.github`、`node_modules`、`tests` 外的全部文件，然后调用
> `POST http://127.0.0.1:23001/api/plugins/refresh`。

## 命令列表

| 命令 ID | 名称 | 作用 |
| --- | --- | --- |
| `oh-my-alma.openPanel` | 打开 / 切换用量面板 | 打开仪表盘（概览 / 监控 / 明细 / 实时 / 设置） |
| `oh-my-alma.refresh` | 立即刷新 Token 数据 | 带原生进度提示的全量重扫 |
| `oh-my-alma.copyTodaySummary` | 复制今日摘要 | 复制今日用量与费用摘要（面板未打开时降级为可选中弹窗） |
| `oh-my-alma.switchInkstoneTheme` | 快速切换主题 | 原生 QuickPick 选择 16 套主题并增量同步 |
| `oh-my-alma.syncInkstoneThemes` | 同步全部 16 套主题 | 二次确认后安全合并写入 Alma 自定义主题库 |

## 设置项一览

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `defaultView` | `overview` | `overview` / `monitor` / `breakdown` / `live` / `settings` |
| `defaultRange` | `7d` | `today` / `7d` / `30d` / `month` / `90d` / `all` |
| `currency`, `usdToCny` | `USD`, `7.25` | 显示货币与汇率 |
| `refreshSec` | `60` | 自动刷新间隔（秒，0 为关闭） |
| `contextWarnK`, `contextDangerK` | `400`, `500` | 上下文黄灯 / 红灯阈值（k tokens） |
| `enableAlma`, `includeAlmaAux`, `dedupeAlmaAcp` | `true` | Alma 原生源、后台辅助消耗、ACP 防重 |
| `almaDbPath` | `""` | 自定义 `chat_threads.db` 路径（留空自动探测） |
| `enableClaude`, `enableCodex`, `enableAntigravity`, `enableGemini`, `enablePi` | `true` | 各数据源开关 |
| `claudeDir`, `codexDir`, `extraFolders` | `""` | 自定义配置目录 / 额外本地目录（每行一个） |
| `showBudgetStrip`, `dailyBudgetUsd`, `monthlyBudgetUsd` | `false`, `0`, `0` | 预算条与每日 / 每月预警 |

## 权限说明（最小化，共 12 项）

每项权限都有真实调用点，没有冗余。

| 权限 | 用途 |
| --- | --- |
| `notifications` | 刷新完成、主题切换与预警提示 |
| `filesystem:read` | 读取本地 AI CLI 记录与用量文件 |
| `filesystem:write` | 写入插件本地缓存 / 状态文件 |
| `network:fetch` | 可选的在线定价同步（LiteLLM / models.dev），绝不上传数据 |
| `network:localhost` | 调用 Alma 本机 API（`127.0.0.1:23001`）做主题同步 |
| `settings:read` | 读取 Alma 设置与插件配置 |
| `settings:write` | 从面板更新插件配置 |
| `chat:read` | 读取当前会话用于上下文水位状态栏 |
| `chat:write` | 检测到费用异常时创建诊断会话 |
| `system:openExternal` | 在访达中打开工作区目录 |
| `ui:webview` | 渲染插件面板 |
| `process:spawn` | 拉起隔离的只读子进程查询 `chat_threads.db` |

未申请：`tools:register`、`clipboard:write`。

## 隐私与安全

- **数据全部留在本机**：无遥测、无统计上报、无远程上传。
- **不读取 API Key 或凭证列**：只查询用量 / Token / 费用行与非敏感模型元信息。
- **不含 Antigravity Auth 或反代**：Antigravity 支持仅为本地只读用量统计。
- **不做 SSH 远程采集**：OpenCode 用量通过 Alma 的 `opencode-acp` 桥接记录计数，不单独直读其本地库。

## 实测性能

本机实测环境：macOS 15.8（x86_64）/ Node 26.15.1。实际耗时随数据库与会话文件体积变化，关键是不阻塞 Alma 事件循环。

| 场景 | 实测结果 |
| --- | --- |
| 真实 26 MB `chat_threads.db` 全量扫描（23 条主记录 + 1,426 条辅助记录，含独立子进程启动） | **176 ms** |
| 数据库未变化时的增量刷新（宿主侧仅 `statSync` 签名，不拉起子进程） | **0.2 ms** |
| 离线测试套件：19 项测试（含临时 SQLite Fixture 与 WCAG 门禁） | **约 1.4 s** |
| 单文件打包：`bun build main.ts`（14 个模块） | **222.9 KB**，约 11 ms |
| WCAG 2.1 审计：全部 16 套主题 × 25 个语义槽 | 约 2.5 ms |

## 开发与测试

```bash
npm test
```

离线测试套件（Node 内置 test runner + 临时 SQLite Fixture）覆盖：

- Manifest 结构、最小权限清单、主题派生无漂移、25 个语义槽完整。
- 16 套主题的 WCAG 2.1 对比度门禁。
- WAL/SHM 不分裂回归、PID 隔离（`workerPid !== hostPid`）、并发 `force: true` 单飞、超时 / 失败降级与 `dispose()` 清理。
- 定价优先级、增量游标、ACP 防重、活跃会话水位。
- 发布门禁：`manifest.json` / `package.json` / `CHANGELOG.md` 版本一致、必需元数据字段、无旧品牌资产、无私人绝对路径。

项目结构、硬性规则与新增主题步骤见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

## 致谢与许可

- **折纸玻璃 Origami Glass** 色板改编自 [AiurArtanis/texzi-origami-orca](https://github.com/AiurArtanis/texzi-origami-orca)
  （MIT，Copyright (c) 2026 AiurArtanis (Texzi)），其设计系统位于
  [AiurArtanis/texzi](https://github.com/AiurArtanis/texzi)。
- **墨观 Inkstone** 层次设计参考 [Konata9/inkstone](https://github.com/Konata9/inkstone)（MIT）。
- 完整第三方声明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。
- OhMyAlma 本体以 [MIT License](./LICENSE) 授权，Copyright (c) 2026 wahaha1024。

---

<p align="center"><sub>为 Alma 社区用心打造 · 如果 OhMyAlma 帮你省下了一笔意外账单，点个 ⭐ 让更多人看到它。</sub></p>
