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
