export const SITE_URL = "https://gif-to-logic.vercel.app";
export const REPO_URL = "https://github.com/sebmeister2077/GifToLogic";
// Only contains the mod (not the server), mirrored from the main repository.
export const IN_GAME_MOD_URL = `https://github.com/sebmeister2077/GifToLogic-Mod`;

/** Description, how-to and FAQ shown below the converter (also what search engines index). */
export function About() {
	return (
		<section className="panel about" aria-labelledby="about-title">
			<h2 id="about-title">About GifToLogic</h2>
			<p>
				GifToLogic turns a GIF, an animated WebP or APNG, a video clip (MP4, WebM, MOV, MKV), a .zip
				of frames or a still picture into a <b>Mindustry schematic</b>. The schematic contains logic
				displays and the logic processors that draw your animation on them, frame by frame, in the
				game. It only uses vanilla blocks, so anyone can place it without mods.
			</p>

			<h3>How it works</h3>
			<ol>
				<li>
					<b>Upload</b> a file. It is converted on the GifToLogic server and deleted after a few
					minutes. The server keeps anonymous usage counts (no files, file names or IP addresses).
				</li>
				<li>
					<b>Pick a preset</b> and adjust the screen size, pixel size, colours, frames and processor
					type. The estimate updates as you go: fewer colours and bigger pixels need far fewer
					processors.
				</li>
				<li>
					<b>Convert and preview.</b> The result is run in a tick-accurate simulator of Mindustry's
					logic, so the preview shows exactly what the display will show, with the processor count,
					build cost and size.
				</li>
				<li>
					<b>Copy the schematic</b> and in Mindustry open{" "}
					<i>Schematics → Import schematic → Import from clipboard</i>, or download the .msch file.
				</li>
			</ol>

			<h3>Questions</h3>
			<dl className="faq">
				<dt>Which Mindustry versions are supported?</dt>
				<dd>
					v7 (build 146) and v8 (build 147 and newer, including Steam). v8 adds tile logic displays
					up to 500×500 pixels and smoother drawing.
				</dd>

				<dt>Why does it need so many processors?</dt>
				<dd>
					A micro processor runs 120 instructions per second, so it can only draw a few rectangles
					per frame. GifToLogic splits the picture between as many processors as it takes to draw
					every frame on time. Use a bigger pixel size, fewer colours, fewer frames or faster
					processors to build less, or turn off <i>Keep up with the frame rate</i> to accept slower
					playback.
				</dd>

				<dt>Can I turn the animation off in-game?</dt>
				<dd>
					Yes. By default the schematic includes a switch below the display: flip it to freeze the
					picture, and flip it back to resume in sync.
				</dd>

				<dt>Can I do this inside the game?</dt>
				<dd>
					Yes, with the GifToLogic mod: search for <i>GifToLogic</i> under <i>Mods → Browse</i>, or
					download <code>GifToLogic.zip</code> from the{" "}
					<a href={`${REPO_URL}/releases`}>GitHub releases</a> and import it under{" "}
					<i>Mods → Import mod</i>. It adds a <i>Gif To Logic</i> button to the main menu and the
					schematics dialog. This website is handier for trying settings, because it shows the
					preview.
				</dd>

				<dt>What are world processors?</dt>
				<dd>
					Very fast processors that can only be placed in the map editor, or on v8 with the{" "}
					<i>Allow Editing World Processors</i> rule. They make the best quality possible, but in a
					normal game only the displays get built.
				</dd>

				<dt>Why did my conversion fail or get lost?</dt>
				<dd>
					The converter runs on one small free server with 512 MB of memory. A very big conversion
					(long video, high resolution, many colours or displays) is stopped with a{" "}
					<i>ran out of memory</i> error, and in the worst case the whole server restarts, which
					loses every conversion in progress. The status badge at the top shows how busy the server
					is and how much memory it is using. Wait a minute and try again with a bigger pixel size,
					fewer colours or fewer frames.
				</dd>

				<dt>Is it free?</dt>
				<dd>
					Yes, and open source on <a href={REPO_URL}>GitHub</a>. The server may need about a minute
					to wake up when nobody has used it for a while.
				</dd>
			</dl>
		</section>
	);
}
