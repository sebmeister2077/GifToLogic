import { spawn } from 'node:child_process';
import { readFile, open } from 'node:fs/promises';
import sharp from 'sharp';
import type { ResizeOptions } from 'sharp';
import { unzipSync } from 'fflate';
import type { ConvertOptions, FrameSet, RgbaFrame } from '@giftologic/core';
import { selectFrames, summarizeFrames } from '@giftologic/core';

export type SourceKind = 'animated' | 'still' | 'video' | 'sequence';

export interface SourceInfo {
  kind: SourceKind;
  format: string;
  width: number | null;
  height: number | null;
  frames: number | null;
  durationMs: number | null;
  fps: number | null;
}

const IMAGE_IN_ZIP = /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i;

// Each upload is decoded once; libvips' cache would only hold memory and file handles open.
sharp.cache(false);

/** Detects the container format from magic bytes. */
export function sniffFormat(head: Uint8Array): string | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  if (ascii(0, 4) === 'GIF8') return 'gif';
  if (head[0] === 0x89 && ascii(1, 4) === 'PNG') return hasPngChunk(head, 'acTL') ? 'apng' : 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 11) === 'AVI') return 'avi';
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  if (ascii(0, 4) === 'PK\u0003\u0004') return 'zip';
  if (ascii(4, 8) === 'ftyp') return 'mp4';
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'webm';
  if (ascii(0, 2) === 'BM') return 'bmp';
  return null;
}

/** APNG files declare an acTL chunk before the first IDAT. */
function hasPngChunk(head: Uint8Array, type: string): boolean {
  let pos = 8;
  while (pos + 8 <= head.length) {
    const len = ((head[pos] << 24) | (head[pos + 1] << 16) | (head[pos + 2] << 8) | head[pos + 3]) >>> 0;
    const name = String.fromCharCode(...head.subarray(pos + 4, pos + 8));
    if (name === type) return true;
    if (name === 'IDAT') return false;
    pos += 12 + len;
  }
  return false;
}

export function kindOf(format: string): SourceKind {
  if (format === 'gif' || format === 'webp') return 'animated';
  if (format === 'png' || format === 'jpeg' || format === 'bmp') return 'still';
  if (format === 'zip') return 'sequence';
  return 'video';
}

export async function readHead(file: string, bytes = 65536): Promise<Uint8Array> {
  const handle = await open(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function probeSource(file: string, ffmpegPath: string): Promise<SourceInfo> {
  const format = sniffFormat(await readHead(file)) ?? 'unknown';
  const kind = kindOf(format);
  if (kind === 'animated' || kind === 'still') {
    const meta = await sharp(file, { animated: true, limitInputPixels: false }).metadata();
    const pages = meta.pages ?? 1;
    const delays = meta.delay ?? [];
    return {
      kind: pages > 1 ? 'animated' : 'still',
      format,
      width: meta.width ?? null,
      height: meta.pageHeight ?? meta.height ?? null,
      frames: pages,
      durationMs: pages > 1 ? delays.reduce((a, b) => a + (b > 10 ? b : 100), 0) : null,
      fps: null,
    };
  }
  if (kind === 'sequence') {
    const names = Object.keys(unzipSync(await readFile(file), { filter: (f) => IMAGE_IN_ZIP.test(f.name) && !f.name.startsWith('__MACOSX') }));
    if (names.length === 0) throw new Error('The zip contains no images.');
    return { kind, format, width: null, height: null, frames: names.length, durationMs: null, fps: null };
  }
  const stderr = await runFfmpeg(ffmpegPath, ['-hide_banner', '-i', file], true);
  const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(stderr);
  const size = /Video: [^\n]*?(\d{2,5})x(\d{2,5})/.exec(stderr);
  const fps = /([\d.]+) fps/.exec(stderr);
  if (!size) throw new Error('Unsupported file: no video or image stream found.');
  return {
    kind: 'video',
    format,
    width: Number(size[1]),
    height: Number(size[2]),
    frames: null,
    durationMs: duration ? (Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])) * 1000 : null,
    fps: fps ? Number(fps[1]) : null,
  };
}

export interface DecodeTarget {
  width: number;
  height: number;
  /** Cap on frames * width * height to bound memory. */
  maxTotalPixels: number;
}

function resizeOptions(options: ConvertOptions, target: DecodeTarget): ResizeOptions {
  const bg = parseInt(options.background.slice(1), 16);
  return {
    width: target.width,
    height: target.height,
    fit: options.fit === 'stretch' ? 'fill' : options.fit,
    position: 'centre',
    background: { r: bg >> 16, g: (bg >> 8) & 255, b: bg & 255, alpha: 1 },
    kernel: options.resample === 'nearest' ? 'nearest' : 'lanczos3',
  };
}

function frameCap(options: ConvertOptions, target: DecodeTarget): number {
  return Math.max(1, Math.min(options.maxFrames, Math.floor(target.maxTotalPixels / (target.width * target.height))));
}

export interface DecodeResult {
  frames: FrameSet;
  warnings: string[];
}

export async function decodeSource(
  file: string,
  info: SourceInfo,
  options: ConvertOptions,
  target: DecodeTarget,
  ffmpegPath: string,
  onProgress?: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<DecodeResult> {
  const warnings: string[] = [];
  const cap = frameCap(options, target);
  const summary = summarizeFrames(info, options);
  if (cap < options.maxFrames) warnings.push(`Limited to ${cap} frames at this resolution to stay within server memory.`);
  else if (summary.truncated) {
    warnings.push(
      `Only the first ${options.maxFrames} of ${summary.available} frames were used. Raise "Max frames" or keep every 2nd/3rd frame to include the whole animation.`,
    );
  }
  const capped: ConvertOptions = { ...options, maxFrames: cap };
  let frames: RgbaFrame[];
  if (info.kind === 'animated' || info.kind === 'still') frames = await decodeWithSharp(file, capped, target, onProgress, signal);
  else if (info.kind === 'sequence') frames = await decodeZip(file, capped, target, onProgress, signal);
  else frames = await decodeWithFfmpeg(file, capped, target, ffmpegPath, signal);
  if (frames.length === 0) throw new Error('No frames could be decoded.');
  return { frames: { width: target.width, height: target.height, frames }, warnings };
}

async function decodeWithSharp(
  file: string,
  options: ConvertOptions,
  target: DecodeTarget,
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
): Promise<RgbaFrame[]> {
  const meta = await sharp(file, { animated: true, limitInputPixels: false }).metadata();
  const pages = meta.pages ?? 1;
  const delays = Array.from({ length: pages }, (_, i) => meta.delay?.[i]);
  const selected = selectFrames(delays, options);
  const frameBytes = target.width * target.height * 4;
  const out: RgbaFrame[] = [];
  // Decode in chunks of consecutive pages: fewer passes than page-by-page, bounded memory.
  const CHUNK = 24;
  let i = 0;
  while (i < selected.length) {
    signal?.throwIfAborted();
    const first = selected[i].index;
    let j = i;
    while (j < selected.length && selected[j].index < first + CHUNK) j++;
    const last = selected[j - 1].index;
    const { data } = await sharp(file, { page: first, pages: last - first + 1, limitInputPixels: false })
      .resize(resizeOptions(options, target))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    for (let k = i; k < j; k++) {
      const offset = (selected[k].index - first) * frameBytes;
      out.push({ data: new Uint8Array(data.subarray(offset, offset + frameBytes)), delayMs: selected[k].delayMs });
    }
    i = j;
    onProgress?.(i / selected.length);
  }
  return out;
}

async function decodeZip(
  file: string,
  options: ConvertOptions,
  target: DecodeTarget,
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
): Promise<RgbaFrame[]> {
  const entries = unzipSync(await readFile(file), { filter: (f) => IMAGE_IN_ZIP.test(f.name) && !f.name.startsWith('__MACOSX') });
  const names = Object.keys(entries).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const fixed: ConvertOptions = { ...options, timing: 'fixed' };
  const selected = selectFrames(
    names.map(() => undefined),
    fixed,
  );
  const out: RgbaFrame[] = [];
  for (const [n, s] of selected.entries()) {
    signal?.throwIfAborted();
    const data = await sharp(entries[names[s.index]], { limitInputPixels: false }).resize(resizeOptions(options, target)).ensureAlpha().raw().toBuffer();
    out.push({ data: new Uint8Array(data), delayMs: s.delayMs });
    onProgress?.((n + 1) / selected.length);
  }
  return out;
}

function scaleFilter(options: ConvertOptions, target: DecodeTarget): string {
  const { width: w, height: h } = target;
  const flags = options.resample === 'nearest' ? 'neighbor' : 'area';
  const bg = '0x' + options.background.slice(1);
  if (options.fit === 'stretch') return `scale=${w}:${h}:flags=${flags}`;
  if (options.fit === 'cover') return `scale=${w}:${h}:force_original_aspect_ratio=increase:flags=${flags},crop=${w}:${h}`;
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=${flags},pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=${bg}`;
}

/** Videos are sampled at the requested fps; frameStart/frameStep apply to the sampled frames. */
async function decodeWithFfmpeg(
  file: string,
  options: ConvertOptions,
  target: DecodeTarget,
  ffmpegPath: string,
  signal?: AbortSignal,
): Promise<RgbaFrame[]> {
  const sampled = options.frameStart + options.maxFrames * options.frameStep;
  const args = ['-hide_banner', '-loglevel', 'error', '-ss', String(options.videoStart)];
  if (options.videoDuration) args.push('-t', String(options.videoDuration));
  args.push('-i', file, '-vf', `fps=${options.fps},${scaleFilter(options, target)},format=rgba`, '-frames:v', String(sampled));
  args.push('-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1');
  const frameBytes = target.width * target.height * 4;
  const keep = (i: number) => i >= options.frameStart && (i - options.frameStart) % options.frameStep === 0;
  const frames = await runFfmpegFrames(ffmpegPath, args, frameBytes, keep, signal);
  const delayMs = 1000 / options.fps / options.speed;
  return frames.slice(0, options.maxFrames).map((data) => ({ data, delayMs }));
}

/** Runs ffmpeg and returns stderr (used for probing, where a non-zero exit is expected). */
function runFfmpeg(ffmpegPath: string, args: string[], allowFailure: boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 || allowFailure ? resolve(stderr) : reject(new Error(stderr.trim() || `ffmpeg exited with ${code}`))));
  });
}

/** Streams raw RGBA frames from ffmpeg, keeping only the frames selected by `keep`. */
function runFfmpegFrames(
  ffmpegPath: string,
  args: string[],
  frameBytes: number,
  keep: (index: number) => boolean,
  signal?: AbortSignal,
): Promise<Uint8Array[]> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'], signal });
    const frames: Uint8Array[] = [];
    let current = new Uint8Array(frameBytes);
    let filled = 0;
    let index = 0;
    let stderr = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      let pos = 0;
      while (pos < chunk.length) {
        const n = Math.min(frameBytes - filled, chunk.length - pos);
        current.set(chunk.subarray(pos, pos + n), filled);
        filled += n;
        pos += n;
        if (filled === frameBytes) {
          if (keep(index)) {
            frames.push(current);
            current = new Uint8Array(frameBytes);
          }
          filled = 0;
          index++;
        }
      }
    });
    proc.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve(frames);
      else reject(new Error(`Could not decode the video: ${stderr.trim().split('\n').pop() ?? code}`));
    });
  });
}
