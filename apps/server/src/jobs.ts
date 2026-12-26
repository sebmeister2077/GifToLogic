import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { computeGeometry, parseOptions, validateOptions } from '@giftologic/core';
import type { ConvertOptions } from '@giftologic/core';
import type { ServerConfig } from './config.js';
import { noAnalytics } from './analytics.js';
import type { Analytics, ClientInfo } from './analytics.js';
import { decodeSource, probeSource } from './decode.js';
import type { SourceInfo } from './decode.js';
import type { PreviewData, WorkerInput, WorkerMessage } from './worker.js';

export interface Upload {
  id: string;
  file: string;
  size: number;
  filename: string;
  info: SourceInfo;
  createdAt: number;
}

export type JobStatus = 'queued' | 'decoding' | 'converting' | 'done' | 'error' | 'cancelled';

export interface JobResult {
  schematic: Uint8Array;
  base64: string;
  stats: Record<string, unknown>;
  warnings: string[];
  preview: PreviewData;
}

export interface Job {
  id: string;
  uploadId: string;
  options: ConvertOptions;
  status: JobStatus;
  stage: string;
  progress: number;
  error: string | null;
  result: JobResult | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  client: ClientInfo;
  /** Aborts decoding (ffmpeg) and the converter thread when the job is cancelled. */
  abort: AbortController;
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

/** Overall progress ranges for each pipeline stage. */
const STAGES: Record<string, [number, number]> = {
  decode: [0, 0.25],
  quantize: [0.25, 0.3],
  plan: [0.3, 0.8],
  layout: [0.8, 0.85],
  write: [0.85, 0.88],
  preview: [0.88, 1],
};

export class JobManager {
  readonly uploads = new Map<string, Upload>();
  readonly jobs = new Map<string, Job>();
  /** When this process started; jobs from before a restart are gone. */
  readonly startedAt = Date.now();
  private queue: string[] = [];
  private running = 0;
  /** Run times of the latest successful jobs, for wait estimates. */
  private durations: number[] = [];
  private timer: NodeJS.Timeout;

  constructor(
    private config: ServerConfig,
    private ffmpegPath: string,
    private analytics: Analytics = noAnalytics,
  ) {
    this.timer = setInterval(() => void this.cleanup(), 60_000);
    this.timer.unref();
  }

  get queueLength(): number {
    return this.queue.length + this.running;
  }

  /** Jobs converting right now and jobs waiting for a slot. */
  get load(): { running: number; queued: number } {
    return { running: this.running, queued: this.queue.length };
  }

  /** Typical run time of a job: the mean of recent successful jobs, or a guess until there are some. */
  get averageJobMs(): number {
    if (this.durations.length === 0) return DEFAULT_JOB_MS;
    return this.durations.reduce((a, b) => a + b, 0) / this.durations.length;
  }

  /** Rough wait before a job starts when `ahead` jobs (running or queued) are in front of it. */
  estimatedWaitMs(ahead: number): number {
    const c = this.config.concurrency;
    return (Math.max(0, ahead - c + 1) / c) * this.averageJobMs;
  }

  async addUpload(data: Uint8Array, filename: string, client: ClientInfo = UNKNOWN_CLIENT): Promise<Upload> {
    await mkdir(this.config.tempDir, { recursive: true });
    const id = randomUUID();
    const file = path.join(this.config.tempDir, id);
    await writeFile(file, data);
    let info: SourceInfo;
    try {
      info = await probeSource(file, this.ffmpegPath);
    } catch (e) {
      await rm(file, { force: true });
      this.analytics.capture('upload_rejected', { ...clientProps(client), size_kb: Math.round(data.length / 1024), extension: extension(filename) });
      throw new HttpError(415, `Unsupported or corrupt file: ${e instanceof Error ? e.message : e}`);
    }
    const upload: Upload = { id, file, size: data.length, filename, info, createdAt: Date.now() };
    this.uploads.set(id, upload);
    this.analytics.capture('file_uploaded', { ...clientProps(client), ...sourceProps(upload) });
    return upload;
  }

  createJob(uploadId: string, optionsInput: unknown, client: ClientInfo = UNKNOWN_CLIENT): Job {
    const upload = this.uploads.get(uploadId);
    if (!upload) throw new HttpError(404, 'Upload not found or expired. Upload the file again.');
    let options: ConvertOptions;
    try {
      options = parseOptions(optionsInput);
    } catch (e) {
      throw new HttpError(400, `Invalid options: ${formatZodError(e)}`);
    }
    const errors = validateOptions(options);
    if (errors.length) throw new HttpError(400, errors.join(' '));
    if (this.queue.length >= this.config.maxQueue) {
      this.analytics.capture('job_rejected', { ...clientProps(client), reason: 'busy', queue: this.queueLength });
      throw new HttpError(503, `The server is busy (${this.queue.length} conversions waiting). Try again in a few minutes.`);
    }
    const job: Job = {
      id: randomUUID(),
      uploadId,
      options,
      status: 'queued',
      stage: 'queued',
      progress: 0,
      error: null,
      result: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      client,
      abort: new AbortController(),
    };
    this.jobs.set(job.id, job);
    this.queue.push(job.id);
    this.pump();
    return job;
  }

  /** Stops a queued or running job. Finished jobs are left as they are. */
  cancel(id: string): Job {
    const job = this.jobs.get(id);
    if (!job) throw new HttpError(404, 'Job not found or expired.');
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') return job;
    const queued = this.queue.indexOf(id);
    if (queued >= 0) {
      this.queue.splice(queued, 1);
      job.finishedAt = Date.now();
    }
    job.status = 'cancelled';
    job.stage = 'cancelled';
    job.abort.abort();
    // A running job is reported when its work unwinds (see pump).
    if (queued >= 0) this.report(job);
    return job;
  }

  queuePosition(job: Job): number {
    return this.queue.indexOf(job.id) + 1;
  }

  private pump(): void {
    while (this.running < this.config.concurrency && this.queue.length > 0) {
      const job = this.jobs.get(this.queue.shift()!);
      if (!job) continue;
      this.running++;
      this.run(job)
        .catch((e: unknown) => {
          if (job.status === 'cancelled') return;
          job.status = 'error';
          job.error = e instanceof Error ? e.message : String(e);
        })
        .finally(() => {
          job.finishedAt = Date.now();
          this.running--;
          if (job.status === 'done' && job.startedAt !== null) {
            this.durations.push(job.finishedAt - job.startedAt);
            if (this.durations.length > RECENT_JOBS) this.durations.shift();
          }
          this.report(job);
          this.pump();
        });
    }
  }

  private report(job: Job): void {
    const upload = this.uploads.get(job.uploadId);
    const stats = job.result?.stats ?? {};
    const o = job.options;
    const end = job.finishedAt ?? Date.now();
    this.analytics.capture('conversion_finished', {
      ...clientProps(job.client),
      ...(upload ? sourceProps(upload) : {}),
      status: job.status,
      error: job.error?.slice(0, 200) ?? null,
      wait_ms: (job.startedAt ?? end) - job.createdAt,
      duration_ms: job.startedAt === null ? 0 : end - job.startedAt,
      game_version: o.gameVersion,
      display_type: o.displayType,
      display_grid: `${o.displayColumns}x${o.displayRows}`,
      processor: o.processor,
      encoding: o.encoding,
      colors: o.colors,
      pixel_scale: o.pixelScale,
      dither: o.dither,
      realtime: o.realtime,
      toggle: o.toggle,
      frames: num(stats.frames),
      processors: num(stats.processors),
      schematic_width: num(stats.schematicWidth),
      schematic_height: num(stats.schematicHeight),
      estimated_fps: num(stats.estimatedFps),
      simulated_accuracy: num(stats.simulatedAccuracy),
    });
  }

  private setProgress(job: Job, stage: string, fraction: number): void {
    if (job.status === 'cancelled') return;
    const [a, b] = STAGES[stage] ?? [job.progress, job.progress];
    job.stage = stage;
    job.progress = Math.max(job.progress, a + (b - a) * Math.min(1, Math.max(0, fraction)));
  }

  private async run(job: Job): Promise<void> {
    const upload = this.uploads.get(job.uploadId);
    if (!upload) throw new Error('Upload expired before the job started.');
    const signal = job.abort.signal;
    job.startedAt = Date.now();
    job.status = 'decoding';
    this.setProgress(job, 'decode', 0);
    const geometry = computeGeometry(job.options);
    const decoded = await decodeSource(
      upload.file,
      upload.info,
      job.options,
      { width: geometry.imageWidth, height: geometry.imageHeight, maxTotalPixels: this.config.maxTotalPixels },
      this.ffmpegPath,
      (f) => this.setProgress(job, 'decode', f),
      signal,
    );
    signal.throwIfAborted();
    job.status = 'converting';
    const input: WorkerInput = { frames: decoded.frames, options: job.options };
    const result = await this.runWorker(job, input, signal);
    result.warnings = [...decoded.warnings, ...result.warnings];
    job.result = result;
    job.status = 'done';
    job.stage = 'done';
    job.progress = 1;
  }

  private runWorker(job: Job, input: WorkerInput, signal: AbortSignal): Promise<JobResult> {
    const transfer = input.frames.frames.map((f) => f.data.buffer as ArrayBuffer);
    return new Promise((resolve, reject) => {
      const worker = new Worker(workerEntry(), {
        workerData: input,
        transferList: transfer,
        resourceLimits: { maxOldGenerationSizeMb: this.config.workerMemoryMb },
      });
      const timeout = setTimeout(() => {
        void worker.terminate();
        reject(new Error(`Conversion took longer than ${this.config.jobTimeoutMs / 1000}s. Try fewer frames, colours or a lower resolution.`));
      }, this.config.jobTimeoutMs);
      const onAbort = () => {
        void worker.terminate();
        reject(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      worker.on('message', (m: WorkerMessage) => {
        if (m.type === 'progress') this.setProgress(job, m.stage, m.fraction);
        else if (m.type === 'error') reject(new Error(m.message));
        else resolve({ schematic: m.schematic, base64: m.base64, stats: m.stats, warnings: m.warnings, preview: m.preview });
      });
      worker.on('error', (e: Error & { code?: string }) => {
        if (e.code === 'ERR_WORKER_OUT_OF_MEMORY') reject(new Error(OUT_OF_MEMORY));
        else reject(e);
      });
      worker.on('exit', (code) => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onAbort);
        if (code !== 0) reject(new Error(`Converter crashed (exit ${code}); the input may be too large.`));
      });
    });
  }

  /** Removes expired uploads and jobs. */
  async cleanup(now = Date.now()): Promise<void> {
    for (const [id, u] of this.uploads) {
      if (now - u.createdAt > this.config.ttlMs) {
        this.uploads.delete(id);
        await rm(u.file, { force: true });
      }
    }
    for (const [id, j] of this.jobs) {
      if (j.finishedAt !== null && now - j.finishedAt > this.config.ttlMs) this.jobs.delete(id);
    }
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.cleanup(Number.POSITIVE_INFINITY);
  }
}

const UNKNOWN_CLIENT: ClientInfo = { client: 'unknown', clientVersion: null };

/** Wait estimate before any job has finished since start-up. */
const DEFAULT_JOB_MS = 30_000;
const RECENT_JOBS = 20;
const OUT_OF_MEMORY =
  'The conversion ran out of memory (the free server is small). Try fewer frames, a bigger pixel size, fewer colours or fewer displays.';

function clientProps(c: ClientInfo) {
  return { client: c.client, client_version: c.clientVersion };
}

/** Describes the source without its name or contents. */
function sourceProps(u: Upload) {
  return {
    source_kind: u.info.kind,
    source_format: u.info.format,
    source_frames: u.info.frames,
    source_width: u.info.width,
    source_height: u.info.height,
    size_kb: Math.round(u.size / 1024),
  };
}

function extension(filename: string): string | null {
  const m = /\.([a-z0-9]{1,8})$/i.exec(filename);
  return m ? m[1]!.toLowerCase() : null;
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function formatZodError(e: unknown): string {
  const issues = (e as { issues?: { path: (string | number)[]; message: string }[] }).issues;
  if (!issues) return e instanceof Error ? e.message : String(e);
  return issues.map((i) => `${i.path.join('.') || 'options'}: ${i.message}`).join('; ');
}

/** Compiled builds run worker.js directly; when running from TypeScript (dev/tests) tsx is registered first. */
function workerEntry(): URL {
  if (!import.meta.url.endsWith('.ts')) return new URL('./worker.js', import.meta.url);
  const tsx = import.meta.resolve('tsx/esm/api');
  const target = new URL('./worker.ts', import.meta.url).href;
  const code = `import { register } from ${JSON.stringify(tsx)}; register(); await import(${JSON.stringify(target)});`;
  return new URL(`data:text/javascript,${encodeURIComponent(code)}`);
}
