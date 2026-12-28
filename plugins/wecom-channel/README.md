# 企业微信智能机器人渠道

适用于提供 channels.register 的 Alma 桌面版。使用 ws 建立长连接，避免 Node 24 内置 WebSocket 在企微握手阶段异常关闭。无需回调服务器或公网入站端口。安装包内含 ws 8.23.4，无需另装依赖。

1. 在企业微信智能机器人管理界面选择 API 模式和长连接，获取 Bot ID 和 Secret。确保没有其他客户端使用同一机器人建立长连接。
2. 在 Alma 命令面板执行「企业微信：配置机器人」（wecom-channel.configure），依次输入 Bot ID 和 Secret。两项都填写后才会覆盖原配置。凭据交给 Alma 的 storage.secrets 保存，保护方式取决于宿主的安全存储支持。请勿把密钥写入源码或聊天。
3. 执行「企业微信：连接状态」（wecom-channel.status）确认已连接。若失败，检查插件日志中的错误码、凭据和到 wss://openws.work.weixin.qq.com 的网络。重新配置或重新启用插件可重新连接。
4. 先私聊机器人或在群里 @机器人发送文字。在 Alma 设置 → 渠道 → 插件中允许对应会话并选择要接入的 Alma 机器人，再发送一条消息验证回复。仅授权可信会话，注意所选机器人的工具权限。

每次配置一个企微机器人。单聊使用发送者 userid，群聊使用 chatid，账号按 Bot ID 区分。仅处理文本回调，群聊按机器人被提及处理。回复和主动消息均使用 aibot_send_msg 发送 Markdown，受企微主动发送权限和频率限制。暂不处理附件、语音、卡片或流式回复。

每 30 秒心跳，连接中断后退避重连。收到被其他客户端替代的事件后停止重连。发送等待回执，超时不自动重发，以免重复投递。

在插件目录使用 Node.js 24 执行 `node --test *.test.mjs`。测试使用模拟 WebSocket，不访问企业微信。

## 开发与验证

在本目录运行 `npm ci`、`npm run build` 和 `npm test` 可重建 ws.cjs 并运行测试。ws 的 MIT 许可见 ws-LICENSE.txt。
