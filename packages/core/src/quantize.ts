export interface QuantizeOptions {
  colors: number;
  dither: 'none' | 'bayer4' | 'bayer8';
  ditherStrength: number;
  /** 0xRRGGBB used to flatten transparent pixels. */
  background: number;
}

export interface QuantizeResult {
  /** Palette as 0xRRGGBB. */
  palette: number[];
  /** Palette indices per frame, width*height each. */
  indexed: Uint8Array[];
}

export function redmean(r1: number, g1: number, b1: number, r2: number, g2: number, b2: number): number {
  const rm = (r1 + r2) / 2;
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
}

/** Redmean distance scaled to roughly match euclidean RGB units (0..~765). */
export function colorDistance(a: number, b: number): number {
  return Math.sqrt(redmean(a >> 16, (a >> 8) & 255, a & 255, b >> 16, (b >> 8) & 255, b & 255) / 3);
}

/** Flattens RGBA onto the background and returns packed 0xRRGGBB per pixel. */
export function flattenFrame(rgba: Uint8Array, background: number): Uint32Array {
  const n = rgba.length >> 2;
  const out = new Uint32Array(n);
  const br = background >> 16;
  const bg = (background >> 8) & 255;
  const bb = background & 255;
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    let r = rgba[i * 4];
    let g = rgba[i * 4 + 1];
    let b = rgba[i * 4 + 2];
    if (a < 255) {
      const t = a / 255;
      r = Math.round(r * t + br * (1 - t));
      g = Math.round(g * t + bg * (1 - t));
      b = Math.round(b * t + bb * (1 - t));
    }
    out[i] = (r << 16) | (g << 8) | b;
  }
  return out;
}

interface Bin {
  r: number;
  g: number;
  b: number;
  count: number;
}

/** Builds a 15-bit histogram; each bin keeps the exact mean of its members. */
function histogram(frames: Uint32Array[]): Bin[] {
  const counts = new Float64Array(32768);
  const sr = new Float64Array(32768);
  const sg = new Float64Array(32768);
  const sb = new Float64Array(32768);
  for (const f of frames) {
    for (let i = 0; i < f.length; i++) {
      const c = f[i];
      const r = c >> 16;
      const g = (c >> 8) & 255;
      const b = c & 255;
      const k = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      counts[k]++;
      sr[k] += r;
      sg[k] += g;
      sb[k] += b;
    }
  }
  const bins: Bin[] = [];
  for (let k = 0; k < 32768; k++) {
    if (counts[k] > 0) bins.push({ r: sr[k] / counts[k], g: sg[k] / counts[k], b: sb[k] / counts[k], count: counts[k] });
  }
  return bins;
}

function medianCut(bins: Bin[], target: number): Bin[][] {
  const boxes: Bin[][] = [bins];
  while (boxes.length < target) {
    let best = -1;
    let bestScore = -1;
    let bestChannel: 'r' | 'g' | 'b' = 'r';
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.length < 2) continue;
      let total = 0;
      const min = { r: 255, g: 255, b: 255 };
      const max = { r: 0, g: 0, b: 0 };
      for (const bin of box) {
        total += bin.count;
        for (const ch of ['r', 'g', 'b'] as const) {
          if (bin[ch] < min[ch]) min[ch] = bin[ch];
          if (bin[ch] > max[ch]) max[ch] = bin[ch];
        }
      }
      // Weight green higher, like perceptual metrics do.
      const ranges = { r: (max.r - min.r) * 1.0, g: (max.g - min.g) * 1.2, b: (max.b - min.b) * 0.9 };
      const channel = ranges.r >= ranges.g && ranges.r >= ranges.b ? 'r' : ranges.g >= ranges.b ? 'g' : 'b';
      const score = ranges[channel] * Math.sqrt(total);
      if (score > bestScore) {
        bestScore = score;
        best = i;
        bestChannel = channel;
      }
    }
    if (best < 0 || bestScore <= 0) break;
    const box = boxes[best];
    box.sort((a, b) => a[bestChannel] - b[bestChannel]);
    let total = 0;
    for (const bin of box) total += bin.count;
    let acc = 0;
    let split = 1;
    for (let i = 0; i < box.length - 1; i++) {
      acc += box[i].count;
      if (acc >= total / 2) {
        split = i + 1;
        break;
      }
    }
    boxes.splice(best, 1, box.slice(0, split), box.slice(split));
  }
  return boxes;
}

function mean(box: Bin[]): [number, number, number] {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (const bin of box) {
    r += bin.r * bin.count;
    g += bin.g * bin.count;
    b += bin.b * bin.count;
    n += bin.count;
  }
  return [r / n, g / n, b / n];
}

function kmeans(bins: Bin[], centers: [number, number, number][], iterations: number): [number, number, number][] {
  let current = centers;
  for (let it = 0; it < iterations; it++) {
    const sums = current.map(() => [0, 0, 0, 0]);
    for (const bin of bins) {
      let best = 0;
      let bestD = Infinity;
      for (let i = 0; i < current.length; i++) {
        const c = current[i];
        const d = redmean(bin.r, bin.g, bin.b, c[0], c[1], c[2]);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      const s = sums[best];
      s[0] += bin.r * bin.count;
      s[1] += bin.g * bin.count;
      s[2] += bin.b * bin.count;
      s[3] += bin.count;
    }
    current = current.map((c, i) => {
      const s = sums[i];
      return s[3] > 0 ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : c;
    });
  }
  return current;
}

function exactPalette(frames: Uint32Array[], max: number): number[] | null {
  const seen = new Set<number>();
  for (const f of frames) {
    for (let i = 0; i < f.length; i++) {
      seen.add(f[i]);
      if (seen.size > max) return null;
    }
  }
  return [...seen].sort((a, b) => a - b);
}

function bayerMatrix(size: number): number[] {
  let m = [0];
  let n = 1;
  while (n < size) {
    const next = new Array<number>(4 * n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = 4 * m[y * n + x];
        next[y * 2 * n + x] = v;
        next[y * 2 * n + x + n] = v + 2;
        next[(y + n) * 2 * n + x] = v + 3;
        next[(y + n) * 2 * n + x + n] = v + 1;
      }
    }
    m = next;
    n *= 2;
  }
  return m.map((v) => (v + 0.5) / (size * size) - 0.5);
}

const BAYER4 = bayerMatrix(4);
const BAYER8 = bayerMatrix(8);

/** Quantizes all frames to one shared palette so colours stay stable between frames (small deltas). */
export function quantize(frames: Uint32Array[], width: number, options: QuantizeOptions): QuantizeResult {
  const exact = exactPalette(frames, options.colors);
  let palette: number[];
  if (exact) {
    palette = exact;
  } else {
    const bins = histogram(frames);
    const boxes = medianCut(bins, options.colors);
    const centers = kmeans(bins, boxes.map(mean), 6);
    const unique = new Set<number>();
    for (const c of centers) {
      unique.add((clamp8(c[0]) << 16) | (clamp8(c[1]) << 8) | clamp8(c[2]));
    }
    palette = [...unique];
  }

  const pr = palette.map((c) => c >> 16);
  const pg = palette.map((c) => (c >> 8) & 255);
  const pb = palette.map((c) => c & 255);
  const cache = new Map<number, number>();
  const nearest = (c: number): number => {
    const hit = cache.get(c);
    if (hit !== undefined) return hit;
    const r = c >> 16;
    const g = (c >> 8) & 255;
    const b = c & 255;
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < palette.length; i++) {
      const d = redmean(r, g, b, pr[i], pg[i], pb[i]);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    cache.set(c, best);
    return best;
  };

  const matrix = options.dither === 'bayer4' ? BAYER4 : options.dither === 'bayer8' ? BAYER8 : null;
  const size = options.dither === 'bayer8' ? 8 : 4;
  // Spread roughly matches the average gap between palette colours.
  const spread = (255 / Math.cbrt(palette.length)) * options.ditherStrength;

  const indexed = frames.map((f) => {
    const out = new Uint8Array(f.length);
    for (let i = 0; i < f.length; i++) {
      let c = f[i];
      if (matrix && !exact) {
        const x = i % width;
        const y = (i / width) | 0;
        const t = matrix[(y % size) * size + (x % size)] * spread;
        c = (clamp8((c >> 16) + t) << 16) | (clamp8(((c >> 8) & 255) + t) << 8) | clamp8((c & 255) + t);
      }
      out[i] = nearest(c);
    }
    return out;
  });

  return { palette, indexed };
}

function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

export function parseHexColor(hex: string): number {
  return parseInt(hex.replace('#', ''), 16) & 0xffffff;
}

export function toHex(color: number): string {
  return color.toString(16).padStart(6, '0');
}
