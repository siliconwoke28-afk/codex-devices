# Codex Devices

[中文](README.md) · [Security and privacy](SECURITY.md) · [MIT](LICENSE)

Use an MCP host on Windows to work with selected folders, accessible app controls and browser tabs on a Mac or Windows computer. The client initiates an SSH tunnel to the host. The desktop UI is currently in Chinese.

This is a community project independent of OpenAI and browser vendors. You can use it with Codex CLI or keep a separate chat interface such as OpenCodex. The repository contains the device bridge, desktop clients and extension. It does not include a chat gateway, server credentials or private configurations.

## Quick start

1. On the **Windows host**, use Git, Node.js 24, a configured Codex CLI and an SSH server accessible from your trusted client. Run the following as the same Windows user that will receive the SSH connection.

```powershell
Set-Location $HOME
git clone https://github.com/siliconwoke28-afk/codex-devices.git
Set-Location codex-devices
npm.cmd ci --omit=dev --ignore-scripts
codex mcp add codex_devices -- (Get-Command node.exe).Source (Resolve-Path .\mcp.mjs).Path
codex mcp get codex_devices
```

2. On the **client**, use OpenSSH to verify the host fingerprint and confirm that key-based sign-in works. With a configured SSH alias, try `ssh -o BatchMode=yes my-host node.exe --version`. The default host checkout is `%USERPROFILE%\codex-devices`. The Windows SSH environment must support `cmd.exe` and find `node.exe` on PATH.
3. Clone this repository on the client. With Node.js 24, launch [Desktop-Mac.command](Desktop-Mac.command) or [Desktop-Windows.cmd](Desktop-Windows.cmd). This terminal client uses Node built-ins. Enter `r` for a read-only folder, `w` for writable or `a` for an application. Select a disposable folder, enter `s` and follow the prompts. Use the SSH alias or `user@host`. Enter `q` to stop. The terminal prompts for each write and application operation.
4. Open a fresh Codex session on the host. Ask it to list `codex_devices` sessions and list only the first level of the shared folder. An empty list means no device is currently paired. Use `codex mcp remove codex_devices` to unregister. Check for existing registrations before using the same name.

## Desktop app

Build on the target platform using the commands under [Development](#development). Open the app from `dist`. In 设置 (Settings), enter an already trusted SSH alias or `user@host`. Use 添加文件夹 (Add folder) or 添加应用 (Add application), then 开始共享 (Start sharing). The client does not start sharing on launch. The standalone edition stores choices separately from the integrated edition.

Each active desktop or browser share needs a unique slot from 1 to 16 on the same host. Mac defaults to desktop 3 and browser 1. Windows defaults to desktop 4 and browser 2. Each SSH session starts a foreground relay on host loopback port 27960 plus the slot. The MCP server discovers sessions through the host user's `.codex-devices` directory. Desktop and ego use temporary local ports. The extension uses loopback ports 27861 and 27862. Do not expose any of these ports to a network.

In the GUI, remembered choices and persistent approvals are distinct. 始终允许 (Always allow) applies to a specific writable folder or app and the current host. Regular browser interactions have a separate setting. Revoke permissions on the device. Closing or locking stops sharing by default. Background mode, staying active while locked and reconnecting after wake are opt-in. Sleep suspends access. Desktop and ego can reconnect up to five times. Reconnect creates a new session ID and rechecks ownership of the original ego workspace.

## Browsers

- **Chrome**. Load the unpacked [extension](extension) from the browser's extension manager. Choose 浏览器 (Browser) and Chrome in the client. Share a single tab, up to 20 exact website origins or all ordinary websites in that profile. Follow the pairing prompt. Keep the approval window open. The first pairing code is single-use and expires after five minutes. Internal pages, incognito tabs and system dialogs are out of scope.
- **ego(lite) on macOS**. Complete the browser's own setup first. Select the browser, detect profiles and choose a dedicated Profile. Each manually started share creates a dedicated task space. The Profile can carry website sign-ins. Existing personal tabs are not shared. In 网页权限 (Web permissions), optionally allow particular client-side HTTP ports on 127.0.0.1. For example, port 8080 allows all paths at `http://127.0.0.1:8080`. This does not launch a web service or create a separate tunnel to it. Clear the port list to revoke. The optional automatic interaction policy covers all eligible pages in that space. Only recognized sensitive actions retain an extra prompt.

## Agent collaboration in 1.2

Update the Windows host and desktop clients and reconnect MCP. In **Agent 协作 → 添加接单端**, start a TRAE CLI or DeepSeek Harness ACP session in a local project, or connect a WorkBuddy local assistant with a suitable OAuth access token. A separate MCP inbox also works with desktop conversations in compatible clients. The recipient must actively poll the inbox. It cannot wake a sleeping conversation. An ACP conversation starts separately from any open desktop chat.

The host operator can use `agents_list`, `agent_send`, `agent_status` and `agent_cancel`. A receiver only has `agent_receive`, `agent_check` and `agent_reply`. Existing scoped and read-only device profiles do not acquire message access. Local agent privileges and model charges still apply. See [setup and message examples](docs/collaboration.md).

## Platform 1.1

Dispatch workflows and distribute still frames across selected Blender workers in **设备与任务 → 批量派发**. Open **Agent 接入** to grant a trusted MCP stdio client read-only or operating access to selected live sessions. Copy the SSH configuration for the current workstation or the host-local configuration for an agent running on the Windows host. Refresh the host, reconnect all shares, reload the extension and reconnect MCP on upgrade. [Configuration, permissions, workflow examples and limits](docs/platform.md).

## Tools

| MCP tool | Usage |
| --- | --- |
| devices_overview | Session inventory and recent jobs, without result contents. |
| device_tasks | Schedule 1–12 ordered operations or inspect and cancel a job. |
| device_batch | Split up to 64 frames across 1–8 selected workers. Check or cancel a frame or workflow batch. |
| device_dispatch | Submit independent workflows to 2–8 distinct sessions. |
| device_transfer | Transfer one file up to 512 MiB between shared folders without overwriting. |
| `devices_list` | Discover sessions and grants. Use exact IDs even if display names match. |
| `device_files` | List, read, write, mkdir, move, copy, trash and restore. Relative paths only. Use `.` for the root. Reads support offsets. Writes up to 32 KiB require the latest revision when replacing a file. Trash renames items within the shared directory. |
| `device_render` | Queue Blender stills, auto-select an authorized renderer, inspect status and cancel. See the [render guide](docs/render.md). |
| `device_app` | Launch, focus, inspect, press, set and close. Use a fresh reference from inspect. Native app support varies with macOS Accessibility and Windows UI Automation. |
| `device_browser` | Use tabs or open, then a numeric tab ID for snapshot, navigate, focus, reload, scroll, click or fill. Use a fresh snapshot before a mutation. On an unconfirmed navigation check the page before retrying. |
| `device_snapshot`, `device_click`, `device_fill` | Single-tab extension mode. Click and fill require local confirmation. |

## Development

Use Node.js 24 and npm. The host suite uses temporary fixtures and local loopback listeners. Run it when test ports 27861, 27862 and 27970–27976 are available. The full browser suite uses a dedicated Chromium installation. Windows PowerShell users can call `npm.cmd` and `npx.cmd`.

```sh
npm ci --ignore-scripts
npm run test:host
npx --no-install playwright install chromium
npm test
npm ci --prefix gui --ignore-scripts
npm run build
```

The x64 build runs on the current OS. Keep the entire output directory on Windows. Intel Mac builds use ad hoc signing and require macOS build tools. They are not notarized. For the packaged GUI test, set `DEVICES_PACKAGED=1` and `DEVICES_RUNTIME` to the absolute executable path, then run `npm run test:window`. The test uses a temporary profile and stubbed picker results. The ego tests exercise fixed SDK calls against test doubles. They do not sign in to third-party services.

## Optional private deployment

For a non-default host location, an administrator can run the following from a trusted Windows checkout in a path without spaces. Supply a verified Ed25519 **public host key** as the base64 field only. This mode uses port 22. Choose an output file outside the checkout.

```powershell
node .\package.mjs $address $login $verifiedHostPublicKey (Join-Path $HOME 'devices-private.zip')
```

The generated ZIP includes terminal launchers, extension files, host address, login, relay path and the host public key. Never post this package in a public release. The GUI supports explicit import of the generated `desktop.json` next to its `host.pub` via Settings. For ordinary installations use an SSH alias instead.
