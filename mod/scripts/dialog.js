const api = require("giftologic/api");

const EXTENSIONS = ["gif", "png", "apng", "webp", "jpg", "jpeg", "mp4", "webm", "mov", "mkv", "zip"];
const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "mkv"];
const OPTIONS_KEY = "giftologic-options";
/** Name shown on buttons and dialog titles. */
const UI_NAME = "Gif To Logic";
/** Web version: same converter, with a live preview of the result. */
const WEBSITE = "https://gif-to-logic.vercel.app";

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
	/** Shown on the progress bar while busy. */
	stage: "",
	progress: 0,
	jobId: null,
	/** Bumped by cancel so late callbacks of the cancelled run are ignored. */
	run: 0,
	/** Last /api/health answer (null until the first), shown at the top of the dialog. */
	health: null,
	/** null while the first check runs, then whether the last check reached the server. */
	reachable: null,
	checking: false,
	checkedAt: 0,
};

/** How often the server status refreshes while the dialog is open, and how long a running job survives lost contact. */
const STATUS_INTERVAL_MS = 15000;
const RECONNECT_FOR_MS = 3 * 60 * 1000;

const STAGE_LABELS = {
	decode: "Decoding frames",
	quantize: "Reducing colours",
	plan: "Splitting work across processors",
	layout: "Placing blocks",
	write: "Writing schematic",
	preview: "Checking playback",
};

function saveOptions() {
	Core.settings.put(OPTIONS_KEY, JSON.stringify(state.options));
}

function setStatus(text) {
	Core.app.post(() => (state.status = text));
}

function setStage(text, progress) {
	Core.app.post(() => {
		state.stage = text;
		state.progress = progress;
	});
}

function fail(message) {
	Core.app.post(() => {
		state.busy = false;
		state.jobId = null;
		state.status = "[scarlet]" + message;
	});
}

function importSchematic(dialog, result) {
	const schem = Schematics.readBase64(result.base64);
	schem.tags.put("name", result.name);
	Vars.schematics.add(schem);
	state.busy = false;
	state.jobId = null;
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

/**
 * Wraps a callback of conversion `run` so a script error shows up as a status message instead of crashing the game,
 * and callbacks arriving after a cancel are ignored.
 */
function guard(run, fn) {
	return function () {
		if (run != state.run) return;
		try {
			fn.apply(null, arguments);
		} catch (e) {
			fail("Error: " + e);
		}
	};
}

function failIn(run) {
	return (message) => {
		if (run == state.run) fail(message);
	};
}

function formatWait(seconds) {
	return seconds < 60 ? "under a minute" : "~" + Math.round(seconds / 60) + " min";
}

/** Escapes Mindustry colour markup in text from the server. */
function plain(text) {
	return String(text).replace(/\[/g, "[[");
}

function refreshServerStatus() {
	if (state.checking) return;
	state.checking = true;
	const done = (health) => Core.app.post(() => {
		if (health != null) state.health = health;
		state.reachable = health != null;
		state.checking = false;
		state.checkedAt = Time.millis();
	});
	api.health((h) => done(h), () => done(null));
}

function serverStatusText() {
	const h = state.health;
	let text;
	if (state.reachable == null) text = "[lightgray]Checking the server... (it may take a minute to wake up)";
	else if (!state.reachable) text = "[scarlet]Server unreachable.[lightgray] It may be waking up or restarting; retrying...";
	else if (h.load == null) text = "[green]Server online";
	else if (h.load == "full") text = "[scarlet]Server full:[lightgray] the queue is at its limit, try again in a few minutes.";
	else if (h.load == "idle") text = "[green]Server online[lightgray] - idle";
	else {
		text = "[accent]Server busy[lightgray] - " + h.running + " converting";
		if (h.queued > 0) text += ", " + h.queued + " waiting";
		if (h.estimatedWaitSeconds > 0) text += " - a new conversion starts in " + formatWait(h.estimatedWaitSeconds);
	}
	if (state.reachable && h != null && h.notice) text += "\n[accent]Notice:[white] " + plain(h.notice);
	return text;
}

/** Bar showing the server's memory use; hidden while unknown. */
function memoryBar() {
	const func = Packages.arc.func;
	const Pal = Packages.mindustry.graphics.Pal;
	const share = () => {
		const m = state.health != null ? state.health.memory : null;
		return m ? Math.min(1, m.usedMb / m.limitMb) : 0;
	};
	const bar = new Bar(
		new func.Prov({
			get: () => {
				const m = state.health != null ? state.health.memory : null;
				return m ? "Server memory " + m.usedMb + " / " + m.limitMb + " MB" : "";
			},
		}),
		new func.Prov({ get: () => (share() >= 0.85 ? Pal.remove : share() >= 0.6 ? Pal.accent : Pal.heal) }),
		new func.Floatp({ get: () => share() })
	);
	bar.update(() => (bar.visible = state.reachable == true && state.health != null && state.health.memory != null));
	return bar;
}

/** `lostSince` is when contact with the server was lost (0 while it answers). */
function poll(dialog, jobId, run, lostSince) {
	lostSince = lostSince || 0;
	// The server may be restarting; keep trying for a while. If it did restart, the next answer explains that the job was lost.
	const onPollError = (message, connectionLost) => {
		if (run != state.run) return;
		const since = lostSince || Time.millis();
		if (connectionLost && Time.timeSinceMillis(since) < RECONNECT_FOR_MS) {
			setStage("Lost contact with the server, reconnecting... (it may be restarting)", state.progress);
			poll(dialog, jobId, run, since);
		} else {
			fail(connectionLost ? "Lost contact with the server for several minutes. It may be down; please try again later." : message);
		}
	};
	Timer.schedule(guard(run, () => {
		api.job(jobId, guard(run, (job) => {
			if (job.status == "done") {
				Core.app.post(() => (state.checkedAt = 0));
				setStage("Downloading schematic", 1);
				api.result(jobId, guard(run, (result) => Core.app.post(() => {
					if (run != state.run) return;
					try {
						importSchematic(dialog, result);
					} catch (e) {
						fail("Could not import the schematic: " + e);
					}
				})), failIn(run));
			} else if (job.status == "error" || job.status == "cancelled") {
				Core.app.post(() => (state.checkedAt = 0));
				fail(job.error || (job.status == "cancelled" ? "Conversion cancelled." : "Conversion failed."));
			} else {
				let stage = STAGE_LABELS[job.stage] || job.stage;
				if (job.status == "queued") {
					stage = "Waiting in queue (position " + job.queuePosition;
					if (job.estimatedWaitSeconds > 0) stage += ", starts in " + formatWait(job.estimatedWaitSeconds);
					stage += ")";
				}
				setStage(stage + "  " + Math.round(job.progress * 100) + "%", job.progress);
				poll(dialog, jobId, run);
			}
		}), onPollError);
	}), lostSince ? 3 : 1);
}

function convert(dialog) {
	if (state.file == null || state.busy) return;
	const run = ++state.run;
	state.busy = true;
	state.status = "";
	state.stage = "Contacting server (it may take a minute to wake up)";
	state.progress = 0;
	const options = Object.assign({}, state.options, { name: state.file.nameWithoutExtension() });
	const onError = failIn(run);
	guard(run, () => api.health(guard(run, () => {
		setStage("Uploading " + state.file.name(), 0);
		api.upload(state.file, guard(run, (up) => {
			setStage("Starting conversion", 0);
			api.createJob(up.uploadId, options, (job) => Core.app.post(() => {
				// Cancelled while the job was being created: stop it on the server too.
				if (run != state.run) {
					api.cancel(job.id, () => {}, () => {});
					return;
				}
				state.jobId = job.id;
				poll(dialog, job.id, run);
			}), onError);
		}), onError);
	}), onError))();
}

function cancel() {
	if (!state.busy) return;
	state.run++;
	state.busy = false;
	// The server stops decoding/converting; an upload that is still running just finishes and is ignored.
	if (state.jobId != null) api.cancel(state.jobId, () => {}, () => {});
	state.jobId = null;
	state.status = "Conversion cancelled.";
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

function progressBar() {
	const func = Packages.arc.func;
	return new Bar(
		new func.Prov({ get: () => state.stage }),
		new func.Prov({ get: () => Packages.mindustry.graphics.Pal.accent }),
		new func.Floatp({ get: () => state.progress })
	);
}

function createDialog() {
	const dialog = new BaseDialog(UI_NAME);
	dialog.addCloseButton();

	dialog.cont.add(
		"[accent]Turns a GIF, video or picture into a schematic that plays it on logic displays.[]\n" +
		"[lightgray]Pick a file and a preset, then press Convert. The file is sent to the " + UI_NAME + " server, which works out " +
		"the displays and processors needed. The schematic is saved to your schematics and, in a game, is ready to place. " +
		"By default it includes a switch to turn the animation off and on.\n" +
		"To try settings with a live preview, use the website: " + WEBSITE.replace("https://", "")
	).wrap().width(560).padBottom(8).row();

	// Refreshes while the dialog is open (elements only update while shown).
	const serverStatus = dialog.cont.label(() => serverStatusText()).wrap().width(560).left().get();
	serverStatus.update(() => {
		if (!state.checking && Time.timeSinceMillis(state.checkedAt) > (state.reachable ? STATUS_INTERVAL_MS : 5000)) refreshServerStatus();
	});
	dialog.cont.row();
	dialog.cont.add(memoryBar()).width(560).height(26).padTop(4).row();
	const note = dialog.cont.label(() =>
		"[lightgray]The server is small and free (" + (state.health != null && state.health.memory ? state.health.memory.limitMb : 512) +
		" MB of memory) and shared by everyone, so conversions take turns. Big ones (long videos, high resolution, many colours or " +
		"displays) can make it restart, which stops every conversion in progress. If that happens, wait a minute and try lighter settings."
	).wrap().width(560).padTop(4).padBottom(8).get();
	note.setFontScale(0.85);
	dialog.cont.row();

	dialog.cont.table(cons((row) => {
		row.button("Select file", Icon.upload, () => chooseFile((fi) => {
			state.file = fi;
			state.status = "Selected " + fi.name() + " (" + Math.round(fi.length() / 1024) + " KB)";
			// Frame-rate settings depend on the file type.
			if (state.rebuild) state.rebuild();
		})).size(240, 50).disabled(() => state.busy);
		row.button("Open website", Icon.link, () => {
			if (!Core.app.openURI(WEBSITE)) {
				Core.app.setClipboardText(WEBSITE);
				Vars.ui.showInfoFade("Copied " + WEBSITE);
			}
		}).size(240, 50).padLeft(8);
	})).row();

	dialog.cont.pane(cons((pane) => buildOptions(pane))).maxHeight(Core.graphics.getHeight() * 0.5).growX().padTop(8).row();

	const bar = progressBar();
	dialog.cont.add(bar).width(560).height(34).padTop(8).row();
	const status = dialog.cont.label(() => state.status).wrap().width(560).padTop(8).get();
	// Element.visible is a public field, which Rhino picks over the visible(...) method.
	status.update(() => (bar.visible = state.busy));
	dialog.cont.row();
	dialog.cont.add("[lightgray]Files are sent to the " + UI_NAME + " server, converted, and deleted after a few minutes. The server keeps anonymous usage counts. Privacy policy: " + WEBSITE.replace("https://", "") + "/privacy").wrap().width(560).padTop(4).row();

	dialog.buttons.button("Reset settings", Icon.refresh, () => resetOptions()).disabled(() => state.busy);
	dialog.buttons.button("Cancel", Icon.cancel, () => cancel()).disabled(() => !state.busy);
	dialog.buttons.button("Convert", Icon.export, () => convert(dialog))
		.disabled(() => state.file == null || state.busy);

	return dialog;
}

module.exports = { createDialog: createDialog, UI_NAME: UI_NAME };
