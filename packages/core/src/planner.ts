import type { DisplayCell, DisplayGeometry, Region } from './geometry.js';
import type { EncodeContext, RegionEncoding } from './encode.js';
import { encodeRegion } from './encode.js';
import type { CodegenParams, WorkerProgram } from './mlog.js';
import { generateRom, generateUnrolled } from './mlog.js';
import { MAX_CODE_BYTES, MAX_INSTRUCTIONS, SAFE_COMPRESSED_CONFIG } from './limits.js';
import { processorConfigSize } from './msch.js';

export interface PlannedWorker {
  cell: DisplayCell;
  region: Region;
  encoding: RegionEncoding;
  program: WorkerProgram;
  /** True if the region could not be split enough to keep up in real time. */
  overBudget: boolean;
}

export interface PlanParams {
  encoding: 'unrolled' | 'rom';
  /** Instructions per second of the chosen processor. */
  ips: number;
  realtime: boolean;
  codegen: CodegenParams;
  maxWorkers: number;
  onProgress?: (done: number, total: number) => void;
}

/**
 * Fraction of processor time a worker may use. Every step must finish before the next frame starts;
 * the margin covers the tick spent noticing the new frame.
 */
const REALTIME_UTILIZATION = 0.85;

export function generateProgram(cell: DisplayCell, encoding: RegionEncoding, params: PlanParams): WorkerProgram {
  if (params.encoding === 'rom') return generateRom(cell, encoding, params.codegen);
  const stepBudget = params.realtime ? (budgetMs: number) => (params.ips * budgetMs * REALTIME_UTILIZATION) / 1000 : undefined;
  return generateUnrolled(cell, encoding, { ...params.codegen, stepBudget });
}

export function fitsBudget(program: WorkerProgram, params: PlanParams): boolean {
  if (!Number.isFinite(program.lines) || program.lines > MAX_INSTRUCTIONS) return false;
  const bytes = new TextEncoder().encode(program.code).length;
  if (bytes > MAX_CODE_BYTES) return false;
  // v8 rejects configs above 16k compressed; unrolled programs are far below that unless they are huge.
  if (params.codegen.version === 'v8' && (params.encoding === 'rom' || bytes > SAFE_COMPRESSED_CONFIG)) {
    if (processorConfigSize(program.code) > SAFE_COMPRESSED_CONFIG) return false;
  }
  if (!params.realtime) return true;
  for (const step of program.steps) {
    if (step.cost > (params.ips * step.budgetMs * REALTIME_UTILIZATION) / 1000) return false;
  }
  return true;
}

interface Candidate {
  region: Region;
  encoding: RegionEncoding;
  program: WorkerProgram;
  fits: boolean;
}

/** Splits every display into regions, each handled by one worker processor. */
export function planWorkers(ctx: EncodeContext, geometry: DisplayGeometry, params: PlanParams): PlannedWorker[] {
  const workers: PlannedWorker[] = [];
  const totalArea = geometry.imageWidth * geometry.imageHeight;
  let doneArea = 0;

  const evaluate = (cell: DisplayCell, region: Region): Candidate => {
    const encoding = encodeRegion(ctx, region);
    const program = generateProgram(cell, encoding, params);
    return { region, encoding, program, fits: fitsBudget(program, params) };
  };

  const push = (cell: DisplayCell, c: Candidate, overBudget: boolean): void => {
    workers.push({ cell, region: c.region, encoding: c.encoding, program: c.program, overBudget });
    if (workers.length > params.maxWorkers) {
      throw new Error(
        `This would need more than ${params.maxWorkers} processors. Reduce resolution, colours or frames, or use a faster processor.`,
      );
    }
    doneArea += c.region.w * c.region.h;
    params.onProgress?.(doneArea, totalArea);
  };

  /** Largest size in [1, max] for which make(size) fits; assumes cost grows with size. */
  const search = (max: number, guess: number, make: (size: number) => Candidate): Candidate | null => {
    let best: Candidate | null = null;
    let lo = 1;
    let hi = max;
    let probe = Math.min(max, Math.max(1, guess));
    while (lo <= hi) {
      const c = make(probe);
      if (c.fits) {
        best = c;
        lo = probe + 1;
      } else {
        hi = probe - 1;
      }
      probe = (lo + hi) >> 1;
    }
    return best;
  };

  for (const cell of geometry.cells) {
    const { x: cx, y: cy, w: cw, h: ch } = cell.region;
    let y = cy;
    let guess = ch;
    while (y < cy + ch) {
      const remaining = cy + ch - y;
      const strip = search(remaining, guess, (h) => evaluate(cell, { x: cx, y, w: cw, h }));
      if (strip) {
        push(cell, strip, false);
        guess = strip.region.h;
        y += strip.region.h;
        continue;
      }
      // Even a single full-width row is too much: split the row into columns.
      let x = cx;
      let wGuess = cw;
      while (x < cx + cw) {
        const piece = search(cx + cw - x, wGuess, (w) => evaluate(cell, { x, y, w, h: 1 }));
        if (piece) {
          push(cell, piece, false);
          wGuess = piece.region.w;
          x += piece.region.w;
        } else {
          push(cell, evaluate(cell, { x, y, w: 1, h: 1 }), true);
          x += 1;
        }
      }
      y += 1;
      guess = 1;
    }
  }
  return workers;
}
