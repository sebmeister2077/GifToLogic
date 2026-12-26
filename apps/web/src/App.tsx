import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConvertOptions } from '@giftologic/core';
import { defaultOptions as coreDefaults, convertOptionsSchema } from '@giftologic/core';
import * as api from './api';
import type { JobResult, JobStatus, PreviewData, ServerHealth, UploadResponse } from './api';
import { OptionsForm } from './components/OptionsForm';
import { About } from './components/About';
import { LegalFooter } from './components/Legal';
import { Preview } from './components/Preview';
import { SourcePreview } from './components/SourcePreview';
import { formatWait, ServerStatus } from './components/ServerStatus';
import type { ServerState } from './components/ServerStatus';

const STORAGE_KEY = 'giftologic-options';
// Most players are on v8; the API default stays v7 for older clients.
const defaultOptions: ConvertOptions = { ...coreDefaults, gameVersion: 'v8' };
const ACCEPT = 'image/gif,image/png,image/apng,image/webp,image/jpeg,video/mp4,video/webm,video/quicktime,video/x-matroska,.zip';

function loadOptions(): ConvertOptions {
  try {
    const parsed = convertOptionsSchema.safeParse({
      ...defaultOptions,
      ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'),
      // The name belongs to one file; older versions saved it, so ignore any stored value.
      name: defaultOptions.name,
    });
    return parsed.success ? parsed.data : defaultOptions;
  } catch {
    return defaultOptions;
  }
}

/** How often the status badge refreshes once the server is up, and how long a running job survives lost contact. */
const HEALTH_INTERVAL_MS = 15_000;
const RECONNECT_FOR_MS = 3 * 60_000;

const STAGE_LABELS: Record<string, string> = {
  queued: 'Waiting in queue',
  decode: 'Decoding frames',
  quantize: 'Reducing colours',
  plan: 'Splitting work across processors',
  layout: 'Placing blocks',
  write: 'Writing schematic',
  preview: 'Simulating playback',
  done: 'Done',
};

export function App() {
  const [server, setServer] = useState<ServerState>('waking');
  const [health, setHealth] = useState<ServerHealth | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [maxUploadMb, setMaxUploadMb] = useState(50);
  const [options, setOptions] = useState<ConvertOptions>(loadOptions);
  const [file, setFile] = useState<File | null>(null);
  const [upload, setUpload] = useState<UploadResponse | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [job, setJob] = useState<JobStatus | null>(null);
  const [result, setResult] = useState<JobResult | null>(null);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [copied, setCopied] = useState(false);
  const pollRef = useRef<number | null>(null);
  // Bumped on cancel (and new work) so in-flight requests and polls know their results are stale.
  const runRef = useRef(0);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const jobIdRef = useRef<string | null>(null);

  // Render's free tier sleeps, and the server restarts if it runs out of memory: keep checking so the badge stays current.
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let failures = 0;
    let wasOnline = false;
    const check = async () => {
      let delay = 3000;
      // Background tabs don't need live numbers, but a sleeping server still has to be woken.
      if (wasOnline && document.hidden) delay = HEALTH_INTERVAL_MS;
      else {
        try {
          const h = await api.health();
          if (!wasOnline) setMaxUploadMb((await api.limits()).maxUploadMb);
          if (cancelled) return;
          wasOnline = true;
          failures = 0;
          setHealth(h);
          setServer('online');
          delay = HEALTH_INTERVAL_MS;
        } catch {
          if (cancelled) return;
          failures++;
          // A cold start takes about a minute; a server that was up and stops answering is restarting or down.
          if (wasOnline || failures >= 20) setServer('offline');
          delay = wasOnline ? 5000 : 3000;
        }
      }
      if (!cancelled) timer = window.setTimeout(() => void check(), delay);
    };
    void check();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...options, name: undefined })), [options]);
  useEffect(() => () => void (pollRef.current && clearTimeout(pollRef.current)), []);

  // Nobody can see the result after a reload or closing the tab, so free the server's slot for the next person.
  useEffect(() => {
    const onLeave = () => {
      if (jobIdRef.current) api.cancelJobOnExit(jobIdRef.current);
    };
    window.addEventListener('pagehide', onLeave);
    return () => window.removeEventListener('pagehide', onLeave);
  }, []);

  const doUpload = useCallback(async (f: File): Promise<UploadResponse> => {
    setUploadProgress(0);
    const abort = new AbortController();
    uploadAbortRef.current = abort;
    try {
      const res = await api.uploadFile(f, setUploadProgress, abort.signal);
      setUpload(res);
      return res;
    } finally {
      if (uploadAbortRef.current === abort) {
        uploadAbortRef.current = null;
        setUploadProgress(null);
      }
    }
  }, []);

  const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

  /** Stops any upload, polling and server job in progress; returns the new run number. */
  const stopActive = (): number => {
    const run = ++runRef.current;
    uploadAbortRef.current?.abort();
    if (pollRef.current) clearTimeout(pollRef.current);
    // Cancelling an already finished job is a no-op on the server.
    if (jobIdRef.current) void api.cancelJob(jobIdRef.current).catch(() => undefined);
    jobIdRef.current = null;
    setStarting(false);
    setReconnecting(false);
    setUploadProgress(null);
    return run;
  };

  const chooseFile = async (f: File | undefined) => {
    if (!f) return;
    const run = stopActive();
    setError(null);
    setNotice(null);
    setResult(null);
    setPreview(null);
    setJob(null);
    setUpload(null);
    if (f.size > maxUploadMb * 1024 * 1024) {
      setError(`The file is larger than ${maxUploadMb} MB.`);
      return;
    }
    setFile(f);
    setOptions((o) => ({ ...o, name: f.name.replace(/\.[^.]+$/, '').trim().slice(0, 64) || defaultOptions.name }));
    try {
      await doUpload(f);
    } catch (e) {
      if (run === runRef.current && !isAbort(e)) setError((e as Error).message);
    }
  };

  /** `lostSince` is when contact with the server was lost (null while it answers). */
  const poll = (id: string, run: number, lostSince: number | null = null) => {
    pollRef.current = window.setTimeout(async () => {
      try {
        const status = await api.getJob(id);
        if (run !== runRef.current) return;
        setReconnecting(false);
        setJob(status);
        if (['done', 'error', 'cancelled'].includes(status.status)) jobIdRef.current = null;
        if (status.status === 'done') {
          const [r, p] = await Promise.all([api.getResult(id), api.getPreview(id)]);
          if (run !== runRef.current) return;
          setResult(r);
          setPreview(p);
        } else if (status.status === 'error') {
          setError(status.error ?? 'Conversion failed.');
        } else if (status.status === 'cancelled') {
          setNotice('Conversion cancelled.');
        } else {
          poll(id, run);
        }
      } catch (e) {
        if (run !== runRef.current) return;
        // The server may be restarting; keep trying for a while. If it did restart, the next answer explains that the job was lost.
        const since = lostSince ?? Date.now();
        if (e instanceof api.ConnectionError && Date.now() - since < RECONNECT_FOR_MS) {
          setReconnecting(true);
          setServer('offline');
          poll(id, run, since);
          return;
        }
        setReconnecting(false);
        // The job is gone (or unreachable): end it here so Convert works again.
        jobIdRef.current = null;
        setJob((j) => j && { ...j, status: 'error' });
        setError(
          e instanceof api.ConnectionError ? 'Lost contact with the server for several minutes. It may be down; please try again later.' : (e as Error).message,
        );
      }
    }, lostSince === null ? 800 : 3000);
  };

  const convert = async () => {
    if (!file) return;
    const run = ++runRef.current;
    jobIdRef.current = null;
    setError(null);
    setNotice(null);
    setResult(null);
    setPreview(null);
    setStarting(true);
    try {
      let current = upload ?? (await doUpload(file));
      let created: JobStatus;
      try {
        created = await api.createJob(current.uploadId, options);
      } catch (e) {
        // Uploads expire after a while; upload again transparently.
        if (!/expired|not found/i.test((e as Error).message)) throw e;
        current = await doUpload(file);
        created = await api.createJob(current.uploadId, options);
      }
      if (run !== runRef.current) {
        // Cancelled while the job was being created.
        void api.cancelJob(created.id).catch(() => undefined);
        return;
      }
      jobIdRef.current = created.id;
      setJob(created);
      poll(created.id, run);
    } catch (e) {
      if (run === runRef.current && !isAbort(e)) setError((e as Error).message);
    } finally {
      if (run === runRef.current) setStarting(false);
    }
  };

  const cancel = () => {
    stopActive();
    setJob(null);
    setError(null);
    setNotice('Cancelled.');
  };

  const copy = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(result.base64);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const busy = starting || uploadProgress !== null || (job !== null && !['done', 'error', 'cancelled'].includes(job.status));
  const info = upload?.info ?? null;

  return (
    <div className="app">
      <header>
        <h1>
          <img src="/logo.svg" alt="" className="logo" width="40" height="40" />
          GifToLogic
        </h1>
        <p className="tagline">Turn GIFs, videos and pictures into Mindustry logic display schematics that play the animation in-game.</p>
        <p className="intro">
          Upload a file, tune the look and the build cost, and preview exactly what the display will show. Then paste the schematic into Mindustry v7
          or v8. It's free, needs no account, and the schematic uses only vanilla blocks.
        </p>
        <ServerStatus state={server} health={health} />
      </header>

      <main>
        <section className="panel">
          <h2>1. Choose a file</h2>
          <label
            className="dropzone"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void chooseFile(e.dataTransfer.files[0]);
            }}
          >
            <input type="file" accept={ACCEPT} onChange={(e) => void chooseFile(e.target.files?.[0])} />
            <span>{file ? file.name : 'Drop a GIF, WebP, APNG, PNG/JPEG, MP4/WebM video or a .zip of frames here, or click to browse'}</span>
            <small>Max {maxUploadMb} MB</small>
          </label>
          {uploadProgress !== null && <progress value={uploadProgress} max={1} />}
          {info && (
            <p className="info">
              {info.kind} · {info.format.toUpperCase()}
              {info.width && info.height ? ` · ${info.width}×${info.height}` : ''}
              {info.frames ? ` · ${info.frames} frames` : ''}
              {info.durationMs ? ` · ${(info.durationMs / 1000).toFixed(1)} s` : ''}
              {info.fps ? ` · ${info.fps} fps` : ''}
            </p>
          )}
          {file && <SourcePreview file={file} info={info} />}
        </section>

        <section className="panel">
          <h2>2. Settings</h2>
          <OptionsForm options={options} source={info} onChange={setOptions} />
          <div className="actions">
            <button type="button" className="primary" disabled={!file || busy || server !== 'online'} onClick={() => void convert()}>
              {busy ? 'Working…' : 'Convert'}
            </button>
            {busy && (
              <button type="button" onClick={cancel}>
                Cancel
              </button>
            )}
            <button type="button" onClick={() => setOptions({ ...defaultOptions, name: options.name })} disabled={busy}>
              Reset settings
            </button>
          </div>
          {job && busy && (
            <div className="progress">
              <progress value={job.progress} max={1} />
              <span>
                {reconnecting
                  ? 'Lost contact with the server, reconnecting… (it may be restarting)'
                  : `${STAGE_LABELS[job.stage] ?? job.stage}${
                      job.queuePosition > 0
                        ? ` (position ${job.queuePosition}${job.estimatedWaitSeconds ? `, starts in ${formatWait(job.estimatedWaitSeconds)}` : ''})`
                        : ''
                    }`}
              </span>
            </div>
          )}
          {error && <p className="error">{error}</p>}
          {notice && !busy && <p className="hint">{notice}</p>}
        </section>

        {result && (
          <section className="panel">
            <h2>3. Result</h2>
            <div className="result">
              {preview && <Preview preview={preview} />}
              <div className="stats">
                <dl>
                  <dt>Processors</dt>
                  <dd>
                    {result.stats.processors} × {result.stats.processorType}
                  </dd>
                  <dt>Displays</dt>
                  <dd>{result.stats.displays}</dd>
                  <dt>Schematic size</dt>
                  <dd>
                    {result.stats.schematicWidth}×{result.stats.schematicHeight} tiles
                  </dd>
                  <dt>Frames</dt>
                  <dd>
                    {result.stats.frames} ({(result.stats.loopMs / 1000).toFixed(2)} s loop)
                  </dd>
                  <dt>Playback</dt>
                  <dd>
                    {result.stats.estimatedFps.toFixed(1)} fps of {result.stats.targetFps.toFixed(1)} target
                    {result.stats.realtime ? ' ✓' : ' (lags)'}
                  </dd>
                  <dt>First full picture</dt>
                  <dd>≈ {(result.stats.startupMs / 1000).toFixed(1)} s after placing</dd>
                  <dt>Simulated accuracy</dt>
                  <dd>{(result.stats.simulatedAccuracy * 100).toFixed(1)}%</dd>
                  <dt>Colours</dt>
                  <dd>{result.stats.colors}</dd>
                  <dt>Image</dt>
                  <dd>
                    {result.stats.imageWidth}×{result.stats.imageHeight} px
                  </dd>
                  <dt>Build cost</dt>
                  <dd>
                    {Object.entries(result.stats.buildCost)
                      .map(([k, v]) => `${v} ${k}`)
                      .join(', ') || 'free'}
                  </dd>
                  <dt>On/off switch</dt>
                  <dd>{result.stats.toggle ? 'Included' : 'None'}</dd>
                </dl>
                {result.warnings.length > 0 && (
                  <ul className="warnings">
                    {result.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                )}
                <div className="actions">
                  <button type="button" className="primary" onClick={() => void copy()}>
                    {copied ? 'Copied!' : 'Copy schematic'}
                  </button>
                  {job && (
                    <a className="button" href={api.mschUrl(job.id)} download>
                      Download .msch
                    </a>
                  )}
                </div>
                <p className="hint">
                  In Mindustry open <b>Schematics → Import schematic → Import from clipboard</b>, or put the .msch file in your schematics folder.
                  The <b>GifToLogic mod</b> can do all of this in-game.
                  {result.stats.toggle && ' Flip the switch by the bottom of the display to turn the animation off and on.'}
                </p>
              </div>
            </div>
          </section>
        )}

        <About />
      </main>

      <LegalFooter>Uploads are deleted after a few minutes. </LegalFooter>
    </div>
  );
}
