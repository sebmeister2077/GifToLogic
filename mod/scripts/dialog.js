const api = require("giftologic/api");

const EXTENSIONS = ["gif", "png", "apng", "webp", "jpg", "jpeg", "mp4", "webm", "mov", "mkv", "zip"];
const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "mkv"];
const OPTIONS_KEY = "giftologic-options";
/** Name shown on buttons and dialog titles. */
const UI_NAME = "Gif To Logic";

const isV8 = Version.build >= 147 || Version.build <= 0;

// Keep in sync with packages/core/src/options.ts defaults.
const DEFAULTS = {
	displayType: "large-logic-display",
	displayColumns: 1,
	displayRows: 1,
	tileWidth: 6,
	tileHeight: 6,
	pixelScale: 2,
	fit: "contain",
	resample: "smooth",
	frameStep: 1,
	maxFrames: 120,
	timing: "native",
	fps: 10,
	speed: 1,
	colors: 16,
	dither: "none",
	deltaThreshold: 0,
	keyframeInterval: 0,
	processor: "micro-processor",
	worldIpt: 250,
	realtime: true,
	toggle: true,
};

// Keep in sync with apps/web/src/presets.ts.
const PRESETS = [
	{
		label: "Pixel art",
		description: "Hard pixel edges and exact colours. Best for small sprites and pixel-art GIFs.",
		options: { resample: "nearest", pixelScale: 2, colors: 16, dither: "none", deltaThreshold: 0, timing: "native", realtime: true },
	},
	{
		label: "Video clip",
		description: "Smooth scaling, lower resolution and skips tiny colour changes so busy footage stays affordable.",
		options: { resample: "smooth", pixelScale: 4, colors: 12, dither: "none", deltaThreshold: 24, keyframeInterval: 30, fps: 10, realtime: true },
	},
	{
		label: "Cheapest",
		description: "Fewest processors on a survival budget. The animation may play slower than the original.",
		options: { processor: "micro-processor", pixelScale: 4, colors: 8, dither: "none", deltaThreshold: 32, keyframeInterval: 0, realtime: false },
	},
	{
		label: "Best (map editor)",
		description: "Full resolution with world processors. These can only be placed in the map editor, or on v8 with the \"Allow Editing World Processors\" rule; sandbox alone is not enough.",
		options: { processor: "world-processor", worldIpt: 500, pixelScale: 1, colors: 64, dither: "none", deltaThreshold: 0, keyframeInterval: 30, realtime: true },
	},
];

/** The schematic always targets the running game's version. */
function applyGameVersion(o) {
	o.gameVersion = isV8 ? "v8" : "v7";
	if (!isV8 && o.displayType == "tile-logic-display") o.displayType = "large-logic-display";
	return o;
}

function loadOptions() {
	const out = Object.assign({}, DEFAULTS);
	try {
		Object.assign(out, JSON.parse(String(Core.settings.getString(OPTIONS_KEY, "{}"))));
	} catch (ignored) {}
	return applyGameVersion(out);
}

const state = {
	options: loadOptions(),
	advanced: false,
	rebuild: null,
	file: null,
	busy: false,
	status: "",
};

function saveOptions() {
	Core.settings.put(OPTIONS_KEY, JSON.stringify(state.options));
}

function setStatus(text) {
	Core.app.post(() => (state.status = text));
}

function fail(message) {
	Core.app.post(() => {
		state.busy = false;
		state.status = "[scarlet]" + message;
	});
}

function importSchematic(dialog, result) {
	const schem = Schematics.readBase64(result.base64);
	schem.tags.put("name", result.name);
	Vars.schematics.add(schem);
	state.busy = false;
	state.status = "[accent]Saved \"" + result.name + "\" to your schematics.";
	const stats = result.stats;
	let summary = stats.processors + " " + stats.processorType + "s, " + stats.schematicWidth + "x" + stats.schematicHeight + " tiles, " +
		stats.frames + " frames at " + stats.estimatedFps.toFixed(1) + " fps.";
	if (stats.toggle) summary += "\nFlip the switch by the bottom of the display to turn it off and on.";
	if (result.warnings.length > 0) summary += "\n\n[lightgray]" + result.warnings.join("\n\n");
	if (Vars.state.isGame()) {
		dialog.hide();
		Vars.ui.schematics.hide();
		Vars.control.input.useSchematic(schem);
	}
	Vars.ui.showInfo("[accent]" + UI_NAME + "[]\n\n" + summary);
}

function poll(dialog, jobId) {
	Timer.schedule(() => {
		api.job(jobId, (job) => {
			if (job.status == "done") {
				setStatus("Downloading schematic...");
				api.result(jobId, (result) => Core.app.post(() => {
					try {
						importSchematic(dialog, result);
					} catch (e) {
						fail("Could not import the schematic: " + e);
					}
				}), fail);
			} else if (job.status == "error" || job.status == "cancelled") {
				fail(job.error || (job.status == "cancelled" ? "Conversion cancelled." : "Conversion failed."));
			} else {
				const stage = job.status == "queued" ? "Queued (position " + job.queuePosition + ")" : job.stage;
				setStatus(stage + "... " + Math.round(job.progress * 100) + "%");
				poll(dialog, jobId);
			}
		}, fail);
	}, 1);
}

function convert(dialog) {
	if (state.file == null || state.busy) return;
	state.busy = true;
	state.status = "Contacting server...";
	const options = Object.assign({}, state.options, { name: state.file.nameWithoutExtension() });
	api.health(() => {
		setStatus("Uploading " + state.file.name() + "...");
		api.upload(state.file, (up) => {
			setStatus("Converting...");
			api.createJob(up.uploadId, options, (job) => poll(dialog, job.id), fail);
		}, fail);
	}, fail);
}

/** Row of toggle buttons bound to an option. */
function choice(table, label, key, values, onChange) {
	table.add(label).left().padRight(10);
	table.table(cons((row) => {
		values.forEach((v) => {
			const button = row.button(v[1], Styles.togglet, () => {
				state.options[key] = v[0];
				saveOptions();
				if (onChange) onChange();
			}).height(40).pad(2).get();
			button.update(() => {
				button.setChecked(state.options[key] == v[0]);
				button.setDisabled(v[2] === false);
			});
		});
	})).left().colspan(2);
	table.row();
}

function slider(table, label, key, min, max, step, format) {
	table.add(label).left().padRight(10);
	const value = new Label("");
	const s = new Slider(min, max, step, false);
	s.setValue(state.options[key]);
	const update = () => value.setText(format ? format(s.getValue()) : String(Math.round(s.getValue() * 100) / 100));
	s.changed(() => {
		state.options[key] = Number(s.getValue());
		saveOptions();
		update();
	});
	update();
	table.add(s).width(260);
	table.add(value).left().padLeft(10).minWidth(140);
	table.row();
}

function check(table, label, key, onValue, offValue) {
	table.add("").left();
	table.check(label, state.options[key] == onValue, (on) => {
		state.options[key] = on ? onValue : offValue;
		saveOptions();
	}).left().colspan(2);
	table.row();
}

/** Small grey explanation under a control. */
function hint(table, text) {
	const cell = table.add("[lightgray]" + text).colspan(3).left().wrap().width(520).padTop(0).padBottom(6);
	cell.get().setFontScale(0.85);
	table.row();
}

function fileKind() {
	if (state.file == null) return null;
	const ext = String(state.file.extension()).toLowerCase();
	if (VIDEO_EXTENSIONS.indexOf(ext) >= 0) return "video";
	if (ext == "zip") return "sequence";
	return "image";
}

function presetActive(p) {
	return Object.keys(p.options).every((k) => state.options[k] == p.options[k]);
}

function buildOptions(table) {
	table.clear();
	table.defaults().pad(3);
	const rebuild = () => buildOptions(table);
	state.rebuild = rebuild;
	const o = state.options;
	const kind = fileKind();
	// Videos are sampled at `fps` and image sequences always use it.
	const fixedRate = kind == "video" || kind == "sequence" || o.timing == "fixed";

	table.add("Quick start").left().padRight(10);
	table.table(cons((row) => {
		PRESETS.forEach((p) => {
			const button = row.button(p.label, Styles.togglet, () => {
				Object.assign(state.options, p.options);
				saveOptions();
				rebuild();
			}).height(40).pad(2).get();
			button.update(() => button.setChecked(presetActive(p)));
		});
	})).left().colspan(2);
	table.row();
	const active = PRESETS.filter(presetActive)[0];
	hint(table, active ? active.description : "Pick a starting point, then fine-tune below.");

	choice(table, "Display", "displayType", [
		["logic-display", "Logic 80px"],
		["large-logic-display", "Large 176px"],
		["tile-logic-display", "Tiles", isV8],
	], rebuild);
	hint(table, "Bigger screens show more detail but need more processors.");
	if (o.displayType == "tile-logic-display") {
		slider(table, "Width (blocks)", "tileWidth", 1, 16, 1);
		slider(table, "Height (blocks)", "tileHeight", 1, 16, 1);
	} else {
		slider(table, "Displays across", "displayColumns", 1, 4, 1);
		slider(table, "Displays down", "displayRows", 1, 4, 1);
	}
	slider(table, "Pixel size", "pixelScale", 1, 16, 1, (v) => v + "x");
	hint(table, "Draws each picture pixel as a bigger block. Higher = blockier picture but far fewer processors.");
	slider(table, "Colours", "colors", 2, 64, 1);
	hint(table, "Fewer colours = flatter look but far fewer processors.");

	slider(table, "Max frames", "maxFrames", 1, 300, 1);
	hint(table, "Anything after this many frames is cut off. The result tells you if that happened.");
	slider(table, "Speed", "speed", 0.25, 4, 0.25, (v) => v + "x");
	hint(table, "2x = twice as fast, 0.5x = half speed.");
	if (fixedRate) {
		slider(table, "Frames per second", "fps", 1, 30, 1);
		hint(table, kind == "video" ? "Frames taken from the video per second. Lower = choppier but cheaper." : "Constant playback rate.");
	}

	choice(table, "Processor", "processor", [
		["micro-processor", "Micro"],
		["logic-processor", "Logic"],
		["hyper-processor", "Hyper"],
		["world-processor", "World"],
	], rebuild);
	hint(table, "Faster processors cost more each, but far fewer are needed.");
	if (o.processor == "hyper-processor") {
		hint(table, "[accent]Hyper processors stop without cryofluid (4.8/s each). They are placed below the display with liquid routers between them; connect your supply to the router sticking out of the bottom edge.");
	}
	if (o.processor == "world-processor") {
		slider(table, "World speed", "worldIpt", 10, isV8 ? 1000 : 500, 10, (v) => v + " instr/tick");
		hint(table, isV8
			? "[scarlet]World processors can only be placed in the map editor, or with the \"Allow Editing World Processors\" rule (Custom game > Rules). Sandbox alone is not enough."
			: "[scarlet]World processors can only be placed in the map editor.");
	}
	check(table, "Keep up with the frame rate", "realtime", true, false);
	hint(table, "Adds processors until every frame is drawn on time. Off = fewest processors, but playback may be slower.");
	check(table, "In-game on/off switch", "toggle", true, false);
	hint(table, "Adds a switch by the display (plus a small processor) to turn the animation off and on. Costs very little.");

	table.button(state.advanced ? "Hide advanced settings" : "Show advanced settings", () => {
		state.advanced = !state.advanced;
		rebuild();
	}).colspan(3).width(320).height(44).padTop(10);
	table.row();
	if (!state.advanced) return;

	choice(table, "Fit", "fit", [["contain", "Add bars"], ["cover", "Crop"], ["stretch", "Stretch"]]);
	hint(table, "What to do when the file and the screen have different shapes.");
	check(table, "Pixel art (keep hard pixel edges)", "resample", "nearest", "smooth");
	slider(table, "Keep every Nth frame", "frameStep", 1, 10, 1);
	hint(table, fixedRate
		? "Drops frames, so the clip plays N times faster. To keep the speed, lower the frames per second instead."
		: "Drops frames to save processors; the clip keeps its length but looks choppier.");
	if (kind != "video" && kind != "sequence") {
		choice(table, "Timing", "timing", [["native", "File's own"], ["fixed", "Fixed fps"]], rebuild);
		hint(table, "Fixed ignores the file's frame delays and plays at a constant rate.");
	}
	check(table, "Dithering", "dither", "bayer4", "none");
	hint(table, "Mixes dots to fake extra colours. Smoother gradients, but several times more processors.");
	slider(table, "Ignore small changes", "deltaThreshold", 0, 80, 1, (v) => (v == 0 ? "off" : String(v)));
	hint(table, "Don't redraw pixels whose colour barely changed. Much cheaper for video, at the cost of slight colour smearing.");
	slider(table, "Full redraw every", "keyframeInterval", 0, 60, 1, (v) => (v == 0 ? "never" : v + " frames"));
	hint(table, "Repaints the whole picture now and then so it fixes itself after a reload or glitch. Costs extra processors.");

	table.add("Server").left().padRight(10);
	const field = table.field(api.serverUrl(), (text) => api.setServerUrl(text)).width(400).colspan(2).left().get();
	field.setMessageText(api.DEFAULT_SERVER);
	table.row();
	hint(table, "Only change this if you host your own GifToLogic server.");
}

function resetOptions() {
	state.options = applyGameVersion(Object.assign({}, DEFAULTS));
	saveOptions();
	if (state.rebuild) state.rebuild();
}

/** v8 replaced Platform.showMultiFileChooser with the FileChooser.open(...).submit(...) builder. */
function newFileChooser() {
	try {
		const chooser = Packages.mindustry.ui.FileChooser;
		// Rhino throws when reading a static member that doesn't exist (v146).
		return typeof chooser.open == "function" ? chooser : null;
	} catch (ignored) {
		return null;
	}
}

function chooseFile(onFile) {
	const handler = (fi) => Core.app.post(() => onFile(fi));
	const e = EXTENSIONS;
	const chooser = newFileChooser();
	if (chooser != null) {
		chooser.open(e[0], e[1], e[2], e[3], e[4], e[5], e[6], e[7], e[8], e[9], e[10]).submit(handler);
	} else {
		Vars.platform.showMultiFileChooser(handler, e[0], e[1], e[2], e[3], e[4], e[5], e[6], e[7], e[8], e[9], e[10]);
	}
}

function createDialog() {
	const dialog = new BaseDialog(UI_NAME);
	dialog.addCloseButton();

	dialog.cont.button("Select file", Icon.upload, () => chooseFile((fi) => {
		state.file = fi;
		state.status = "Selected " + fi.name() + " (" + Math.round(fi.length() / 1024) + " KB)";
		// Frame-rate settings depend on the file type.
		if (state.rebuild) state.rebuild();
	})).size(240, 50).row();

	dialog.cont.pane(cons((pane) => buildOptions(pane))).maxHeight(Core.graphics.getHeight() * 0.55).growX().padTop(8).row();

	dialog.cont.label(() => state.status).wrap().width(560).padTop(8).row();
	dialog.cont.add("[lightgray]Files are sent to the GifToLogic server, converted, and deleted after a few minutes.").wrap().width(560).padTop(4).row();

	dialog.buttons.button("Reset settings", Icon.refresh, () => resetOptions()).disabled(() => state.busy);
	dialog.buttons.button("Convert", Icon.export, () => convert(dialog))
		.disabled(() => state.file == null || state.busy);

	return dialog;
}

module.exports = { createDialog: createDialog, UI_NAME: UI_NAME };
