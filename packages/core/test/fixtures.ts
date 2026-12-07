import type { FrameSet } from '../src/index.js';

/** Deterministic pseudo random generator (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLORS = [0x102030, 0xe04040, 0x40c040, 0x4060e0, 0xf0f0f0, 0xf0c020];

/** Striped background with a moving square, a blinking dot and some noise: exercises deltas and full frames. */
export function animation(width: number, height: number, count: number, delayMs = 100, seed = 1): FrameSet {
  const random = rng(seed);
  const frames = [];
  for (let k = 0; k < count; k++) {
    const data = new Uint8Array(width * height * 4);
    const sq = Math.max(2, Math.floor(width / 4));
    const sx = Math.floor(((width - sq) * k) / Math.max(1, count - 1));
    const sy = Math.floor(height / 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let c = COLORS[Math.floor((y * 3) / height)];
        if (x >= sx && x < sx + sq && y >= sy && y < sy + sq) c = COLORS[4];
        if (k % 2 === 0 && x === width - 2 && y === 1) c = COLORS[5];
        if (random() < 0.03) c = COLORS[Math.floor(random() * COLORS.length)];
        const i = (y * width + x) * 4;
        data[i] = c >> 16;
        data[i + 1] = (c >> 8) & 255;
        data[i + 2] = c & 255;
        data[i + 3] = 255;
      }
    }
    frames.push({ data, delayMs });
  }
  return { width, height, frames };
}

/** Smooth gradient (many unique colours) for quantization tests. */
export function gradient(width: number, height: number): FrameSet {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = Math.round((x / (width - 1)) * 255);
      data[i + 1] = Math.round((y / (height - 1)) * 255);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { width, height, frames: [{ data, delayMs: 100 }] };
}
