# APA Alma Plugin

[中文](README.zh-CN.md)

Connects [Alma](https://alma.now) to APA with the native Alma plugin and headless runner in this directory. It covers what the [Hermes plugins](../hermes/README.md) cover.

## Prerequisites

- `apa` CLI installed on `PATH` (or set the `apaBin` plugin setting), and APA kernel running (`apa serve`).
- Alma desktop app / local server running (default `http://127.0.0.1:23001`) and Node.js 20+ on `PATH`.

## 1. Give Alma its own key and save it with `apa login --as alma`

Do this first. Keys are only issued in the web console; there is no CLI command for it.

1. In APA Web open **Settings › Agents**. If Alma is not listed, choose **+ Connect a new program**, then **Edit directly**, paste the content of `headless/declaration.json`, and choose **Connect**.
2. Open **Alma**. Under **Keys**, pick **The Agent itself** and **Inside APA**, then **Create key**. It is shown once. Use a key issued for Alma, never another program's.
3. Save it under the name `alma` as the system user Alma runs as. It goes to `<APA_HOME>/keys/alma.json` (mode 0600):

```sh
apa login --as alma --url http://127.0.0.1:7777 --token -   # paste the key on stdin
```

4. So that an `apa` command the model types in Alma's terminal also uses this key, put one line in the environment of Alma's server (shell profile, `launchctl setenv`, or whatever starts Alma), then restart Alma:

```sh
export APA_AGENT=alma    # a name, not a credential: it only picks <APA_HOME>/keys/alma.json
```

The plugin's own calls always name the key (`apa --as <agentName>`, setting `agentName`, default `alma`) and pass the calling thread as `--session`. The `apa` CLI refuses to run (exit 2) while `APA_URL` or `APA_TOKEN` is set, so remove them from Alma's environment if an older setup put them there.

If the key file is missing, the key is refused, the key saved as `alma` belongs to another Agent (checked at startup with `apa whoami`; Alma's writes would be recorded as that Agent), or `apa` cannot be run, the plugin says so in Alma: a warning notification at startup, and, when an `apa` call fails for that reason, one `[APA plugin]` note per conversation asking the Agent to tell you. Without the key file, conversation capture, the wake poller and the startup declaration are off. `apa whoami` shows which key file, address and Agent a call uses.

## What Is Included

| File / Directory | Role |
|---|---|
| `manifest.json` + `main.mjs` | Native Alma plugin (`id: "apa-alma"`). Registers APA tools and hooks on activation. |
| `lib/inject.mjs` | Per-message ledger injection (`chat.message.willSend` -> `apa context --session <threadId>~<ms> --scope cwd --format inject`): the full workbench on a thread's first message after startup and after a compaction, only changes otherwise; stale-instruction notice, `apa agents check`, and the first-message fallback for the standing instructions. |
| `lib/standing.mjs` | Keeps `apa guide --template` in a managed block of `~/.config/alma/USER.md`; also the cleanup command (`--remove`). |
| `lib/prefer_delegate.mjs` | Opt-in switch (setting `preferDelegate`, **off by default**) to steer Alma coding work from `herdr` to `apa delegate --start` by prompt guidance only; no tool call is intercepted. |
| `lib/capture.mjs` | Human-turn conversation capture (`chat.message.didReceive` -> `POST /v1/capture` with `capture_schema: 1`, the session in the `X-APA-Session` header and the harness taken from Alma's key, dropping APA runs/notices locally; only the typed text is kept: the known host and plugin segments are cut out first, see [Conversation capture](#conversation-capture)) and per-run `<run_dir>/usage.json` accumulation. |
| `lib/receipt.mjs` | Dispatch & completion receipt capture (`tool.didExecute`, `chat.subagent.didComplete`): `apa dispatch add` on the `itm_` item named in the task (or `--assignee` + `--executor` when none), and `apa report --session <taskId> --outcome done|blocked` with evidence taken from the result. Runs with Alma's key and the calling thread as the session. |
| `lib/tools.mjs`, `lib/tool_defs.mjs` | The 34 native `apa_*` tools ([table](#tools)) and `tool.willExecute` access gating. Each `apa_*` call carries its own one-time key naming the calling thread, which the call passes as `apa --session`. Background runs get an allowlist per tier: `read` = the APA tools only; `edit`/`full` add files (`Read`, `Write`, `Edit`, `MultiEdit`, `EditHashline`, `NotebookEdit`, `Glob`, `Grep`) and terminal (`Bash`, `BashOutput`, `KillShell`, `run_script`); MCP, browser, `send_file`, `Skill`, `Task`, other plugins and `apa_declare_headless` are refused in every tier. |
| `lib/dispatch.mjs`, `lib/materials.mjs` | Executor ids, handle shapes and resume hints for Alma's ways of delegating; targeted reads of a run's materials file. |
| `lib/apa.mjs` | Runs `apa --as <agentName> [--session <threadId>] ...`; the HTTP calls the CLI has no command for (wake deliveries, capture) read the same key file, `<APA_HOME>/keys/<agentName>.json`. |
| `lib/headless.mjs` | Marks the threads `alma-headless-run` started for APA background runs (`${ALMA_CONFIG_DIR:-~/.config/alma}/apa-state/bindings/<threadId>.json`: run id, run and working directory, tool tier; no credential), used for the tier allowlist, the read-only file tools and to skip capture. |
| `lib/wake.mjs` | Poller (delivery route chosen in the plugin settings, see [Wake delivery](#wake-delivery-choose-one)) (`GET /v1/deliveries/next`, with Alma's key) that routes wake/notice turns into Alma (`POST /api/personal/inbound` with `source: "apa"`, equivalent to `alma personal inbound --source apa`, or `POST /api/threads/<wakeThreadId>/send`). The woken turn writes back with Alma's own key. |
| `headless/alma-headless-run` | Thin Node.js headless runner talking directly to Alma's local REST/WebSocket API (`localhost:23001`): thread create/resume, the headless-run mark (`--run-dir`, `--run-id`, `--access`, working directory = its cwd), structured JSON terminal output, fallback `usage.json`, and timeout/WebSocket `stop_generation` cancellation. |
| `headless/declaration.json` | Native APA harness declaration for Alma (`harness: "alma"`). |

## 2. Install the Plugin

From the directory containing this README (your APA repo `plugins/alma/`, the extracted release package `plugins/alma/`, or a version installed by `deploy/launchd/update.sh` under `~/.local/share/apa/plugins/<version>/alma/`):

```sh
sh install.sh
```

It creates `${ALMA_CONFIG_DIR:-$HOME/.config/alma}/plugins/apa-alma` as a **real directory** whose entries `manifest.json`, `main.mjs`, `lib` and `headless` are links into this directory (Alma skips a plugin directory that is itself a symlink; an older top-level `apa-alma` link is replaced), and links `${APA_ALMA_BIN_DIR:-$HOME/.local/bin}/alma-headless-run` to `headless/alma-headless-run`. Each link it sets is printed; restart Alma afterwards.

`install.sh --if-linked [<dir>]` only re-points links that already exist and does nothing on a host without them. On macOS, `deploy/launchd/update.sh` runs it for every upgrade, so the Alma plugin follows the kernel version; `apa doctor` warns when the links point elsewhere.

> The declaration the plugin submits (`apa_declare_headless` or `app.ready`) launches `alma-headless-run` through `~/.config/alma/plugins/apa-alma/headless/alma-headless-run` when that link leads to the running plugin, so the command is the same across upgrades and an upgrade does not ask you to confirm a new declaration. Otherwise it uses the plugin's own absolute path.

## 3. Settings

Alma **Settings › Plugins › APA for Alma**. Changes apply from the next message.

| Setting | Default | What it does |
|---|---|---|
| `agentName` | `alma` | The key the plugin uses: every call runs `apa --as <agentName>` (step 1). |
| `apaBin` | `apa` | The `apa` executable, when it is not on Alma's PATH. |
| `standingInUserMd` | on | Keep the standing instructions in USER.md. Off: the block is removed and the instructions are prepended to each thread's first message instead. |
| `reinjectAfterCompaction` | on | Pull the full workbench again after Alma compacts a thread. |
| `preferDelegate` | off | Route coding work through APA (below). |
| `modelChoices` | empty | Models to declare for runs, comma-separated `<provider>:<model>` (see step 5). |
| `wakeMode`, `wakeThreadId` | `choose` | Where APA pushes go (see [Wake delivery](#wake-delivery-choose-one)). |

### Standing instructions in USER.md

Alma does not let plugins change the system prompt, but it puts `~/.config/alma/USER.md` into it. The plugin keeps the output of `apa guide --template` there, between two marker lines:

```markdown
<!-- apa-alma:begin -->
...
<!-- apa-alma:end -->
```

- Only the marker lines and what is between them are written; the rest of the file stays byte for byte. A new block is appended at the end, so your frontmatter stays first. A missing USER.md is created. Do not edit inside the block: it is overwritten.
- It is compared at startup and with every message, and rewritten (atomically, keeping the file mode and a symlink) only when the text differs, so a new APA version or template arrives by itself.
- It is written only when the kernel accepted the key. An unreachable kernel or a refused key keeps the block that is there.
- If the markers do not pair up, the file is not touched and the plugin logs a warning.
- While the block is there, no message repeats the instructions. When it cannot be written, they are prepended to the thread's first message once; which threads had them is recorded under `${ALMA_CONFIG_DIR:-~/.config/alma}/apa-state/threads/`, so a restart does not repeat them.
- USER.md reaches every Alma conversation, group chats included.
- Limit: in a workspace that has its own `USER.md`, Alma uses that file instead of the global one, so those threads do not get the instructions. Turn `standingInUserMd` off if you work in such a workspace.

### What each message carries

- A thread's first message after Alma starts: the full workbench on a new context cursor, `--in-flight` (dispatches without a result), `--instruction <version>` (the kernel adds a notice when the plugin's standing-instruction version is stale), and `apa agents check`, whose output is not injected.
- Later messages: only what changed.
- Alma adds these blocks to what is sent to the model; with Alma 0.4.1414 we did not find them saved in the thread history. The first-message form of the standing instructions may therefore last only one turn, which is why USER.md is the default.
- Alma does not tell the plugin a thread's workspace, so `--scope cwd` and `apa agents check` run against the Alma server's working directory.

### After a compaction

**This is a workaround that depends on an Alma internal.** When Alma compacts a thread it writes an archive under `~/.config/alma/compaction-archive/<threadId>/` (`0001-<time>.md`, ...). Before sending a message the plugin looks for a newer one and, if there is one, pulls the full workbench again (and repeats the first-message instructions when USER.md is not used). If a future Alma moves or renames these files, the plugin silently stops detecting compactions; nothing else breaks.

### Wake delivery: choose one

APA pushes (wakes, reminders, briefs) reach Alma only after you choose a route in the plugin settings. There is no default and no environment variable: while nothing is chosen the plugin reports it in the startup declaration and a warning, and the first push is failed with the reason, so it is never lost silently.

| `wakeMode` | What happens | Cost |
|---|---|---|
| `thread` (recommended) | The full text is sent straight to the main thread whose ID is in `wakeThreadId` (`POST /api/threads/<id>/send`). | None: the main session always receives the whole message. |
| `inbound` | Sent to Alma personal inbound (`source: "apa"`). Alma's triage model decides first. | If it judges *notify*, you get a one-line summary and the main session never sees the text, so a wake's follow-up is lost. |
| `off` | APA pushes are not received. | No proactive push. |
| `choose` (initial) | Nothing is delivered. | Pick one of the above. |

```
wakeMode: thread
wakeThreadId: <main thread ID>     # placeholder "<主会话线程ID>" until you replace it
```

The settings apply without restarting Alma, but the poller starts only if Alma's key file (step 1) was there when the plugin loaded. A wake turn needs no extra credential: its text names the run and the item, and the turn writes back with Alma's own key; the run ends when the item leaves `open`.

### Conversation capture

Alma and this plugin put segments around what you typed. Before a turn is reported, `lib/capture.mjs:stripInjected` cuts these out by fixed marker: `[How to talk here]` / `[Main conversation]` (the header and its `- ` lines), `[APA …]` blocks up to `[资料结束]` / `[End of material]` (ledger delta, follow-up message), `[Context: …]`, `[Message sent-at: …]`, `[System: Your last message told …]`, `EMOTION SYSTEM …` and `## Relevant Memories …`. A turn that is empty afterwards (a system-only turn) is not reported. A new Alma segment is captured as text until its marker is added to the list.

### Optional: Prefer `apa delegate --start` Over `herdr` (Default Off)

By default, `apa-alma` leaves Alma's built-in `herdr` coding rules untouched.

If you want Alma to route coding work through APA (`apa delegate --start`) instead of `herdr`, turn on the plugin setting `preferDelegate`.

When enabled, the plugin adds guidance (in the USER.md block, or else on a thread's first message) that overrides Alma's built-in "Coding work always goes to herdr" rule: coding tasks pick or create an APA `--parent` item and a startable `--assignee` executor, then launch via `apa delegate --start`. Alma does not let plugins rewrite its system prompt, so the built-in rule text itself stays.

The switch only guides the prompt. It does not block or rewrite any tool call: `alma herdr new` / `send` and the `herdr` skill keep working.

## 4. Enable the Plugin in Alma

1. Restart Alma (or refresh plugins via `POST http://127.0.0.1:23001/api/plugins/refresh`).
2. In Alma **Settings › Plugins**, verify **APA for Alma** (`apa-alma`) is enabled and its permissions (`tools:register`, `chat:read`, `chat:write`, `notifications`) are granted.

## 5. Declare & Confirm in APA Web

1. On Alma startup (`app.ready`), `apa-alma` automatically submits `declaration.json` (with the resolved `alma-headless-run` path and live wake readiness) via `apa declare -`.
   - You can also run the `apa_declare_headless` tool inside an Alma chat, or submit manually from the shell:
     ```sh
     apa declare plugins/alma/headless/declaration.json
     ```
2. Open APA Web → **Settings › Agents**, review the pending **Alma** declaration, and confirm it.
   - **Model choice (`overrides.model`).** The submitted declaration lists the models you can pick per executor: the plugin setting `modelChoices` when set (comma-separated, e.g. `magpie:claude-haiku-5-5,magpie:claude-opus-5-5`); otherwise the enabled models of the enabled providers from Alma's `GET ${ALMA_API_URL:-http://127.0.0.1:23001}/api/providers`, as `<provider>:<model>`. Values outside `[A-Za-z0-9][A-Za-z0-9._:/@+-]*` are dropped. When Alma does not answer within 2 seconds the declaration has no model override. A changed model list is a new declaration to confirm; after confirming, choose the model on the executor in **Executors** (passed to `alma-headless-run --model`).
3. Open **Executors** in APA Web and select **Alma** as your daily / main executor.

## 6. Verify Setup

Run these read-only checks from a terminal with `APA_AGENT=alma` set (or put `--as alma` before each command):

```sh
apa whoami                       # Shows the key file, address and Agent in use
apa doctor                       # Verifies kernel health, Agent declaration, and harness readiness
apa guide --template | tail -n 1 # Confirms connectivity and permission card (`Your card: ...`)
apa executors                    # Lists confirmed executors (Alma should appear as startable)
```

## Tools

The Hermes plugins' tools plus `apa_declare_headless` (34), with the same names, parameters, descriptions and `apa` commands (`tests/parity.test.mjs` compares them with `plugins/hermes/tools`). As in Hermes, all of the ledger tools are available to an APA background run in every tool tier, `read` included; what a call may change is decided by the kernel from the key's permission card. "Decides" means it acts for the owner: it answers exit 23 unless the card allows it.

| Tool (Hermes and Alma) | `apa` command | Effect | In a background run |
|---|---|---|---|
| `apa_read_file` | local read (run and working directory) | read | yes |
| `apa_list_dir` | local read (run and working directory) | read | yes |
| `apa_item_list` | `item list` | read | yes |
| `apa_item_show` | `item show` | read | yes |
| `apa_item_thread` | `item thread` | read | yes |
| `apa_item_history` | `context --scope item` | read | yes |
| `apa_project_list` | `project list` | read | yes |
| `apa_project_show` | `project show` | read | yes |
| `apa_material_list` | `material list` | read | yes |
| `apa_material_show` | `material show` | read | yes |
| `apa_search` | `search` | read | yes |
| `apa_source_event` | `source event` | read | yes |
| `apa_reminder_list` | `reminder list` | read | yes |
| `apa_executors` | `executors` | read | yes |
| `apa_propose` | `propose` | write | yes |
| `apa_ask` | `ask` | write | yes |
| `apa_report` | `report` | write | yes |
| `apa_item_update` | `item update` | write | yes |
| `apa_item_comment` | `item comment` | write | yes |
| `apa_material_commit` | `material commit` | write | yes |
| `apa_delegate` | `delegate` | write | yes |
| `apa_dispatch` | `dispatch add / update / attach / untrack` | write | yes |
| `apa_source_propose` | `source propose` | write | yes |
| `apa_source_ignore` | `source ignore` | write | yes |
| `apa_source_remind` | `source remind` | write | yes |
| `apa_source_attach` | `source attach` | write | yes |
| `apa_decide` | `decide` | decides | yes |
| `apa_accept` | `accept` | decides | yes |
| `apa_dismiss` | `dismiss` | decides | yes |
| `apa_attach` | `attach` | decides | yes |
| `apa_proposals_apply` | `proposals apply` | decides | yes |
| `apa_item_transition` | `item transition` | decides when leaving a proposal, question or review | yes |
| `apa_reminder_read` | `reminder read` | decides | yes |
| `apa_declare_headless` | `declare -` | host setup | no |

Where Alma differs from Hermes:

- `apa_delegate` and `apa_dispatch` describe Alma's ways of delegating: `mech` is `alma_task` (with `agent`), `herdr` or `paseo`; handles are `{mech, host?, agent?, pane?, target?, agent_id?, profile?, provider?, model?}`.
- `apa_item_history` puts its resume hint under `alma`.
- `apa_declare_headless` is refused in background runs.
- `apa_list_dir` returns `{name, type}` entries, and tool results carry `apa`'s output as text.

## Background runs and the terminal

A background run writes with Alma's own key, through the `apa_*` tools or an `apa` command typed in the terminal (`Bash`, `run_script`): the terminal picks the same key through `APA_AGENT=alma` (step 1). No command is rewritten and no run credential exists. The kernel judges a run by its result, i.e. what the run's target item looks like when the run ends, not by which key wrote it.

## Disable or Uninstall

Alma gives a plugin no way to tell "disabled" from "Alma is quitting", so disabling the plugin leaves the block in USER.md. Either turn `standingInUserMd` off and send one message before disabling, or disable the plugin and then remove the block:

```sh
node ~/.config/alma/plugins/apa-alma/lib/standing.mjs --remove
```

Set `ALMA_CONFIG_DIR` for this command if you set it for Alma. It removes only the managed block. To uninstall, run it first, then:

```sh
rm -r ~/.config/alma/plugins/apa-alma ~/.local/bin/alma-headless-run
rm -r ~/.config/alma/apa-state        # the plugin's own records
```

Then void Alma's key on the Web, delete `<APA_HOME>/keys/alma.json` and remove `APA_AGENT` from Alma's environment.

## Running Tests (Developers)

All tests use temporary directories and never touch `~/.apa/`, `~/.hermes/`, or `~/.config/alma/`. `real_kernel.test.mjs` builds `apa` from this repo (needs `web/dist`, or set `APA_TEST_BIN`) and runs a throwaway `apa serve` on a free loopback port to check capture and receipt calls against the real kernel and CLI:

```sh
go test ./plugins/alma/headless/...
node --test plugins/alma/tests/*.test.mjs
```

## Integration checklist

Lessons for building or reviewing a harness plugin: [Appendix A §A.7](../../docs/appendix-a-harness.md#a7-harness-integration-checklist-best-practices) ([中文](../../docs/appendix-a-harness-checklist.zh-CN.md)).
