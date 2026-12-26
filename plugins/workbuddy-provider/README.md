# WorkBuddy 模型接入（Alma 插件）

把本机已登录的 **WorkBuddy** 模型接进 **[Alma](https://alma.now)**，在模型选择器里直接选。

- 模型名称旁直接显示**积分倍率**（如 `GPT-5.5（×3.31）`），限时免费显示 `免费`，活动折扣显示 `折后 ×…`。
- 自动同步上游模型目录（模型 ID、名称、上下文窗口、最大输出、是否支持工具调用 / 图片 / 思考档位）。
- 作为标准 Alma `provider` 类型插件注册，聊天、工具调用、流式输出都走 Alma 正常链路。
- 不需要单独的 API Key：用的是你本机已经登录好的 WorkBuddy 账号（登录态由 DSH 插件保管）。

> English summary: an Alma `provider` plugin that exposes the WorkBuddy models you're already signed in to on this machine — reusing the sign-in stored by the DeepSeek Harness plugin `dsh-connect-workbuddy` — with live credit-multiplier pricing shown next to each model name.

## 工作原理

```
Alma ──▶ 本插件 (main.js / main.ts) ──▶ 本地代理 proxy.mjs (127.0.0.1:17992)
                                          │  只监听回环地址，转发 OpenAI 兼容请求
                                          ▼
                       直接调用 DSH 插件 dsh-connect-workbuddy 自己的模块
                       （凭据读取 / 刷新、请求头构造、请求体预处理、渠道校验被拒后的重试）
                                          ▼
                              WorkBuddy 上游接口（消耗你自己账号的积分）
```

- 不复制、不逆向、不重新实现上游协议：运行时是 `import` 你机器上 `dsh-connect-workbuddy` 包里的代码，因此它更新协议时本插件通常能跟着走。
- 不接触也不需要 DSH 正在运行；只借用它的插件文件与凭据仓库（默认 `~/.dsh`）。

## 前置条件

1. **已安装并登录 WorkBuddy**（国内版或国际版账号）。
2. **已安装 DeepSeek Harness（DSH）**，并且在其桌面 profile 中安装好了插件 **`dsh-connect-workbuddy`**（默认位于 `~/.dsh/profiles/desktop/node_modules/dsh-connect-workbuddy`）。
   - 插件会扫描 `~/.dsh/profiles/*/node_modules/dsh-connect-workbuddy/lib/` 找到它；也可用环境变量 `WORKBUDDY_DSH_HOME`、`WORKBUDDY_DSH_PROFILE` 指定位置。
3. Alma 桌面端（支持 `provider` 类型插件的版本），且本机能用 `node` 运行 `.mjs`（插件会依次尝试 `process.execPath`、Alma 自带 node、PATH 中的 `node`）。

## 安装

### 方式一：插件市场（推荐）

Alma → 设置 → 插件 → Marketplace（插件市场）标签 → 搜索 `WorkBuddy 模型接入` → 安装。

### 方式二：从 GitHub URL 安装

Alma → 设置 → 插件 → 安装 → 填：

```
https://github.com/087xiaoqian/alma-workbuddy-provider
```

### 方式三：手动安装

把本仓库的 3 个文件复制到 Alma 插件目录下的一个文件夹里（例如 `workbuddy-provider`）：

- `manifest.json`
- `main.js`
- `proxy.mjs`

（`main.ts` 是源码，可不复制。）Windows 插件目录为 `C:\Users\<你>\.config\alma\plugins\`。

然后在 设置 → 插件 里点「刷新」，确认 `providers:manage` 权限为已授予。

## 使用

1. 安装后稍等 1～2 秒（插件会启动本地代理并注册提供商）。
2. 打开模型选择器，找到 **WorkBuddy** 分组，挑一个模型即可；也可以在 设置 → 提供商 里管理启用的模型。
3. 本机不需要手动启动任何服务；代理随插件自动启动、自动复用。

## 注意与风险

- **非官方接口**：WorkBuddy 上游限制非官方客户端的请求，接口或渠道校验一旦收紧，插件可能失效。账号与额度都是你自己的，请自行评估风险（上游作者 `dsh-connect-workbuddy` 也在 README 中提示了同样的问题）。
- **账号套餐限制**：个人免费版调用部分模型（例如部分 `gpt-*` 型号）会被上游以 `model_tier` 拒绝，本插件会原样返回错误说明，换模型即可。
- **仅限本机使用**：插件不会把凭据发到除 WorkBuddy 上游以外的任何地方；本地代理只绑定 `127.0.0.1`。
- **积分扣费**：除标注「免费」的活动外，调用会按上游倍率真实消耗你自己账号的积分。

## 配置（可选，环境变量）

| 变量 | 作用 | 默认值 |
| --- | --- | --- |
| `WORKBUDDY_DSH_HOME` | DSH 的数据目录 | `~/.dsh` |
| `WORKBUDDY_DSH_PROFILE` | 优先查找的 DSH profile 名 | `desktop`（并自动回退扫描其他 profile） |
| `WORKBUDDY_NODE` | 指定运行 `proxy.mjs` 的 node 可执行文件 | 自动探测 |
| `WORKBUDDY_CN_BASE` | 自定义国内网关（代理代码内部由 DSH 插件模块读取） | 空（内置网关） |

> 注意：本地代理固定监听 `127.0.0.1:17992`。如果多个插件实例同时激活，会复用已经在运行的健康代理，不会重复起进程。

## 从源码构建

本仓库同时提供 `main.ts`（源码）和 `main.js`（用 Bun 编译好的入口，`manifest.json` 指向它）。修改 `main.ts` 后重新编译：

```bash
bun build main.ts --target node --format esm --outfile main.js
```

## 致谢

- [`dsh-connect-workbuddy`](https://github.com/dingminhua/dsh-connect-workbuddy)（MIT）：本插件直接复用它的上游客户端与协议处理代码，没有它就没有这个插件。
- [`Alma`](https://github.com/yetone/alma)：插件平台。

## License

MIT — 见 [LICENSE](./LICENSE)。本插件不含任何上游第三方代码副本；运行时通过模块加载方式调用用户本机已安装的 `dsh-connect-workbuddy`。
