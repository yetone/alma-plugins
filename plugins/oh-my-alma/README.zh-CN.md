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

- **实时视图与 herdr 逐轮用量**：实时 tokens/sec、当前生成状态、单步真实上下文水位（与 Alma 原生 `/api/threads/:id/context-usage` 口径对齐，支持黄灯 / 红灯阈值）、今日花费、按模型拆分；在「实时」Tab 内**自动识别 Alma / herdr / CLI 会话**，为 Claude Code 与 Antigravity 的 herdr 会话复刻 Alma 同款**逐轮 9 项用量卡片**（输入、输出、缓存读取、缓存命中率、总 Token、TTFT、耗时、均速/峰值速度，另附费用），严格只读本地日志且零新增权限。
- **活跃上下文行跳转**：活跃上下文行右侧的 `↗` 按钮现在会真正跳转——Alma 会话走 `alma://thread/<id>` 深链（macOS 用 detached `open` 子进程唤起，因为插件宿主的 `ui.openExternal` 在内置 headless server 里是空壳；其他平台回退 `context.ui.openExternal`），非 Alma 会话（Claude Code / Codex 等）则在访达 / 系统文件管理器中打开其工作目录。跳转失败时把真实原因（`open` 退出码、stderr、errno）通过 toast 提示出来，不再静默降级成「只复制路径」；会话已删除或目录不存在时也带明确原因走下一步回退。
- **定价优先级**：`用户自定义单价` → `Alma 宿主定价（capabilities.pricing）` →
  `在线同步缓存（LiteLLM / models.dev）` → `内置快照` → `模糊匹配`。
- **ACP 防重**：已被本地 CLI 源覆盖的记录会通过动态 ACP 映射去重（仅针对真实存在且启用的本地 CLI 源）。
- **Alma 原生视觉与新图标**：面板全面对齐 Alma 扁平细描边表面体系与 10 个 `--alma-*` 语义变量（无底色偏色，兼容全部浅深/墨观/折纸玻璃主题），并自动跟随宿主当前主题的 `square` 方角与 `font` 字体；下拉、日期输入、复选框与分段选中态等原生控件统一扁平化为 1px 发丝边与主题感知自绘箭头，浮层改实色卡面（去掉系统高光/投影与毛玻璃），卡片与浮层保留 `--card-radius: 8px` 圆角（方正主题下控件仍直角）；KPI 卡片采用紧凑字号阶梯与 `tabular-nums` 等宽数字、标题不截断，语义成功/告警色达 WCAG AA 对比度；图标统一为 Lucide 风格 24 网格线性描边（`stroke-width 2`、round 端点，仪表弧 + 对称脉冲），面板内区块与 KPI 图标全为纯线条、去掉色块底片（KPI 按语义选型：总 Tokens 叠币、预估费用钞票、总请求数纸飞机、缓存命中靶心、Token 构成饼图、用量趋势上升折线箭头、近 26 周活跃度 2×2 热力格），全部数据色（KPI 指标、模型/来源配色、趋势渐变、Token 构成、热力色阶与 `--mon-*` 系列）统一收进 OKLCH 8 色低饱和多色相色板（同色度 `C=0.09`、45° 等距色相、双档明度交错），覆盖赭红、琥珀、苔橄榄、玉绿、青碧、晴蓝、紫苏、胭脂 8 个色相（浅色 `#904D49 / #AC7F49 / #626927 / #549A76 / #00717C / #5E8DBE / #675891 / #AE739A`，深色 `#CA827C / #EABA83 / #969F5D / #8FD7B0 / #49A8B3 / #97C9FD / #9C8DCA / #ECAED7`）；相邻色相 43.8–46.8°，全 28 对最小 Lab ΔE76 为 25.07 / 26.01；浅色对白底 ≥3.35:1（对 `#F4F5F7` ≥3.07:1），深色对 `#161B24` ≥5.75:1（对 `#1E2530` ≥5.13:1），语义成功色 `--ok #065F46` 与分类玉绿互不串味。映射规则：KPI 四卡各占一色相（总 Tokens 紫苏、预估费用琥珀、总请求数青碧、缓存命中玉绿）；Token 构成复用独立的 `--mon-fresh/write/read/out/think`（晴蓝 / 琥珀 / 玉绿 / 赭红 / 胭脂）；模型系列按 `SERIES_ORDER=[0,5,2,7,4,1,6,3]` 暖冷交错加 `fnv1a` 起始旋转、ΔE 25 阈值避撞，品牌色仅用于「来源」维度；活跃上下文水位按会话键分色（`--ctx-c`），warn/danger 语义改由卡片边框/徽标/数值承载，不再压平整条水位；热力色阶 `--hm-0..4` 走绿色渐阶（浅 `#E7EBF0 → #5C8F62`，深 `#1E2530 → #8ABF90`）；`assets/icon.svg` 为 `currentColor` 主题自适应矢量（与工具栏图标 `TOOLBAR_ICON_SVG` 同源），`assets/icon.png` 为 512×512 透明底、单一马卡龙茶青墨色（`#4B8288`，白底 4.3:1 / 深底 4.2:1）。趋势图与下方排行采用逐键同源分色；活跃上下文水位在正常态默认折叠为单行摘要，达到黄/红灯阈值自动展开置顶；全局面板字号缩放（`A-/A/A+`）放在「设置 → 1. 外观与语言」，宽屏下趋势图与排行自动双列并排。支持状态栏项、预算条、上下文预警与快速主题切换。

### ⚡ 节能模式（「功能」Tab）

顶部第三个主 Tab「功能」（`data-tab="modes"` 保持不变以兼容旧版，位于「概览 / 实时」右侧）提供一键把所有机器人
降级到低成本模型的能力，与 `green` 技能共享同一份配置文件
（`~/.config/alma/skills/green/config.json`，v1 结构不变）：不 spawn shell、不依赖 `green.sh`、
也不硬编码 bot slug。

- **界面**：一个大圆形电源开关（88–96 px，在 `square` 方正主题下仍保持正圆）+ 状态胶囊
  （已开启 / 未开启 / 部分匹配）+ 设置按钮弹窗（按 Alma 自有的 `/api/models` + `/api/providers`
  目录生成每 bot 可选模型，并遵守各模型合法的 `reasoningLevels`），下方扁平列表实时显示
  **每个机器人当前实际使用的模型**，开关或保存后自动回读刷新。
- **三态判定**：`on` / `off` / `partial` 只在**可切换**的机器人上计算（`green` 目标与 `restore`
  目标不同的才算），因此节能与常态本就是同一模型的固定 bot 不会把空闲状态误判成 `partial`。
- **安全写入**：配置原子写（tmp + rename）；JSON 损坏时直接拒绝并不覆写原文件；开启时把当前每
  bot 模型快照进 `restore.bots`，且不覆写已有 restore 记录。
- **应用语义**：`off` 态保存只写盘不打断运行态；`on` 态保存带 `applyIfActive`，写盘后立即通过
  Alma 本地 API 生效（`PUT /api/bots/:slug`、`PUT /api/settings` 的 `chat` 段浅合并），随后回读
  状态保证列表与真实模型一致；切换/保存期间有 busy 标记防重入。
- **正常态反显**：设置弹窗列出全部机器人（含 `@alma`）在**正常（非节能）状态**下的模型，取自
  `restore.bots` 快照；快照缺失时用 `/api/bots` 当前模型兜底，快照与 Alma 实际不一致时标出漂移并
  提供「从 Alma 同步」；保存写回快照，`off` 态下同时通过 `PUT /api/bots/:slug` 同步到 Alma，面板
  与 Alma 设置保持一致。
- **零新增权限**：全程复用既有 `network:localhost` 与 `filesystem:read/write`，manifest 仍为 12 项。

### 🛰 定时巡检（room-watchdog）

「功能」页下方接管零 Token 的房间定时巡检，已并入 OhMyAlma 主插件（不调用 LLM，`manifest.json`
仍为 12 项权限，复用既有 `process:spawn` / `filesystem:read/write` / `network:localhost`）。脚本
`room-watchdog.py` 随仓库发布，按 `context.extensionPath` 解析（`bun build` 后 `import.meta.url`
会指向 `plugin-cache/`，所以不用它），不再有独立的 room-watchdog 插件目录。

- **运行方式**：`src/watchdog.mjs` 用递归 `setTimeout`（默认间隔 120 秒、启动后 15 秒先跑一次，间隔
  可在面板设置）每轮 spawn `room-watchdog.py`；`python3` 按 `ROOM_WATCHDOG_PYTHON` →
  `/usr/bin/python3`、`/opt/homebrew/bin/python3`、`/usr/local/bin/python3`、
  `~/.local/bin/python3` → `python3` 兜底；单轮 90 秒超时（先 `SIGTERM`，3 秒后 `SIGKILL`），spawn
  报错会释放运行锁，不会卡死后续周期。脚本去掉了所有本机硬编码，全部由环境变量注入：
  `WATCHDOG_SCOPE_ROOTS`（`:` 分隔的绝对路径；为空时不做 scope 过滤并打一条 `warn` 日志）、
  `WATCHDOG_ROOM_IDS`（逗号分隔；为空时遍历 `GET /api/rooms` 的全部群聊房间）、`WATCHDOG_ALMA_API`、
  `WATCHDOG_NATIVE_LOG`（非 macOS 跳过）、`WATCHDOG_ALMA_DB`，`alma` 二进制用
  `shutil.which("alma")` 兜底 `~/.local/bin/alma`。
- **房间筛选**：群聊白名单为 `mode === "group" && members.length >= 2`，私聊 / 空成员 / 未知 `mode`
  一律跳过并记日志 `skip non-group room <id> (mode=..., members=n)`。`WATCHDOG_ROOM_IDS` 非空时选中项
  也要过一遍白名单；若选中的房间全被过滤掉（例如旧配置残留私聊 ID），会打
  `warn: all selected rooms skipped (non-group): ...` 并写入本轮快照（退出码仍为 0，不静默）；`/api/rooms`
  拉取失败且无选中项时记 error 并 `exit 1`，有选中项则 warn 后按选中项继续。
- **共享契约**：每轮写状态快照 `~/.config/alma/room-watchdog-plugin-state.json`（`cycles` /
  `lastRunAt` / `lastExitCode` / `lastDurationMs` / `lastError` / `launchAgentActive` / `config` /
  `targetRooms`）与日志 `~/.config/alma/logs/room-watchdog-plugin.log`（脚本自身日志在
  `~/.config/alma/logs/room-watchdog.log`）。脚本收尾向 stdout 打印一行
  `WATCHDOG_RESULT {"rooms":{"mode":"all|selected","count":N,"targets":[...],"skipped":[...]}}`，主插件解析后
  把本轮筛选结果写进快照 `targetRooms: {mode, count, targets, skipped} | null`（`targets`/`skipped`
  截断到 50 条；未跑过一轮 / 无该行 / JSON 损坏时为 `null`，解析失败只记 warn 不改退出码），方便直接
  复核 `rooms: []` 时遍历到哪些群聊房间。RPC：`watchdog.status` / `toggle` / `runNow` / `saveConfig` /
  `openLog` / `rooms`（`watchdog.rooms` 只返回群聊房间并带 `memberCount`）。
- **面板区块**：功能页下方是一张扁平卡片：五态徽标（运行中 / 已暂停 / 已停用 / 未安装 / 异常）、启用
  开关、「立即巡检」按钮、上次运行/耗时/退出码/周期数元信息、最近日志（带「打开日志」链接）；若旧
  macOS LaunchAgent 的 plist（`~/Library/LaunchAgents/com.alma.room-watchdog.plist`）仍在磁盘上，
  则显示「旧 LaunchAgent 仍在」warn 徽标与提示行，避免下次登录后重复巡检。切到该 Tab 时加载状态，离开
  即停止轮询。
- **巡检设置**：卡片「立即巡检」左侧的齿轮按钮打开设置弹窗，含 4 个数值字段——巡检间隔（秒，30–3600）、
  静默判定阈值（分钟，1–1440）、唤醒冷却（分钟，0–1440）、每批最多唤醒（1–10）——以及巡检房间多选
  列表：默认勾选「全部房间（默认）」（`rooms: []`，自动巡检所有群聊房间），取消后从 `watchdog.rooms`
  拉取群聊房间列表多选（整行可点、显示成员数与「已暂停」标签，带「全选 / 清空」），至少选择一个否则
  保存被禁用；另有「巡检范围」多行文本域（每行一个绝对路径，写入 `scopeRoots`，留空则脚本按不过滤
  处理并打 warn）。配置落盘到 `~/.config/alma/room-watchdog-config.json`，schema 为
  `{enabled, intervalSec, silenceSec, cooldownSec, maxWakes, scopeRoots, rooms}`，取值优先级为
  **配置文件 > 环境变量 > 默认值**；越界或非法值在面板行内红字提示并禁用保存，主插件侧同样直接拒绝
  不落盘；写盘用 `.tmp-<pid>-<ts>` + rename 原子替换。保存后立即按新间隔重排定时器，**无需重启
  Alma**，正在运行的子进程不会被 kill，新配置下一轮生效。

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
| `network:localhost` | 调用 Alma 本机 API（`127.0.0.1:23001`）做主题同步、原生会话上下文口径校准及只读 herdr 会话/轮次元信息查询 |
| `settings:read` | 读取 Alma 设置与插件配置 |
| `settings:write` | 从面板更新插件配置 |
| `chat:read` | 读取当前会话用于上下文水位状态栏 |
| `chat:write` | 检测到费用异常时创建诊断会话 |
| `system:openExternal` | 非 macOS 平台唤起系统 URL / 打开目录（macOS 走 `process:spawn` 的 `open`） |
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
| 离线测试套件：33 项测试（含临时 SQLite Fixture、herdr 逐轮解析与 WCAG 门禁） | **约 1.7 s** |
| 单文件打包：`bun build main.ts`（15 个模块） | **约 251 KB**，约 17 ms |
| WCAG 2.1 审计：全部 16 套主题 × 25 个语义槽 | 约 2.5 ms |

## 开发与测试

```bash
npm test
```

离线测试套件（Node 内置 test runner + 临时 SQLite Fixture）覆盖：

- Manifest 结构、最小权限清单、主题派生无漂移、25 个语义槽完整。
- 16 套主题的 WCAG 2.1 对比度门禁。
- WAL/SHM 不分裂回归、PID 隔离（`workerPid !== hostPid`）、并发 `force: true` 单飞、超时 / 失败降级与 `dispose()` 清理。
- 定价优先级、增量游标、ACP 防重、单步真实上下文水位及 herdr 逐轮 9 项解析（Claude Code `message.id` last-wins 去重与 Antigravity `step_index` 单调过滤）。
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

[![Powered by Alma](https://alma.now/badge.svg)](https://alma.now)
