# Alma Session Skill Tracker · 会话 Skills & Tools

A desktop plugin for [Alma](https://alma.now). Hover over the compact **Skills ×N** badge for a summary or click it to inspect loaded skills, candidate tool definitions and completed calls. The interface is in Simplified Chinese.

## 安装

在 Alma 桌面版打开 **设置 → 插件 → 安装 → GitHub URL**，粘贴下方地址。需要支持侧栏面板和 TypeScript 插件的版本。

```text
https://github.com/Stxr/alma-session-skill-tracker
```

也可以将仓库根目录的文件放进 `~/.config/alma/plugins/session-skill-tracker/`，在插件设置里刷新并启用。分词器已随插件提供，无需单独安装依赖。

## 查看用量

打开会话后，将鼠标移到输入框下方的 **Skills ×N** 上查看摘要，点击打开侧栏。数字表示加载过的不同 Skill 数量。可在侧栏点击“刷新”重新读取数据。

| 标签 | 包含的内容 |
| --- | --- |
| Skills | 成功且带有标准标题的 Skill 调用，按名称合并。展开可查看首次和最近加载时间，以及返回文本中提供的目录。点击目录后可复制路径。 |
| Tools | 本机工具目录提供的候选定义，展开可查看描述和 JSON Schema。自动选择模式下，每次请求实际发送的工具清单可能不同。 |
| Calls | 会话中已结束的其他工具调用，按工具汇总次数、错误及返回内容。 |

## 统计边界与隐私

- 使用 `o200k_base` 在本机估算 Token。重复加载和调用按次累计。工具定义按名称、描述和输入结构的 JSON 估算。三页分别统计，请勿相加推算当前上下文或账单。
- 直接读取 `SKILL.md`、预先列出的技能、未保留在会话中的内容可能不会出现在 Skills 页。
- `chat:read` 用于获取会话信息。`network:localhost` 用于读取 Alma 本机的会话消息和工具目录。`ui:webview` 用于呈现侧栏。插件不将会话上传到外部服务，也不另存聊天记录。
- 统计依赖 Alma 的本机接口和消息格式。分享截图时请留意 Skill 路径中可能出现的本地用户名。

## Installation and interpretation

In Alma Desktop, go to **Settings → Plugins → Install → GitHub URL** and paste the repository URL above. Use a build with TypeScript plugin and side panel support. Only local Alma endpoints are queried. **Tools** estimates the local candidate catalog. The exact tools sent with any individual request are unknown. **Calls** counts recorded non-Skill outputs. Estimates are independent of provider billing.

## Third-party component

`tokenizer.js` bundles `countTokens` from [gpt-tokenizer 3.4.0](https://www.npmjs.com/package/gpt-tokenizer/v/3.4.0), entry point `gpt-tokenizer/encoding/o200k_base`, using esbuild 0.25.12 with browser platform, ESM output and minification. See [the tokenizer license](LICENSE-gpt-tokenizer).
