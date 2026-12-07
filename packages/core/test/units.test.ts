import { describe, expect, it } from 'vitest';
import { encodeRegion, flattenFrame, quantize, selectFrames, summarizeFrames, parseOptions, encodeRomString } from '../src/index.js';
import type { FrameCommands } from '../src/index.js';
import { animation, gradient, rng } from './fixtures.js';

describe('selectFrames', () => {
  it('folds skipped frame delays into the selected frame with native timing', () => {
    const picked = selectFrames([50, 60, 70, 80, 90], parseOptions({ frameStep: 2 }));
    expect(picked).toEqual([
      { index: 0, delayMs: 110 },
      { index: 2, delayMs: 150 },
      { index: 4, delayMs: 90 },
    ]);
  });

  it('treats near-zero GIF delays as 100ms and applies speed and limits', () => {
    const picked = selectFrames([0, 10, 0, 0], parseOptions({ speed: 2, maxFrames: 3, frameStart: 1 }));
    expect(picked).toEqual([
      { index: 1, delayMs: 50 },
      { index: 2, delayMs: 50 },
      { index: 3, delayMs: 50 },
    ]);
  });
});

describe('summarizeFrames', () => {
  it('matches selectFrames and flags animations cut short by maxFrames', () => {
    const options = parseOptions({ frameStart: 2, frameEnd: 50, frameStep: 3, maxFrames: 10 });
    const summary = summarizeFrames({ kind: 'animated', frames: 60, durationMs: 6000 }, options);
    const all = selectFrames(new Array(60).fill(100), { ...options, maxFrames: 1000 });
    expect(summary).toEqual({ available: all.length, used: 10, truncated: true, loopMs: 3000 });
  });

  it('counts sampled video frames within the chosen clip', () => {
    const options = parseOptions({ videoStart: 1, videoDuration: 2, fps: 5, speed: 2, maxFrames: 100 });
    expect(summarizeFrames({ kind: 'video', frames: null, durationMs: 10_000 }, options)).toEqual({
      available: 10,
      used: 10,
      truncated: false,
      loopMs: 1000,
    });
  });
});

describe('quantize', () => {
  it('keeps exact colours when the image has few enough of them', () => {
    const set = animation(12, 12, 2);
    const flat = set.frames.map((f) => flattenFrame(f.data, 0));
    const q = quantize(flat, 12, { colors: 16, dither: 'bayer4', ditherStrength: 1, background: 0 });
    for (let k = 0; k < flat.length; k++) {
      for (let i = 0; i < flat[k].length; i++) expect(q.palette[q.indexed[k][i]]).toBe(flat[k][i]);
    }
  });

  it('reduces many colours to the requested palette size', () => {
    const set = gradient(64, 64);
    const flat = set.frames.map((f) => flattenFrame(f.data, 0));
    for (const dither of ['none', 'bayer8'] as const) {
      const q = quantize(flat, 64, { colors: 8, dither, ditherStrength: 0.5, background: 0 });
      expect(q.palette.length).toBeLessThanOrEqual(8);
      expect(new Set(q.indexed[0]).size).toBe(q.palette.length);
    }
  });

  it('flattens transparency onto the background', () => {
    const out = flattenFrame(Uint8Array.from([255, 255, 255, 0, 255, 0, 0, 255]), 0x123456);
    expect([...out]).toEqual([0x123456, 0xff0000]);
  });
});

function replay(frames: FrameCommands[], width: number, height: number): Int16Array[] {
  const canvas = new Int16Array(width * height).fill(-1);
  return frames.map((f) => {
    for (const run of f.runs) {
      for (const r of run.rects) {
        for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) canvas[y * width + x] = run.color;
      }
    }
    return canvas.slice();
  });
}

describe('encodeRegion', () => {
  it('reproduces every frame exactly when deltas are replayed in order, including the wrap', () => {
    const random = rng(7);
    const w = 23;
    const h = 17;
    const indexed: Uint8Array[] = [];
    let current = new Uint8Array(w * h).map(() => Math.floor(random() * 4));
    for (let k = 0; k < 12; k++) {
      current = current.map((v) => (random() < 0.15 ? Math.floor(random() * 4) : v));
      indexed.push(current.slice());
    }
    const enc = encodeRegion({ indexed, imageWidth: w, paletteSize: 4, keyframes: new Set([0, 6]), near: null }, { x: 0, y: 0, w, h });
    expect(enc.entry.full).toBe(true);
    expect(enc.loop[6].full).toBe(true);
    // entry, frames 1..11, wrap to 0, then frames 1..2 again
    const sequence = [enc.entry, ...enc.loop.slice(1), enc.loop[0], enc.loop[1], enc.loop[2]];
    const expected = [...indexed, indexed[0], indexed[1], indexed[2]];
    const out = replay(sequence, w, h);
    out.forEach((canvas, k) => expect([...canvas], `step ${k}`).toEqual([...expected[k]]));
  });

  it('keyframes redraw every pixel without a fill flash', () => {
    const w = 8;
    const indexed = [new Uint8Array(64).fill(1), new Uint8Array(64).map((_, i) => (i < 32 ? 1 : 2))];
    const enc = encodeRegion({ indexed, imageWidth: w, paletteSize: 3, keyframes: new Set([1]), near: null }, { x: 0, y: 0, w, h: 8 });
    // No rect paints a pixel with a colour other than its final colour.
    for (const run of enc.loop[1].runs) {
      for (const r of run.rects) {
        for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) expect(indexed[1][y * w + x]).toBe(run.color);
      }
    }
  });

  it('only draws inside the region', () => {
    const w = 10;
    const indexed = [new Uint8Array(100).map((_, i) => i % 3), new Uint8Array(100).map((_, i) => (i + 1) % 3)];
    const region = { x: 2, y: 3, w: 5, h: 4 };
    const enc = encodeRegion({ indexed, imageWidth: w, paletteSize: 3, keyframes: new Set([0]), near: null }, region);
    for (const f of [enc.entry, ...enc.loop]) {
      for (const run of f.runs) {
        for (const r of run.rects) {
          expect(r.x).toBeGreaterThanOrEqual(region.x);
          expect(r.y).toBeGreaterThanOrEqual(region.y);
          expect(r.x + r.w).toBeLessThanOrEqual(region.x + region.w);
          expect(r.y + r.h).toBeLessThanOrEqual(region.y + region.h);
        }
      }
    }
  });
});

describe('encodeRomString', () => {
  it('escapes characters that would break an mlog string literal', () => {
    const { literal } = encodeRomString([10, 13, 34, 92, 65, 600]);
    expect(literal).toBe('"\\u000a\\u000d\\u0022\\u005cA' + String.fromCharCode(600) + '"');
  });
});
