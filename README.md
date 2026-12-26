<p align="center"><img src="mod/icon.png" alt="GifToLogic logo: a pixel-art Mindustry processor whose screen shows a play button" width="128"></p>

# GifToLogic

Convert **GIFs, animated WebP/APNG, videos (MP4/WebM/MOV/MKV), image sequences (.zip) and still images** into a Mindustry schematic of **logic displays + processors that play the animation**.

You choose the frames, timing, resolution, colours and processor type; GifToLogic splits the work across as many processors as needed so every frame is drawn on time.

Inspired by [pictologic](https://github.com/DeltaNedas/pictologic) (still images only).

Design notes and research are in [`docs/`](docs/README.md).

## Examples

<p align="center">
  <a href="apps/web/public/videoexample.mp4">
    <img src="apps/web/public/videoexample.gif" alt="A video clip playing on two logic displays, driven by a large array of logic processors" width="540">
  </a>
  <br>
  <sub>A video clip playing in-game on logic displays, with every frame drawn by the processors around them. <a href="apps/web/public/videoexample.mp4">Watch the full-quality MP4</a>.</sub>
</p>

| A single display | Four displays tiled into one picture |
| :---: | :---: |
| <img src="apps/web/public/ImageExample1.png" alt="The Mindustry logo on one large logic display, with its processors and on/off switch" width="400"> | <img src="apps/web/public/ImageExample2.png" alt="A Mindustry screenshot spread across a 2×2 grid of large logic displays" width="400"> |

The processors sit around the displays; the small switch at the bottom (with its controller processor) turns the picture on and off.

## Parts

| Part | Path | What it does |
| --- | --- | --- |
| **Core** | [`packages/core`](packages/core) | TypeScript library: quantization, delta/keyframe encoding, mlog code generation, processor layout, `.msch` writer, an mlog VM used to verify and preview the result. |
| **Server** | [`apps/server`](apps/server) | Fastify API (Docker, Render). Decodes uploads with sharp/ffmpeg and runs the core in a worker thread. |
| **Web** | [`apps/web`](apps/web) | React + Vite site (Vercel). Upload, tweak settings, preview the simulated playback, copy/download the schematic. |
| **Mod** | [`mod`](mod) | Mindustry JS mod (v146+). Adds a *GifToLogic* button to the main menu and the schematics dialog; uploads a file to the server and pastes the result in-game. |

```
mod (in-game) ──┐                   ┌─ sharp (GIF/WebP/PNG/JPEG)
                ├─► server (Render) ├─ ffmpeg (video, APNG)
web (Vercel) ───┘                   └─ core ─► schematic (base64 / .msch)
```

## How playback works

- **No clock processor.** Every worker processor reads the global `@time`, computes where it is in the loop, and waits for each frame's deadline. All workers stay in sync without being linked to each other.
- **Each worker owns a region** of the image (a strip of rows, or part of a row) for every frame. Its only link is to its display, so draw order can never mix between workers.
- **Delta frames.** Displays keep their image between frames, so each frame only redraws changed pixels using greedy maximal rectangles per colour. Frame 0 is drawn in full once at start-up; the loop then wraps back to frame 0 with a delta, so the image never flashes.
- **Keyframes** (optional) redraw every pixel directly in its final colour. Workers that start mid-animation jump to the latest keyframe, and displays recover after a reload.
- **Flush budgeting.** On v8, workers check `sensor @bufferSize` before each `drawflush`, so the display queue (1024) never overflows. On v7 the batch size shrinks as more workers share a display.
- **Real-time planning.** The planner keeps growing worker regions while each frame still fits in its time slot (`instructions/tick × 60 × delay`). With *Keep up with the frame rate* off, it only packs to the 1000-instruction limit (fewer processors, slower playback).
- **Verification.** Every conversion is run in a tick-accurate mlog VM. The server reports *simulated accuracy* and the web preview shows exactly what the display would show.
- **In-game on/off switch** (optional, on by default). Linking every worker to one switch is impossible (link range), so one or more controller processors next to the switch copy its state onto the displays with `control enabled`. Mindustry keeps that state, saves it with the map, and restores it when the controller is removed. Workers already link to their display, so they `sensor @enabled` it right after waiting for a frame. They pause while it is off, then restart from the top to rejoin the shared `@time` clock. The check is only placed in steps with spare instruction budget, but at least once per second of loop time. A disabled display keeps showing its last picture.
- **Hyper processor cooling.** Hyper processors stop without cryofluid, and blocks only pass liquid to their neighbours. Hyper workers are therefore placed in a comb below the displays. Every processor touches a 1-tile lane of liquid routers, the lanes hang from a one-way conduit trunk along the bottom edge, and one inlet router sticks out of the middle of that edge. A port of Mindustry's liquid rules ([`cooling.ts`](packages/core/src/cooling.ts)) checks that every processor stays cooled and warns if one inlet isn't enough.

### Encodings

- **Unrolled** (v7 + v8): one `draw rect` instruction per rectangle. This is the fastest way to draw.
- **String ROM** (v8 only): rectangles are packed as `\uXXXX` characters in a string literal and decoded with `read c rom i`. It stores about 3× more per processor but needs about 13 instructions per rectangle. It is best for world processors or long, slow clips.

## Limits (verified in the Mindustry source)

| Limit | Value |
| --- | --- |
| Instructions per processor | 1000 |
| Draw buffer per `drawflush` | 256 commands |
| Display queue | 1024 commands (v7 drops the whole batch if it overflows; v8 truncates) |
| Draw coordinates | −511…511 |
| Processor speed | micro 120/s, logic 480/s, hyper 1500/s (needs cryofluid), world up to 30k/s (v7) or 60k/s (v8) |
| Link range | micro 10, logic 22, hyper 42 tiles (+ half the display size) |
| Displays | logic 80², large 176², tile display (v8) up to 16×16 tiles = 500² px |
| Schematic | loads up to 128×128; in-game copy is limited to 64×64 |
| Compressed processor config | 16 000 bytes (v8) |

Rough guide: at 10 fps a **micro** processor can draw about 10 rectangles per frame and a **hyper** processor about 120. Smooth video at full resolution needs hundreds of processors. Use a bigger *pixel size*, fewer colours, a change threshold or faster processors.

## Using it

### Web

Open **<https://gif-to-logic.vercel.app>** and drop a file. Pick a **Quick start** preset, adjust the basic settings (advanced ones are collapsed; see the [settings guide](docs/settings.md)), then click **Convert**. Use **Copy schematic**, then in Mindustry go to *Schematics → Import schematic → Import from clipboard*.

The site is set up for search engines in [`apps/web/index.html`](apps/web/index.html) (description, canonical URL, Open Graph/Twitter cards, JSON-LD) and [`apps/web/public`](apps/web/public) (`robots.txt`, `sitemap.xml`, `og-image.png`). If the domain changes, update the URLs there, in `SITE_URL` in [`About.tsx`](apps/web/src/components/About.tsx), and `WEBSITE` in [`mod/scripts/dialog.js`](mod/scripts/dialog.js).

The logo is pixel art defined in [`scripts/brand.mjs`](scripts/brand.mjs). `npm run brand` regenerates everything made from it: `logo.svg`, `favicon.ico`, `apple-touch-icon.png` and `og-image.png` in `apps/web/public`, plus the mod icon `mod/icon.png`. Commit the results, because the Vercel build doesn't install `sharp`.

### Mod

1. In Mindustry, go to *Mods → Browse*, search for **GifToLogic** and install it. Or download `GifToLogic.zip` from the releases (or build it yourself with `npm run package:mod`; add `-- --install` to copy it into your Mindustry mods folders, including Steam's `steamapps/common/Mindustry/saves/mods`; set `MINDUSTRY_MODS_DIR` to choose one).
2. If you used the zip, go to *Mods → Import mod* and pick it.
3. Click **Gif To Logic** in the main menu or in the schematics dialog, select a file, pick a preset, then click **Convert**. A progress bar shows each stage, and **Cancel** stops the conversion. In a game, the schematic is ready to place right away; it is also saved to your schematics. The game version is detected automatically.
4. The server URL can be changed under **Show advanced settings** (default: `https://giftologic.onrender.com`).

The mod is client-side only (`"hidden": true`), so it works on any server.

The in-game mod browser only lists repositories with `mod.json` at the root, so the [Publish mod](.github/workflows/publish-mod.yml) workflow mirrors `mod/` into [sebmeister2077/GifToLogic-Mod](https://github.com/sebmeister2077/GifToLogic-Mod) on every push to `master`. Edit the mod here, not there; [`mod/README.md`](mod/README.md) becomes that repository's README.

<p align="center">
  <img src="apps/web/public/ConversionScreen.png" alt="The Gif To Logic dialog in Mindustry, with Quick start presets, display type, size, pixel size, colours and max frames" width="700">
</p>

## Development

Requires Node 22+.

```sh
npm install
npm test               # core + server tests
npm run dev:server     # API on http://localhost:8787
npm run dev:web        # site on http://localhost:5173 (set VITE_API_URL to point elsewhere)
npm run build          # build everything
npm run package:mod    # mod/build/GifToLogic.zip
```

The server uses the `ffmpeg-static` binary unless `FFMPEG_PATH` is set.

### API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Health and load for the status badges in the site and the mod: `queue`, `running`, `queued`, `maxQueue`, `load` (`idle` / `busy` / `full`), `estimatedWaitSeconds`, `averageJobSeconds`, `memory: { usedMb, limitMb }`, `uptimeSeconds`, `notice`. Also wakes a sleeping Render instance. |
| `GET` | `/api/limits` | Upload limit and default options. |
| `POST` | `/api/uploads` | Raw file body (`application/octet-stream`, optional `X-Filename`). Returns `{ uploadId, info }`. |
| `POST` | `/api/jobs` | `{ uploadId, options }`. Options are documented in [`options.ts`](packages/core/src/options.ts). Returns the job status. |
| `GET` | `/api/jobs/:id` | `{ status, stage, progress, queuePosition, estimatedWaitSeconds, stats, warnings, error }`. A `404` soon after a restart says the job was lost to the restart. |
| `POST` | `/api/jobs/:id/cancel` | Stops a queued or running job (status becomes `cancelled`); finished jobs are left alone. Returns the job status. |
| `GET` | `/api/jobs/:id/result` | `{ name, base64, stats, warnings }`; add `?format=msch` to download the file. |
| `GET` | `/api/jobs/:id/preview` | Simulated playback: `{ width, height, delays, data: base64(zlib(RGB frames)), accuracy }` |

Uploads and results are deleted after `JOB_TTL_MINUTES`. Clients may send `X-Client: web` or `X-Client: mod/<version>` with uploads and jobs; it is only used for [usage analytics](docs/analytics.md).

## Deployment

### Server on Render

[`render.yaml`](render.yaml) defines a Docker web service using [`apps/server/Dockerfile`](apps/server/Dockerfile), built from the repo root.

| Env var | Default | Description |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated browser origins (your Vercel URL). The mod sends no `Origin` header and is always allowed. |
| `MAX_UPLOAD_MB` | `50` | Upload size limit. |
| `MAX_TOTAL_PIXELS` | `20000000` | Frames × width × height cap per job (keeps memory within 512 MB). |
| `JOB_TTL_MINUTES` | `15` | How long uploads/results are kept. |
| `JOB_CONCURRENCY` | `1` | Parallel conversions. |
| `JOB_TIMEOUT_SECONDS` | `180` | Max conversion time. |
| `MEMORY_LIMIT_MB` | `512` | The instance's RAM. Only reported to clients (memory bar in the site and the mod). |
| `WORKER_MEMORY_MB` | `256` | JS heap cap per conversion. A job that needs more fails with "ran out of memory" instead of crashing the whole server. |
| `STATUS_NOTICE` | unset | Short message shown to everyone in the site and the mod, e.g. after an outage. Remove it to hide the notice. |
| `RATE_LIMIT_PER_MINUTE` / `UPLOADS_PER_MINUTE` | `240` / `10` | Per-IP rate limits. |
| `FFMPEG_PATH` | bundled | Custom ffmpeg binary. |
| `POSTHOG_KEY` / `POSTHOG_HOST` | unset / `https://us.i.posthog.com` | Anonymous usage analytics; off unless the key is set. See [Usage analytics](#usage-analytics). |

The free tier sleeps when idle and has 512 MB of RAM. The site and the mod show a live status badge: *waking up* while the first request takes about a minute, then the load (idle / busy with queue and wait estimate / full), a memory bar, and `STATUS_NOTICE` if set. If the server restarts mid-conversion (usually out of memory), they keep reconnecting for a few minutes and then tell the user their job was lost to a restart.

### Usage analytics

The hosted server uses [PostHog](https://posthog.com) for observability. It sends anonymous events about uploads and conversions: which client (site or mod and its version), the source format, the main settings, the result size, duration and errors. It never sends file contents, file names, IP addresses or user identifiers, and the website itself has no analytics script. Self-hosted servers send nothing unless `POSTHOG_KEY` is set. Details: [`docs/analytics.md`](docs/analytics.md).

### Web on Vercel

Import the repository with the root directory left as the repo root. [`vercel.json`](vercel.json) sets the install and build commands and the output directory. Set `VITE_API_URL` to the Render URL.

## License

Copyright (C) 2022-2026 sebmeister2077

GifToLogic (core, server, website and mod) is free software under the [GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`). You can use, change and share it. If you distribute a modified version, or run one as a network service (for example your own hosted server or website), you must make its source code available to its users under the same licence.
