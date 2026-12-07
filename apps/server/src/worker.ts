import { parentPort, workerData } from 'node:worker_threads';
import { zlibSync } from 'fflate';
import { convert, simulate, toBase64, UNDRAWN } from '@giftologic/core';
import type { FrameSet } from '@giftologic/core';

/** Colour of a fresh display (Pal.darkerMetal), used for never-drawn pixels in the preview. */
const EMPTY_DISPLAY = 0x6e7080;

export interface WorkerInput {
  frames: FrameSet;
  options: unknown;
}

export interface PreviewData {
  width: number;
  height: number;
  delays: number[];
  /** base64(zlib(RGB bytes of all frames)). */
  data: string;
  accuracy: number[];
}

export type WorkerMessage =
  | { type: 'progress'; stage: string; fraction: number }
  | {
      type: 'done';
      schematic: Uint8Array;
      base64: string;
      stats: Record<string, unknown>;
      warnings: string[];
      preview: PreviewData;
    }
  | { type: 'error'; message: string };

const post = (m: WorkerMessage, transfer: ArrayBuffer[] = []) => parentPort!.postMessage(m, transfer);

try {
  const input = workerData as WorkerInput;
  const result = convert(input.frames, input.options, (stage, fraction) => post({ type: 'progress', stage, fraction }));

  // Sample one loop once the start-up draw is done (at least one loop in, so the preview shows steady-state playback).
  post({ type: 'progress', stage: 'preview', fraction: 0 });
  const loopMs = result.stats.loopMs;
  const sim = simulate(result.build, { loops: 1, warmupMs: Math.max(loopMs, result.stats.startupMs * 1.1 + 100) });
  const { frames, accuracy } = sim;
  const { imageWidth: w, imageHeight: h } = result.build.geometry;
  const rgb = new Uint8Array(frames.length * w * h * 3);
  frames.forEach((f, k) => {
    for (let i = 0; i < f.length; i++) {
      const c = f[i] === UNDRAWN ? EMPTY_DISPLAY : f[i];
      const o = (k * w * h + i) * 3;
      rgb[o] = c >> 16;
      rgb[o + 1] = (c >> 8) & 255;
      rgb[o + 2] = c & 255;
    }
  });
  const meanAccuracy = accuracy.reduce((a, b) => a + b, 0) / Math.max(1, accuracy.length);
  const warnings = [...result.warnings];
  if (sim.dropped > 0) {
    warnings.push(
      `${sim.dropped} draw commands overflowed the display queue in simulation, causing flicker. Use v8, fewer/faster processors or a lower resolution.`,
    );
  } else if (result.overflowRisk) {
    warnings.push('Many processors share one display: playback is clean at 60 FPS, but on v7 it may flicker if the game runs much slower.');
  }

  post(
    {
      type: 'done',
      schematic: result.schematic,
      base64: result.base64,
      stats: { ...result.stats, simulatedAccuracy: meanAccuracy, droppedCommands: sim.dropped },
      warnings,
      preview: { width: w, height: h, delays: result.build.delays, data: toBase64(zlibSync(rgb, { level: 6 })), accuracy },
    },
    [result.schematic.buffer as ArrayBuffer],
  );
} catch (e) {
  post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
}
