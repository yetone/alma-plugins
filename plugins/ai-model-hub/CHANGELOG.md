# Changelog

## 1.9.1

- 测速对比改进：按归一化模型名分组，把日期 / 区域 / 促销等说明后缀合并（如 `deepseek-v4.1-flash`、`deepseek-v4.1-flash-1214`、`person-deepseek-v4-1-flash-261017` / `DeepSeek V4.1 Flash · 1214 更新 0.01x` 归为同一模型），并忽略倍率标签与展示名差异；每个渠道用各自的精确模型 ID 发起测试，结果里显示实际使用的 ID。

## 1.9.0

- 新增「同模型多渠道测速对比」：管理菜单 →「📊 同模型多渠道测速对比…」。自动列出已登录平台共有的模型 ID，选模型与提示词后并发测试各渠道，按输出 token/s 排序展示首字延迟（TTFB）、总耗时、输出 token 数（上游未给 usage 时按字符估算并标注）。
- 代理新增 `POST /benchmark`（跨渠道）与 `POST /p/<key>/bench`（单渠道）接口。

## 1.8.3

- 修复灵犀领取返回消息里引用了未定义的 `name` 变量（领取本身已到账，但接口报 `name is not defined`）。

## 1.8.2

- 修复灵犀签到误判「今日已领」：上游任务状态是 `incomplete` / `claimed`，每日签到是否可领要看 `extra.check_in_days` 中当天那项的 `status === "available"`；`incomplete` 的一次性任务需要用户先完成动作，不自动领取。
- 修复豆包每天误报「可领」：新增只读 `landing/get` 活动探测；`710010702` 表示当前没有可领签到活动（非签名故障），不再显示必失败的领取按钮。

## 1.8.1

- 修复：manifest 漏了 `notifications` 权限，导致所有提示弹窗（领取成功、已在浏览器打开、登录结果等）被 Alma 静默拒绝（日志 `Missing notification permission`）。已补上该权限。

## 1.8.0

首个开源聚合版：把原来的单平台 `workbuddy-provider` 升级为多平台聚合插件 `ai-model-hub`，一次安装覆盖 9 家平台（WorkBuddy 国内/国际、WPS 灵犀、MiniMax Code、Loomy、ZCode、ModelScope 魔搭、千问办公、AutoClaw、豆包）。

- 统一管理菜单：点状态栏项秒开（内存缓存），点某个平台行才刷新该平台余额，可领则当场领取；支持刷新全部、一键领取全部、登录/退出平台。
- 状态栏跟随当前会话模型，只显示当前平台的实时积分与「领积分」按钮。
- 模型选择器按平台分组，模型名带倍率/折扣标签，上下文窗口随目录同步。
- 新增 `system:openExternal` 权限：需要浏览器的登录方式由插件调起系统默认浏览器（Alma 无界面模式下 `ui.openExternal` 不生效时的兜底）。
- 文档重写：补齐全部平台说明、安装步骤与开发说明；第三方署名补上 dsh-providers-hub（MIT）。

## 1.7.4

- 修复「打开魔搭访问令牌页面」没反应：Alma 服务端为 headless 时 `context.ui.openExternal` 只打日志不真开浏览器。现在插件自行调用系统默认浏览器（Windows `cmd /c start`、macOS `open`、Linux `xdg-open`）打开链接。
- 同样的修复适用于所有走 `verificationUri` 的 OAuth 登录（WorkBuddy / MiniMax / ZCode 等）。

## 1.7.3

- 魔搭（ModelScope 国内/国际）登录选项新增「🌐 打开魔搭访问令牌页面」：一键用浏览器打开对应控制台的访问令牌页（国内 modelscope.cn / 国际 modelscope.ai），打开后继续进入粘贴 API Key 的输入框。
- 魔搭 API Key 输入框提示里带上访问令牌页地址，方便复制。

## 1.7.2

- 菜单提速：打开时不再逐平台联网拉余额（改用内存缓存，秒开）；点某个平台行时才刷新该平台余额，可领则当场领取。状态栏改为缓存先行 + 并发刷新 credits/checkin，并在后台预热全部平台缓存。
- 状态栏与菜单改为并发请求（credits + checkin 一次往返）。

## 1.7.1

- 豆包：模型缺 `contextWindow` 时用 128000 兜底（否则 Alma 模型切换会因缺少上下文容量报错）。

## 1.7.0

- 新增豆包（字节）适配：粘贴 Cookie 登录（支持 Cookie 行 / 整段 cURL）、额度余额（overview，POST）、模型目录（brief_list，带倍率标签）、对话（/chat/completion 自定义 SSE）、每日签到（node:vm 沙箱跑内置 bdms SDK 产 a_bogus 签名，零浏览器）。

## 1.6.0

- 新增 AutoClaw（智谱清言桌面端）国内/国际版适配：短信验证码登录（MD5 签名）、token 自动刷新、OpenAI 兼容对话（自动补白名单 system 前缀 + X-Authorization 认证）、模型配置目录（含自动补 `zai_glm-5.3-flash`）、钱包积分余额与每日签到（先刷新 token 再签，遵循服务端顺序）。
- 千问办公接入任务中心 `REWARD_CLAIM` 领取（1.5.1 已部署）。

## 1.5.1

- 千问办公接入「任务中心」：可查看/一键领取 `REWARD_CLAIM` 类型任务的积分奖励（`/api/marketing/v1/tasks/{id}/claim-reward`）；`EXECUTION` 类型（需在官方客户端真实对话）不会去碰、不上报进度。当前账号任务全是 EXECUTION，故显示「暂无可领奖励」。

## 1.5.0

- 新增千问办公（国内/国际版）适配：PKCE 设备流程登录、MaaS 会话换票 + OpenAI chat/completions / Anthropic messages 对话、三档积分钱包余额、chat-modes 模型目录（含倍率）。

## 1.4.2

- 移除 TRAE 适配（其对话端点新增严格请求头校验，未接通，先搁置）。

## 1.4.1

- 移除 Cline 适配（用户决定不收录）。

## 1.4.0

- 新增 ModelScope（魔搭）国内与国际版适配：粘贴 API Key 登录、魔粒余额、每日登录魔粒领取、OpenAI 兼容对话与模型目录。

## 1.3.1

- ZCode 修复：credits 返回值改为纯数字（之前误返回对象导致余额显示成对象）；模型目录改为解析上游下发的 CDN 目录（含 GLM-5.4 等 5 个模型及其上下文/视觉/思考档位）；新增营销投放来源的可领额度合并与领取后 confirm 回报；版本号按上游门槛抬到 4.0.0（目录用 4.1.2）。

## 1.3.0

- 新增 ZCode（智谱 z.ai / bigmodel）国内与国际版适配：服务端 CLI 轮询登录、编码套餐 / 活动额度双通道对话（Anthropic Messages，含官方身份块与思考档位）、套餐额度余额、每日活动额度领取（本机浏览器铸造阿里云无感验证令牌）。
- 状态栏与菜单的积分单位改为读取各平台上游下发的单位（ZCode 显示 token 量级）。

## 1.2.2

- 菜单进一步精简：去掉「实时积分」说明头和分隔行，每个平台两行（平台名 / 积分 · 状态），下方为单行操作项。

## 1.2.1

- 重排积分菜单：按平台分行显示（平台名 + 独立积分值 + 签到状态副行），今日可领的排最上面并可直接点击领取；管理操作独立分区。

## 1.2.0

- 状态栏改为跟随当前会话模型：当前用哪个平台的模型，就只显示哪一家的积分；使用非本插件模型时自动收起状态栏项。
- 切换模型（切会话或换模型）3 秒内自动跟随；只有当前平台有可领积分时才显示「领积分」按钮。
- 新增 `chat:read` 权限（用于读取当前会话使用的模型名）。

## 1.1.1

- 修复 MiniMax 签到「假成功不到账」问题：上游对不带客户端签名参数的 `/signin/claim` 返回 `claim_result: 1` 但积分并不入账。现改为按官方客户端（`MiniMaxCode`）方式构造带 `yy` / `x-signature` / `user_id` 的签名请求，并按官方枚举（1=未到、2=可领、3=已领）判断状态。
- 签到后再次读取状态确认已签，若仍未落账则明确报错，不再误报「签到成功」。
- 自动读取并缓存 `realUserID`（`/v1/api/user/info?device_platform=web&biz_id=3`），已有登录态无需重新登录。

## 1.1.0

- 新增 Loomy（科大讯飞）适配：手机号短信验证码登录、永久/每日赠送积分余额、每日首次登录积分领取、模型倍率标签。

## 1.0.0

- 首个聚合版本：整合 WorkBuddy（国内/国际）、WPS 灵犀、MiniMax Code（国内/国际），统一状态栏实时积分与一键领取。
