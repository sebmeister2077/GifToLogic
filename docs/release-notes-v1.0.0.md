# GifToLogic 1.0.0

Turn **GIFs, videos and pictures** into Mindustry schematics of **logic displays and processors that play the animation in-game**.
Everything is vanilla blocks, so anyone can place the result without mods.

**🌐 Website (with live preview):** https://gif-to-logic.vercel.app
**🎮 In-game mod:** `GifToLogic.zip` below

## What's new

This is the first stable release, a complete rewrite of the old 1.0-alpha prototype.

- **Many input formats:** GIF, animated WebP/APNG, MP4/WebM/MOV/MKV video, a `.zip` of frames, or a single PNG/JPEG.
- **Mindustry v7 (build 146) and v8 (build 147+, including Steam)**. On v8 you can also use tile logic displays up to 500×500 pixels.
- **Playback that keeps up:** the work is split across as many processors as it takes to draw every frame on time, or you can choose the fewest processors and accept slower playback.
- **Presets** for pixel art, video clips, the cheapest build, and best quality (world processors, map editor).
- **Accurate preview:** every conversion runs in a tick-accurate simulator of Mindustry's logic. The website shows exactly what the display will show, with the processor count, build cost and size.
- **In-game on/off switch** (on by default): flip it to freeze the picture, flip it back to resume in sync.
- **All processor types:** micro, logic, hyper (placed with a cryofluid network and one inlet) and world processors.
- **Cancel** a conversion on the website and in the mod, with a progress bar showing each stage.

## Installing the mod

1. Download **`GifToLogic.zip`** from the assets below.
2. In Mindustry, open **Mods → Import mod** and pick the zip, then restart when asked.
3. Click **Gif To Logic** in the main menu or in the Schematics dialog, select a file, pick a preset and press **Convert**. The schematic is saved to your schematics and, in a game, is ready to place.

Requires Mindustry **v146 or newer** and an internet connection: files are converted on the GifToLogic server and deleted after a few minutes. The mod is client-side only, so it works on any multiplayer server.

> **Upgrading from 1.0-alpha?** Delete the old zip (for example `sebmeister2077GifToLogic.zip`) from your mods folder first. It has the same mod name and asks for UI Lib, which this version doesn't need.

## Good to know

- The server sleeps when idle. The first conversion after a while can wait about a minute while it wakes up.
- Smooth video at full resolution needs hundreds of processors. A bigger pixel size, fewer colours or a faster processor type cuts that a lot.
- World processors can only be placed in the map editor, or on v8 with the *Allow Editing World Processors* rule. Sandbox alone is not enough.
- Schematics larger than 64×64 tiles can be pasted, but not copied in-game.

Found a problem? Open an issue with your game version, the settings you used and the file if possible.
