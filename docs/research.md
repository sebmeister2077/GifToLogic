# GifToLogic: research on animated images and video on Mindustry logic displays

> Research done before the rewrite. It describes the repository as it was then, and section 5 lists design options that were considered.
> For the design that was actually built, see [implementation-plan.md](./implementation-plan.md).

Source line numbers refer to `Anuken/Mindustry` `master` (v8) unless they are marked `v146` (v7). The research was done on 2026-12-07.

## 1. Current repository state

The project has stalled. The root cause is a design problem, not a bug.

- `scripts/core.js` calls `require("./sharp/index.js")` and ships `sharp-win32-x64.node`. Sharp is a native Node addon. Mindustry JS mods run on **Rhino**, which is not Node, so sharp can never load there. The code also uses `decompressFrames` and `parseGIF` without ever importing them, and refers to `frame` outside its scope.
- `src/index.js` is a Node experiment (sharp + gifuct-js) that only handles frame 0, never places processors, and never writes a schematic.
- The schematic code places one micro processor with no code and no links.
- Conclusion: none of the image pipeline can run in-game as written. A rewrite is required.

## 2. Hard engine limits (verified in source)

| Limit | Value | Source |
|---|---|---|
| Instructions per processor | 1000 | `LExecutor.java:40` |
| Draw commands per processor buffer before `drawflush` | 256 (extra commands are silently dropped) | `LExecutor.java:43, 936` |
| Display command queue | 1024. v8 accepts a partial batch. v146 drops the whole batch if it does not fit. | `LExecutor.java:44`, `LogicDisplay.java:132-140`, `v146 LExecutor.java:993-998` |
| Draw coordinates | −511..511 (9 bits + sign). Larger values wrap bitwise. | `LExecutor.java:1023-1029` |
| Code size per processor | 102,400 bytes raw. v8 also caps it at 16,000 bytes compressed. | `LogicBlock.java:36-37` |
| Schematic size | Selection: 64×64. Loading rejects anything over 128×128. | `Vars.java:189`, `Schematics.java:52, 584` |
| Memory cell / bank | 64 / 512 doubles. **Contents are not saved in schematics.** | `Blocks.java:6924, 6930`, `MemoryBlock` has no `config()` |
| Ticks per second | 60. `wait` lasts at least 1 tick. | `LExecutor.java:1244-1258` |

### Processors

| Block | Size | Instructions per tick | Instructions per second | Link range |
|---|---|---|---|---|
| Micro | 1×1 | 2 | 120 | 10 tiles |
| Logic | 2×2 | 8 | 480 | 22 tiles |
| Hyper (needs cryofluid) | 3×3 | 25 | 1500 | 42 tiles |
| World (editor, or `allowEditWorldProcessors` only) | 1×1 | up to 1000 | up to 60,000 | unlimited |

- Micro and logic processors run without power.
- Overdrive projectors speed processors up (inferred from `edelta`).
- In v8, `setrate` can only **lower** the rate on normal processors.

### Displays

| Block | Pixels | Tiles | Version |
|---|---|---|---|
| `logic-display` | 80×80 | 3×3 | v7 + v8 |
| `large-logic-display` | 176×176 | 6×6 | v7 + v8 |
| `tile-logic-display` | `32·n − 12` px per side, up to 16×16 tiles (**500×500 px**) | 1×1 tiles that merge into a rectangle | v8 only, researchable |

- **Persistent framebuffer.** The display is never cleared automatically. Only `draw clear` wipes it. This allows **delta frames**, where only the changed pixels are drawn.
- **The framebuffer is not saved.** Save/load, rebuilding the display, or (in v8) merging tiles loses the picture. Periodic keyframes heal this.
- The command queue is drained only while the display is **rendered on screen**. Off-screen, the queue fills to 1024 and further commands are dropped, which corrupts the delta state until the next keyframe.
- Colour and stroke are display-level state. Every processor must set its colour at the start of each batch, because another processor may have changed it in between.
- Colours:
  - `draw color r g b a` is one instruction.
  - `draw col %rrggbb` (packed literal) is also one instruction, which keeps the code compact.

### Data and strings

- **v8 only:**
  - `read c "string" i` returns the character code at index `i`.
  - String literals support `\uXXXX`, so each character carries up to 16 bits.
  - A processor can read another linked processor's variables (`read data proc "name"`). This is how Yrueii's Bad Apple uses micro processors as ROM chips.
  - The practical payload is about 16 KB per processor, because of the 16,000-byte compressed cap.
- **v146:** `read` only works on memory blocks, so data has to be unrolled into instructions.

### Schematic format

- The file starts with `"msch"` and version byte `1`. Everything after that is zlib-deflated:
  - width and height (shorts);
  - the tag map;
  - the block-name dictionary;
  - the tiles. Each tile has a block index, `Point2.pack(x,y)`, a `TypeIO` config object, and a rotation.
- The base64 clipboard form starts with `bXNjaAB`.
- A processor's config is a `byte[]` holding a deflated version of:
  - `byte 1`;
  - an `int` length, then the UTF-8 code;
  - an `int` link count, then each link (`UTF name`, `short x`, `short y`). Link positions are **relative** to the processor.
- Code and links survive in schematics. Memory and display contents do not.

### Modding runtime

- **Rhino** (the JS mod runtime) cannot use npm packages that are native or depend on Node.
- **Arc** has a GIF *encoder* only (`GifRecorder`), with no decoder.
- `javax.imageio` cannot be used on Android, and is uncertain in the bundled desktop JRE.
- Decoding video in-game is not realistic.
- A pure-JS GIF decoder (omggif, MIT, ES5-friendly) could run in Rhino, but it would be slow.

## 3. Throughput math (why animation is hard)

- Each `draw rect` costs 1 instruction, and each processor's buffer must be flushed every 256 commands.
- A hyper processor draws about **1450 rects per second**. A micro processor draws about **115**.
- The cost per tile is about the same across all three tiers (micro 120/tile/s, logic 120, hyper 167). Micros are the cheapest to build.
- Frame time is roughly `rects_in_frame / (workers × ipt × 60)`.
  - Example: an 80×80 display with 16 colours and delta frames needs roughly 200–800 rects per frame. With 20 hyper workers that is about 0.03 s, or about 30 fps in theory.
  - The display queue (1024 per render frame) becomes the ceiling for big frames.
- **Storage** is the other bottleneck. Unrolled code holds about 990 rects per processor. Across the whole animation you need roughly `total_rects / 990` processors, plus overhead for jump tables.
- **Plausible targets in vanilla:**
  - 80×80 or 176×176, 8–16 colours, short GIFs (≤ ~60 frames), 5–20 fps.
  - Longer videos need v8 string-ROM encoding.
  - Full-colour, full-resolution video has not been shown to work in vanilla anywhere.

## 4. Prior art

| Project | License | What to learn |
|---|---|---|
| [DeltaNedas/pictologic](https://github.com/DeltaNedas/pictologic) | **GPL-3.0** (do not copy code unless GifToLogic also becomes GPL) | JS mod, still PNG only. Greedy colour quantisation, greedy rect merge (expand right, then down), sequential chunking at 1000 lines, `drawflush` every 256. Builds the schematic with the game's own `Schematic` and `LogicBlock.LogicLink` classes. |
| [ElectricGun/video-to-logic](https://github.com/ElectricGun/video-to-logic) + [video-converter](https://github.com/ElectricGun/video-converter) | GPL-3.0 | The closest to this goal. A Python preprocessor produces keyframes every N frames plus delta frames. A clock processor writes the frame index to `cell1[0]`, and frame processors compare it with their own index. The author reports it is slow or choppy without world processors. |
| [NekoNeko6996/pictologic2](https://github.com/NekoNeko6996/pictologic2) | Apache-2.0 | Kotlin mod. Claims median-cut palette (2–64 colours, Redmean distance), scanline+vertical rect merge, keyframe+delta, ≤200 commands per slice, round-robin slicing across workers, a memory cell as clock/status bus, spiral layout, and a pause switch. Claims 10–30 fps (UNVERIFIED). A good feature blueprint. |
| [Yrueii/Mlog-Bad-Apple](https://github.com/Yrueii/Mlog-Bad-Apple) | none (all rights reserved) | v8 only. 1-bit RLE packed as Unicode chars in about 65k-char strings in micro processors used as ROM. 36 world processors decode slices. 512×384 at 30 fps, but it needs world processors and more than 200 game fps. |
| [toxakaz/GifIndustry-pixel](https://github.com/toxakaz/GifIndustry-pixel) | MIT | An "overmind" clock processor plus drawing cores. The code is pasted into processors by hand. |
| [BalaM314/msch](https://github.com/BalaM314/msch) | LGPL-3.0 | A TypeScript msch reader/writer that supports processor code and links. It uses Node `Buffer`. |
| [JeanJPNM/mindustry-schematic-parser](https://github.com/JeanJPNM/mindustry-schematic-parser) | MIT | Encodes and decodes schematics. |
| gifuct-js / omggif | MIT | GIF decoding in the browser or in pure JS. |
| WebCodecs `ImageDecoder` / `<video>` + canvas / ffmpeg.wasm | n/a | Frame extraction from video in the browser. |

## 5. Design options

### A. Generation platform

1. **Web app (TypeScript, runs in the browser).**
   - Handles GIF, APNG/WebP and video, with full control over the encoding and a live preview.
   - Outputs base64 to paste in-game, or a `.msch` file.
   - Works on every platform, needs no mod, and supports v7 and v8.
2. **In-game Java/Kotlin mod.**
   - A native UI with a direct paste into the schematic system.
   - Decodes GIFs with a Java decoder. No video.
3. **In-game JS mod (the current repo).**
   - Would need a bundled pure-JS GIF decoder. It would be slow, and video is impossible.
4. **Hybrid.**
   - A shared TypeScript core used by the web app first.
   - A thin mod could import the base64 output later.

### B. Playback architecture (in the generated schematic)

- **Clock processor.**
  - Writes the frame index to a memory cell, timed with `wait` or `@time`.
  - Frame delay comes from the user's setting or the GIF's own delays.
  - Optionally reads a switch for pause/play.
- **Worker processors.**
  - Each worker owns slice *k* of every frame.
  - Each worker polls the cell. When the frame changes, it jumps to its slice for that frame, draws (`draw col` + `draw rect`), and flushes every ≤256 commands.
  - All workers draw in parallel, which keeps tearing low.
- **Encoding modes:**
  - *Unrolled* (v7 + v8): 1 instruction per rect, so it is the fastest to play, but it costs the most storage.
  - *String ROM* (v8 only): RLE data in strings, decoded by generic workers. This uses about 4–8 instructions per rect, but the storage is about 10× denser, so it suits long clips.
- **Delta frames.**
  - Draw only the pixels that changed since the previous frame, plus the wrap from the last frame to the first.
  - A keyframe (a full redraw) every N frames heals display loss (off-screen drops, save/load).
- **Quantisation.** Median-cut or k-means palette, with optional ordered dithering. Dithering greatly increases the rect count, so the UI should warn about it.
- **Rect merging.** Greedy maximal rectangles per colour. Optionally allow "don't care" pixels from deltas to grow rects.
- **Multiple displays.** In v8, use one tile display up to 500×500. Otherwise use a grid of large displays, each with its own worker group, because of link range.
- **Layout.** Display(s) in the centre, workers around them within link range of their display, then the clock and memory cell. The schematic must fit within 128×128.

### C. User options

- Frame range and step.
- Target fps, or the GIF's own delays.
- Output size and display type (count, tiling).
- Palette size and colour distance.
- Dithering.
- Keyframe interval.
- Worker processor type and count.
- Game version (v7/v8).
- Live estimates: processor count, schematic size, expected fps.
- An in-browser preview that simulates the mlog draw output.
