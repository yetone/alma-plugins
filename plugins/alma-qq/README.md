# alma-qq

[Alma](https://alma.now) 的 **QQ 官方机器人** 原生通道插件（基于 QQ Bot API v2 + Alma Channels API）。

- **一键安装，零依赖**：已预编译打包（`dist/main.mjs` + `dist/silk.wasm`），无需 `npm install` / `bun install` / Python。
- **官方扫码一键绑定**：内置 QQ 开放平台官方扫码快捷绑定（`q.qq.com/lite` + AES-256-GCM 解密），不用自己去后台建应用抄密钥，不封号。
- **原生 Channels API 集成**：支持 `alma send`、`alma cron --deliver-to`、`/new`、多 Bot 绑定、`Settings → Channels → Plugins` 白名单与 `This is me`。
- **双向全媒体**：支持私聊 / 群聊 @ 的文字、图片、视频、文件与语音（纯 WASM `silk-wasm` 做 SILK v3 ↔ WAV 编解码；发 MP3/OGG/M4A 时可选自动调用系统 `ffmpeg`）。

## 安装（1 步搞定）

在 Alma 桌面端打开 **设置 → 插件 → 安装 → GitHub URL**，粘贴下面链接点安装即可：

```text
https://github.com/yyh-001/alma-qq
```

> 命令行 / 服务端（`alma-server`）用户也可以直接克隆后刷新插件，**无需安装依赖**：
> ```bash
> git clone https://github.com/yyh-001/alma-qq.git ~/.config/alma/plugins/alma-qq
> ```

## 使用（2 步完成）

### 1. 扫码一键绑定

1. 启用插件后，按 `Ctrl+K`（macOS 为 `Cmd+K`）运行 **`QQ：扫码一键绑定机器人`**（首次启用插件时会自动弹窗提示，点「立即扫码绑定」即可）；
2. 用手机 QQ 扫描浏览器弹出的二维码并确认，插件会自动保存加密凭据并连上 QQ 网关。
   - 如已有开放平台应用，也可运行 **`QQ：手动设置 AppID / ClientSecret`** 手动填写。

### 2. 授权你的 QQ 会话

1. 在手机 QQ 给机器人随便发一条消息（如 `你好`）；
2. 打开 Alma 的 **设置 → 通道 → 插件 → QQ 官方机器人**，找到该会话点 **允许**，私聊勾选 **`This is me`**。

## CLI 与定时任务直推

```bash
# 查看已授权的 QQ 通道地址
alma send chats

# 主动发文字 / 图片 / 语音 / 文件
alma send text --chat plugin:alma-qq:qq/<your_openid> "早安，构建已完成"
alma send photo --chat plugin:alma-qq:qq/<your_openid> ./chart.png "今日数据"
alma send voice --chat plugin:alma-qq:qq/<your_openid> ./hello.wav

# 定时任务原生直推到 QQ
alma cron add "每日提醒" cron "0 9 * * *" --prompt "提醒我查看日程" --deliver-to plugin:alma-qq:qq/<your_openid>
```

## 开发与构建

```bash
npm install
npm test
npm run build
```

## License

MIT
