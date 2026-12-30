<p align="center">
  <img src="./assets/icon.png" alt="OhMyAlma 图标" width="112" height="112" />
</p>

<h1 align="center">OhMyAlma</h1>

<p align="center">
  <strong>Alma 全能本地控制台：Token 用量与费用监控 · 一键节能模式 · 定时巡检 · 16 套精调主题</strong><br/>
  <sub>纯本地只读 · 零运行时依赖 · 仅 12 项最小权限 · Alma 原生 + Claude Code · Codex · Antigravity · Gemini CLI · Pi Agent</sub>
</p>

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-v1.2.0-126e82?style=flat-square" />
  <img alt="简体中文" src="https://img.shields.io/badge/简体中文-8b5cf6?style=flat-square" />
  <a href="./README.md"><img alt="English" src="https://img.shields.io/badge/English-2563eb?style=flat-square" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green?style=flat-square" /></a>
  <img alt="Themes" src="https://img.shields.io/badge/themes-16%20WCAG-126e82?style=flat-square" />
  <img alt="Permissions" src="https://img.shields.io/badge/permissions-12%20minimal-0f59a4?style=flat-square" />
  <img alt="Runtime deps" src="https://img.shields.io/badge/runtime%20deps-0-brightgreen?style=flat-square" />
  <img alt="Tests" src="https://img.shields.io/badge/tests-59%20passing-1a6840?style=flat-square" />
</p>

<p align="center">
  <a href="#-v120-核心亮点">核心亮点</a> ·
  <a href="#-功能tab一键节能与定时巡检">节能与巡检</a> ·
  <a href="#-16-套内置主题">16 套主题</a> ·
  <a href="#-安装">快速安装</a> ·
  <a href="#-技术架构与安全细节">技术与权限</a>
</p>

<p align="center">
  <img src="./assets/screenshots/hero-overview.png" alt="OhMyAlma 玄墨深色与青瓷浅色双主题主界面预览（脱敏演示数据）" width="100%" />
  <br/>
  <sub>玄墨深色（左）与青瓷浅色（右）双主题对照 · 使用脱敏演示数据渲染</sub>
</p>

> [English](./README.md) | **简体中文**

---

## ✨ v1.2.0 核心亮点

| | |
| :--- | :--- |
| **⚡ 一键节能模式（「功能」Tab）**<br/>大圆形电源开关批量切换全队 Bot 到低成本模型；退出时按快照无损还原，支持正常态模型反显与漂移校验。 | **🛰 定时巡检（`room-watchdog`）**<br/>零 LLM Token 空转消耗，已并入主插件（递归 `setTimeout`）。提供运行五态、一键启停、立即巡检、房间多选与实时日志。 |
| **📊 统一监控 & herdr 逐轮卡片**<br/>聚合 Alma（主对话 + 辅助消耗）与 5 大本地 CLI 源；在「实时」Tab 自动识别 herdr 会话，渲染 9 项逐轮用量卡片，支持 `↗` 深链跳转。 | **🎨 16 套 WCAG 2.1 主题**<br/>6 套中国传统色「墨观 Inkstone」+ 10 套「折纸玻璃 Origami Glass」，双通道接入 Alma，内置自动化对比度门禁。 |

---

## ⚡ 「功能」Tab：一键节能与定时巡检

顶部第三个主 Tab **「功能」**（`data-tab="modes"` 兼容保留）集中收口了成本控制与多 Bot 协作巡检两大新能力——全程复用既有权限，**`manifest.json` 仍维持 12 项最小权限**。

<p align="center">
  <img src="./assets/screenshots/functions-tab.png" alt="OhMyAlma 功能页：一键节能模式与定时巡检双拼预览" width="100%" />
  <br/>
  <sub>「功能」Tab 预览：左侧一键节能模式与正常态模型反显，右侧 room-watchdog 定时巡检与房间多选（脱敏演示数据）</sub>
</p>

### 1. 一键节能模式

- **大圆形电源开关**：88–96 px，在 `square` 方正主题下仍保持正圆，配三态胶囊（已开启 / 未开启 / 部分匹配）与防重入 busy 保护。
- **共享配置，无硬编码**：与 `green` 技能共享 `~/.config/alma/skills/green/config.json`（v1 结构不变），不 spawn shell、不依赖 `green.sh`、不硬编码 bot slug。
- **正常态模型反显**：设置弹窗列出全部机器人（含 `@alma`）的**正常（非节能）态模型**（取自 `restore.bots` 快照，缺失时用 `/api/bots` 兜底）；若快照与宿主实际不一致会标出漂移并提供「从 Alma 同步」。
- **原子安全写入**：`tmp + rename` 原子写盘，JSON 损坏直接拒绝；`off` 态保存仅写盘，`on` 态保存带 `applyIfActive` 立即通过 Alma 本地 API 生效并回读刷新。

### 2. 定时巡检（`room-watchdog`）

- **已并入主插件**：`room-watchdog.py` 随仓库发布并通过 `context.extensionPath` 定位（避开 `bun build` 后 `import.meta.url` 指向 `plugin-cache/` 的陷阱），不再需要独立插件目录。
- **零硬编码、零 Token 空转**：默认每 120 秒递归 `setTimeout` 巡检（启动后 15 秒首轮，单轮 90 秒超时先 `SIGTERM` 后 `SIGKILL`），不调用 LLM。`python3` 按 `ROOM_WATCHDOG_PYTHON` → `/usr/bin/python3`、`/opt/homebrew/bin/python3`、`/usr/local/bin/python3`、`~/.local/bin/python3` → `python3` 兜底。
- **可视化设置弹窗**：齿轮按钮支持 4 个参数——巡检间隔（秒，30–3600）、静默判定阈值（分钟，1–1440）、唤醒冷却（分钟，0–1440）、每批最多唤醒（1–10）；以及**群聊房间多选列表**（默认全选 `rooms: []`）和「巡检范围」绝对路径多行文本框。保存后立即重排定时器，**无需重启 Alma**。
- **旧 LaunchAgent 防双跑提醒**：若检测到 `~/Library/LaunchAgents/com.alma.room-watchdog.plist` 仍在磁盘，卡片自动亮起 warn 徽标与提示行。

<details>
<summary>展开查看 room-watchdog 环境变量、房间白名单与共享契约</summary>

- **环境变量注入**：`WATCHDOG_SCOPE_ROOTS`（`:` 分隔绝对路径；留空不过滤并记 `warn`）、`WATCHDOG_ROOM_IDS`（逗号分隔；留空遍历全部群聊房间）、`WATCHDOG_ALMA_API`、`WATCHDOG_NATIVE_LOG`（非 macOS 跳过）、`WATCHDOG_ALMA_DB`；`alma` 二进制通过 `shutil.which("alma")` 兜底 `~/.local/bin/alma`。
- **群聊白名单**：仅巡检 `mode === "group" && members.length >= 2` 的房间；私聊/空成员/未知模式记日志跳过。若选中房间全被过滤则打 `warn` 并写入快照（退出码仍为 0）；`/api/rooms` 失败且无选中项时记 error 并 `exit 1`。
- **共享文件与 RPC**：状态快照写入 `~/.config/alma/room-watchdog-plugin-state.json`（含 `targetRooms: {mode, count, targets, skipped} | null`），配置文件为 `~/.config/alma/room-watchdog-config.json`（优先级：配置文件 > 环境变量 > 默认值），日志在 `~/.config/alma/logs/room-watchdog-plugin.log` 与 `room-watchdog.log`。暴露 RPC：`watchdog.status` / `toggle` / `runNow` / `saveConfig` / `openLog` / `rooms`。

</details>

---

## 📊 统一本地用量分析与实时视图

- **全来源聚合**：Alma 自身 `chat_threads.db`（主对话 **与** 后台辅助消耗）+ Claude Code、Codex CLI、Antigravity、Gemini CLI、Pi Agent 与任意自定义本地目录。
- **实时视图与 herdr 逐轮用量**：实时 tokens/sec、生成状态、单步真实上下文水位（与 Alma 原生 `/api/threads/:id/context-usage` 对齐，正常态折叠为单行摘要，超黄/红灯自动展开置顶）；自动识别 herdr 会话，复刻 **逐轮 9 项用量卡片**（输入、输出、缓存读取、缓存命中率、总 Token、TTFT、耗时、均速/峰值速度与费用）。
- **活跃上下文行跳转**：点击行右侧 `↗` 真正跳转——Alma 会话走 `alma://thread/<id>` 深链（macOS 经 detached `open` 子进程唤起，其他平台回退 `context.ui.openExternal`），非 Alma 会话打开其工作目录；失败时通过 toast 展示真实退出码/原因。
- **定价优先级**：`用户自定义单价` → `Alma 宿主定价（capabilities.pricing）` → `在线同步缓存（LiteLLM / models.dev）` → `内置快照` → `模糊匹配`。
- **ACP 防重**：仅针对真实存在且启用的本地 CLI 源动态映射去重。

---

## 🎨 16 套内置主题

所有主题均通过 **`custom-themes`（Base46）** 与 **`plugin-themes`（25 语义槽）** 双通道接入 Alma，自动跟随宿主 `square` 方角与字体设置，并由自动化 **WCAG 2.1 对比度门禁**护航（正文 ≥ 7.0:1，其余语义槽 ≥ 4.5:1）。

<p align="center">
  <img src="./assets/screenshots/themes-palette.png" alt="OhMyAlma 16 套内置主题真实色板预览" width="100%" />
  <br/>
  <sub>色值直接读取自 <code>src/themes.mjs</code>：上排 6 套墨观 Inkstone（方角），其余 10 套折纸玻璃 Origami Glass（圆角）</sub>
</p>

<details>
<summary>展开查看全部 16 套主题色值对照表与面板色板规范</summary>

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

- **面板色板**：统一使用 OKLCH 8 色低饱和多色相分类色板（`C=0.09`、45° 等距色相，浅色 `#904D49 / #AC7F49 / #626927 / #549A76 / #00717C / #5E8DBE / #675891 / #AE739A`，深色 `#CA827C / #EABA83 / #969F5D / #8FD7B0 / #49A8B3 / #97C9FD / #9C8DCA / #ECAED7`，最小 Lab ΔE76 为 `25.07 / 26.01`）；语义成功色 `--ok #065F46` 与分类玉绿互不串味。
- **图标体系**：Lucide 风格 24 网格线性描边（`stroke-width 2`、round 端点）；`assets/icon.svg` 为 `currentColor` 主题自适应矢量（与工具栏 `TOOLBAR_ICON_SVG` 同源），`assets/icon.png` 为 512×512 透明底单色茶青墨色（`#4B8288`）。
- **字体缩放与宽屏排版**：全局字号缩放（`A-/A/A+`）位于「设置 → 1. 外观与语言」；宽屏下趋势图与排行自动双列并排。

</details>

---

## 📦 安装

### 1. Alma 插件商店（推荐）

在 Alma 插件市场搜索 **OhMyAlma**，点击安装即可。

### 2. 通过 GitHub 地址直装

Alma 中打开 *插件 → 从 URL 安装*，粘贴：

```text
https://github.com/wahaha1024/OhMyAlma
```

Alma 会下载仓库并直接用内置 `bun` 加载 `main.ts`。

### 3. 本地开发

```bash
git clone https://github.com/wahaha1024/OhMyAlma.git
cd OhMyAlma
npm test          # 离线测试套件（59 项，不依赖真实数据）
npm run sync      # 复制到 ~/.config/alma/plugins/oh-my-alma 并热重载 Alma
```

> `npm run sync` 会复制除 `.git`、`.github`、`node_modules`、`tests` 外的全部文件，然后调用 `POST http://127.0.0.1:23001/api/plugins/refresh`。

---

## 🛡 技术架构与安全细节

<details>
<summary><b>数据源明细表</b></summary>

| 数据源 | 读取内容 | 说明 |
| --- | --- | --- |
| **Alma** | `usage_records`、`aux_usage_records`、`model_capabilities_cache`、`provider_models_cache`、`providers` | 只读、独立子进程、`rowid` 增量游标、5 维 Token 拆分、`is_generating` 活跃水位 |
| **Claude Code** | 本地 JSONL 会话记录 | 可用 `CLAUDE_CONFIG_DIR` 指定 |
| **Codex CLI** | 本地会话日志 | 可用 `CODEX_HOME` 指定 |
| **Antigravity** | 本地 SQLite 用量统计 | **仅本地只读统计，无 Auth、无反代、不联网** |
| **Gemini CLI** | 本地会话文件 | — |
| **Pi Agent** | 本地会话文件 | — |
| **额外目录** | 自定义本地目录 | 设置里每行一个路径 |

</details>

<details>
<summary><b>WAL 安全扫描架构</b></summary>

```text
Alma 宿主进程（Node）                  独立只读子进程（spawn）
┌───────────────────────────┐           ┌────────────────────────────────────┐
│ 仅 statSync() 取签名       │  spawn →  │ PRAGMA query_only = ON             │
│ 单飞合流（single-flight）  │  stdin →  │ PRAGMA busy_timeout = 2000         │
│ 8s 超时 + 失败保留缓存     │  ← stdout │ rowid 游标查询 + JSON 裁切回传      │
│ dispose() 回收             │           │ exit                               │
└───────────────────────────┘           └────────────────────────────────────┘
```

- 不用 `worker_threads`（共享 PID，仍会释放 POSIX 锁）、不用 `immutable=1`（读不到未 checkpoint 的 WAL 写入）、不用 `execFileSync` / `spawnSync`（会卡住 Alma 事件循环）。
- `src/sqlite-compat.mjs` 内的守卫会禁止宿主进程打开 `chat_threads.db`，只有子进程被放行。
- 子进程超时或失败时保留上一次有效快照，绝不抛未捕获异常。

</details>

<details>
<summary><b>命令列表与设置项一览</b></summary>

| 命令 ID | 名称 | 作用 |
| --- | --- | --- |
| `oh-my-alma.openPanel` | 打开 / 切换用量面板 | 打开仪表盘（概览 / 监控 / 明细 / 实时 / 功能 / 设置） |
| `oh-my-alma.refresh` | 立即刷新 Token 数据 | 带原生进度提示的全量重扫 |
| `oh-my-alma.copyTodaySummary` | 复制今日摘要 | 复制今日用量与费用摘要（面板未打开时降级为可选中弹窗） |
| `oh-my-alma.switchInkstoneTheme` | 快速切换主题 | 原生 QuickPick 选择 16 套主题并增量同步 |
| `oh-my-alma.syncInkstoneThemes` | 同步全部 16 套主题 | 二次确认后安全合并写入 Alma 自定义主题库 |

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

</details>

<details>
<summary><b>权限说明（最小化，共 12 项）</b></summary>

每项权限都有真实调用点，没有冗余。未申请：`tools:register`、`clipboard:write`。

| 权限 | 用途 |
| --- | --- |
| `notifications` | 刷新完成、主题切换与预警提示 |
| `filesystem:read` | 读取本地 AI CLI 记录与用量文件 |
| `filesystem:write` | 写入插件本地缓存 / 状态文件 |
| `network:fetch` | 可选的在线定价同步（LiteLLM / models.dev），绝不上传数据 |
| `network:localhost` | 调用 Alma 本机 API（`127.0.0.1:23001`）做主题同步、原生会话上下文口径校准及只读 herdr 会话/轮次元信息查询 |
| `settings:read` | 读取 Alma 设置与插件配置 |
| `settings:write` | 从面板更新插件配置 |
| `chat:read` | 读取当前会话用于上下文水位状态栏 |
| `chat:write` | 检测到费用异常时创建诊断会话 |
| `system:openExternal` | 非 macOS 平台唤起系统 URL / 打开目录（macOS 走 `process:spawn` 的 `open`） |
| `ui:webview` | 渲染插件面板 |
| `process:spawn` | 拉起隔离的只读子进程查询 `chat_threads.db` 与定时巡检脚本 |

</details>

<details>
<summary><b>隐私与安全、实测性能</b></summary>

- **数据全部留在本机**：无遥测、无统计上报、无远程上传。
- **不读取 API Key 或凭证列**：只查询用量 / Token / 费用行与非敏感模型元信息。
- **不含 Antigravity Auth 或反代**：Antigravity 支持仅为本地只读用量统计。
- **不做 SSH 远程采集**：OpenCode 用量通过 Alma 的 `opencode-acp` 桥接记录计数，不单独直读其本地库。

| 场景 | 实测结果 |
| --- | --- |
| 真实 26 MB `chat_threads.db` 全量扫描（23 条主记录 + 1,426 条辅助记录，含子进程启动） | **176 ms** |
| 数据库未变化时的增量刷新（宿主侧仅 `statSync` 签名） | **0.2 ms** |
| 离线测试套件（v1.2.0：**59 项测试**，含 SQLite Fixture、watchdog、herdr 解析与 WCAG 门禁） | **约 2.1 s** |
| 单文件打包：`bun build main.ts`（v1.2.0） | **约 320 KB** |
| WCAG 2.1 审计：全部 16 套主题 × 25 个语义槽 | 约 2.5 ms |

> 扫描耗时测于 macOS 15.8（x86_64）/ Node 26.15.1；测试与打包数据对应 v1.2.0 签发复跑。

</details>

---

## 致谢与许可

- **折纸玻璃 Origami Glass** 色板改编自 [AiurArtanis/texzi-origami-orca](https://github.com/AiurArtanis/texzi-origami-orca)（MIT，Copyright (c) 2026 AiurArtanis (Texzi)），设计系统位于 [AiurArtanis/texzi](https://github.com/AiurArtanis/texzi)。
- **墨观 Inkstone** 层次设计参考 [Konata9/inkstone](https://github.com/Konata9/inkstone)（MIT）。
- 完整第三方声明见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)；项目结构与贡献规范见 [CONTRIBUTING.md](./CONTRIBUTING.md)。
- OhMyAlma 本体以 [MIT License](./LICENSE) 授权，Copyright (c) 2026 wahaha1024。

<p align="center"><sub>为 Alma 社区用心打造 · 如果 OhMyAlma 帮你省下了一笔意外账单，点个 ⭐ 让更多人看到它。</sub></p>

[![Powered by Alma](https://alma.now/badge.svg)](https://alma.now)
