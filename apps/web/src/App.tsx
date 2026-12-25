import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConvertOptions } from '@giftologic/core';
import { defaultOptions as coreDefaults, convertOptionsSchema } from '@giftologic/core';
import * as api from './api';
import type { JobResult, JobStatus, PreviewData, UploadResponse } from './api';
import { OptionsForm } from './components/OptionsForm';
import { About } from './components/About';
import { LegalFooter } from './components/Legal';
import { Preview } from './components/Preview';
import { SourcePreview } from './components/SourcePreview';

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

type ServerState = 'waking' | 'online' | 'offline';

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

  // Render's free tier sleeps; keep retrying until the server answers.
  useEffect(() => {
    let cancelled = false;
    const tryConnect = async (attempt: number) => {
      try {
        await api.health();
        const l = await api.limits();
        if (!cancelled) {
          setServer('online');
          setMaxUploadMb(l.maxUploadMb);
        }
      } catch {
        if (cancelled) return;
        if (attempt >= 20) setServer('offline');
        else setTimeout(() => void tryConnect(attempt + 1), 3000);
      }
    };
    void tryConnect(0);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...options, name: undefined })), [options]);
  useEffect(() => () => void (pollRef.current && clearTimeout(pollRef.current)), []);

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

  const poll = (id: string, run: number) => {
    pollRef.current = window.setTimeout(async () => {
      try {
        const status = await api.getJob(id);
        if (run !== runRef.current) return;
        setJob(status);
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
        if (run === runRef.current) setError((e as Error).message);
      }
    }, 800);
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
        <span className={`server ${server}`}>
          {server === 'waking' ? 'Waking up the server… (can take ~1 min)' : server === 'online' ? 'Server online' : 'Server unreachable'}
        </span>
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
                {STAGE_LABELS[job.stage] ?? job.stage}
                {job.queuePosition > 0 ? ` (position ${job.queuePosition})` : ''}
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
