import { MAX_DISPLAY_BUFFER, MAX_GRAPHICS_BUFFER, MAX_STRING_LITERAL_UTF } from './limits.js';
import type { DisplayCell } from './geometry.js';
import { toDisplayRect } from './geometry.js';
import type { FrameCommands, RegionEncoding } from './encode.js';
import { toHex } from './quantize.js';

/** Small assembler that resolves labels to numeric jump targets (labels are capped at 500 in-game). */
class Asm {
  private lines: (string | (() => string))[] = [];
  private labels = new Map<string, number>();

  get length(): number {
    return this.lines.length;
  }

  label(name: string): void {
    this.labels.set(name, this.lines.length);
  }

  emit(line: string): void {
    this.lines.push(line);
  }

  jump(label: string, cond: string, a = '0', b = '0'): void {
    this.lines.push(() => {
      const target = this.labels.get(label);
      if (target === undefined) throw new Error(`Unknown label ${label}`);
      return `jump ${target} ${cond} ${a} ${b}`;
    });
  }

  build(): string[] {
    return this.lines.map((l) => (typeof l === 'string' ? l : l()));
  }
}

export interface CodegenParams {
  version: 'v7' | 'v8';
  palette: number[];
  /** Per-frame delays in ms (same for every worker). */
  delays: number[];
  scale: number;
  /** Max draw commands per drawflush. */
  batchSize: number;
  /** World processors: setrate value and display offset relative to the processor tile. */
  world: { rate: number; dx: number; dy: number } | null;
  /** Max keyframe entry points used to start mid-animation. */
  maxEntries: number;
}

export interface StepCost {
  /** Instructions executed for this step. */
  cost: number;
  /** Time available until the next step starts (ms). */
  budgetMs: number;
}

export interface WorkerProgram {
  code: string;
  lines: number;
  /** Instructions executed per animation loop (excluding waiting and start-up). */
  loopCost: number;
  /** Instructions for the start-up: prelude plus drawing the first frame in full. */
  entryCost: number;
  /** Cost of every non-empty loop step. */
  steps: StepCost[];
}

export function fmtNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Math.round(n * 1000) / 1000);
}

function displayVar(params: CodegenParams): string {
  return params.world ? 'disp' : 'display1';
}

function emitPrelude(asm: Asm, params: CodegenParams): void {
  if (!params.world) return;
  asm.emit(`setrate ${params.world.rate}`);
  asm.emit(`op add gx @thisx ${params.world.dx}`);
  asm.emit(`op add gy @thisy ${params.world.dy}`);
  asm.label('getblock');
  asm.emit('getblock building disp gx gy');
  asm.jump('getblock', 'strictEqual', 'disp', 'null');
}

/** Loop indices of keyframes usable as entry points (frame 0 always uses the entry frame). */
function entryFrames(loop: FrameCommands[], max: number): number[] {
  const full = loop.map((f, i) => (i > 0 && f.full ? i : -1)).filter((i) => i > 0);
  if (full.length <= max - 1) return full;
  const out: number[] = [];
  for (let i = 0; i < max - 1; i++) out.push(full[Math.floor(((i + 1) * full.length) / max)]);
  return [...new Set(out)];
}

function cumulative(delays: number[]): number[] {
  const out = [0];
  for (const d of delays) out.push(out[out.length - 1] + d);
  return out;
}

/** Order in which loop steps are emitted: frames 1..N-1, then the wrap back to frame 0. */
function loopOrder(n: number): number[] {
  const order: number[] = [];
  for (let i = 1; i < n; i++) order.push(i);
  order.push(0);
  return order;
}

/** Delay from step i until the next non-empty step (cyclic); the full loop if there is none. */
function delayUntilNext(loop: FrameCommands[], delays: number[], i: number): number {
  const n = loop.length;
  let total = delays[i];
  for (let j = (i + 1) % n; j !== i; j = (j + 1) % n) {
    if (loop[j].runs.length > 0) return total;
    total += delays[j];
  }
  return total;
}

/**
 * Unrolled worker: every rect is one `draw rect` instruction. All workers derive the current frame
 * from the shared @time clock, so they stay in sync without links between processors.
 */
export function generateUnrolled(cell: DisplayCell, enc: RegionEncoding, params: CodegenParams): WorkerProgram {
  const asm = new Asm();
  const disp = displayVar(params);
  const cum = cumulative(params.delays);
  const total = cum[cum.length - 1];
  const batch = Math.min(params.batchSize, MAX_GRAPHICS_BUFFER - 6);
  const steps: StepCost[] = [];

  emitPrelude(asm, params);
  asm.emit(`op mod ph @time ${fmtNum(total)}`);
  asm.emit('op sub dl @time ph');
  const entries = entryFrames(enc.loop, params.maxEntries);
  for (const k of [...entries].reverse()) asm.jump(`entry${k}`, 'greaterThanEq', 'ph', fmtNum(cum[k]));

  const flush = (n: number): void => {
    if (params.version === 'v8') {
      const l = `throttle${asm.length}`;
      asm.label(l);
      asm.emit(`sensor q ${disp} @bufferSize`);
      asm.jump(l, 'greaterThan', 'q', String(MAX_DISPLAY_BUFFER - n));
    }
    asm.emit(`drawflush ${disp}`);
  };

  const emitStep = (label: string, frame: FrameCommands, delay: number): number => {
    const start = asm.length;
    asm.label(label);
    asm.jump(label, 'lessThan', '@time', 'dl');
    let n = 0;
    for (const run of frame.runs) {
      const col = `draw col %${toHex(params.palette[run.color])} 0 0 0 0 0`;
      let colorSet = false;
      for (const rect of run.rects) {
        if (!colorSet || n === 0) {
          if (n + 2 > batch) {
            flush(n);
            n = 0;
          }
          asm.emit(col);
          n++;
          colorSet = true;
        }
        const r = toDisplayRect(cell, params.scale, rect);
        asm.emit(`draw rect ${r.x} ${r.y} ${r.w} ${r.h} 0 0`);
        n++;
        if (n >= batch) {
          flush(n);
          n = 0;
        }
      }
    }
    if (n > 0) flush(n);
    asm.emit(`op add dl dl ${fmtNum(delay)}`);
    return asm.length - start;
  };

  const order = loopOrder(enc.loop.length).filter((i) => enc.loop[i].runs.length > 0);
  const entryStart = asm.length;
  const entryCost = entryStart + emitStep('entry0', enc.entry, delayUntilNext(enc.loop, params.delays, 0));
  if (order.length === 0) {
    // Nothing changes after the first frame: idle forever.
    asm.label('idle');
    asm.jump('idle', 'lessThan', '@time', 'dl');
    asm.emit(`op add dl dl ${fmtNum(total)}`);
    asm.jump('idle', 'always');
  } else {
    for (const i of order) {
      const budgetMs = delayUntilNext(enc.loop, params.delays, i);
      steps.push({ cost: emitStep(`step${i}`, enc.loop[i], budgetMs), budgetMs });
    }
    asm.jump(`step${order[0]}`, 'always');
  }

  for (const e of entries) {
    asm.label(`entry${e}`);
    asm.emit(`op add dl dl ${fmtNum(cum[e])}`);
    asm.jump(`step${e}`, 'always');
  }

  const lines = asm.build();
  return {
    code: lines.join('\n'),
    lines: lines.length,
    loopCost: steps.reduce((a, s) => a + s.cost, 0) + 1,
    entryCost,
    steps,
  };
}

// ROM token values. Rect x coordinates are < 512, so anything >= 512 is a marker.
export const ROM_COLOR = 512;
export const ROM_FRAME = 513;
export const ROM_END = 514;
/** Largest delay that fits in one char without touching the surrogate range. */
export const ROM_MAX_DELAY = 0xd7ff;

/** Instruction cost estimates for the ROM decoder loop. */
const ROM_COST_RECT = 13;
const ROM_COST_COLOR = 14;
const ROM_COST_FRAME = 12;
const ROM_COST_FLUSH = 6;

export interface RomStream {
  chars: number[];
  /** Char offset where each loop step's content starts. */
  offsets: number[];
  /** Offset of loop step 1 (where END jumps back to). */
  loopStart: number;
}

/**
 * Stream layout: entry frame, FRAME d0, then loop steps 1..N-1 and the wrap step 0, each followed
 * by FRAME delay tokens, then END (which jumps back to loop step 1).
 */
export function buildRomStream(cell: DisplayCell, enc: RegionEncoding, params: CodegenParams): RomStream {
  const chars: number[] = [];
  const offsets: number[] = new Array(enc.loop.length).fill(0);
  const pushFrame = (frame: FrameCommands, delayMs: number) => {
    for (const run of frame.runs) {
      const c = params.palette[run.color];
      chars.push(ROM_COLOR, c >> 16, (c >> 8) & 255, c & 255);
      for (const rect of run.rects) {
        const r = toDisplayRect(cell, params.scale, rect);
        chars.push(r.x, r.y, r.w, r.h);
      }
    }
    let d = Math.round(delayMs);
    do {
      const part = Math.min(d, ROM_MAX_DELAY);
      chars.push(ROM_FRAME, part);
      d -= part;
    } while (d > 0);
  };
  pushFrame(enc.entry, params.delays[0]);
  const loopStart = chars.length;
  for (const i of loopOrder(enc.loop.length)) {
    offsets[i] = chars.length;
    pushFrame(enc.loop[i], params.delays[i]);
  }
  chars.push(ROM_END);
  return { chars, offsets, loopStart };
}

/** Encodes chars as an mlog string literal (v8 parses \uXXXX escapes). */
export function encodeRomString(chars: number[]): { literal: string; utfLength: number } {
  let literal = '"';
  let utf = 0;
  for (const c of chars) {
    if (c < 32 || c === 34 || c === 92 || c === 127) {
      literal += '\\u' + c.toString(16).padStart(4, '0');
    } else {
      literal += String.fromCharCode(c);
    }
    utf += c !== 0 && c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
  }
  return { literal: literal + '"', utfLength: utf };
}

/**
 * ROM worker (v8 only): draw data lives in a string literal and a small decoder loop draws it.
 * About 3x denser than unrolled code but ~13 instructions per rect.
 */
export function generateRom(cell: DisplayCell, enc: RegionEncoding, params: CodegenParams): WorkerProgram & { utfLength: number } {
  if (params.version !== 'v8') throw new Error('ROM encoding requires v8 (string reads).');
  const delays = params.delays.map((d) => Math.round(d));
  const stream = buildRomStream(cell, enc, { ...params, delays });
  const { literal, utfLength } = encodeRomString(stream.chars);
  if (utfLength > MAX_STRING_LITERAL_UTF) {
    return { code: '', lines: Infinity, loopCost: Infinity, entryCost: Infinity, steps: [], utfLength };
  }
  const disp = displayVar(params);
  const cum = cumulative(delays);
  const total = cum[cum.length - 1];
  const batch = Math.min(params.batchSize, MAX_GRAPHICS_BUFFER - 6);

  const asm = new Asm();
  emitPrelude(asm, params);
  asm.emit(`set rom ${literal}`);
  asm.emit(`op mod ph @time ${total}`);
  asm.emit('op sub dl @time ph');
  asm.emit('set i 0');
  asm.emit('set n 0');
  const entries = entryFrames(enc.loop, params.maxEntries);
  for (const k of [...entries].reverse()) asm.jump(`entry${k}`, 'greaterThanEq', 'ph', String(cum[k]));

  asm.label('loop');
  asm.emit('read c rom i');
  asm.emit('op add i i 1');
  asm.jump('special', 'greaterThanEq', 'c', String(ROM_COLOR));
  asm.emit('read y rom i');
  asm.emit('op add i i 1');
  asm.emit('read w rom i');
  asm.emit('op add i i 1');
  asm.emit('read h rom i');
  asm.emit('op add i i 1');
  asm.emit('draw rect c y w h 0 0');
  asm.emit('op add n n 1');
  asm.jump('loop', 'lessThan', 'n', String(batch));
  asm.label('flush');
  asm.emit(`sensor q ${disp} @bufferSize`);
  asm.jump('flush', 'greaterThan', 'q', String(MAX_DISPLAY_BUFFER - batch));
  asm.emit(`drawflush ${disp}`);
  asm.emit('draw color r g b 255');
  asm.emit('set n 1');
  asm.jump('loop', 'always');

  asm.label('special');
  asm.jump('frame', 'equal', 'c', String(ROM_FRAME));
  asm.jump('end', 'equal', 'c', String(ROM_END));
  asm.emit('read r rom i');
  asm.emit('op add i i 1');
  asm.emit('read g rom i');
  asm.emit('op add i i 1');
  asm.emit('read b rom i');
  asm.emit('op add i i 1');
  asm.emit('draw color r g b 255');
  asm.emit('op add n n 1');
  asm.jump('loop', 'lessThan', 'n', String(batch));
  asm.jump('flush', 'always');

  asm.label('frame');
  asm.jump('delay', 'equal', 'n', '0');
  asm.emit(`op sub lim ${MAX_DISPLAY_BUFFER} n`);
  asm.label('frameflush');
  asm.emit(`sensor q ${disp} @bufferSize`);
  asm.jump('frameflush', 'greaterThan', 'q', 'lim');
  asm.emit(`drawflush ${disp}`);
  asm.emit('set n 0');
  asm.label('delay');
  asm.emit('read d rom i');
  asm.emit('op add i i 1');
  asm.emit('op add dl dl d');
  asm.label('wait');
  asm.jump('wait', 'lessThan', '@time', 'dl');
  asm.jump('loop', 'always');

  asm.label('end');
  asm.emit(`set i ${stream.loopStart}`);
  asm.jump('loop', 'always');

  for (const e of entries) {
    asm.label(`entry${e}`);
    asm.emit(`set i ${stream.offsets[e]}`);
    asm.emit(`op add dl dl ${cum[e]}`);
    asm.jump('loop', 'always');
  }

  const steps: StepCost[] = [];
  const frameCost = (f: FrameCommands): number => {
    let rects = 0;
    for (const run of f.runs) rects += run.rects.length;
    const cmds = rects + f.runs.length;
    return rects * ROM_COST_RECT + f.runs.length * ROM_COST_COLOR + ROM_COST_FRAME + Math.ceil(cmds / batch) * ROM_COST_FLUSH;
  };
  for (const i of loopOrder(enc.loop.length)) steps.push({ cost: frameCost(enc.loop[i]), budgetMs: delays[i] });
  const lines = asm.build();
  return {
    code: lines.join('\n'),
    lines: lines.length,
    loopCost: steps.reduce((a, s) => a + s.cost, 0) + 3,
    entryCost: (params.world ? 5 : 0) + 6 + entries.length + frameCost(enc.entry),
    steps,
    utfLength,
  };
}
