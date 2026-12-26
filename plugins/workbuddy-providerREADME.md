<h1 align="center">WorkBuddy 模型接入（Alma 插件）</h1>

<p align="center"><b>把 WorkBuddy 模型（国内版与国际版）直接接入 Alma：自带 OAuth 登录，模型名旁实时显示积分倍率，限时免费与活动折扣一眼可见，流式对话与工具调用完整可用。</b></p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="#文档索引">文档索引</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="https://github.com/087xiaoqian/alma-workbuddy-provider/issues">问题反馈</a>
</p>

<p align="center">
  <a href="https://github.com/087xiaoqian/alma-workbuddy-provider"><img src="https://img.shields.io/badge/version-2.2.1-0e7490?style=flat-square" alt="version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/087xiaoqian/alma-workbuddy-provider?style=flat-square" alt="MIT license"></a>
  <a href="https://github.com/087xiaoqian/alma-workbuddy-provider/stargazers"><img src="https://img.shields.io/github/stars/087xiaoqian/alma-workbuddy-provider?style=flat-square" alt="GitHub stars"></a>
</p>

## 简介

一个独立的 [Alma](https://alma.now) `provider` 类型插件，把 WorkBuddy 的模型接到 Alma 的模型选择器。登录在浏览器里完成一次 OAuth 授权即可，不需要其它客户端或本地桌面端软件。

国内版与国际版是两个并行的账号空间，在模型选择器里分为两组：**`WorkBuddy`（国内版）** 与 **`WorkBuddy 国际版`（国际版）**，可同时登录、分别选用。模型列表每次从上游目录读取，模型名后附上当前的积分倍率。

插件本身不提供账号、不共享凭据、不绕过计费：每次调用都消耗**你自己账号**的额度，按上游给出的倍率真实扣费，插件从不修改账号状态。

## 风险提示

> **WorkBuddy 已开始限制非官方客户端请求。上游一旦收紧限制，插件可能失效。请先阅读[免责声明](#免责声明)，自行评估账号风险；使用官方 WorkBuddy 客户端始终是最安全的选择。**

本插件调用 WorkBuddy 客户端自身的接口（非官方开放 API），上游调整时可能需要跟着调整。详见[风险提示](docs/README/01-风险提示.md)与[已知限制](docs/README/06-已知限制.md)。

## 快速开始

前置：一个可用的 WorkBuddy 账号；支持 `provider` 类型插件的 Alma 桌面版；本机有可供本地代理使用的 `node`（或宿主自带运行时）。

```text
方式 A：GitHub URL 安装（当前推荐）
  设置 → 插件 → 安装 → 填入：
  https://github.com/087xiaoqian/alma-workbuddy-provider

方式 B：手动安装
  把 manifest.json、main.js、proxy.mjs、transport.js 放到：
  Windows: C:\Users\<你的用户名>\.config\alma\plugins\workbuddy-provider\
  然后在 设置 → 插件 点击「刷新」，确认权限 providers:manage 已授予。
```

安装、更新或卸载后，在**设置 → 插件**刷新（或重启宿主）。登录与账号管理有两个入口：输入框下方的**状态栏项「登录 WorkBuddy」**，以及**设置 → 提供商 → `WorkBuddy` / `WorkBuddy 国际版` →「登录」**。国际版模型在选择器里归属带后缀的「WorkBuddy 国际版」分组，方便与国内版区分。

首次使用建议先选带 `免费` 标签的模型（如活动期内的 `Deepseek-V4.1-Flash`）验证链路。价格标签每 10 分钟跟随上游目录缓存刷新一次，活动到期后自动恢复显示原价倍率。

### 受支持的宿主范围

- 宿主版本：支持 `provider` 类型插件（`context.providers.register`）并带有 `manifest.json` 校验的 Alma 版本；`engines.alma` 声明为 `>=0.1.0`，建议在最新桌面版上运行。
- 插件入口为编译好的 `main.js`，无需构建环境即可安装运行；提供源码 `main.ts` 供自行构建。
- 已在 Windows 真机验证：浏览器 OAuth 登录、流式对话、工具调用、模型倍率标签均正常。

## 更新

- **插件市场 / GitHub URL 安装的用户**：在 `设置 → 插件` 点击「检查更新」（或在提示有新版本时点「更新」）。Alma 会自动拉取新包并覆盖旧文件，**已保存的登录令牌、权限和启用模型列表都会保留**。
- **手动复制安装的用户**：Alma 没有记录安装来源，不会弹出更新提示。请在 `设置 → 插件` 卸载本插件，然后按「方式 A（GitHub URL）」重新安装。登录令牌存放在独立的插件存储目录，卸载插件目录不会清除它；升级后若模型选择器里找不到模型，到对应分组里重新启用一次即可。
- **从 1.x 升级**：1.x 依赖外部登录态；升级到 2.x 后需在状态栏或提供商页点一次「登录」，在浏览器完成一次授权即可。

## 功能一览

| 功能 | 说明 | 详细文档 |
| --- | --- | --- |
| 分区域分类 | 模型选择器分为 `WorkBuddy`（国内版）与 `WorkBuddy 国际版`（国际版）两组，各自独立登录与选模型 | [功能特性](docs/README/02-功能特性.md#分区域分类) |
| 内置 OAuth 登录 | 申请授权链接、浏览器确认、轮询换取凭据；登录会话不落盘、10 分钟超时，不依赖其它客户端 | [功能特性](docs/README/02-功能特性.md#登录与账号) |
| 国内版与国际版 | 国内版 `codebuddy.cn`、国际版 `workbuddy.ai` / `codebuddy.ai` 并行支持，可同时登录、切换区域 | [功能特性](docs/README/02-功能特性.md#登录与账号) |
| 令牌自动刷新 | 剩余有效期不足 2 分钟自动刷新并写回本地；边缘鉴权拒绝时强制刷新重试一次 | [工作原理](docs/README/03-工作原理.md) |
| 倍率标签 | 模型名后显示 `×倍率`、免费活动显示 `免费`、活动折扣显示 `折后 ×…`，按活动有效期实时判定 | [功能特性](docs/README/02-功能特性.md#模型与价格) |
| 目录与能力同步 | 自动同步模型 ID、上下文窗口、最大输出、工具调用/图片/推理档位能力 | [功能特性](docs/README/02-功能特性.md#模型与价格) |
| 对话与工具调用 | 走宿主标准 OpenAI 兼容链路，支持流式与非流式；上游渠道校验拒绝时自动按阶梯重试 | [工作原理](docs/README/03-工作原理.md) |
| 状态栏管理入口 | 输入框下方显示登录状态与积分余额，一键登录、切换账号区域、退出登录 | [功能特性](docs/README/02-功能特性.md) |
| 积分余额显示 | 状态栏实时显示各已登录区域的积分余额，每 5 分钟刷新 | [功能特性](docs/README/02-功能特性.md#积分余额与每日签到) |
| 每日签到领积分 | 状态栏「领积分」按钮一键签到，支持国内版与国际版，领完自动隐藏 | [功能特性](docs/README/02-功能特性.md#积分余额与每日签到) |

更多能力与细节见[功能特性](docs/README/02-功能特性.md)。

## 文档索引

各项能力的完整说明按章节放在 `docs/README/`，点击标题即可跳转：

**入门与安全**

- [风险提示](docs/README/01-风险提示.md) — 非官方接口风险与账号评估
- [安装与配置](docs/README/04-安装与配置.md) — 版本要求、三种安装方式、环境变量与数据文件说明
- [已知限制](docs/README/06-已知限制.md) — 套餐档位、型号不可用、限流与网络边界
- [免责声明](#免责声明) — 账号风险与使用边界

**核心功能**

- [功能特性](docs/README/02-功能特性.md) — 登录、多区域账号、价格标签、模型能力的完整说明
- [工作原理](docs/README/03-工作原理.md) — 整体结构、协议传输层来源与自包含说明、失败重试顺序

**进阶与项目**

- [开发](docs/README/05-开发.md) — 目录结构、本地调试、代理接口表、入口编译与协议层同步
- [更新日志](CHANGELOG.md) — 版本变更记录

第三方代码合规说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，许可证见下方。

## 平台支持

Windows 为主要开发与验证平台；macOS、Linux 按同样的回环代理 + Node 运行机制工作，但暂未做逐一真机验证。各平台差异主要在本地代理所使用的 Node 运行时探测顺序与凭据文件权限（Windows 下继承目录权限），详见[安装与配置](docs/README/04-安装与配置.md)。

## 免责声明

本项目**仅供个人学习和研究使用**，第三方接入存在账号或功能受限、**账号封禁**等风险；能够正常调用、正常扣费不代表获得官方授权。因使用本项目产生的后果由使用者自行承担，作者不对任何直接或间接损失负责。
本项目与腾讯、WorkBuddy 均无关联，未获其授权或认可。

## 许可证

[MIT](LICENSE) · Copyright (c) 2026 087xiaoqian

协议传输层代码在构建期由 MIT 许可的开源项目打包而来，版权声明与许可全文见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。本项目与上游项目官方无隶属关系。
