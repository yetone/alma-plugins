# Workspace MR Picker

[中文说明](#中文说明) · MIT · [Davied-H](https://github.com/Davied-H)

Review a pull or merge request without copying links or switching away from the current Alma conversation. Pick one or more requests from the workspace's Git `origin`. The review asks for two sentences per change — **what changed** and **how it works** — followed by findings with file and line references. The panel and the requested review are in Chinese.

## Install and use

1. In Alma Desktop, open **Settings → Plugins → Marketplace** and search for **Workspace MR Picker** once listed. For a local install, copy only this plugin directory into Alma's plugins directory and refresh Plugins. Use a recent version with TypeScript entries, panels, toolbar buttons, and the `alma` CLI. No npm install or custom review skill is required.
2. Make `git`, `alma` and the applicable service CLI available to Alma. Open a conversation bound to a local Git workspace with a trusted `origin`.
3. Click **打开 MR/PR 大面板** in the composer toolbar. Filter the loaded page by state, number, title, branch or author. GitHub also shows requested reviewers. Select requests from this repository.
4. Keep the conversation's model or select a provider and model for this request. **一键发起 Review** sends immediately, not as a draft. If delivery is uncertain, check the conversation before retrying.

| Service | List access |
| --- | --- |
| GitHub | `gh` signed in to the GitHub host |
| GitLab | `glab` signed in to the GitLab host |
| Gitee | `gitee` CLI with `pr list` and JSON output |
| Gitea | Anonymous HTTPS access to the repository's `/api/v1` pull request endpoint; private repositories requiring authentication are not supported |

By default, only `github.com`, `gitlab.com` and `gitee.com` are recognized. For self-hosted services, set `customHosts` in plugin settings, e.g. `gitea=forge.example.org:8443,gitlab=lab.example.org,github=hub.example.org`. Entries match exact HTTPS hosts and nonstandard web ports, not SSH ports. Do not include credentials or paths.

## Data and permissions

- The plugin uses local executables to resolve the thread, workspace, remote and models, and to list requests. It uses network access for Gitea. It does not ask for a separate API key. The panel, settings, notifications and chat permissions support selection, status and delivery.
- A successful send stores the selected records, including descriptions, in local plugin storage scoped to the thread, workspace and repository. The `selected` and `list` tools can return saved references and open requests to Alma.
- The initial review prompt includes repository and request links and numbers, not the full diff. Alma needs tools and repository access to inspect the diff. Repository content may reach the selected model provider and incur usage charges. Only use a provider approved for that code.
- Read-only is an instruction to the model, not a sandbox. The plugin does not post reviews, approve requests or merge changes. Review tool permissions in Alma. If the diff is unavailable, the prompt asks the model to report the gap rather than guess.

## 中文说明

从当前工作区的 `origin` 直接选 MR/PR，不用复制链接。支持多选；每项先用两句话说明**改了什么、怎么实现**，再列出有代码位置和依据的问题。纯文档变更说明内容与组织方式，不把计划当成已实现的功能。

1. 上架后在 Alma 桌面端的「设置 → 插件 → 插件市场」搜索 **Workspace MR Picker**。本地安装可将本插件目录放入 Alma 插件目录后刷新。需要支持 TypeScript 入口、侧栏面板、工具栏按钮和命令行的新版 Alma，无需安装额外审查技能。
2. 确保 Alma 能找到 `git`、`alma` 和对应平台的命令行工具。GitHub、GitLab、Gitee 分别使用已登录的 `gh`、`glab`、`gitee`。Gitea 仅支持允许匿名 HTTPS 读取的接口，不支持需要鉴权的私有仓库。
3. 在绑定本地 Git 项目的对话里点「打开 MR/PR 大面板」。按状态筛选，搜索编号、标题、分支或作者。仅搜索已加载的列表，GitHub 还显示待审查人。
4. 勾选一项或多项，默认沿用当前对话模型，也可以指定这次使用的 Provider 和模型。点击「一键发起 Review」会**直接发送到当前对话**。发送结果不明确时请先查对话，避免重复计费。

**自建服务：** 默认仅识别 `github.com`、`gitlab.com` 和 `gitee.com`。使用 Gitea 或自建 GitLab、GitHub 时，在插件设置的 `customHosts` 填入可信主机，例如 `gitea=forge.example.org:8443,gitlab=lab.example.org,github=hub.example.org`。按 HTTPS 主机名和非标准网页端口精确匹配，不填 SSH 端口、账号、密码或路径。

**权限与隐私：** 插件会调用本机命令读取会话、工作区、远端、模型和 MR/PR 列表，Gitea 通过网络读取。面板、设置、通知和会话权限用于选择与发送。发送成功后按会话、工作区和仓库在本地保存所选记录（含描述）；`selected` 和 `list` 两个工具可向 Alma 返回已选引用和开放列表。

只在可信项目中使用。初始请求包含项目、编号和链接；实际差异由 Alma 使用可用工具读取，无法读取时应说明缺口。代码可能交给所选模型服务商处理并产生费用。只读是对模型的要求，不代替工具权限控制。插件本身不会在代码平台评论、批准或合并。

## Tests / 测试

Node.js 24+, from this directory / 在本目录运行：

```sh
node --test main.test.mjs
```

The test suite uses simulated service responses and does not send a real review. / 测试使用模拟数据，不发送真实审查请求。
