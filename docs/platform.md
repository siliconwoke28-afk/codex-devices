# Codex Devices 1.2

需要让 Codex 给 TRAE、WorkBuddy 或 DSH 发任务并收回结果，请用 [Agent 协作](collaboration.md)。本页的「Agent 接入」用于授权其他 Agent 调用设备工具。

## 让其他 AI Agent 使用已授权的电脑

1. 主机更新到 1.1，新版客户端使用同一台 SSH 主机，给每个桌面和浏览器会话选择不同编号。停止旧共享，再开始共享。无需切换聊天软件。
2. 进入 **设备与任务 → Agent 接入**。输入名称，勾选允许这位 Agent 使用的会话。建议先用「只读」和「1 小时」，也可选择「24 小时」或「7 天」。最多 32 个有效配置。每次创建都是独立的配置。
3. 在有效配置里选择 **复制本机 SSH**（Agent 运行在当前 Mac 或 Windows）或 **复制主机直连**（Agent 与中继在同一台主机、同一系统账户下运行）。前者需要 Agent 进程可使用当前电脑的 OpenSSH、已验证的主机身份和密钥。后者使用主机已安装的 Node.js 和项目路径。
4. 把生成的 `mcpServers.codex_devices` 合并到 Agent 的 MCP stdio 设置里。对于单独填写的客户端，将 `command` 和 `args` 原样分开填写，保持参数数组，不要把整行当作可执行文件名。重启这个 MCP 连接并运行 `devices_list`。也可读资源 `devices://sessions/online`。只支持远程 HTTP 的客户端无法直接使用本接入方式。
5. 若需提前停止，在 **Agent 接入 → 有效配置** 中撤销。过期或撤销后，新调用、工具列表和资源读取都会被拒绝。已提交的工作不会自动回滚，需要在队列中取消。设备停止后重新共享会获得新会话 ID，原配置无法使用新会话，即使设备编号和名称相同。

只读可以看到所选会话里的授权目录内容、应用界面、网页和队列负载。「可操作」可以使用文件写入、软件操作、浏览器交互、传输和渲染。每个配置只能查询和取消该配置提交的任务。跨设备操作需要同时选中来源和目标。选择一个会话将涵盖该会话中的全部授权项，实际操作仍然受设备权限和本地确认策略约束。

**信任范围** 只接入你信任的 Agent。配置约束的是这个 MCP 进程。能够自行用同一 SSH 账户执行命令或直接读取主机文件的软件，也能启动无范围限制的 MCP 进程。配置含会话配置编号、路径和 SSH 目标，请勿公开。未新开网络监听端口。

### 主机账户的命令行接入

在主机项目目录中运行以下命令生成适用于本机的 JSON。将第二行的示例 UUID换成已创建配置中的 UUID。

```sh
node mcp.mjs --config --read-only
node mcp.mjs --config --agent 12345678-1234-4567-89ab-123456789abc
```

仅在生成设置时使用 `--config`。实际启动使用 `node mcp.mjs --agent <profile-uuid>`，附加 `--read-only` 只能进一步缩小权限。省略 `--agent` 会使用原有主机账户的全部会话。省略两项限制时，主机账户可查看和操作所有共享、读取各配置的任务结果和取消任务。已有 Codex 主机配置继续可用。主机代码更新后需重新连接 MCP 获取新版工具。

## 设备与任务

桌面客户端点「设备与任务」。管理面板通过独立 SSH 连接列出同一账号的共享会话，按会话编号区分同名电脑。每 5 秒刷新一次，退出页面或锁屏会关闭管理连接。断开会话会停止对应共享并取消该会话内的队列。对端启用了自动重连时可能产生新会话，永久关闭请在对端停止共享。原来已开启的共享要重新连接才能加载新版主机队列。

- 「新建任务 → 跨设备复制文件」选择源目录和另一台设备的可写目录。源目录可只读。输入两个相对路径，使用正斜杠，父目录须存在。每次复制单个文件，大小上限 512 MiB，包含空文件。目标须支持硬链接，已有同名文件不会被覆盖。数据通过主机内存分块转发和 SHA-256 校验，无需把文件内容发给模型。写入遵守接收端文件夹策略。
- 「新建任务 → Blender 单帧渲染」选择含已打包工程的读写目录，选择已单独授权 Blender 的另一台电脑，填写帧号和新的 PNG 名。见 [Blender 指南](render.md)。
- 「取消」会停止后续步骤。已经执行的操作无法回滚。任务执行中断、超时或状态不明确时先检查目标电脑和任务列表。重连后会话 ID 会变更，不会自动续传或重投。

### 批量派发与 Blender 连续帧

- **多设备操作** 选中 2–8 个会话，分别选择列出目录、新建目录、读取应用界面、启动或切换应用、查看标签页、打开网页等操作。核对目标后确认。每个会话独立排队，任一台失败不会撤销其他电脑的操作。面板每个会话选择一步，MCP 每个会话可安排 1–12 步。
- **Blender 连续帧** 在源电脑共享包含已打包工程的读写目录，在 1–8 台其他电脑分别授权 Blender 并开启共享。选择源目录，填写 `camera.blend`、`render-####.png`、起止帧，勾选目标电脑。以第 7–10 帧为例，会在源目录保存 `render-0007.png` 至 `render-0010.png`。模板只在文件名使用一组 1–8 个连续的 `#`。子目录要预先存在。只发送可信工程。此功能输出独立的 PNG，不合成视频，也不拆分单帧。
- 按提交时的负载优先派给队列较短的已选渲染端。每端最多 8 个运行中或排队中的渲染任务，每批最多 64 帧。每帧单独启动 Blender。1.1 的来源端先检查所有输出路径并记录工程版本，1.1 的渲染端可在同一批次复用已校验的工程，校验失败会停止该帧。旧客户端可能逐帧传输和检查输出，建议两端一起更新。每帧仍遵守本地渲染与写入确认策略。队列使用内存，断开后不会接管新会话。
- **任务队列** 可按批次、会话或待处理筛选。点「详情」查看已完成任务的结果，渲染结果包含输出路径和 SHA-256。面板摘要默认不读取操作内容。「取消批次」会请求在线的相关队列停止尚未完成的任务。正在保存的输出可能已经写入。若提示未确认，先核实设备和输出文件，避免盲目重投。

## Browser and application automation

Use `device_browser` with `op: "find"` or `op: "wait"`, a multi-tab browser session ID in `device`, a numeric `tab` and a literal `query`. The former searches a fresh snapshot. The latter repeats snapshots until text or a control matches or `timeoutMs` expires (500–20000 ms, default 8000). Both use the existing text and element limits. Each snapshot invalidates earlier references. Use the exact option label for select fields and YYYY-MM-DD for dates. Reload the updated Chrome extension. ego uses its dedicated task space.

Use `device_app` with `op: "pressNamed"` or `op: "setNamed"` and an exact `label` on a 1.0 desktop grant. For setNamed also provide `text`. Only a unique accessible control of the right type qualifies. On ambiguity use inspect and a fresh control ref. These actions require local app authorization and system accessibility permissions.

## MCP examples

1. Start with `devices_list`, or read the standard MCP resource `devices://sessions/online`. Use `devices_overview` for recent and active jobs. Replace the placeholder IDs below with fresh session and grant IDs.
2. For `device_transfer`, use the destination in `device`. Specify the source and both folder grants explicitly.

```json
{"op":"submit","source":"<source>","from":"<source grant>","path":"design/model.zip","device":"<destination>","to":"<destination grant>","output":"model.zip"}
```

3. For `device_tasks`, submit up to 12 ordered actions to one device. Use the existing desktop or browser operation fields, without the device ID in a step. A session runs one such job at a time, with up to eight running and queued jobs combined. Browser steps use native operations such as tabs, open, snapshot, click and fill. Use find and wait directly through device_browser. Never use stale refs.

```json
{"op":"submit","device":"<desktop>","steps":[{"kind":"app","grant":"<app>","op":"focus"},{"kind":"app","grant":"<app>","op":"inspect"}]}
```

4. For `device_dispatch`, schedule jobs on 2–8 distinct sessions. The server checks every plan before sending any of them. Submissions are independent. Check each returned ID and investigate uncertain outcomes before retrying.

```json
{"jobs":[{"device":"<desktop>","steps":[{"kind":"files","grant":"<folder>","op":"list","path":"."}]},{"device":"<browser>","steps":[{"kind":"browser","op":"tabs"}]}]}
```

5. For file transfers and workflows use `device_tasks` with `{"op":"status","device":"<session>","job":"<job>"}`, or use cancel in place of status. List with `{"op":"list","device":"<session>"}`. Use `device_render` for Blender job IDs. Workflow status returns the last successful job's final step output up to 128 KiB. Workflows stop at the first failure. Recent job summaries and final results are kept in memory for up to 32 general jobs per session. The general job time limit is one hour, with separate deadlines on individual operations. No arbitrary scripts or shell commands are accepted.

6. For a frame range, use `device_batch`. Run `devices_list` first. Choose the scene directory and each authorized worker explicitly. The source must be a separate writable session. The filenames below are relative to the source folder. Use a packed, trusted .blend file and keep the source unchanged until every frame finishes.

```json
{"op":"frames","source":"<source session>","folder":"<writable grant>","scene":"camera.blend","output":"render-####.png","first":7,"last":10,"workers":["<worker A>","<worker B>"]}
```

For frame batches and tracked workflow dispatches, pass the returned batch ID to `device_batch` with either of these calls.

```json
{"op":"status","batch":"<batch UUID>"}
```

```json
{"op":"cancel","batch":"<batch UUID>"}
```

Check `accepted`, `unconfirmed` and each job's device and job ID. A reported batch can be incomplete when a relay disconnects or older jobs leave memory. Use the original submission response to identify missing frames. Cancellation only reaches visible active jobs. If every participating session ends the batch becomes unavailable. To inspect one image's checksum and reuse flag, use `device_render` with its job and device IDs. The local queue retains up to 64 recent render entries per worker. Each updated worker caches at most one temporary scene between adjacent frames of the same batch and removes it after use or after two minutes idle.

## MCP client profiles

Use **设备与任务 → Agent 接入** on a trusted desktop, choose live sessions and a lifetime of 1 hour, 24 hours or 7 days. Choose read-only (default) or operate. Copy the workstation SSH or host-local stdio JSON from **有效配置**. Merge the server entry into your client's MCP configuration. Direct SSH clients must support noninteractive OpenSSH with the same account, host identity and local key access as the desktop. Scoped clients see only selected live sessions and jobs they submit. Session replacement, expiry or revocation prevents new access. Cancel existing jobs separately. Host owners can still inspect and control all sessions. Profiles do not isolate software that can itself run arbitrary commands as that OS account. No public HTTP transport is enabled.
