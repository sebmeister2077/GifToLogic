import type { Region } from './geometry.js';

/** Image-space rectangle. */
export type Rect = Region;

export interface ColorRun {
  /** Palette index. */
  color: number;
  rects: Rect[];
}

export interface FrameCommands {
  runs: ColorRun[];
  /** True if this frame fully redraws the region (valid entry point, independent of previous state). */
  full: boolean;
}

/**
 * Commands for one region. `entry` draws frame 0 from an unknown display state and is only used
 * when a processor starts. `loop[0]` is the delta from the last frame back to frame 0, and
 * `loop[k]` (k >= 1) draws frame k.
 */
export interface RegionEncoding {
  entry: FrameCommands;
  loop: FrameCommands[];
}

export interface EncodeContext {
  indexed: Uint8Array[];
  imageWidth: number;
  paletteSize: number;
  /** Frame indices that must be fully redrawn. */
  keyframes: Set<number>;
  /** paletteSize^2 matrix; 1 = colours close enough to skip redrawing. */
  near: Uint8Array | null;
}

export function frameCost(f: FrameCommands): number {
  let n = 0;
  for (const run of f.runs) n += 1 + run.rects.length;
  return n;
}

/** Encodes every frame of one region as draw commands. */
export function encodeRegion(ctx: EncodeContext, region: Region): RegionEncoding {
  const { w, h } = region;
  const area = w * h;
  const target = new Uint8Array(area);
  const state = new Int16Array(area);
  const needed = new Uint8Array(area);
  const covered = new Uint8Array(area);

  const load = (k: number): void => {
    const src = ctx.indexed[k];
    for (let y = 0; y < h; y++) {
      const off = (region.y + y) * ctx.imageWidth + region.x;
      target.set(src.subarray(off, off + w), y * w);
    }
  };

  const delta = (near: Uint8Array | null): FrameCommands => {
    for (let i = 0; i < area; i++) {
      const s = state[i];
      const t = target[i];
      needed[i] = s !== t && !(near !== null && near[s * ctx.paletteSize + t] === 1) ? 1 : 0;
    }
    const runs = greedyCover(target, needed, covered, region);
    for (const run of runs) {
      for (const r of run.rects) {
        for (let y = r.y - region.y; y < r.y - region.y + r.h; y++) {
          for (let x = r.x - region.x; x < r.x - region.x + r.w; x++) state[y * w + x] = target[y * w + x];
        }
      }
    }
    return { runs, full: false };
  };

  load(0);
  const entry = encodeFillFull(target, region, needed, covered, ctx.paletteSize);
  state.set(target);

  const loop: FrameCommands[] = [{ runs: [], full: false }];
  for (let k = 1; k < ctx.indexed.length; k++) {
    load(k);
    if (ctx.keyframes.has(k)) {
      needed.fill(1);
      loop.push({ runs: greedyCover(target, needed, covered, region), full: true });
      state.set(target);
    } else {
      loop.push(delta(ctx.near));
    }
  }
  // Wrapping back to frame 0 is exact so every loop starts from the same state.
  load(0);
  loop[0] = delta(null);
  return { entry, loop };
}

/** Full redraw that first fills the region with its most common colour (cheapest, but flashes while drawing). */
function encodeFillFull(target: Uint8Array, region: Region, needed: Uint8Array, covered: Uint8Array, paletteSize: number): FrameCommands {
  const counts = new Uint32Array(Math.max(paletteSize, 256));
  for (let i = 0; i < target.length; i++) counts[target[i]]++;
  let fill = 0;
  for (let c = 1; c < counts.length; c++) if (counts[c] > counts[fill]) fill = c;
  for (let i = 0; i < target.length; i++) needed[i] = target[i] !== fill ? 1 : 0;
  const runs = greedyCover(target, needed, covered, region);
  return { runs: [{ color: fill, rects: [{ x: region.x, y: region.y, w: region.w, h: region.h }] }, ...runs], full: true };
}

/**
 * Covers every needed pixel with rectangles of its target colour. Rectangles may also cover
 * pixels that already show that colour, which lets them grow larger.
 */
function greedyCover(target: Uint8Array, needed: Uint8Array, covered: Uint8Array, region: Region): ColorRun[] {
  const { w, h } = region;
  covered.fill(0);
  const byColor = new Map<number, Rect[]>();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!needed[i] || covered[i]) continue;
      const c = target[i];

      // Option A: grow right, then down.
      let aw = 1;
      while (x + aw < w && target[i + aw] === c) aw++;
      let ah = 1;
      while (y + ah < h && rowIs(target, (y + ah) * w + x, aw, c)) ah++;

      // Option B: grow down, then right.
      let bh = 1;
      while (y + bh < h && target[i + bh * w] === c) bh++;
      let bw = 1;
      while (x + bw < w && colIs(target, i + bw, w, bh, c)) bw++;

      const [rw, rh] = aw * ah >= bw * bh ? [aw, ah] : [bw, bh];
      for (let yy = y; yy < y + rh; yy++) covered.fill(1, yy * w + x, yy * w + x + rw);
      let list = byColor.get(c);
      if (!list) byColor.set(c, (list = []));
      list.push({ x: region.x + x, y: region.y + y, w: rw, h: rh });
    }
  }
  return [...byColor.entries()].sort((a, b) => a[0] - b[0]).map(([color, rects]) => ({ color, rects }));
}

function rowIs(target: Uint8Array, start: number, len: number, c: number): boolean {
  for (let i = start; i < start + len; i++) if (target[i] !== c) return false;
  return true;
}

function colIs(target: Uint8Array, start: number, stride: number, len: number, c: number): boolean {
  for (let i = 0; i < len; i++) if (target[start + i * stride] !== c) return false;
  return true;
}

/** Builds the "close enough" matrix used for lossy deltas. */
export function buildNearMatrix(palette: number[], threshold: number, distance: (a: number, b: number) => number): Uint8Array | null {
  if (threshold <= 0) return null;
  const n = palette.length;
  const m = new Uint8Array(n * n);
  for (let a = 0; a < n; a++) {
    for (let b = 0; b < n; b++) m[a * n + b] = a !== b && distance(palette[a], palette[b]) <= threshold ? 1 : 0;
  }
  return m;
}
