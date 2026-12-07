const api = require("giftologic/api");

const EXTENSIONS = ["gif", "png", "apng", "webp", "jpg", "jpeg", "mp4", "webm", "mov", "mkv", "zip"];
const OPTIONS_KEY = "giftologic-options";

const isV8 = Version.build >= 147 || Version.build <= 0;

const DEFAULTS = {
	gameVersion: isV8 ? "v8" : "v7",
	displayType: "large-logic-display",
	displayColumns: 1,
	displayRows: 1,
	tileWidth: 6,
	tileHeight: 6,
	pixelScale: 2,
	fit: "contain",
	resample: "smooth",
	frameStep: 1,
	maxFrames: 60,
	timing: "native",
	fps: 10,
	colors: 16,
	dither: "none",
	deltaThreshold: 0,
	keyframeInterval: 0,
	processor: "micro-processor",
	worldIpt: 250,
	realtime: true,
};

function loadOptions() {
	const out = Object.assign({}, DEFAULTS);
	try {
		Object.assign(out, JSON.parse(String(Core.settings.getString(OPTIONS_KEY, "{}"))));
	} catch (ignored) {}
	// Settings from another game version may not apply here.
	if (!isV8) {
		out.gameVersion = "v7";
		if (out.displayType == "tile-logic-display") out.displayType = "large-logic-display";
	}
	return out;
}

const state = {
	options: loadOptions(),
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
	if (result.warnings.length > 0) summary += "\n\n[lightgray]" + result.warnings.join("\n\n");
	if (Vars.state.isGame()) {
		dialog.hide();
		Vars.ui.schematics.hide();
		Vars.control.input.useSchematic(schem);
	}
	Vars.ui.showInfo("[accent]GifToLogic[]\n\n" + summary);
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
			} else if (job.status == "error") {
				fail(job.error || "Conversion failed.");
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

function buildOptions(table) {
	table.clear();
	table.defaults().pad(3);
	const rebuild = () => buildOptions(table);
	const o = state.options;

	choice(table, "Version", "gameVersion", [["v7", "v7"], ["v8", "v8", isV8]], rebuild);
	choice(table, "Display", "displayType", [
		["logic-display", "Logic 80px"],
		["large-logic-display", "Large 176px"],
		["tile-logic-display", "Tiles (v8)", o.gameVersion == "v8"],
	], rebuild);
	if (o.displayType == "tile-logic-display") {
		slider(table, "Width (tiles)", "tileWidth", 1, 16, 1);
		slider(table, "Height (tiles)", "tileHeight", 1, 16, 1);
	} else {
		slider(table, "Columns", "displayColumns", 1, 4, 1);
		slider(table, "Rows", "displayRows", 1, 4, 1);
	}
	slider(table, "Pixel size", "pixelScale", 1, 16, 1, (v) => v + "x" + v + " px");
	choice(table, "Fit", "fit", [["contain", "Contain"], ["cover", "Cover"], ["stretch", "Stretch"]]);
	check(table, "Pixel art (nearest resampling)", "resample", "nearest", "smooth");

	slider(table, "Max frames", "maxFrames", 1, 300, 1);
	slider(table, "Use every Nth frame", "frameStep", 1, 10, 1);
	choice(table, "Timing", "timing", [["native", "Source delays"], ["fixed", "Fixed fps"]]);
	slider(table, "FPS (fixed/video)", "fps", 1, 30, 1);

	slider(table, "Colours", "colors", 2, 64, 1);
	check(table, "Dithering", "dither", "bayer4", "none");
	slider(table, "Change threshold", "deltaThreshold", 0, 80, 1, (v) => (v == 0 ? "exact" : String(v)));
	slider(table, "Keyframe every", "keyframeInterval", 0, 60, 1, (v) => (v == 0 ? "never" : v + " frames"));

	choice(table, "Processor", "processor", [
		["micro-processor", "Micro"],
		["logic-processor", "Logic"],
		["hyper-processor", "Hyper"],
		["world-processor", "World"],
	], rebuild);
	if (o.processor == "world-processor") slider(table, "World speed", "worldIpt", 10, o.gameVersion == "v8" ? 1000 : 500, 10, (v) => v + " instr/tick");
	check(table, "Keep up with the frame rate (more processors)", "realtime", true, false);
}

function createDialog() {
	const dialog = new BaseDialog("GifToLogic");
	dialog.addCloseButton();

	dialog.cont.table(cons((top) => {
		top.add("Server").padRight(10);
		const field = top.field(api.serverUrl(), (text) => api.setServerUrl(text)).width(420).get();
		field.setMessageText(api.DEFAULT_SERVER);
		top.row();
		top.button("Select file", Icon.upload, () => {
			Vars.platform.showMultiFileChooser((fi) => {
				state.file = fi;
				state.status = "Selected " + fi.name() + " (" + Math.round(fi.length() / 1024) + " KB)";
			}, EXTENSIONS[0], EXTENSIONS[1], EXTENSIONS[2], EXTENSIONS[3], EXTENSIONS[4], EXTENSIONS[5], EXTENSIONS[6], EXTENSIONS[7], EXTENSIONS[8], EXTENSIONS[9], EXTENSIONS[10]);
		}).size(240, 50).colspan(2).padTop(8);
	})).row();

	dialog.cont.pane(cons((pane) => buildOptions(pane))).maxHeight(Core.graphics.getHeight() * 0.55).growX().padTop(8).row();

	dialog.cont.label(() => state.status).wrap().width(560).padTop(8).row();
	dialog.cont.add("[lightgray]Files are sent to the server above, converted, and deleted after a few minutes.").wrap().width(560).padTop(4).row();

	dialog.buttons.button("Convert", Icon.export, () => convert(dialog))
		.disabled(() => state.file == null || state.busy);

	return dialog;
}

module.exports = { createDialog: createDialog };
