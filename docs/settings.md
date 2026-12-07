# Settings guide

The web app and the mod show the same settings. Start with a **Quick start** preset, then adjust the basic settings. Most conversions never need the advanced ones.

## Presets

| Preset | Use it for | What it sets |
| --- | --- | --- |
| Pixel art | Sprites, pixel-art GIFs | Sharp scaling, 2× pixels, 16 colours, exact redraws |
| Video / meme clip | Videos, busy GIFs | Smooth scaling, 4× pixels, 12 colours, ignores small changes, full redraw every 30 frames |
| Cheapest build | Survival on a budget | Micro processors, 4× pixels, 8 colours, doesn't try to keep up with the frame rate |
| Best quality (map editor) | Maps you build in the map editor | World processors, full resolution, 64 colours |

Presets leave the display size, frame range and game version alone.

## Basic settings

| Setting | Effect on the look | Effect on cost |
| --- | --- | --- |
| Mindustry version | Must match your game. v8 adds tile displays. The mod picks it automatically. | — |
| Display block / displays across & down | Bigger screen, more detail | More pixels to draw → more processors |
| Pixel size | Each picture pixel becomes an N×N block: blockier | The biggest saving: 2× pixel size ≈ ¼ of the work |
| Colours | Fewer = flatter, posterised | Fewer colours give bigger same-colour areas → far fewer processors |
| Max frames | Frames after this are **cut off**. The frame summary and the result warn when this happens. | More frames → more processors |
| Speed | 2 = twice as fast | Faster playback needs more processors to keep up |
| Video start / length / frames per second | Which part of the video, and how smooth | Fewer frames per second → cheaper |
| Processor | — | Faster processors cost more each but far fewer are needed. Hyper processors stop without cryofluid (4.8/s each): the schematic places them below the display with liquid-router lanes and one inlet router sticking out of the bottom edge, where you connect your supply. The result warns if one inlet is not enough. World processors can only be placed in the map editor, or on v8 in a game with the *Allow Editing World Processors* rule (Custom game → Rules → Resources & Building). Sandbox alone is not enough: only the displays get built. |
| Keep up with the frame rate | Off = playback may be slower than the original | Off = fewest processors |
| In-game on/off switch (default on) | Adds a switch by the bottom of the display. Off freezes the picture within about a second; on restarts it in sync with the loop. | One switch (5 copper, 5 graphite) and one or a few small controller processors. Workers check the switch only where they have spare time (at least once per second), usually about 1–2% more processors in dense micro-processor layouts. |

## Advanced settings

| Setting | What it does |
| --- | --- |
| Fit | When the file and the screen have different shapes: add bars (Contain), crop (Cover) or stretch. |
| Scaling | Smooth for photos/video, Sharp keeps hard pixel edges for pixel art. |
| Background | Colour for transparent areas and the bars added by Contain. |
| First frame / Stop before frame | Trim the animation (frame numbers start at 0; the stop frame is not included). |
| Keep every Nth frame | Drops frames to save processors. With the file's own timing the clip keeps its length; with a fixed frame rate (and videos) it plays N× faster. |
| Timing | Use the GIF/WebP's own frame delays, or a fixed frame rate. Videos and .zip sequences always use the frame rate. |
| Dithering | Dot patterns that fake extra colours. Smoother gradients but several times more processors. |
| Ignore small changes | Skips redrawing pixels whose colour barely changed. Much cheaper for video; may leave slight colour smearing. |
| Full redraw every N frames | Repaints everything periodically so the display recovers after a reload or glitch. 0 = only once at start. |
| Encoding | Unrolled draws fastest. String ROM (v8) stores 3× more per processor but draws ~13× slower; only for world processors or slow clips. |
| Server (mod only) | Only change it if you host your own server. |

All options and their API names are defined in [`options.ts`](../packages/core/src/options.ts).
