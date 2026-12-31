# Alma Wallpaper · 棱镜

**Windows x64 · 3.0.0-beta.10 · MIT · SsiTuT**　[English](#english)

用本地图片设置聊天背景，或在整个 Alma 窗口播放 MP4。可以分别调节左栏、聊天区和右栏的强度。视频由透明窗口叠加，强度过高会给文字染色。想看清文字，可以开启清晰阅读，让聊天区显示静帧，两侧继续播放。

<img src="./studio.png" width="340" alt="棱镜工作台，内置极光、背景强度和分栏设置">

上图为真实面板在隔离浏览器中的截图，使用模拟图库和布局接口。插件界面为中文。

自动续播时，重载插件会保持静态背景隐藏。直接禁用插件可能保留空白背景或阅读帧，需要恢复静态壁纸时请先停止动态层。图库不再自动展示旧背景缓存，原文件保留。

## 安装与试用

1. 使用 Windows x64 桌面版 Alma 0.4.x。本版在 0.4.3220 环境测试。需要系统 .NET Framework 4.x、WPF 和视频解码器。播放器未签名，请先核对来源或自行编译。
2. 升级前停止动态层，点「还原左栏」（如调过栏宽）和「还原外观」，禁用旧版，备份旧目录到插件目录外。
3. 手动安装时解压 ZIP，将含 manifest.json 的文件夹放到 `%USERPROFILE%\.config\alma\plugins\alma-prism`。确认 main.js、PrismLayer.exe 和两个 HTML 文件直接位于该目录。
4. 在 Alma 插件设置中刷新并启用 Alma Prism · 棱镜。点击输入栏三角图标，先选「极光」应用双主题，再点「本地文件」选图片或 MP4。可通过「停止棱镜动态层」命令停止视频。
5. 卸载前按第 2 步还原并禁用，然后移走插件目录。还原会切回原主题选择和模式，保留创建的棱镜主题及插件存储。侧栏宽度单独还原。禁用本身不会自动还原所有设置。

## 兼容性与权限

- 不需要 Steam。启动时查询当前用户 Steam 注册表和库目录，读取首个含 Wallpaper Engine 数字项目目录的库。支持图片预览和视频，无法运行场景项目。未附带工坊壁纸。
- 图片处理使用运行中的 Alma 安装目录内的 sharp。动态层只在通过 0.4.x 版本检查后启动。MP4 黑屏时先检查系统解码器。截帧需要 PATH 中的 ffmpeg.exe，低负载转码和 WebM 还需要同目录的 ffprobe.exe。分栏位置变化后可手动校准。
- `settings:read/write` 与 `network:localhost` 用于本机 Alma 设置和自定义主题接口，涉及深浅主题、背景、配色及左栏宽度。插件未设置外部媒体上传服务。
- `filesystem:read/write/delete` 用于选择的本地媒体、工坊预览、插件存储、生成的背景及转码缓存清理。图库会记住本地路径，启用时可恢复上次视频。
- `ui:webview` 用于工作台。`process:spawn` 用于 Windows 文件选择器（固定 PowerShell 命令）、reg.exe、媒体工具和随附的 PrismLayer.exe。请只使用可信媒体与工具。

## 构建与验证

在目录内用 PowerShell 运行 `.\build.ps1`。使用 PATH 中的 Bun 或默认安装的 Alma 自带 Bun、Windows Framework64 的 csc.exe 和 WPF 引用，以及 Node 24。脚本从 main.ts 和 PrismLayer.cs 生成 main.js 和 PrismLayer.exe。编译器可能产生不同的时间戳和模块标识。

使用 Alma 自带的 Node 24 在插件目录运行 `node test.mjs "本地短片.mp4"`，选择小型可解码测试片，需要 FFmpeg。该测试模拟 Alma API、Steam 缺失及播放器事件，实际生成图片和静帧。仅在独立测试进程运行。测试不等同于多机器市场安装验证。

## English

Stop video before disabling Prism to restore the still wallpaper. Reload keeps it suspended for automatic playback. Legacy cached pictures are no longer listed automatically.

Alma Prism adds local pictures, MP4 overlays, per-column controls and a reading mode to Alma 0.4.x on Windows x64. The UI is Chinese. Video sits above the app and can tint text. Reading mode uses a still in the chat area. Steam is optional.

Extract the folder containing manifest.json into `%USERPROFILE%\.config\alma\plugins\alma-prism`, refresh plugins and enable Prism. Open the triangle button, apply 极光 first and choose 本地文件. Before upgrading or removing, stop playback, restore sidebar width and appearance with 还原左栏 and 还原外观, then disable. Plugin data and Prism theme definitions remain.

The plugin reads local media and Steam metadata, manages generated caches, changes appearance through localhost and launches a fixed PowerShell picker, reg.exe, optional FFmpeg tools and an unsigned WPF player. Review the source or rebuild with build.ps1. Requires Alma's sharp and system codecs. Use FFmpeg for frame extraction and FFmpeg plus ffprobe for transcoding. Tested on one Windows environment with mocked plugin APIs and a separate player smoke test.
