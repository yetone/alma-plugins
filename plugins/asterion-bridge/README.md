# Asterion Bridge

在 iPhone 上用 T3 Code 或 Orca 续聊 Mac 上的 Alma 对话。需要 Apple Silicon、macOS 15+、原生 ARM 版 Alma 0.4.3186+ 和已配置的聊天模型。

**v1.2.0 未使用 Apple Developer ID 签名，也未经过 Apple 公证。** macOS Gatekeeper 可能阻止运行。如遇拦截，请保留系统安全设置，按[源码构建说明](https://github.com/zkevindev/asterion/tree/v1.2.0)在本机构建。

1. 安装并启用插件。打开 Alma 对话，点工具栏的二维码图标，或按 ⌘K 搜索「Asterion Bridge · 手机连接」。
2. 将手机和 Mac 接入同一可信局域网。选择一个服务，点「下载并启动」。插件从 [GitHub Releases](https://github.com/zkevindev/asterion/releases) 获取当前版本，校验后运行本机 Bridge 和配对工具。T3 Code 另需下载约 164 MB，Orca 和 Node.js 约 407 MB。可取消安装。
3. 点「显示配对码」，用对应 App 扫码。可选中「自动同步 Alma 对话」，从手机的 Asterion 项目续聊。关闭同步不会删除已复制的消息。

## 权限与数据

- 插件注册侧栏、命令和只读工具 mobile_status。它通过本机 Alma 接口读取普通会话、发送消息。模型和工具审批由 Mac 上的 Alma 管理。
- 只配对可信设备。手机可访问跨工作区的普通对话。T3 使用 HTTP（24241），Orca（24242）还允许访问工作区和 Mac 终端。
- 插件启动本机进程，在插件全局存储中读写启动偏好、校验和替换运行缓存，清理安装临时文件。协议组件在 ~/.asterion/components/，配对和工作区在 ~/.asterion/mobile/。请勿分享这些目录。
- 停止服务可取消自动启动。停用插件或退出 Alma 会关闭监听。升级后需要下载新版 Bridge 时请再次确认。

[源代码与排障](https://github.com/zkevindev/asterion/tree/main/bridge) · [图文教程](https://zkevindev.github.io/asterion/guide.html) · [MIT](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
