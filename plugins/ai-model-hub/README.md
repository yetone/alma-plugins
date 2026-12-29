# 多平台 AI 模型聚合（ai-model-hub）

把多个「客户端登录态 + 积分/额度 + 每日签到」平台整合进 **一个 Alma 插件**：统一登录入口、统一状态栏实时积分、一键领取各平台可领签到、模型选择器按平台分组。

## 已收录平台

| 平台 | 模型选择器分组 | 登录方式 | 余额 | 每日领取 | 倍率标签 | 工具调用 |
| --- | --- | --- | --- | --- | --- | --- |
| WorkBuddy 国内版 | `WorkBuddy` | OAuth 浏览器授权 | ✅ 积分 | ✅ | ✅ | ✅ |
| WorkBuddy 国际版 | `WorkBuddy 国际版` | OAuth 浏览器授权 | ✅ 积分 | ✅ | ✅ | ✅ |
| WPS 灵犀 | `WPS 灵犀` | 浏览器窗口自动抓取 `wps_sid` 或手动粘贴 | ✅ 智点 | ✅ 签到 + 任务奖励 | ✅ | ✅ |
| MiniMax Code | `MiniMax` / `MiniMax 国际版` | OAuth 2.0 设备码（RFC 8628 + PKCE） | ✅ 积分 | ✅ 每日签到 | —（上游未提供） | ✅ |
| Loomy（科大讯飞） | `Loomy` | 手机号 + 短信验证码 | ✅ 积分 | ✅ 每日首次登录积分 | ✅ | ✅ |
| ZCode（智谱） | `ZCode` / `ZCode 国际版` | 浏览器授权 + 服务端轮询 | ✅ token 额度 | ✅ 每日活动额度（本机浏览器铸造验证码令牌） | ✅ | ✅ |
| ModelScope（魔搭） | `ModelScope (魔搭)` / `ModelScope 国际版` | 粘贴 API Key（`ms-…`，登录菜单可一键打开令牌页） | ✅ 魔粒 | ✅ 每日登录魔粒 | ✅ | ✅ |
| 千问办公 | `千问办公` / `千问办公 (国际版)` | 浏览器授权（PKCE 设备流程） | ✅ 三档钱包积分 | ⚠️ 无每日签到；任务中心仅领 `REWARD_CLAIM` 类奖励 | ✅ | ✅ |
| AutoClaw（智谱） | `AutoClaw (智谱)` / `AutoClaw 国际版` | 手机号 + 短信验证码 | ✅ 积分 | ✅ 签到（先刷新令牌再签） | ✅ | ✅ |
| 豆包（字节） | `豆包` | 粘贴浏览器 Cookie（含 `sessionid`） | ✅ 订阅积分 | ✅ 每日签到（内置签名沙箱，无需浏览器） | ✅ | ✅ |

## 安装

**方式一：GitHub URL 安装**（推荐）

`设置 → 插件 → 安装` → 填 `https://github.com/087xiaoqian/alma-workbuddy-provider`

**方式二：手动复制**

把仓库根目录的以下文件放进 `<Alma 插件目录>/ai-model-hub/`（保留子目录结构）：

- `manifest.json`
- `main.js`
- `proxy.mjs`
- `transport.js`
- `adapters/`（目录：`workbuddy.mjs`、`lingxi.mjs`、`minimax.mjs`、`loomy.mjs`、`zcode.mjs`、`modelscope.mjs`、`qwenwork.mjs`、`autoclaw.mjs`、`doubao.mjs`、`doubao-bdms.mjs`、`zcode-official-identity.json`、`assets/doubao-bdms-sdk.173db50026.js`）

Windows 插件目录默认：`C:\Users\<你的用户名>\.config\alma\plugins\`。放入后在 `设置 → 插件` 点「刷新」，并授予 `providers:manage`、`chat:read`、`system:openExternal` 权限。

> 从旧的单平台 `workbuddy-provider` 升级：直接安装本插件即可。首次启动会自动把旧插件 `plugin-storage/workbuddy-provider/` 里已登录的 WorkBuddy 账号与设备盐迁移过来，之后可卸载旧插件。

## 使用

1. **状态栏跟随当前模型**：当前会话用哪个平台的模型，状态栏就只显示哪一家的积分（如 `WorkBuddy · 1564 积分`、`WPS 灵犀 · 2246 智点`）；使用别家模型时自动收起。切换模型或会话后 3 秒内跟随，余额每 60 秒自动重读上游。
2. **管理菜单（点状态栏项）**：**秒开**，直接显示各平台缓存余额；点某个平台行才去刷新该平台余额，若今天可领则当场领取。另有「刷新全部实时积分」「一键领取全部可领积分」「登录平台…」「退出登录…」。
3. **「领积分」按钮**：只在当前模型所属平台今天有可领积分时出现，点一下领取并刷新余额。
4. **模型选择器**：登录某平台后自动把它的模型加入启用列表（分组见上表），之后可在 `设置 → 提供商` 里勾选调整。
5. **登录入口**：`设置 → 提供商 → <平台> → 登录`，或管理菜单 →「登录平台…」。需要浏览器的登录方式会直接调起系统默认浏览器。

## 说明与风险

- **非官方接口**：各平台接入均使用其客户端自身接口，而非官方开放 API；上游收紧风控时可能失效。积分与额度均消耗你自己账号的真实额度。
- **本机存储**：所有 token / cookie 只保存在本机 Alma 的插件存储目录（`plugin-storage/ai-model-hub/store.json`），本地代理只监听 `127.0.0.1:17994`（仅回环地址可访问）。
- **只读原则**：签到 / 领取只在你在菜单里明确点击时触发，插件不会自动签到或改动账号状态。
- **自动刷新**：访问令牌临近过期时自动刷新（WorkBuddy、MiniMax、AutoClaw、千问办公等支持刷新令牌；灵犀 `wps_sid`、豆包 Cookie 过期后需重新登录）。

## 开发

- `main.ts` 是插件入口源码，用 Bun 编译为 `main.js`：
  `bun build main.ts --target node --format esm --outfile main.js`
- `proxy.mjs` 是本地代理（Node 原生，无依赖），按平台加载 `adapters/*.mjs`。
- 调试接口：`GET http://127.0.0.1:17994/healthz` 查看各平台 `signedIn`；`/p/<平台key>/{info,credits,checkin,models,login-choices,chat}`。

## 许可证

本插件代码采用 [MIT](LICENSE)。第三方代码许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
