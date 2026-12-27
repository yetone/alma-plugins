# Alma Local Model

English | [中文](#中文)

One model entry in [Alma](https://alma.now), `current`, that always follows whatever your local server has loaded. Swap the model in your server, send the next message, done: the real name and the context size are already right.

Without it, a local model in Alma has a fixed name and a fixed context size. After every swap you fetch the list again, select the new name in every chat and bot, or chats get compacted too early or run past the model's limit.

- **No background process.** The plugin asks your server when Alma needs the model, when you open a chat and when you send a message (at most once every 2 seconds). Right after a swap, the model list shows the old name until one of these happens.
- **Bots keep `current`.** Nothing to select again after a swap.
- **Image support** is read from the server when the server reports it.
- No dependencies. It only talks to the address you set.

## Install

1. Alma › **Settings › Plugins › Install**, and paste `https://github.com/Ayshinko/alma-local-model`
2. **Settings › Providers › Local Model**: enable `current`
3. Select `current` in your chats and bots

The default address is `http://127.0.0.1:8080/v1`. Change it in the plugin's settings.

## Servers

Made for and tested with [Strata](https://github.com/Niko1221/Strata) (0.2.44). It reads `GET /v1/models`, so other OpenAI-compatible servers that serve **one model at a time** should work too, but are not tested:

| What | Read from |
|---|---|
| Loaded model | the entry with `status.value` = `loaded`, or the only entry |
| Context size | `context_length`, `max_model_len`, `max_context_length` or `meta.n_ctx` |
| Images | `architecture.input_modalities` |

If the server lists several models and does not say which one is loaded, the plugin shows `current · not running`.

While the server is stopped, the name shows `not running` and the last context size is kept.

## Development

`npm test` (Node 20 or newer, no install needed).

---

## 中文

在 [Alma](https://alma.now) 里只用一个模型 `current`，它会自动跟着你本地服务当前装载的模型走。在服务里换好模型，发下一条消息时，真实名字和上下文大小就已经是对的。

没有它时，Alma 里的本地模型是写死的名字和上下文：每换一次模型，都要重新拉取列表，再给每个聊天和 bot 改选；不改的话，聊天会过早压缩，或者超出模型上限。

- **没有后台程序**：Alma 需要模型信息、你打开聊天或发消息时，插件才去问你的服务（最多 2 秒问一次）。刚换完模型时，列表里会先显示旧名字，做了其中任何一件事后就会更新。
- **bot 一直选 `current`**，换模型后不用改。
- **看图能力**：服务报了就自动识别。
- 没有依赖，只访问你设置的地址。

### 安装

1. Alma › **Settings › Plugins › Install**，粘贴 `https://github.com/Ayshinko/alma-local-model`
2. **Settings › Providers › Local Model**，启用 `current`
3. 在聊天和 bot 里选 `current`

默认地址是 `http://127.0.0.1:8080/v1`，可以在插件设置里改。

### 支持的服务

为 [Strata](https://github.com/Niko1221/Strata) 编写，并在 0.2.44 上测试过。它读取的是 `GET /v1/models`，所以其他**一次只装载一个模型**的 OpenAI 兼容服务应该也能用，但没有测试过。

## License

MIT
