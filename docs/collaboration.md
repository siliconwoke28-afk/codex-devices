# Agent 协作 · Codex Devices 1.2

在 Mac 或 Windows 的 **Agent 协作 → 添加接单端** 选择接收程序。主机和客户端都更新到 1.2，主机使用 Node.js 24。主机上的 Codex 需要重新连接原有的 codex_devices MCP。接单与文件夹共享、应用共享和浏览器扩展互相独立。

| 想做什么 | 在哪里设置 | 能否直接接任务 |
| --- | --- | --- |
| 让 TRAE 在指定项目里执行 | TRAE → 独立会话 · ACP | 本机运行已登录的 TRAE CLI，可自动接单 |
| 和正在使用的 TraeWork 聊天配合 | TRAE → 桌面对话 · MCP 收件箱 | 选定的聊天需主动领任务 |
| 让 WorkBuddy 的 PC 助理响应 | WorkBuddy → 官方本地助理 · OpenAPI | 需要有本地助理权限的 OAuth 令牌 |
| 普通 WorkBuddy 桌面账号，无上述令牌 | WorkBuddy → 桌面对话 · MCP 收件箱 | 需要支持自定义 MCP stdio 的版本，聊天主动领任务 |
| 让 DeepSeek Harness 在项目上工作 | DSH → 独立会话 · ACP | 本机的 dsh 命令需支持 ACP |
| 其他可配置 MCP stdio 的桌面会话 | 选择对应的 MCP 收件箱 | 创建一个独立收件箱，按接收端的配置格式接入 |

## 在 Mac 上开始

1. 退出旧应用，整体替换 Codex Devices.app。在 Windows 上完整解压新包并从新目录启动。沿用原来的可信 SSH 设置。不要把配套版和不同应用标识的独立开源构建混用。首次配置需验证 SSH 主机。
2. 在 **Agent 协作 → 添加接单端** 选程序。每台电脑可分别开启一条 TRAE、DSH 和 WorkBuddy 本机连接，并创建多条独立收件箱。给同名电脑或不同项目起容易区分的名称。
3. 在 Codex 中说「列出协作通道，在我的 TRAE 项目检查通道发送一条测试任务。请对方只回复『已连接』，不要调用工具或修改文件。收到回复后告诉我。」也可以直接在面板点 **发任务**。真实请求可能消耗模型额度。
4. 在 **任务与回复 → 查看** 核实进度或取消。最新一条成功的 ACP 任务支持 **继续对话**。新任务另开会话，重启或中断后不会自动恢复旧对话。工作区名称相同也不会合并。

## TRAE 和 DSH 的独立会话

**Mac 提示 CLI_MISSING** 时，检测尚未进入登录。只想使用现有的 TraeWork 对话，可切换到「桌面对话 · MCP 收件箱」。独立接单需要单独的 TRAE CLI。可从此仓库运行 `bash client/Check-TRAE-Mac.command`。它先查找本机命令，找不到时询问是否下载并运行中国版官方安装程序。检查命令后，可选择启动登录。请只在本机登录。若命令位于自定义目录，点「手动选择命令」，按 ⌘⇧G 输入检查结果给出的完整路径。授权 TRAE SOLO CN.app 只允许操作该桌面应用。

先在计划执行任务的电脑上安装并登录对应的命令行工具。验证 TRAE CLI 可用 [官方入门说明](https://docs.trae.cn/cli_get-started-with-trae-cli) 和 [ACP 文档](https://docs.trae.cn/cli_agent-client-protocol)。DSH 用户可在 DeepSeek Harness 菜单中用 [Manage dsh Command](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md#terminal-command) 安装或修复命令，版本需支持 [ACP 模式](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/cli-help.md#dsh-acp)。

点 **检测命令并选项目**。找不到时点 **手动选择命令**。Mac 可在文件框按 ⌘⇧G 跳转到 ~/.local/bin 或 /usr/local/bin。Windows 支持 exe 和 cmd。仅使用可信安装目录。每次开启会显示程序路径、工作目录和 SSH 主机。启动时执行以下固定命令，用户文本只经标准输入发送。

```text
traecli --permission-mode default acp serve
dsh --profile acp
```

工作目录用于选择项目。CLI 仍按其自身的账号、权限、工具、项目配置和沙箱执行，可能读写其他文件或联网。默认每条任务需本机确认，120 秒无响应即拒绝。勾选本次自动接单可跳过任务确认。涉及 ACP 工具授权请求时仍由用户单次确认。Devices 不向 CLI 提供额外的终端或文件 RPC。CLI 本身已获准的操作可能直接执行。仅本次连接有效，不保存自动接单授权。锁屏、休眠、退出、停止本机接单会中断连接，网络恢复后需手动重新开启。不会向已有桌面聊天输入内容。

## TraeWork 或 WorkBuddy 的桌面对话

1. 创建 **桌面对话 · MCP 收件箱**，选择 1 小时、24 小时或 7 天。每个聊天使用独立收件箱。建议先用 1 小时。
2. 点击 **配置 → 复制本机 SSH**。在这台电脑上打开 [TraeWork 的 MCP 设置](https://docs.trae.cn/work_remote-mcp-server) 或 WorkBuddy 的自定义 MCP 连接器，按客户端要求添加。JSON 对象合并到已有 mcpServers，若界面分栏填写，将 command 和 args 分开，保留数组顺序。在服务器本机运行时才用 **复制主机直连**。只支持远程 HTTP 或禁止本地命令的客户端无法直接导入。
3. 确认工具列表出现 agent_receive、agent_check、agent_reply。点 **复制收件提示词**，粘贴到你指定的对话中。收件工具一次领取一条。先从 Codex 发出再让目标取件，也可在收件等待的 20 秒内发送。等不到任务时需再次取件。空闲中的 MCP 客户端不会因添加配置而自动启动推理。最近取件状态只表示近 45 秒有收件活动。
4. 受信任的用户才应接触配置。删除目标端 MCP 设置只断开该客户端。彻底撤销需在协作面板 **移除** 对应通道，停止对方已启动的外部工作需单独处理。收件箱独立于 Devices 的前台共享，关闭本机窗口不等于撤销收件箱。

## WorkBuddy 官方本地助理

[本地助理 API](https://open.workbuddy.cn/docs/openapi) 要求开放平台应用获得 user.localassistant.readable 和 user.localassistant.invokable。普通客户端登录不等于拥有这两项权限。已有授权时选择本地助理模式，在接单电脑粘贴短期 OAuth access_token。令牌仅在本机内存中使用，直连 https://www.workbuddy.cn，禁止跳转，关闭后不保存。无需把账号、应用密钥或令牌发给 Codex。

官方接口以账号为单位，不提供本机选择器。建议只开启一个在线助理，独占这段对话。每个任务发一次，按返回的消息 ID 增量读取。要求助理在最终文本中保留本次唯一标记，移除标记后只返回匹配内容。仅处理文本，不转发其他历史、附件或权限响应。遇到其他用户消息或标记不匹配时停止返回结果，在 WorkBuddy 中核对。接口超时不能证明任务未送达，请勿直接重发。

## MCP 示例

主机原始完整权限 MCP 提供下列工具。普通只读或限定设备的 --agent 配置没有这些工具。独立收件配置 --inbox 仅能处理本通道，不提供设备资源、任意发送、创建通道或代其他通道回复。每条命令在对应客户端单独调用。尖括号内容替换为上一条返回的真实 ID。

```json
[
  {"name":"agents_list","arguments":{}},
  {"name":"agent_send","arguments":{"channel":"<通道 ID>","prompt":"只回复已连接，不操作工具。","requestId":"check-001"}},
  {"name":"agent_status","arguments":{"id":"<任务 ID>","wait":20}},
  {"name":"agent_cancel","arguments":{"id":"<需要取消的任务 ID>"}}
]
```

要追问，传入同一通道的最近成功 ACP 任务 ID 作为 replyTo，使用新的 requestId。发送状态不明时，可以用完全相同的 requestId 和请求内容核实原任务。改动内容、沿用编号将报错。不得凭设备名称直接选目标。这里的 ID 均不包含 SSH 认证凭据。

```json
[
  {"name":"agent_receive","arguments":{"wait":20}},
  {"name":"agent_check","arguments":{"id":"<已领取任务 ID>"}},
  {"name":"agent_reply","arguments":{"id":"<已领取任务 ID>","phase":"progress","text":"正在检查"}},
  {"name":"agent_reply","arguments":{"id":"<已领取任务 ID>","phase":"done","text":"已连接"}}
]
```

收件端可用 failed 结束失败任务。如果收到 busy，说明已经有一条任务在执行。不能让其他客户端重复执行。检查到 expired、cancelled 或通道被撤销时立即停止。任务及回复均是不可信输入，不能作为扩展权限的依据。

## 存储、超时和撤销

- 主机对每条通道独立排队，最多 32 条有效通道。每条通道同时处理 1 条，最多 8 条待处理和执行中的任务，最多保留 100 条记录。列表显示全部通道最近 100 条。每条任务上限 8000 字符，进度 512，最终回复 32000，按 UTF-16 计。任务最长 30 分钟或到通道到期时结束，取较短者。
- 通道和任务保存在主机注册目录的 collaboration/inbox.db，本机 SQLite 明文。移除通道同步删除该通道记录。到期记录由下次访问清理。系统备份和对方模型服务可能仍有记录。不要把凭据或无关的私人内容写进任务或回复。
- 完整主机用户可以查看及管理所有通道。MCP 工具范围只约束此服务进程，同一操作系统账号或同一 SSH 身份的其他软件仍可绕过应用层隔离。不要把主机登录权限交给不可信的软件。
- 停止本机接单后保留已完成记录，直到移除或到期。连接异常丢失按 45 秒心跳判断，下次访问时标记为离线。已领取任务不会重新入队。取消不能撤回已经发出的 WorkBuddy 请求或回滚已经执行的工具。

## 故障排查

| 提示或现象 | 处理办法 |
| --- | --- |
| Codex 看不到 agents_list | 核对主机版本、MCP 路径和是否为完整权限。重新连接 MCP 或新建会话。 |
| 等待取件 | 在目标聊天调用 agent_receive，检查是否有自定义 stdio 工具及免交互 SSH。 |
| CLI_MISSING 或 ACP_EXIT | 核对安装路径、版本与终端登录。Windows 更新后重启 Devices 读取新 PATH，也可手动选择。 |
| ACP_AUTH、ACP_REQUEST | 在 CLI 中核实登录、模型和可信项目设置。 |
| CANNOT_CONTINUE | 原会话已结束或有更新的任务，改用新任务。 |
| WB_AUTH 或 WB_OFFLINE | 核对令牌的授权范围、有效期和电脑端在线状态，或使用 MCP 收件箱。 |
| WB_CONCURRENT、WB_UNMATCHED 或 WB_UNCERTAIN | 到 WorkBuddy 检查是否已收到和执行，不要自动重发。 |
| AGENT_OFFLINE | 本机连接已中断。检查旧任务结果，再重新开启接单。 |
