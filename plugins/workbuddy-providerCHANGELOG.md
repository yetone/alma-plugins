# Changelog

## 2.0.0

- **不再依赖 DeepSeek Harness**：自带 WorkBuddy OAuth 登录（在设置 → 提供商 → WorkBuddy 点「登录」，或点输入框下方状态栏「登录 WorkBuddy」，浏览器确认即可），支持国内版（codebuddy.cn）与国际版（workbuddy.ai / codebuddy.ai）多账号、切换与退出登录。
- token 保存在插件自己的存储目录（Alma 的插件存储目录下），随过期自动刷新；设备盐也由插件自己生成保管，不读写 `~/.dsh`。
- 上游协议传输代码（请求头构造、请求体预处理、模型目录、token 刷新、渠道校验被拒时的重试）在构建期从 MIT 许可的 `dsh-connect-workbuddy` 打包进随包分发的 `transport.js`（附版权声明与 `THIRD_PARTY_NOTICES.md`），运行时自包含。
- 入口改为编译好的 `main.js`（随附源码 `main.ts`）。

## 1.0.0

- 首个版本：作为 Alma `provider` 插件注册「WorkBuddy」模型来源，复用本机 DSH 插件的 WorkBuddy 登录态。
- 模型名称旁显示积分倍率，限时免费显示「免费」，活动折扣显示「折后 ×…」。
