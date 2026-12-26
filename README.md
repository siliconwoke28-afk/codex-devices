# Codex Devices

[English](README.en.md) · [安全与隐私](SECURITY.md) · [MIT](LICENSE)

在 Windows 主机运行 Codex，让它通过 MCP 读取另一台电脑上**由你选定**的文件夹、应用控件和网页。Mac 或 Windows 客户端主动建立 SSH 隧道。你在客户端选择共享范围、审核操作、随时停止。

如果你在用 OpenCodex，可以继续用它聊天。Codex Devices 独立提供设备工具，也能直接配合 Codex CLI 使用。本项目由社区维护，与 OpenAI、浏览器厂商无隶属关系。

![Codex Devices 的本机授权窗口，默认未共享任何文件夹和应用](docs/desktop.png)

## 1.2 Agent 协作

在 Mac 或 Windows 上打开 **Agent 协作 → 添加接单端**。无需共享整个桌面，也无需开启浏览器。主机和客户端一起更新到 1.2，重新连接主机 MCP。

| 程序 | 怎样接收任务 |
| --- | --- |
| TRAE / TraeWork | 已登录的 TRAE CLI 可新建独立 ACP 会话并接续上轮。已有的桌面对话通过 MCP 收件箱主动取件。 |
| WorkBuddy | 桌面端可主动取件。持有开放平台本地助理授权的用户还可按账号直接发送。 |
| DeepSeek Harness | 通过已安装的 dsh 命令开启独立 ACP 会话，或配置 MCP 收件箱。 |

默认在本机逐条确认。可在本次连接选择自动接单，锁屏、休眠或退出时停止。任务可能使用接收程序的已有权限、访问网络或消耗模型额度。参阅 [安装、测试第一条消息和常见问题](docs/collaboration.md)。

![Agent 协作面板，使用示例数据](docs/collaboration.png)

## 1.1 设备调度和 Agent 接入

**设备与任务 → 批量派发** 支持给 2–8 个在线会话分别安排操作，也能把 Blender 连续帧分给 1–8 台指定的渲染电脑。按批次查看进度、结果和失败原因，或停止剩余任务。

![设备与任务面板，使用示例数据](docs/fleet.png)

**Agent 接入** 为支持 MCP stdio 的 Agent 勾选会话、选择只读或可操作、设置有效期和撤销访问。Mac 和 Windows 可以复制本机 SSH 配置，主机上的 Agent 可以复制本地 Node 配置。主机系统账户仍是信任边界。

升级时请更新主机和所有参与设备，重新加载 Chrome 扩展，停止旧共享后重新开启，再重新连接 MCP。原有本地授权保留。见 [使用和调度示例](docs/platform.md)。

<details>
<summary>查看连续帧派发和 Agent 授权示例</summary>

![分配 Blender 连续帧](docs/frames.png)

![创建只读 Agent 配置](docs/agents-new.png)

![复制和撤销 MCP 配置](docs/agents.png)

</details>

## 可以做什么

| 共享内容 | 支持的操作 | 边界 |
| --- | --- | --- |
| 指定文件夹 | 查看目录、分页读取、写入、移动、复制、暂存与恢复 | 默认只读。授权含隐藏文件与子目录。单次写入最多 32 KiB。跨设备复制单文件可达 512 MiB |
| Blender 渲染 | 指定另一台电脑或按队列长度分配，查询进度、取消任务、取回 PNG | 单帧或最多 64 帧，使用已打包的 `.blend`。仅处理可信工程 |
| 指定应用 | 启动、聚焦、读取可访问控件、按下按钮、填入文本、关闭 | 使用 macOS 辅助功能或 Windows UI Automation。自绘界面和多进程应用可能无法操作 |
| Chrome 扩展 | 单页、指定网站或全部普通网页。支持多标签页切换、快照、点击与填写 | 需要在客户端安装扩展。浏览器内部页面和系统对话框不受支持 |
| Mac 上的 ego(lite) | 专用工作区、网页日期和下拉框、按端口授权本机网页 | 由你选择 Profile。不会接管整个浏览器，也不提供通用 CDP 端口 |

不提供通用远程 Shell、桌面视频流或全局键鼠。共享应用可以使用本机账户的权限，可能访问授权文件夹之外的数据。建议先用空测试目录。

## 第一次连接

### 1. 在运行 Codex 的 Windows 主机上安装

需要 Git、Node.js 24、已登录的 Codex CLI 和可用的 OpenSSH 服务器。下面两步使用同一个 Windows 用户。SSH 登录环境也要能找到 `node.exe`。主机使用 Windows 命令环境，客户端支持 Windows x64 和 Intel Mac。

```powershell
Set-Location $HOME
git clone https://github.com/siliconwoke28-afk/codex-devices.git
Set-Location codex-devices
npm.cmd ci --omit=dev --ignore-scripts
codex mcp add codex_devices -- (Get-Command node.exe).Source (Resolve-Path .\mcp.mjs).Path
codex mcp get codex_devices
```

默认主机目录为 `%USERPROFILE%\codex-devices`。如果已注册同名 MCP 服务，先确认它属于哪套部署。独立版使用单独的会话目录和本机设置。请勿直接覆盖其他版本的注册项。注册后新开一个 Codex 会话。

### 2. 在要共享的 Mac 或 Windows 上启动

先在客户端验证能用系统 OpenSSH 密钥登录主机，并核对主机指纹。例如配置 SSH 别名 `my-host` 后，运行 `ssh -o BatchMode=yes my-host node.exe --version` 检查环境。客户端不会自动接受未知主机。

**只共享文件夹或应用**，安装 Node.js 24 后在客户端克隆本仓库，双击 `Desktop-Mac.command` 或 `Desktop-Windows.cmd`。终端模式直接使用 Node 内置模块，不需要再安装 npm 依赖。

**使用图形界面或浏览器**，在要安装客户端的电脑上运行以下命令。Windows PowerShell 可将 `npm` 换为 `npm.cmd`。

```sh
git clone https://github.com/siliconwoke28-afk/codex-devices.git
cd codex-devices
npm ci --ignore-scripts
npm ci --prefix gui --ignore-scripts
npm run build
```

在 `dist` 里打开对应的程序。Windows 请保留完整的程序目录。Mac 构建需要本机签名工具，生成的是本地临时签名应用，未做 Apple 公证。公开版不含任何预置的服务器地址。

### 3. 选择要共享的内容

1. 打开「设置」，填写已验证的 SSH 别名或 `用户名@主机`。非默认端口在系统 SSH 配置中指定。
2. 添加一个文件夹，保持只读，点击「开始共享」。看到「共享中」后，在主机 Codex 里输入下方请求。
3. 若要操作网页，进入「浏览器」。Chrome 在扩展管理页加载仓库里的 `extension` 文件夹。Mac 上的 ego(lite) 需要先完成浏览器初始设置，再检测并选择专用 Profile。详见 [Mac 使用说明](client/Mac-使用说明.txt)。

> 用 codex_devices 列出在线设备，只列出我刚共享的测试目录第一层文件名，不修改文件。

## 把 Blender 渲染交给另一台电脑

例如，Mac 上保存工程，Windows 工作站负责渲染。运行 Codex 的主机可以和其中一台电脑是同一台。两端都要从客户端连接同一个主机账号，分别开启本机共享并选择不同的编号。主机与两个客户端均需 0.6.0 或更新版本。更新后重新共享，并新开 Codex 会话。

1. 在发起电脑上，把工程资源打包进 `.blend` 并保存。共享所在文件夹，切换至「读写」，以便取回图片。
2. 在渲染机的「本机授权 → Blender 渲染」中选择已安装的 `blender.exe` 或 `Blender.app`。这是独立的渲染权限。如果已把同一程序加入普通应用，请先移除那一项。无需共享渲染机的其他文件夹。
3. 告诉 Codex 要发哪份工程、哪一帧、用哪台电脑以及保存的位置。渲染机确认接收工程，发起电脑确认保存。可以单独为可信主机设置「始终允许」。

> 用 codex_devices 把我 Mac 的 product.blend 发到工作站渲染第 12 帧，结果存回同一文件夹的 preview-12.png。先查一下工作站是否在线，提交后告诉我任务编号，完成后核对图片。

也可以说「允许发给任意已授权的渲染机，选排队最少的一台」。自动选择只看待处理任务数，不判断显卡速度。每台同时运行 1 个任务，最多 8 个运行中和排队任务。多台渲染机可以并行处理不同任务。进度按传输、渲染、回传等阶段显示。渲染百分比取决于 Blender 是否报告采样进度。

工程和 PNG 各限 512 MiB。输出目录须已存在，文件名须未占用，文件系统须支持硬链接。渲染最长 6 小时。两端请保持共享并避免休眠。断线不会自动重投，重连后先检查目标目录。当前不分发外部素材、缓存或动画序列。只接收可信工程，Blender 仍能以本机账户权限访问文件。详见 [任务接口与限制](docs/render.md)。

## 多台电脑与授权

本机文件和应用共用一个编号，浏览器另占一个编号。所有在线连接从 1 到 16 中选不重复的编号。默认 Mac 为本机 3、浏览器 1，Windows 为本机 4、浏览器 2。重连后会话 ID 会更新，先重新列出设备。

- 「记住选择」只保存清单。图形界面的「始终允许」按具体项目和当前主机保存。只有启动共享后才能访问。
- ego 的本机访问默认关闭。若要查看客户端的开发服务，在「网页权限」填写端口，例如 `8080`，保存后再开始共享。它允许访问 `http://127.0.0.1:8080` 下的所有路径。不会启动该服务。
- 默认锁屏或关窗停止共享。可分别启用后台保持、锁屏保持、网络恢复。休眠期间无法操作。已发出的操作可能完成，遇到超时先核对结果。
- 退出前点击「停止共享」。如要移除主机注册，执行 `codex mcp remove codex_devices`。撤销授权不能收回已读取的数据。

[工具列表、构建测试与可选私人打包](README.en.md#tools) · [贡献指南](CONTRIBUTING.md)
