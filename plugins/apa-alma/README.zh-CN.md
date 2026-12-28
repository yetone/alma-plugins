# APA 的 Alma 插件

[English](README.md)

用本目录里的原生 Alma 插件和无头运行器把 [Alma](https://alma.now) 接入 APA。能力与 [Hermes 插件](../hermes/README.md)对齐。

## 前提

- `apa` 命令行在 `PATH` 里（或在插件设置 `apaBin` 里写路径），APA 内核在运行（`apa serve`）。
- Alma 桌面应用 / 本地服务在运行（默认 `http://127.0.0.1:23001`），`PATH` 里有 Node.js 20+。

## 1. 给 Alma 发专属钥匙，用 `apa login --as alma` 保存

先做这一步。钥匙只能在 Web 控制台签发，没有对应的命令行命令。

1. 打开 APA Web 的 **设置 › Agents**。列表里没有 Alma 时，选 **＋ 接入新的程序**，再选 **改为直接编辑**，粘贴 `headless/declaration.json` 的内容，点 **接入**。
2. 打开 **Alma**。在 **钥匙** 下选 **Agent 本人** 与 **APA 内部**，然后 **生成钥匙**。钥匙只显示一次。只用发给 Alma 的钥匙，不要借用别的程序的。
3. 以运行 Alma 的系统用户，把钥匙存成名字 `alma`，写到 `<APA_HOME>/keys/alma.json`（权限 0600）：

```sh
apa login --as alma --url http://127.0.0.1:7777 --token -   # 从标准输入粘贴钥匙
```

4. 为了让模型在 Alma 终端里敲的 `apa` 也用这把钥匙，在 Alma 服务的运行环境（shell 配置、`launchctl setenv`，或实际启动 Alma 的方式）里加一行，然后重启 Alma：

```sh
export APA_AGENT=alma    # 只是名字，不是凭据：只用来选 <APA_HOME>/keys/alma.json
```

插件自己发起的调用总是点名钥匙（`apa --as <agentName>`，设置项 `agentName`，默认 `alma`），并把调用对话作为 `--session` 传给内核。环境里有 `APA_URL` 或 `APA_TOKEN` 时 `apa` 命令行直接拒绝执行（退出码 2），旧配置留下的要从 Alma 运行环境里删掉。

钥匙文件不在、钥匙被拒、按 `alma` 存的其实是别的 Agent 的钥匙（启动时用 `apa whoami` 核对；否则 Alma 的写入会记在那个 Agent 名下），或 `apa` 跑不起来时，插件会在 Alma 里明确提示：启动时弹一条警告通知；某次 `apa` 调用因此失败时，每个对话再带一条 `[APA plugin]` 说明，请 Agent 转告你。没有钥匙文件时，对话捕获、唤醒轮询和启动时的声明提交都不工作。`apa whoami` 显示一次调用用的是哪个钥匙文件、哪个地址、哪个 Agent。

## 包含什么

| 文件 / 目录 | 作用 |
|---|---|
| `manifest.json` + `main.mjs` | 原生 Alma 插件（`id: "apa-alma"`），激活时注册工具和钩子，声明插件设置项。 |
| `lib/inject.mjs` | 逐条消息注入账本（`chat.message.willSend` -> `apa context --session <threadId>~<ms> --scope cwd --format inject`）：Alma 启动后和压缩后该对话的第一条消息带完整工作台，其余只带变化；常驻说明过期提醒、`apa agents check`，以及常驻说明的首条消息兜底。 |
| `lib/standing.mjs` | 在 `~/.config/alma/USER.md` 的受管区块里维护 `apa guide --template`；兼作清理命令（`--remove`）。 |
| `lib/prefer_delegate.mjs` | 可选开关（默认关）：只在提示词里引导编码工作改走 `apa delegate --start`，不拦截任何工具调用。 |
| `lib/capture.mjs` | 本人对话回合捕获（`POST /v1/capture`，会话放在 `X-APA-Session` 头里，harness 取 Alma 钥匙绑定的），累计每次运行的 `usage.json`。 |
| `lib/receipt.mjs` | 派活与完成回执（`tool.didExecute`、`chat.subagent.didComplete`）：任务里写了 `itm_` 事项就记到该事项上，用 Alma 的钥匙、以调用对话为会话执行。 |
| `lib/tools.mjs`、`lib/tool_defs.mjs` | 34 个原生 `apa_*` 工具（[对照表](#工具对照表)）与 `tool.willExecute` 权限拦截。每次调用带一次性钥匙指明调用对话，调用时作为 `apa --session` 传出。后台运行按工具档位放行：`read` 只有 APA 工具；`edit`/`full` 另加文件与终端工具；MCP、浏览器、`send_file`、`Skill`、`Task`、其他插件、`apa_declare_headless` 任何档位都拒绝。 |
| `lib/dispatch.mjs`、`lib/materials.mjs` | Alma 各派活方式的执行者 id、句柄形状与续接提示；运行资料文件的定向读取。 |
| `lib/apa.mjs` | 执行 `apa --as <agentName> [--session <threadId>] ...`；命令行没有对应命令的 HTTP 调用（唤醒投递、对话捕获）读同一个钥匙文件 `<APA_HOME>/keys/<agentName>.json`。 |
| `lib/headless.mjs` | 标记 `alma-headless-run` 为 APA 后台运行建的对话（`${ALMA_CONFIG_DIR:-~/.config/alma}/apa-state/bindings/<threadId>.json`：运行 id、运行目录、工作目录、工具档位，不含任何凭据），用于按档放行工具、限定只读文件工具的目录、不捕获这些对话。 |
| `lib/wake.mjs` | 唤醒轮询（用 Alma 的钥匙；投递方式在插件设置里选，见[唤醒投递](#唤醒投递二选一)）。被唤醒的回合用 Alma 自己的钥匙写回。 |
| `headless/` | 无头运行器 `alma-headless-run` 与 `declaration.json`。 |

## 2. 安装插件

在本目录里（APA 仓库的 `plugins/alma/`、发布包解压后的 `plugins/alma/`，或 `deploy/launchd/update.sh` 装到 `~/.local/share/apa/plugins/<版本>/alma/` 的版本）执行：

```sh
sh install.sh
```

它把 `${ALMA_CONFIG_DIR:-$HOME/.config/alma}/plugins/apa-alma` 建成一个**真实目录**，里面的 `manifest.json`、`main.mjs`、`lib`、`headless` 链接到本目录（Alma 会跳过本身是软链的插件目录；旧的顶层 `apa-alma` 链接会被替换），并把 `${APA_ALMA_BIN_DIR:-$HOME/.local/bin}/alma-headless-run` 链接到运行器。设置的每个链接会打印出来；之后重启 Alma。

`install.sh --if-linked [<目录>]` 只改指已经存在的链接，没装过的机器什么也不做。macOS 上每次升级由 `deploy/launchd/update.sh` 调用它，插件跟随内核版本；链接指向别处时 `apa doctor` 会警告。

> 插件提交的声明（`apa_declare_headless` 或 `app.ready`）在上述链接指向正在运行的插件时经由它启动运行器，因此升级前后命令不变，不会要求你重新确认声明；否则用插件自身的绝对路径。

## 3. 设置项

Alma **设置 › 插件 › APA for Alma**。改动从下一条消息起生效。

| 设置 | 默认 | 作用 |
|---|---|---|
| `agentName` | `alma` | 插件用的钥匙：每次调用都是 `apa --as <agentName>`（第 1 步）。 |
| `apaBin` | `apa` | `apa` 可执行文件，Alma 的 PATH 里没有时填。 |
| `standingInUserMd` | 开 | 把常驻说明维护在 USER.md 里。关闭后删除区块，改回在每个对话首条消息前夹带。 |
| `reinjectAfterCompaction` | 开 | Alma 压缩对话后重新拉一次完整工作台。 |
| `preferDelegate` | 关 | 编码工作改走 APA（见下）。 |
| `modelChoices` | 空 | 声明给运行的可选模型，逗号分隔的 `<provider>:<model>`（见第 5 步）。 |
| `wakeMode`、`wakeThreadId` | `choose` | APA 推送送到哪里（见[唤醒投递](#唤醒投递二选一)）。 |

### USER.md 里的常驻说明

Alma 不让插件改系统提示词，但会把 `~/.config/alma/USER.md` 放进系统提示词。插件把 `apa guide --template` 的输出放在两行标记之间：

```markdown
<!-- apa-alma:begin -->
...
<!-- apa-alma:end -->
```

- 只写标记行和它们之间的内容，文件其余部分一个字节不动。新区块追加在末尾，frontmatter 仍在开头。USER.md 不存在时新建。不要改区块内部：会被覆盖。
- 启动时和每条消息都比对一次，只有文字不同才改写（原子替换，保留文件权限和软链），所以 APA 版本或模板变化会自动刷新。
- 只有内核接受了钥匙才写入。内核连不上或钥匙被拒时保留现有区块。
- 标记不成对时完全不动文件，并记一条警告日志。
- 区块在位时，任何消息都不再重复夹带常驻说明。写不进去时，改在该对话首条消息前夹带一次；哪些对话带过记在 `${ALMA_CONFIG_DIR:-~/.config/alma}/apa-state/threads/`，重启后不重复。
- USER.md 会进入 Alma 的所有对话，包括群聊。
- 限制：自带 `USER.md` 的工作区里，Alma 用工作区那份代替全局那份，这些对话拿不到常驻说明。在这类工作区干活时请关闭 `standingInUserMd`。

### 每条消息带什么

- Alma 启动后某对话的第一条消息：用新的上下文游标带完整工作台，外加 `--in-flight`（还没结果的派活）、`--instruction <版本>`（插件的常驻说明版本过期时内核附提醒），并执行 `apa agents check`（输出不注入）。
- 之后的消息：只带变化。
- 这些内容加在发给模型的消息上；在 Alma 0.4.1414 上没有发现它们被存进对话历史。因此首条消息夹带的常驻说明可能只在一轮里有效，这也是默认写 USER.md 的原因。
- Alma 不告诉插件对话属于哪个工作区，所以 `--scope cwd` 和 `apa agents check` 针对的是 Alma 服务进程的工作目录。

### 压缩之后

**这是依赖 Alma 内部目录的权宜做法。** Alma 压缩对话时会在 `~/.config/alma/compaction-archive/<threadId>/` 写存档（`0001-<时间>.md`……）。插件在发消息前检查有没有更新的存档，有就重新拉一次完整工作台（不用 USER.md 时也重新夹带首条说明）。以后的 Alma 如果挪动或改名这些文件，插件只是静默地检测不到压缩，其他功能不受影响。

### 唤醒投递：二选一

APA 的主动推送（唤醒、提醒、简报）要在插件设置里选定投递方式才会送到 Alma。没有默认值，也不再读环境变量：没选时，插件在启动声明和警告里说明，第一条推送会带着原因被标为失败，不会悄悄丢掉。

| `wakeMode` | 行为 | 代价 |
|---|---|---|
| `thread`（推荐） | 全文直推 `wakeThreadId` 指定的主会话（`POST /api/threads/<id>/send`）。 | 无：主会话一定收到全文。 |
| `inbound` | 送入 Alma personal inbound（`source: "apa"`），先经 Alma 的分拣小模型。 | 判成 *notify* 时只给你发一句摘要，主会话收不到正文，wake 的后续动作会丢。 |
| `off` | 不接收 APA 推送。 | 没有主动推送。 |
| `choose`（初始值） | 什么都不投递。 | 请在上面三项里选一个。 |

```
wakeMode: thread
wakeThreadId: <主会话线程 ID>     # 替换前是占位值 "<主会话线程ID>"
```

设置改动无需重启 Alma，但轮询只在插件加载时 Alma 的钥匙文件（第 1 步）已在的情况下才会启动。唤醒回合不需要额外凭据：正文里写明运行和事项，回合用 Alma 自己的钥匙写回；事项离开 `open` 时运行结束。

### 对话捕获

Alma 和本插件会在你输入的文字前后夹带一些段落。上报一轮对话前，`lib/capture.mjs:stripInjected` 按固定标记把它们剥掉：`[How to talk here]` / `[Main conversation]`（标题行及其后的 `- ` 行）、`[APA …]` 到 `[资料结束]` / `[End of material]` 的块（账本增量、跟进消息）、`[Context: …]`、`[Message sent-at: …]`、`[System: Your last message told …]`、`EMOTION SYSTEM …`、`## Relevant Memories …`。剥完为空的轮（纯系统轮）不上报。Alma 以后新增的段落在加进清单之前会被当作正文捕获。

### 可选：优先用 `apa delegate --start` 而不是 `herdr`（默认关）

默认不动 Alma 自带的 `herdr` 编码规则。要改走 APA，打开插件设置 `preferDelegate`。

开启后，插件加一段引导（写在 USER.md 区块里，否则随对话首条消息）：让编码任务先选或建 `--parent` 事项和可启动的 `--assignee` 执行者，再用 `apa delegate --start`。Alma 自带规则的原文仍在。

开关只做提示词引导，不拦截也不改写任何工具调用：`alma herdr new` / `send` 和 `herdr` skill 照常可用。

## 4. 在 Alma 里启用

1. 重启 Alma（或 `POST http://127.0.0.1:23001/api/plugins/refresh`）。
2. 在 **设置 › 插件** 确认 **APA for Alma**（`apa-alma`）已启用，权限（`tools:register`、`chat:read`、`chat:write`、`notifications`）已授予。

## 5. 在 APA Web 里声明并确认

1. Alma 启动时（`app.ready`），插件自动经 `apa declare -` 提交 `declaration.json`（含解析后的运行器路径和唤醒就绪状态）。也可以在 Alma 对话里调用 `apa_declare_headless`，或执行 `apa declare plugins/alma/headless/declaration.json`。
2. 在 **设置 › Agents** 查看待确认的 **Alma** 声明并确认。
   - **模型选择（`overrides.model`）**：声明里的可选模型取插件设置 `modelChoices`（逗号分隔）；否则取 Alma `GET ${ALMA_API_URL:-http://127.0.0.1:23001}/api/providers` 里已启用供应商的已启用模型（`<provider>:<model>`）。不符合 `[A-Za-z0-9][A-Za-z0-9._:/@+-]*` 的值丢弃；2 秒内无响应则声明不带模型覆盖。模型列表变化需要重新确认；确认后在 **执行者** 页选模型（传给 `alma-headless-run --model`）。
3. 在 **执行者** 页把 **Alma** 选为日常 / 主执行者。

## 6. 验证

在设置了 `APA_AGENT=alma` 的终端里（或在每条命令前加 `--as alma`）做只读检查：

```sh
apa whoami                       # 当前用的钥匙文件、地址与 Agent
apa doctor                       # 内核健康、Agent 声明、宿主就绪
apa guide --template | tail -n 1 # 连通性与权限卡（`Your card: ...`）
apa executors                    # 已确认的执行者（Alma 应显示可启动）
```

## 工具对照表

Hermes 插件的工具加上 `apa_declare_headless`，共 34 个，名称、参数、说明和 `apa` 命令一致（`tests/parity.test.mjs` 与 `plugins/hermes/tools` 对账）。和 Hermes 一样，账本工具在后台运行的所有工具档位（含 `read`）都可用；一次调用能改什么由内核按钥匙的权限卡判定。“替本人决定”的工具在权限卡没开时返回退出码 23。

| 工具（Hermes 与 Alma） | `apa` 命令 | 效果 | 后台运行 |
|---|---|---|---|
| `apa_read_file` | 本地读取（运行目录与工作目录） | 只读 | 可用 |
| `apa_list_dir` | 本地读取（运行目录与工作目录） | 只读 | 可用 |
| `apa_item_list` | `item list` | 只读 | 可用 |
| `apa_item_show` | `item show` | 只读 | 可用 |
| `apa_item_thread` | `item thread` | 只读 | 可用 |
| `apa_item_history` | `context --scope item` | 只读 | 可用 |
| `apa_project_list` | `project list` | 只读 | 可用 |
| `apa_project_show` | `project show` | 只读 | 可用 |
| `apa_material_list` | `material list` | 只读 | 可用 |
| `apa_material_show` | `material show` | 只读 | 可用 |
| `apa_search` | `search` | 只读 | 可用 |
| `apa_source_event` | `source event` | 只读 | 可用 |
| `apa_reminder_list` | `reminder list` | 只读 | 可用 |
| `apa_executors` | `executors` | 只读 | 可用 |
| `apa_propose` | `propose` | 写入 | 可用 |
| `apa_ask` | `ask` | 写入 | 可用 |
| `apa_report` | `report` | 写入 | 可用 |
| `apa_item_update` | `item update` | 写入 | 可用 |
| `apa_item_comment` | `item comment` | 写入 | 可用 |
| `apa_material_commit` | `material commit` | 写入 | 可用 |
| `apa_delegate` | `delegate` | 写入 | 可用 |
| `apa_dispatch` | `dispatch add / update / attach / untrack` | 写入 | 可用 |
| `apa_source_propose` | `source propose` | 写入 | 可用 |
| `apa_source_ignore` | `source ignore` | 写入 | 可用 |
| `apa_source_remind` | `source remind` | 写入 | 可用 |
| `apa_source_attach` | `source attach` | 写入 | 可用 |
| `apa_decide` | `decide` | 替本人决定 | 可用 |
| `apa_accept` | `accept` | 替本人决定 | 可用 |
| `apa_dismiss` | `dismiss` | 替本人决定 | 可用 |
| `apa_attach` | `attach` | 替本人决定 | 可用 |
| `apa_proposals_apply` | `proposals apply` | 替本人决定 | 可用 |
| `apa_item_transition` | `item transition` | 离开建议、问题或待验收时属于替本人决定 | 可用 |
| `apa_reminder_read` | `reminder read` | 替本人决定 | 可用 |
| `apa_declare_headless` | `declare -` | 宿主接入 | 拒绝 |

与 Hermes 的差异：

- `apa_delegate`、`apa_dispatch` 描述的是 Alma 的派活方式：`mech` 为 `alma_task`（带 `agent`）、`herdr` 或 `paseo`；句柄为 `{mech, host?, agent?, pane?, target?, agent_id?, profile?, provider?, model?}`。
- `apa_item_history` 的续接提示放在 `alma` 字段。
- 后台运行里拒绝 `apa_declare_headless`。
- `apa_list_dir` 返回 `{name, type}` 条目，工具结果里 `apa` 的输出是文本。

## 后台运行与终端

后台运行用 Alma 自己的钥匙写账本：经 `apa_*` 工具，或在终端（`Bash`、`run_script`）里敲 `apa`，终端经 `APA_AGENT=alma`（第 1 步）选到同一把钥匙。不改写任何命令，也没有运行凭据。内核按结果判定运行：运行结束时目标事项被写成了什么，不看是哪把钥匙写的。

## 禁用或卸载

Alma 不让插件区分“被禁用”和“Alma 正在退出”，所以禁用插件会把区块留在 USER.md 里。要么先关掉 `standingInUserMd` 并发一条消息，要么禁用插件后删区块：

```sh
node ~/.config/alma/plugins/apa-alma/lib/standing.mjs --remove
```

如果给 Alma 设过 `ALMA_CONFIG_DIR`，执行这条命令时也要设。它只删受管区块。卸载时先执行它，再：

```sh
rm -r ~/.config/alma/plugins/apa-alma ~/.local/bin/alma-headless-run
rm -r ~/.config/alma/apa-state        # 插件自己的记录
```

最后在 Web 上作废 Alma 的钥匙，删掉 `<APA_HOME>/keys/alma.json`，并从 Alma 运行环境里删掉 `APA_AGENT`。

## 运行测试（开发者）

测试全部用临时目录，不碰 `~/.apa/`、`~/.hermes/`、`~/.config/alma/`。`real_kernel.test.mjs` 从本仓库构建 `apa`（需要 `web/dist`，或设置 `APA_TEST_BIN`），在空闲的回环端口起一个一次性的 `apa serve`：

```sh
go test ./plugins/alma/headless/...
node --test plugins/alma/tests/*.test.mjs
```
