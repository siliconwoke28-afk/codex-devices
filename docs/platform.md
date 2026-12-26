# Codex Devices 1.0

## 连接其他 Agent

在安装了设备服务的主机上，用运行设备中继的同一系统账户执行以下命令。输出包含当前机器的绝对路径，请勿将生成的配置提交到仓库。

```sh
node mcp.mjs --config --read-only
```

将输出的 `mcpServers.codex_devices` 合并到支持 MCP stdio 的客户端设置中。不同客户端的设置文件结构可能不同，关键字段是 `command` 和 `args`。需要完整权限时用 `node mcp.mjs --config`。启动服务器时不要带 `--config`。更新后重新启动该 MCP 连接，重新获取工具和会话编号。

只读模式允许列出设备、查看队列摘要、浏览器快照及查找、读取共享目录和检查已授权应用。应用检查仍遵守本地确认策略。只读 Agent 也能读到共享内容，请只向可信 Agent 开放。完整模式允许提交任务和文件，目标电脑的授权仍然有效。同一主机账户下的完整权限 Agent 可以查看同一会话的任务结果并取消彼此的任务。SSH 主机账户是信任边界，当前没有按 Agent 隔离的数据空间或公网 HTTP 服务。

## 设备与任务

桌面客户端点「设备与任务」。管理面板通过独立 SSH 连接列出同一账号的共享会话，按会话编号区分同名电脑。每 5 秒刷新一次，退出页面或锁屏会关闭管理连接。断开会话会停止对应共享并取消该会话内的队列。对端启用了自动重连时可能产生新会话，永久关闭请在对端停止共享。原来已开启的共享要重新连接才能加载新版主机队列。

- 「新建任务 → 跨设备复制文件」选择源目录和另一台设备的可写目录。源目录可只读。输入两个相对路径，使用正斜杠，父目录须存在。每次复制单个文件，大小上限 512 MiB，包含空文件。目标须支持硬链接，已有同名文件不会被覆盖。数据通过主机内存分块转发和 SHA-256 校验，无需把文件内容发给模型。写入遵守接收端文件夹策略。
- 「新建任务 → Blender 单帧渲染」选择含已打包工程的读写目录，选择已单独授权 Blender 的另一台电脑，填写帧号和新的 PNG 名。见 [Blender 指南](render.md)。
- 「取消」会停止后续步骤。已经执行的操作无法回滚。任务执行中断、超时或状态不明确时先检查目标电脑和任务列表。重连后会话 ID 会变更，不会自动续传或重投。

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
