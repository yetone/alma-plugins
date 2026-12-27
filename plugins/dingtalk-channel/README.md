# DingTalk Channels for Alma

An [Alma](https://alma.now) channel plugin that connects **one or more DingTalk apps (bots)** to your Alma bots through DingTalk **Stream mode**.

Repository: <https://github.com/page-xia/alma-dingtalk-channel>

Alma's built-in DingTalk integration has a single configuration slot. This plugin registers one Alma channel per DingTalk app, so a single Alma instance can receive messages from several DingTalk apps (for example, a *Recruiting Assistant* bot and an *HR Assistant* bot) and, in **Settings → Channels → Plugins**, allow different chats for each app and bind each chat to a different Alma bot.

- Zero npm dependencies: uses only Node's built-in `fetch`, `WebSocket` and `node:crypto` (Node.js ≥ 22).
- Uses the Alma Channel API (`channels:register`, Alma ≥ 0.4.3123, yetone/alma#382).
- Plain text only — see [Limitations](#limitations).

---

## How it works

1. For every enabled account in the plugin configuration, the plugin registers an Alma channel (`id` = the DingTalk `clientId`, or a hash of it if it contains characters Alma does not allow; display name = the account `name`).
2. For every account it opens a DingTalk Stream connection:
   - `POST https://api.dingtalk.com/v1.0/gateway/connections/open` with `{ clientId, clientSecret, ua, subscriptions }`, where the subscription is `{ "type": "CALLBACK", "topic": "/v1.0/im/bot/messages/get" }`. The response gives `endpoint` and `ticket`.
   - Opens a WebSocket to `${endpoint}?ticket=${ticket}`.
   - Handles `SYSTEM` frames (`CONNECTED`, `REGISTERED`, `KEEPALIVE`, `ping` → reply with the same frame, `disconnect` → reply then reconnect).
   - Acknowledges every robot message frame (`CALLBACK` with `{"response":"OK"}`, `EVENT` with `{"status":"SUCCESS"}`, always with `headers.messageId`) before processing it.
   - Reconnects with exponential backoff (1 s → 60 s, with jitter) when the socket closes or the gateway fails.
3. A received robot message is mapped to Alma's `ChannelMessage` and passed to `ch.receive(...)`:

   | Alma field | DingTalk robot message field |
   |---|---|
   | `id` | `msgId` |
   | `account` | channel id (stable id of the app) |
   | `chatId` | `conversationId` |
   | `chatName` | `conversationTitle` |
   | `kind` | `conversationType === "2"` → `group`, otherwise `private` |
   | `sender.id` | `senderStaffId` or `senderId` |
   | `sender.name` | `senderNick` |
   | `text` | `text.content` with the leading `@robot` mention removed |
   | `mentioned` | `isInAtList === true` |

   Only `msgtype: "text"` messages are forwarded; other message types are acknowledged and skipped with a log line.
4. Alma decides whether the chat is allowed, which bot answers, whether a group is answered only when the bot is mentioned, session isolation and deduplication. The plugin does none of that itself.
5. When Alma answers, it calls the channel's `send({ account, chatId, kind, text, replyTo })`. The plugin POSTs the text to the **sessionWebhook** carried by the latest message of that chat:

   ```json
   { "msgtype": "text", "text": { "content": "..." } }
   ```

   The last sessionWebhook per chat is cached together with `sessionWebhookExpiredTime`. DingTalk session webhooks expire (normally after 1.5 hours); an expired, refused or missing webhook is logged and the send fails with a clear error, so Alma can show the failure in the chat's settings. A new message from that chat refreshes the webhook.

The protocol details above were checked against the official SDK source code:

- [`open-dingtalk/dingtalk-stream-sdk-nodejs`](https://github.com/open-dingtalk/dingtalk-stream-sdk-nodejs) (`src/constants.ts`, `src/client.ts`)
- [`open-dingtalk/dingtalk-stream-sdk-python`](https://github.com/open-dingtalk/dingtalk-stream-sdk-python) (`dingtalk_stream/stream.py`, `frames.py`, `handlers.py`, `chatbot.py`)

---

## Requirements

- Alma **0.4.3123 or newer** (Channel plugin API, #382).
- Node.js **22 or newer** (Alma ships a recent Electron runtime; the tests and plugin use the global `WebSocket` and `fetch`).
- One or more DingTalk internal enterprise apps with:
  - **Robot** capability added in the DingTalk developer console,
  - message receiving mode set to **Stream mode** (not HTTP webhook),
  - the app published / version released.

Each app gives you a **Client ID** (AppKey) and **Client Secret** (AppSecret).

---

## Installation

### Option A — install from GitHub

1. In Alma open **Settings → Plugins → Install → Git Repository URL** and paste:

   ```
   https://github.com/page-xia/alma-dingtalk-channel
   ```

   Or clone the repository straight into Alma's global plugins directory:

   ```bash
   git clone https://github.com/page-xia/alma-dingtalk-channel.git ~/.config/alma/plugins/dingtalk-channel
   ```

   (On Alma the global plugins directory can also be confirmed at `GET /api/plugins-path`; workspace-local plugins live in `<workspace>/.alma/plugins/dingtalk-channel/`.)

2. Open **Settings → Plugins**, click **Refresh** if needed, enable **DingTalk Channels**, and make sure the `channels:register` permission is granted (permissions are shown on the plugin row).

### Option B — install via the alma-plugins marketplace

This plugin is prepared for submission to [`yetone/alma-plugins`](https://github.com/yetone/alma-plugins). Once it is accepted there (under `plugins/dingtalk-channel/` with a `registry.json` entry), it appears in Alma under **Settings → Plugins → Marketplace** and can be installed with one click. The marketplace PR is handled separately from this repository.

---

## Configuration

### 1. Configure the DingTalk apps

In **Settings → Plugins**, find **DingTalk Channels** and open **Configuration**. The dialog shows one field, **Accounts** (a multiline text box; the manifest property is `accounts`).

Alma's configuration dialog only renders `boolean` (switch), `string` (multiline text box) and `number` fields — `array` and `object` properties are not rendered at all. That is why `accounts` is a **string containing a JSON array** rather than an array type.

Paste a JSON array with one object per DingTalk app. Example with two accounts:

```json
[
  {
    "name": "数字招聘助理",
    "clientId": "dingxxxxxxxxxxxxxxxx",
    "clientSecret": "your-client-secret-1"
  },
  {
    "name": "数字HR助理",
    "clientId": "dingyyyyyyyyyyyyyyyy",
    "clientSecret": "your-client-secret-2"
  }
]
```

Fields per account:

| Field | Required | Meaning |
|---|---|---|
| `name` | recommended | Display name of the channel in Alma. Defaults to `DingTalk <n>` when omitted. |
| `clientId` | yes | DingTalk app Client ID (AppKey). Also used to build the stable Alma channel id. |
| `clientSecret` | yes | DingTalk app Client Secret (AppSecret). Never written to logs. |
| `enabled` | no | Boolean, defaults to `true`. Set `false` to keep an account in the list without connecting. |

Click **Save**. The plugin restarts all connections and channels whenever settings change. Invalid JSON or incomplete entries are logged and skipped; other valid accounts keep working.

> The configuration dialog shows the text as a multiline field, so you can paste and edit the JSON directly. The channel id is derived from `clientId`, so renaming an account or reordering the array keeps Alma's allowed-chat settings intact.

### 2. Allow chats and bind a bot to each chat

After the plugin is enabled and connected:

1. In DingTalk, send a message to each bot:
   - in a group: `@BotName your message`,
   - privately: any message.
2. Nobody is answered before you allow the chat. Each chat that writes appears in **Settings → Channels → Plugins** (listed under the channel whose `name` is the account `name`), with status *waiting*.
3. For each chat, allow it, then:
   - pick the Alma **bot** that should answer in that chat (so the *Recruiting* group can use a different bot than the *HR* group),
   - for groups, choose whether the bot answers **every message** or **only when mentioned**,
   - for your own private chat with a bot, pick **This is me** if you want the full Alma experience (memories, profile, etc.).
4. A message that arrived before the chat was allowed is **not** answered later — send it again.
5. Send `/new` in a chat to start its conversation over.

The plugin logs a hint whenever `receive()` returns `waiting`. Allowed chats stay configured across plugin restarts and settings changes.

---

## Limitations

- **Plain text only.** The Alma Channel API currently carries plain text only, so images, files, cards, rich text and proactive (unsolicited) messages are not supported. See [yetone/alma#512](https://github.com/yetone/alma/issues/512). Non-text DingTalk messages are acknowledged and skipped.
- **Replies need a recent incoming message.** DingTalk lets a Stream bot reply only through the `sessionWebhook` of a message it received, and that webhook expires (normally 1.5 hours). If an Alma answer takes longer than the webhook's lifetime, or the webhook is rejected, the reply fails and is logged; the chat has to send a new message to refresh the webhook.
- **No proactive push.** The plugin cannot start a new message in a chat; it can only reply to chats that recently messaged the bot.
- **Mention stripping is heuristic.** DingTalk prefixes group text with `@<robot name> `. The robot's display name is not part of the Stream payload, so the plugin removes the first leading `@token` plus whitespace. A bot name containing spaces would lose only its first word (for example `@HR Assistant hi` becomes `Assistant hi`). Use a bot name without spaces if you rely on `@`-mention text.
- **One Stream connection per app.** One DingTalk app should be connected by one Alma instance; each account entry becomes one Alma channel. Duplicate `clientId` entries are skipped with a warning.
- **Long-message limit.** `maxLength` is set to `18000` UTF-16 units per message. DingTalk documents text messages up to about 20,000 characters; the margin covers splitting and emoji. Alma splits long answers to this length automatically.
- **Credentials live in Alma plugin settings.** `clientSecret` is stored as part of Alma's plugin settings (and is visible in the editable Accounts field). Do not share your settings export; logs never contain the secret or the Stream ticket.
- **No tool/command UI.** This plugin only registers channels; configuration is done in Settings.

---

## Logs and privacy

All diagnostic output goes through Alma's plugin logger (`logger.info/warn/error`):

- account connection state (`connecting`, `connected`, `CONNECTED`, `REGISTERED`, reconnect delays, closes),
- every received message's outcome (`queued` / `waiting` / `ignored` / `duplicate` / `busy`) and skip reasons,
- webhook reply success, expiry, HTTP errors and DingTalk `errcode`/`errmsg`.

`clientSecret` and the Stream `ticket` are never logged, and webhook URLs (which contain session credentials) are never logged in full. Errors include only the chat id, HTTP status and DingTalk error codes.

---

## Project layout

```
manifest.json            Alma plugin manifest (type: integration, channels:register)
main.js                  Plugin entry: activate() → per-account channels + Stream clients
lib/accounts.js          Parse/validate the accounts JSON, stable channel ids
lib/stream.js            Zero-dependency DingTalk Stream client (open, WS, ACK, reconnect)
lib/message.js           DingTalk robot message → Alma ChannelMessage (@ mention stripping)
lib/webhook.js           sessionWebhook cache and text reply sender
test/*.test.js           node:test suites
test-support/            Local fake DingTalk gateway/WebSocket/webhook + fake Alma context
```

---

## Tests

Zero dependencies. Requires Node.js ≥ 22 (built-in WebSocket and `fetch`).

```bash
node --test        # or: npm test
```

The tests start a local fake DingTalk Stream gateway (`POST /v1.0/gateway/connections/open`), a minimal WebSocket server implementing RFC 6455, and a fake sessionWebhook endpoint. No real DingTalk credentials or network access are used. Covered:

- account parsing, validation, stable channel ids, secret never logged;
- robot message mapping (group/private, senderStaffId fallback, `@` stripping, `mentioned`);
- open request and subscription payload, WebSocket ticket, SYSTEM `ping` reply, `KEEPALIVE` silence, CALLBACK/EVENT ACK payloads, other-topic handling;
- `receive()` calls per account and ACK for each message;
- `send()` posting to the cached sessionWebhook, cache per chat, expiry, DingTalk `errcode`, HTTP failure;
- reconnect after socket close, exponential backoff on gateway failure, reset after a healthy connection, no reconnect after `stop()`;
- settings change restarting connections/channels, invalid JSON closing everything, `dispose()` closing sockets and disposing channels.

---

## Releases and community

- **Source repository:** <https://github.com/page-xia/alma-dingtalk-channel> (branch `main`). Install it from GitHub as described in [Option A](#option-a--install-from-github).
- **Marketplace:** a pull request to [`yetone/alma-plugins`](https://github.com/yetone/alma-plugins) adding `plugins/dingtalk-channel/` and a matching `registry.json` entry (id `dingtalk-channel`, type `["integration"]`, repository `https://github.com/page-xia/alma-dingtalk-channel`, path `plugins/dingtalk-channel`) is handled separately. Alma reads the registry from `https://raw.githubusercontent.com/yetone/alma-plugins/main/registry.json`; once merged, the plugin is installable from the marketplace.
- **Versioning:** keep `version` in `manifest.json` and `package.json` in sync (currently `1.0.0`) and tag releases as `vX.Y.Z`.

---

## License

[MIT](./LICENSE)

---

## 中文说明

### 这是什么

一个通用的 Alma 钉钉渠道插件：通过钉钉 **Stream 模式**接入**多条钉钉应用（机器人）**。每条启用的应用在 Alma 中注册为一个独立渠道，因此一个 Alma 实例可以同时接「数字招聘助理」「数字HR助理」等多个钉钉机器人，并在 **Settings → Channels → Plugins** 中分别授权群聊、给每个群绑定不同的 Alma Bot。

零 npm 依赖，只用 Node 自带的 `fetch`、`WebSocket`（要求 Node ≥ 22），权限只需要 `channels:register`，要求 Alma ≥ 0.4.3123。

### 安装

仓库地址：<https://github.com/page-xia/alma-dingtalk-channel>

- **从 GitHub 安装**：在 Alma 打开 **Settings → Plugins → Install → Git Repository URL**，填入 `https://github.com/page-xia/alma-dingtalk-channel`；或者直接
  `git clone https://github.com/page-xia/alma-dingtalk-channel.git ~/.config/alma/plugins/dingtalk-channel`。
  然后在 **Settings → Plugins** 点击 **Refresh**，启用 **DingTalk Channels** 并确认已授予 `channels:register` 权限。
- **通过 alma-plugins 市场安装**：本仓库已准备提交到 [`yetone/alma-plugins`](https://github.com/yetone/alma-plugins)（`plugins/dingtalk-channel/` + `registry.json`），合并后会出现在 **Settings → Plugins → Marketplace** 中，可一键安装；该 PR 单独处理。

### 配置多条钉钉应用

先在钉钉开发者后台为每个应用添加「机器人」能力，消息接收方式选 **Stream 模式**，并发布应用。然后在 Alma 的 **Settings → Plugins → DingTalk Channels → Configuration** 中，把 **Accounts** 多行文本框填成 JSON 数组（Alma 的设置对话框不会渲染 `array`/`object` 类型，所以这里用字符串存 JSON）：

```json
[
  { "name": "数字招聘助理", "clientId": "dingxxxxxxxx", "clientSecret": "secret-1" },
  { "name": "数字HR助理", "clientId": "dingyyyyyyyy", "clientSecret": "secret-2", "enabled": true }
]
```

`name` 是渠道显示名，`clientId` 即 AppKey，`clientSecret` 即 AppSecret，`enabled: false` 可临时停用某条应用。保存后插件会自动重启全部连接与渠道；配置写错只会记录日志并跳过出错项，不影响其它账号。

### 授权群聊、绑定不同 Bot

1. 在钉钉里给机器人发消息（群里 `@机器人`，或私聊）；
2. 未授权的群/私聊不会被回复，首次来消息后会出现在 **Settings → Channels → Plugins**；
3. 在对应渠道下允许该群/私聊，选择回答它的 Alma Bot，群聊还可选「每条都回复」或「仅被 @ 时回复」；自己私聊机器人时可勾选 **This is me**；
4. 授权前收到的消息不会补答，需重新发送；发送 `/new` 可重置该会话。

### 限制

- 目前 Alma Channel API 只支持**纯文本**：图片、文件、卡片、富文本和主动推送暂不支持（见 yetone/alma#512）；非文本消息会 ACK 后跳过。
- 回复只能发到最近一条消息携带的 `sessionWebhook`，该地址约 1.5 小时过期；过期或失效时会记录日志并让发送失败，等群/私聊再发一条新消息即可刷新。
- 群消息开头的 `@机器人名` 会被去掉；机器人显示名本身带空格时只能按第一个词截断，建议机器人名不要带空格。
- `maxLength` 设为 18000（钉钉文本消息上限约 2 万字符，留出余量），超长回复由 Alma 自动分段。
- `clientSecret` 保存在 Alma 插件设置里（配置框可见），日志中绝不会输出 secret 和 Stream ticket；不要在分享设置导出时泄露。

### 测试

```bash
node --test
```

测试全部本地运行：假钉钉网关、假 WebSocket 服务、假 sessionWebhook，不需要真实钉钉凭据。覆盖 open→订阅→收消息→`receive()` 映射、群/私聊、sender、去 @、mentioned、ACK、webhook 回复/缓存/过期/失败、断线退避重连、settings 变化重启、dispose。

### 发布与许可

- **源码仓库**：<https://github.com/page-xia/alma-dingtalk-channel>（分支 `main`），按上方「从 GitHub 安装」使用。
- **社区市场**：提交到 [`yetone/alma-plugins`](https://github.com/yetone/alma-plugins) 的 PR（`plugins/dingtalk-channel/` + `registry.json` 条目）单独处理，合并后可在 Alma 的 Marketplace 中一键安装。
- **版本**：`manifest.json` 与 `package.json` 的 `version` 保持一致（当前 `1.0.0`），发布时打 `vX.Y.Z` tag。

许可：MIT。
