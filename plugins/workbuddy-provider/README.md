# WorkBuddy 模型接入（Alma 插件）

把 **WorkBuddy** 的模型直接接进 **[Alma](https://alma.now)**，在模型选择器里选来用。

**不需要安装 DeepSeek Harness（DSH），也不需要安装 WorkBuddy 桌面 App** —— 插件自带 WorkBuddy 的 OAuth 登录。

- 🔑 **自带登录**：在 Alma 里点一下登录，浏览器里确认授权即可；token 存本机、过期自动刷新。
- 🏷️ **名字旁标价格**：模型名后直接显示积分倍率（如 `GPT-5.5（×3.31）`），限时免费显示 `免费`，活动折扣显示 `折后 ×…`。
- 🔄 **目录实时同步**：模型列表、上下文窗口、最大输出、工具调用 / 图片 / 思考档位能力均从上游同步。
- 👥 **多账号多区域**：支持国内版与国际版，可同时登录、切换使用的区域，也可单独退出。
- 🧰 **标准提供商插件**：作为 Alma `provider` 类型插件注册，流式对话、工具调用都走 Alma 正常链路。

> English summary: a standalone Alma `provider` plugin that brings WorkBuddy models into Alma's model picker. It signs in to WorkBuddy via OAuth in the browser (no DeepSeek Harness or desktop app required), stores tokens locally with automatic refresh, and shows live credit-multiplier pricing next to each model name.

## 工作原理

```
Alma ──▶ main.js（provider 插件）──▶ 本地代理 proxy.mjs（只监听 127.0.0.1:17992）
                                      ├── OAuth 登录 / token 刷新（直接请求 WorkBuddy 上游）
                                      ├── token、设备盐 → 存在 Alma 插件存储目录
                                      └── 调用上游模型接口（使用 transport.js）
```

- `transport.js` 是从 [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)（MIT 许可，Copyright (c) 2026 LaoDing）打包来的**协议传输层代码**：负责上游请求头构造、请求体预处理、模型目录读取、token 刷新、以及上游渠道校验拒绝时的重试处理。仅在构建时打包，**运行时完全自包含**，不包含也不读取 DSH 的文件或配置。
- 因为 OAuth 登录是独立的，新用户在 Alma 里登录一次就能用；token 只保存在本机，除 WorkBuddy 上游外不发给任何第三方。

## 安装

### 方式一：插件市场（上架后）

Alma → 设置 → 插件 → Marketplace（插件市场）标签 → 搜索 `WorkBuddy 模型接入` → 安装。

### 方式二：从 GitHub URL 安装

Alma → 设置 → 插件 → 安装 → 填入：

```
https://github.com/087xiaoqian/alma-workbuddy-provider
```

### 方式三：手动安装

把仓库中的 `manifest.json`、`main.js`、`proxy.mjs`、`transport.js` 放到 Alma 插件目录的一个子文件夹里（如 `workbuddy-provider`）。Windows 下默认是：

```
C:\Users\<你的用户名>\.config\alma\plugins\workbuddy-provider\
```

然后到 设置 → 插件 点击「刷新」，确认插件权限 `providers:manage` 已授予。

## 登录与使用

1. 安装激活后，有两种登录入口任选其一：
   - **输入框下方状态栏**：点击 `登录 WorkBuddy` → 选择区域（国际版 `workbuddy.ai` / 国际版 `codebuddy.ai` / 国内版 `codebuddy.cn`）→ 浏览器打开授权页确认登录；
   - **设置页**：设置 → 提供商 → 找到 `WorkBuddy` → 点击「登录」按钮，同样完成 OAuth 授权。
2. 登录成功后，打开模型选择器就能看到 **WorkBuddy** 分组里的模型（带积分倍率标签）。
3. 想切换账号区域或退出登录：点击状态栏的 `WorkBuddy（…）` 项 → 选择对应操作。

## 注意与风险

- **非官方接口**：本插件调的是 WorkBuddy 客户端使用的接口，并非开放给第三方的官方 API。上游一旦收紧限制（例如加强客户端校验），接口可能失效。账号额度是你自己的，请自行评估风险。
- **积分扣费**：除模型名标注「免费」的活动外，调用会按上游倍率**真实消耗你自己账号的积分**。
- **套餐限制**：个人免费版账号调用部分模型（如部分 `gpt-*` 型号）会被上游以 `model_tier` 错误拒绝，插件会把原因原样返回，换模型即可。
- **隐私与存储**：token 保存在本机 Alma 的插件存储目录（`plugin-storage/workbuddy-provider/credentials.json`，不随插件目录一起分发），不会上传给任何第三方；代理只监听 `127.0.0.1`，外部机器无法访问。文件的访问权限在 macOS / Linux 上限制为当前用户（`0600`），Windows 下继承所在目录的用户权限。

## 环境变量（可选）

| 变量 | 作用 | 默认值 |
| --- | --- | --- |
| `WORKBUDDY_PROXY_PORT` | 本地代理端口（仅在手动单独运行 `proxy.mjs` 时生效；作为插件运行时由入口固定为 `17992`） | `0`（单独运行时自动分配） |
| `WORKBUDDY_CN_BASE` | 自定义国内网关（上游插件支持的白名单域名） | 空（内置 `https://copilot.tencent.com`） |
| `WORKBUDDY_NODE` | 指定运行 `proxy.mjs` 的 node 可执行文件路径 | 自动探测 |

数据目录：Alma 插件存储目录（通过环境变量传给代理）；未设置时退回 `~/.workbuddy-alma-provider`。

## 开发与构建

本仓库同时提供源码与编译产物：

- `main.ts` → 编译为 `main.js`（`manifest.json` 指向 `main.js`）
- `proxy.mjs` → 本地代理（直接运行，无需编译）
- `transport.js` → 打包好的上游协议传输层（**已提交进仓库**，普通用户安装后无需构建）

修改 `main.ts` 后：

```bash
bun build main.ts --target node --format esm --outfile main.js
```

维护者若想同步更新上游协议代码（仅在维护者机器上需要装一次 `dsh-connect-workbuddy` 用于提取代码）：

```bash
# 需要 bun 与 node
node scripts/build-transport.mjs
```

该脚本会从 `~/.dsh/profiles/*/node_modules/dsh-connect-workbuddy/lib/host-heartbeat-*.js` 提取所需模块打包，并自动写入版权声明。若上游新版本改了内部导出名，请同步调整脚本里的映射。用户安装/使用本插件不需要执行这一步。

## 致谢与许可

- [`dsh-connect-workbuddy`](https://github.com/dingminhua/dsh-connect-workbuddy)（MIT，Copyright (c) 2026 LaoDing）：上游协议传输代码来源，相关许可全文见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。
- [`Alma`](https://github.com/yetone/alma)：插件平台。

本插件自身代码采用 **MIT License**（见 [LICENSE](./LICENSE)）。与 `dsh-connect-workbuddy` 官方无隶属关系。
