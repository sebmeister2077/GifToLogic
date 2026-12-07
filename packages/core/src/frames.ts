import type { ConvertOptions } from './options.js';

export interface RgbaFrame {
  /** RGBA bytes, row-major, width*height*4. */
  data: Uint8Array;
  delayMs: number;
}

export interface FrameSet {
  width: number;
  height: number;
  frames: RgbaFrame[];
}

export interface SelectedFrame {
  /** Index into the source frames. */
  index: number;
  delayMs: number;
}

/** Browsers treat GIF delays of 0-10ms as 100ms; mirror that so "fast" GIFs play as intended. */
export function normalizeNativeDelay(delayMs: number | undefined): number {
  if (delayMs === undefined || !Number.isFinite(delayMs) || delayMs <= 10) return 100;
  return delayMs;
}

/**
 * Picks the source frames to render and their final delays.
 * With native timing, delays of skipped frames are folded into the selected frame so the total duration is preserved.
 */
export function selectFrames(sourceDelays: (number | undefined)[], options: ConvertOptions): SelectedFrame[] {
  const count = sourceDelays.length;
  const start = Math.min(options.frameStart, Math.max(0, count - 1));
  const end = Math.min(options.frameEnd ?? count, count);
  const out: SelectedFrame[] = [];
  for (let i = start; i < end && out.length < options.maxFrames; i += options.frameStep) {
    let delay: number;
    if (options.timing === 'fixed') {
      delay = 1000 / options.fps;
    } else {
      delay = 0;
      for (let j = i; j < Math.min(i + options.frameStep, end); j++) delay += normalizeNativeDelay(sourceDelays[j]);
    }
    out.push({ index: i, delayMs: roundDelay(delay / options.speed) });
  }
  if (out.length === 0 && count > 0) out.push({ index: 0, delayMs: roundDelay(1000 / options.fps / options.speed) });
  return out;
}

function roundDelay(ms: number): number {
  return Math.max(1, Math.round(ms * 1000) / 1000);
}

/** Number of frames frameStart/frameEnd/frameStep would pick from `count` source frames, ignoring maxFrames. */
export function countSelectableFrames(count: number, options: ConvertOptions): number {
  if (count <= 0) return 0;
  const start = Math.min(options.frameStart, count - 1);
  const end = Math.min(options.frameEnd ?? count, count);
  return Math.max(1, Math.ceil((end - start) / options.frameStep));
}

export interface FrameSource {
  kind: 'animated' | 'still' | 'video' | 'sequence';
  frames: number | null;
  durationMs: number | null;
}

export interface FrameSummary {
  /** Frames the trim/step settings select (video: after sampling at `fps`); null if unknown. */
  available: number | null;
  /** Frames that will actually be converted (before the server's memory cap). */
  used: number | null;
  /** True when maxFrames cuts the animation short. */
  truncated: boolean;
  /** Approximate length of one loop; null for stills or unknown durations. */
  loopMs: number | null;
}

/** Predicts which part of an upload will be converted, mirroring the server's decoding rules. */
export function summarizeFrames(source: FrameSource, options: ConvertOptions): FrameSummary {
  if (source.kind === 'still') return { available: 1, used: 1, truncated: false, loopMs: null };
  let available: number | null = null;
  if (source.kind === 'video') {
    if (source.durationMs !== null) {
      const remainingMs = Math.max(0, source.durationMs - options.videoStart * 1000);
      const clipMs = options.videoDuration === null ? remainingMs : Math.min(remainingMs, options.videoDuration * 1000);
      const sampled = Math.ceil((clipMs / 1000) * options.fps);
      available = sampled > options.frameStart ? Math.ceil((sampled - options.frameStart) / options.frameStep) : 0;
    }
  } else if (source.frames !== null) {
    available = countSelectableFrames(source.frames, options);
  }
  if (available === null) return { available: null, used: null, truncated: false, loopMs: null };
  const used = Math.min(available, options.maxFrames);
  const fixedTiming = source.kind !== 'animated' || options.timing === 'fixed';
  let loopMs: number | null;
  if (fixedTiming) loopMs = (used * 1000) / options.fps / options.speed;
  else if (source.durationMs !== null && source.frames) loopMs = (used * options.frameStep * source.durationMs) / source.frames / options.speed;
  else loopMs = null;
  return { available, used, truncated: available > options.maxFrames, loopMs };
}
