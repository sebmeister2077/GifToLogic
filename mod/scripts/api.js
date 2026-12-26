// HTTP client for the GifToLogic server. Callbacks run on Http's worker thread; callers must post UI work to the main thread.

const DEFAULT_SERVER = "https://giftologic.onrender.com";
const TIMEOUT_MS = 180000;

function serverUrl() {
	return String(Core.settings.getString("giftologic-server", DEFAULT_SERVER)).replace(/\/+$/, "");
}

function setServerUrl(url) {
	Core.settings.put("giftologic-server", String(url).trim());
}

let clientHeader = null;

// "mod/<version>" lets the server count mod usage per version (see docs/analytics.md).
function client() {
	if (clientHeader == null) {
		let version = "unknown";
		try {
			version = String(Vars.mods.getMod("giftologic").meta.version);
		} catch (ignored) {}
		clientHeader = "mod/" + version;
	}
	return clientHeader;
}

function statusCode(e) {
	try {
		if (e.status != null) return Number(e.status.code);
	} catch (ignored) {}
	return 0;
}

/**
 * Turns a request failure into `{ message, connection }`. `connection` is true when the server could not be reached or its
 * host answered for it (502-504 while it sleeps or restarts), so callers can retry instead of giving up.
 * The response body can only be read once, so call this once per error.
 */
function describeError(e) {
	const code = statusCode(e);
	try {
		if (e.response != null) {
			const body = JSON.parse(String(e.response.getResultAsString()));
			if (body.error) return { message: String(body.error), connection: false };
		}
	} catch (ignored) {}
	if (code >= 502 && code <= 504) {
		return { message: "The server is unavailable right now (" + code + "). It may be waking up or restarting; try again in a minute.", connection: true };
	}
	const msg = e.getMessage ? e.getMessage() : String(e);
	if (code == 0) {
		if (
			/ConnectException|UnknownHost|timed out/i.test(String(e)) ||
			/Connection refused|timed out/i.test(String(msg))
		) {
			return {
				message: "Could not reach the server at " + serverUrl() + ". It may be waking up or restarting; try again in a minute.",
				connection: true,
			};
		}
		return { message: String(msg), connection: true };
	}
	return { message: String(msg), connection: false };
}

// Newer Rhino resolves `req.timeout(...)` / `req.content(...)` to HttpRequest's public fields of the same name, so set the
// fields directly; they exist in v7 and v8.
// onError(message, connectionLost)
function handle(req, onDone, onError) {
	req.timeout = TIMEOUT_MS;
	req.error((e) => {
		const err = describeError(e);
		onError(err.message, err.connection);
	})
		.submit((res) => {
			let parsed;
			try {
				parsed = JSON.parse(String(res.getResultAsString()));
			} catch (e) {
				onError("Invalid response from the server.", false);
				return;
			}
			onDone(parsed);
		});
}

function getJson(path, onDone, onError) {
	handle(Http.get(serverUrl() + path), onDone, onError);
}

function postJson(path, body, onDone, onError) {
	const req = Http.post(serverUrl() + path)
		.header("Content-Type", "application/json")
		.header("X-Client", client());
	req.content = JSON.stringify(body);
	handle(req, onDone, onError);
}

/** Uploads a file (Fi) as the raw request body. */
function upload(fi, onDone, onError) {
	const bytes = fi.readBytes();
	const req = Http.post(serverUrl() + "/api/uploads")
		.header("Content-Type", "application/octet-stream")
		.header("X-Filename", java.net.URLEncoder.encode(fi.name(), "UTF-8"))
		.header("X-Client", client());
	req.contentStream = new java.io.ByteArrayInputStream(bytes);
	// Only v7's Arc has contentLength.
	try {
		req.contentLength = bytes.length;
	} catch (ignored) {}
	handle(req, onDone, onError);
}

module.exports = {
	DEFAULT_SERVER: DEFAULT_SERVER,
	serverUrl: serverUrl,
	setServerUrl: setServerUrl,
	health: (onDone, onError) => getJson("/api/health", onDone, onError),
	upload: upload,
	createJob: (uploadId, options, onDone, onError) =>
		postJson("/api/jobs", { uploadId: uploadId, options: options }, onDone, onError),
	job: (id, onDone, onError) => getJson("/api/jobs/" + id, onDone, onError),
	cancel: (id, onDone, onError) => postJson("/api/jobs/" + id + "/cancel", {}, onDone, onError),
	result: (id, onDone, onError) => getJson("/api/jobs/" + id + "/result", onDone, onError),
};
