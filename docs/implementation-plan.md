# Implementation plan: animated image/video → Mindustry logic display schematic

> Status: **implemented**, except for the in-game checks listed in [Open items](#open-items).
> The engine limits, source citations and prior art behind this plan are in [research.md](./research.md).
> Where the implementation differs from the original plan, see [Changes during implementation](#changes-during-implementation).

## Problem

- Convert GIF, APNG/WebP, video (MP4/WebM/MOV/MKV), PNG/JPEG sequences (.zip) and still images into a Mindustry schematic.
- The schematic contains logic displays and processors that play the animation.
- The user controls:
  - frame range, step and count;
  - frame delay / fps and playback speed;
  - resolution (pixel size), fit and resampling;
  - palette size (quality), dithering and a lossy change threshold;
  - keyframe interval;
  - processor type and encoding;
  - game version (v7 build 146 / v8).

The original code could not work: `sharp` is a native Node addon and cannot load in Mindustry's Rhino JS runtime. The project was rewritten.

## Architecture

```
┌─────────────┐  upload bytes, options   ┌───────────────────────────┐
│ JS mod      │ ───────────────────────▶ │ Server (Render, Docker)    │
│ (Rhino,     │ ◀──── poll status ────── │ Node + TS + Fastify        │
│ thin client)│ ◀── base64 schematic ─── │ sharp + ffmpeg + core      │
└─────────────┘                          └───────────────────────────┘
┌─────────────┐         same API                     ▲
│ React web   │ ─────────────────────────────────────┘
│ (Vercel)    │  preview, copy base64 / download .msch
└─────────────┘
```

- **Core** (`packages/core`) is pure TypeScript with no I/O. It runs the frames → schematic pipeline. The server uses all of it; the web app uses the options schema and the static estimator.
- **Server** (`apps/server`):
  - decodes uploads (sharp for GIF/WebP/PNG/JPEG, ffmpeg for video and APNG, fflate for zips);
  - scales and resamples frames before they reach memory;
  - runs the core in a worker thread;
  - keeps an in-memory async job queue.
- **Mod** (`mod/`) stays JavaScript (Rhino) and is a thin client:
  - a settings dialog and file chooser;
  - upload of raw bytes through `arc.util.Http`;
  - status polling;
  - import via `Schematics.readBase64` → `Vars.schematics.add` → `useSchematic`.
  - There is no local fallback.
- **Web** (`apps/web`) is React + Vite on Vercel. It uses the same API and has:
  - live estimates;
  - a preview of the simulated playback;
  - copy-base64 and download-`.msch` buttons.

## Monorepo layout (npm workspaces)

```
packages/core   options, limits, geometry, quantize, encode, mlog, planner, layout, msch, vm, convert, estimate
apps/server     Fastify API, decode, jobs + worker thread, Dockerfile
apps/web        React + Vite
mod/            mod.json, scripts/{main,dialog,api}.js, package.mjs (zips the mod)
render.yaml     Render blueprint (server)
vercel.json     Vercel config (web)
docs/           documentation (this file, research)
```

## Core pipeline (`packages/core`)

1. **Frames in.** RGBA frames already resized to the geometry's image size, each with a delay. Selection (range, step, max, native/fixed timing, speed) is done by `selectFrames`. With native timing, skipped frames add their delay to the selected frame.
2. **Quantize** (`quantize.ts`):
   - Alpha is flattened onto the background colour.
   - One global palette is used for all frames, so colours stay stable and deltas stay small:
     - if the image has few colours, they are used exactly;
     - otherwise median-cut on a 15-bit histogram, refined with k-means using redmean distance.
   - Dithering is optional ordered Bayer 4×4 or 8×8. It is stable between frames, which keeps deltas small.
3. **Merge duplicate frames.** Consecutive identical frames become one longer frame.
4. **Encode regions** (`encode.ts`). Each region gets:
   - an `entry` frame: frame 0, drawn as a fill of the dominant colour plus rects. It is used only at start-up.
   - `loop[k]`, the delta for frame k. `loop[0]` is the exact delta from the last frame back to frame 0, so loops never flash.
   - Keyframes (every N frames) redraw every pixel directly in its final colour, with no fill. This avoids a visible flash and lets workers start or heal mid-animation.
   - Rects are greedy maximal rectangles per colour. They may cover pixels that already show that colour. Both right-then-down and down-then-right growth are tried.
   - A lossy change threshold skips pixels whose colour barely changed.
5. **Plan workers** (`planner.ts`):
   - Every display cell is split into regions, one per worker processor: strips of rows, or pieces of a single row when needed. Region sizes come from a binary search.
   - A region is accepted only if its program:
     - has ≤ 1000 instructions;
     - is ≤ 100 KB of code;
     - is ≤ 14.5 KB compressed on v8 (the limit is 16 KB);
     - and, in real-time mode, finishes every step within `ips × delay × 0.85`.
6. **mlog codegen** (`mlog.ts`). Jumps use numeric targets, because the game limits programs to 500 labels.
   - **Sync without a clock processor:**
     - `op mod ph @time T` gives the position within the loop;
     - `op sub dl @time ph` gives the cycle start;
     - each step busy-waits with `jump self lessThan @time dl`, draws, then adds its delay to `dl`;
     - keyframe entry points are chosen by comparing `ph` with cumulative delays.
   - **Unrolled** (v7 + v8): one `draw col %rrggbb` per colour change and one `draw rect` per rectangle, with a `drawflush` after each batch.
   - **String ROM** (v8 only):
     - rect, colour and frame tokens are stored as `\uXXXX` characters in one string literal in the worker's own code;
     - a decoder loop uses `read c rom i`;
     - this is about 3× denser but costs about 13 instructions per rect.
   - **Flush budgeting:**
     - v8: `sensor q display1 @bufferSize` is checked before each flush, so the 1024-command display queue never overflows.
     - v7: the batch size shrinks as more workers share a display (about 1000 / workers).
   - **World processors:** `setrate`, then `getblock building` to find the display. This is needed because on v8 world processors cannot link to player blocks by default.
7. **Layout** (`layout.ts`):
   - Displays go first:
     - a grid of `logic-display` / `large-logic-display` (up to 4×4), or
     - one merged `tile-logic-display` (v8, up to 16×16 tiles = 500×500 px).
   - Each worker is placed in the nearest free spot that is within link range of its display. The range rule is `range + display size × 4` world units, measured centre to centre. Displays are served round-robin so they share space fairly.
   - World processors are packed in rows under the displays.
   - The schematic must stay within 128×128; above 64×64 it warns (in-game copy limit).
8. **msch writer** (`msch.ts`):
   - writes `msch` + version 1, then a zlib body containing the size, tags, block dictionary and tiles;
   - tile configs use TypeIO: 0 = null, 14 = `byte[]`;
   - processor configs use the `LogicBlock.compress` format: version 1, the code, and links with relative positions;
   - fflate is used for zlib, and the writer is written from the format spec.
9. **Verification** (`vm.ts`, `simulate`):
   - a tick-accurate mlog VM for the instruction subset the generator emits;
   - it models the processor instruction budget, the 256-command draw buffer, and the v7 and v8 flush and queue behaviour;
   - it produces the preview frames and a per-frame accuracy figure.
10. **Estimates.**
    - `estimate()` gives frame-independent hints in the UI (image size, instructions per second, rects per frame per processor).
    - `convert()` returns full stats: processors, size, fps, build cost and warnings. It also returns `overflowRisk`, which the server words using the simulation result.

## Server (`apps/server`)

- **Endpoints:**
  - `GET /api/health` returns health and queue length. It also wakes the server after a Render cold start.
  - `GET /api/limits` returns the upload limit and default options.
  - `POST /api/uploads` takes the raw file as `application/octet-stream`, with an optional `X-Filename` header. It probes the file and returns `{ uploadId, info }`.
  - `POST /api/jobs` takes `{ uploadId, options }` and returns the job status. Options are validated with zod.
  - `GET /api/jobs/:id` returns status, stage, progress, stats, warnings and error.
  - `GET /api/jobs/:id/result` returns `{ name, base64, stats, warnings }`. Add `?format=msch` for a file download.
  - `GET /api/jobs/:id/preview` returns the simulated playback as zlib-compressed RGB frames.
- **Limits:**
  - 50 MB uploads, written to a temp file;
  - a `MAX_TOTAL_PIXELS` cap (frames × width × height), to fit Render's 512 MB;
  - one job at a time, a queue of up to 20, and a 180 s timeout;
  - uploads and results expire after 15 minutes;
  - per-IP rate limits;
  - CORS allows the configured origins plus requests with no `Origin` header (the mod).
- **Decoding:**
  - sharp, in chunks of consecutive pages, with its cache disabled;
  - ffmpeg via `ffmpeg-static` (or `FFMPEG_PATH`), applying `fps`/`scale`/`pad`/`crop` filters and streaming only the selected frames;
  - zip sequences sorted naturally by file name.
- **Conversion** runs in a `worker_threads` worker, so status requests stay responsive.
- **Deployment:** `apps/server/Dockerfile` (built from the repo root) and `render.yaml`.

## Mod (`mod/`, JS / Rhino)

- `mod.json`:
  - `minGameVersion` 146;
  - `hidden: true` (client-side only);
  - no `ui_lib` dependency.
- Buttons are added to the main menu (`ui.menufrag.addButton`) and the schematics dialog.
- **Dialog:**
  - file chooser;
  - Quick start presets (mirroring `apps/web/src/presets.ts`), basic options with a short hint under each, and a collapsed *advanced* section that also holds the server URL; all stored in `Core.settings`;
  - the game version is auto-detected from `Version.build` (no selector);
  - Frame-rate controls follow the selected file type: videos and `.zip` sequences always use FPS.
- **Flow:** health check → upload → job → poll every 1 s → result → `Schematics.readBase64` → add → `useSchematic` when in a game. Errors appear in the status label.
- **v7/v8 difference:** Arc's `HttpRequest.content` takes `(stream, length)` on v146 and `(stream)` on v8. The mod tries both.
- **Packaging:** `npm run package:mod` creates `mod/build/GifToLogic.zip`; `-- --install` also copies it into the Mindustry mods folder.
- **Mod browser:** the in-game browser only lists and installs repositories with `mod.json` at the root, so `.github/workflows/publish-mod.yml` mirrors `mod/` into `sebmeister2077/GifToLogic-Mod` (topic `mindustry-mod`). See *Publish to the in-game mod browser* in [next-steps.md](./next-steps.md).

## Web (`apps/web`, React + Vite on Vercel)

- Drag-and-drop upload with a progress bar. It uses XHR, because `fetch` can't report upload progress.
- An options form with live estimates from the core. Options are saved in `localStorage`.
- While the server wakes up, it retries `/api/health` and shows a "waking" status.
- Job progress by stage. Expired uploads are re-uploaded automatically.
- The result view has the animated simulated preview, stats, warnings, **Copy schematic** and **Download .msch**.
- `VITE_API_URL` points at the server. `vercel.json` sets the install and build commands, the output folder and the SPA rewrite.

## Testing

- **Core** (Vitest, `packages/core/test`):
  - frame selection;
  - quantizer: exact palettes, palette size, alpha;
  - delta replay correctness, including the wrap;
  - keyframes without fill;
  - region bounds;
  - ROM string escaping;
  - end-to-end convert + VM simulation with exact frames for: v7 micro, a mid-animation start, v7 batch shrinking, v8 tile displays with throttling, v8 ROM, world processors (v7 and v8), and display grids;
  - option validation;
  - msch output read by the independent `msch` library (BalaM314) and by the built-in reader, with no overlapping blocks.
- **Server** (Vitest + `app.inject`, `apps/server/test`):
  - GIF, PNG and MP4 conversion;
  - the result, `.msch` and preview endpoints;
  - error cases;
  - CORS.
- **Manual checks done during development:**
  - the web UI driven in a headless browser against the compiled server;
  - the mod's HTTP flow against the live server, with Mindustry globals stubbed;
  - the Dockerfile's npm install/build/prune steps replayed in a clean directory.

Run `npm test` at the repo root. It builds the core, then runs the core and server tests.

## Changes during implementation

| Planned | Implemented | Why |
| --- | --- | --- |
| A clock processor writes the frame index to `cell1[0]`; workers poll it and jump through a table | Each worker reads `@time` and steps through its frames in order; no clock or memory cell | No links between processors are needed (only worker → display), layout is simpler, and workers stay in sync even when built at different times |
| Each frame's rects are spread round-robin over all workers | Each worker owns a fixed image region for all frames | Round-robin let a fast worker draw frame k+1 under a slow worker's frame k; region ownership makes draw order correct |
| Frame 0 is a full keyframe every loop | A fill-based frame 0 is used only at start-up; the loop wraps to frame 0 with a delta; keyframes have no fill | The fill flashed the dominant colour every loop and was the most expensive step |
| ROM data lives in separate ROM micro processors | Each worker's ROM is a string literal in its own code | No extra links or processors; the v8 16 KB compressed config limit applies per worker |
| Pause switch | Dropped | It would need a link from every worker; `@time` sync handles pausing the game |
| `POST /api/jobs` with the file bytes and options in a header | `POST /api/uploads` (bytes) then `POST /api/jobs` (JSON) | Changing settings re-converts without re-uploading, and the request bodies stay simple |
| apt `ffmpeg` in Docker | `ffmpeg-static` | One binary for development and production, and a smaller image |
| `mindustry-schematic-parser` as the test oracle | `msch` (BalaM314) | The parser needs the native `canvas` package, which fails to build on Windows |
| Real-time budget: average over the loop, with 3× lag allowed per frame | Every step must fit in its own delay × 0.85 | With lag allowed, frames were still half-drawn when the next one started (tearing) |
| — | Added a `resample` option (smooth / nearest) and display grids on both versions | Pixel-art GIFs need nearest-neighbour scaling |

## Notes and risks

- **Display loss:** a display loses its image on save/load, when rebuilt, or when the queue overflows while it is off-screen. Keyframes repair this; with no keyframes, it is only repaired when the processors restart.
- **v7 overflow:** if many workers share one display on v7 and the game runs below 60 FPS, the display can flicker. The server simulates playback and warns about this.
- **Vanilla fps:** expect roughly 5–20 fps at 80–176 px with 8–16 colours. Micro processors manage about 10 rects per frame at 10 fps. World processors or bigger pixels are needed for more.
- **Licensing:** pictologic and video-to-logic are GPL, and Bad Apple has no licence. Only ideas were used; no code was copied. All dependencies are permissive, apart from the `ffmpeg-static` binary (GPL), which runs as a separate executable.
- **Render free tier:** it sleeps when idle, and the first request takes about a minute. Both clients show this.

## Open items

- [ ] Paste generated schematics in **v146** and **v8** and confirm placement, playback, sync between workers, and looping.
- [ ] Build and run the Docker image (Docker Desktop was not running during development).
- [ ] Deploy:
  - Render, with `ALLOWED_ORIGINS` set to the Vercel URL;
  - Vercel, with `VITE_API_URL` set to the Render URL;
  - update the mod's default server URL in `mod/scripts/api.js` if the Render name differs.
- [ ] Publish `GifToLogic.zip` as a GitHub release.
- [ ] Ideas:
  - native APNG delays;
  - a pause switch;
  - a browser-only conversion path for GIFs.
