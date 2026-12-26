# Blender render jobs

For a series of independent PNGs use **设备与任务 → 批量派发 → Blender 连续帧** in 1.1 or the [device_batch MCP example](platform.md). Select 1–8 trusted worker sessions and a relative filename mask such as `clip-####.png`. Use a new output name and keep the source unchanged for the entire batch. Each worker rechecks a cached input against the original digest before reuse. If a device goes offline, check completed frames before submitting missing work.

For a single frame, use Codex Devices 0.6.0 or later on the host and both clients. Both clients must be connected to the same host account with different desktop slots. Codex may run on the source computer if it also hosts the relay. This feature uses desktop sharing. No browser or extension is required.

On the source, pack resources in Blender, save the scene, and grant read/write access to its folder. On the worker, choose the installed Blender executable under **本机授权 → Blender 渲染**. The terminal client offers the same choice under **b**. Only accept trusted projects. See [security notes](../SECURITY.md). The Windows integration test uses Blender 4.5 LTS and Cycles. Use a compatible version for your own scene. The worker uses the scene settings and factory preferences. GPU selection is not guaranteed.

## Example

> Send product.blend from the Mac project folder to Studio for frame 12. Return preview-12.png to the same folder. Tell me the job ID and verify the result.

1. Call `devices_list` to get the source session ID and its writable folder grant ID.
2. Call `device_render` with `{"op":"workers"}`. Select an authorized worker by ID. With permission to send the scene to any eligible worker, use `"auto"` to select the shortest queue, excluding the source session. Give the computers distinct display names and use one desktop session per computer.
3. Submit one job per still. All paths use forward slashes relative to the same source grant. The destination directory must already exist and support hard links. An existing file will never be replaced.

```json
{
  "op": "submit",
  "device": "<renderer session ID>",
  "source": "<source session ID>",
  "folder": "<source folder grant ID>",
  "scene": "product.blend",
  "frame": 12,
  "output": "preview-12.png"
}
```

4. Keep the returned `device` and `job`. Use them even if the original request specified `auto`. Queries work across MCP calls and chats for as long as that sharing session is online.

| Operation | Arguments after submission |
| --- | --- |
| Check progress | `{"op":"status","device":"<device>","job":"<job>"}` |
| Check a queue | `{"op":"list","device":"<device>"}` |
| Cancel queued or running work | `{"op":"cancel","device":"<device>","job":"<job>"}` |

The state appears in `result.phase`. A job progresses from `queued` through transfer, permission checks, rendering, return and publication. Percentages are per phase. Sample progress is best effort. Terminal states are `done`, `failed` and `cancelled`. A successful job returns the PNG SHA-256 in `result.sha256`. A job can finish publishing while you request cancellation. Verify the destination after any interruption or timeout before submitting again.

## Limits and troubleshooting

- Each worker runs one job at a time, with up to eight active and queued jobs combined. The last 64 jobs are held in that worker session's memory. Different workers can run independent jobs concurrently. This version does not split an animation or a single frame between GPUs.
- One packed scene and one PNG, each up to 512 MiB. Frames range from 1 to 1048574, default 1. External textures, linked libraries, simulation caches and add-ons are not transferred. Check a preview for missing materials. Transfers use 1 MiB chunks with SHA-256 verification over the existing tunnels. Each render has a six-hour limit. An active job including transfers has a seven-hour limit.
- Keep both computers awake and sharing. A disconnect ends or interrupts work and creates new session IDs on reconnection. There is no automatic replay or migration. If the client cannot prompt while locked or another confirmation is open, the request may be declined.
- `OUTPUT_EXISTS` means choose a new PNG name. For `SCENE_CHANGED`, finish saving and resubmit. For `DECLINED`, check both approval prompts. For `BLENDER_FAILED`, check the Blender version and render the scene locally with factory settings, auto-execution disabled and no network. For `TRANSFER_FAILED` verify both sessions, free space and filenames.
- Developers can set `BLENDER_BIN` to an absolute Blender executable path and run `node --test test/render.test.mjs` with ports 27972–27974 free. The optional smoke tests create temporary scenes, render a single 64×64 Cycles frame through two relays and a three-frame series across two worker relays, then verify the returned PNGs and cache reuse. The production tool accepts no Python or extra command arguments.
