import { MAX_DISPLAY_BUFFER, MAX_GRAPHICS_BUFFER, TICKS_PER_SECOND } from './limits.js';

/** Sentinel for display pixels that were never drawn. */
export const UNDRAWN = -1;

export class VmDisplay {
  readonly pixels: Int32Array;
  readonly queue: number[][] = [];
  color = 0xffffff;
  dropped = 0;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Int32Array(width * height).fill(UNDRAWN);
  }

  /** Mirrors LogicDisplay.processCommands (runs once per rendered frame). */
  render(): void {
    for (const cmd of this.queue) {
      if (cmd[0] === 0) this.color = cmd[1];
      else this.fill(cmd[1], cmd[2], cmd[3], cmd[4]);
    }
    this.queue.length = 0;
  }

  private fill(x: number, y: number, w: number, h: number): void {
    for (let yy = Math.max(0, y); yy < Math.min(this.height, y + h); yy++) {
      for (let xx = Math.max(0, x); xx < Math.min(this.width, x + w); xx++) this.pixels[yy * this.width + xx] = this.color;
    }
  }

  /** Pixel at display coordinates (origin bottom-left). */
  get(x: number, y: number): number {
    return this.pixels[y * this.width + x];
  }
}

/** A building processors can link to: a display (or one tile of it) or a switch. */
export class VmBuilding {
  enabled = true;

  constructor(readonly display: VmDisplay | null = null) {}
}

type Value = number | string | VmBuilding | null;

interface Instr {
  op: string;
  args: string[];
}

function tokenize(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === ' ') {
      i++;
      continue;
    }
    if (line[i] === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') j += line[j] === '\\' ? 2 : 1;
      out.push(line.slice(i, j + 1));
      i = j + 1;
    } else {
      let j = i;
      while (j < line.length && line[j] !== ' ') j++;
      out.push(line.slice(i, j));
      i = j;
    }
  }
  return out;
}

function unescape(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|n|"|\\)/g, (_, e: string) =>
    e === 'n' ? '\n' : e === '"' ? '"' : e === '\\' ? '\\' : String.fromCharCode(parseInt(e.slice(1), 16)),
  );
}

export interface VmProcessorOptions {
  code: string;
  ipt: number;
  /** Ignore setrate (used to simulate with an unlimited budget). */
  fixedIpt?: boolean;
  privileged: boolean;
  tileX: number;
  tileY: number;
  links: Record<string, VmBuilding>;
}

export class VmProcessor {
  readonly program: Instr[];
  private vars = new Map<string, Value>();
  private pc = 0;
  private accumulator = 0;
  private buffer: number[][] = [];
  private waitLoops = new Map<number, boolean>();
  ipt: number;
  executed = 0;

  constructor(
    private opts: VmProcessorOptions,
    private vm: Vm,
  ) {
    this.program = opts.code
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => {
        const t = tokenize(l.trim());
        return { op: t[0], args: t.slice(1) };
      });
    this.ipt = opts.ipt;
    for (const [name, d] of Object.entries(opts.links)) this.vars.set(name, d);
  }

  private value(token: string): Value {
    if (token.startsWith('"')) return unescape(token.slice(1, -1));
    if (token.startsWith('%')) return parseInt(token.slice(1, 7), 16);
    if (token === 'null') return null;
    if (token === 'true') return 1;
    if (token === 'false') return 0;
    if (token === '@time') return (this.vm.tick / TICKS_PER_SECOND) * 1000;
    if (token === '@tick') return this.vm.tick;
    if (token === '@thisx') return this.opts.tileX;
    if (token === '@thisy') return this.opts.tileY;
    if (/^-?\d/.test(token)) return Number(token);
    return this.vars.has(token) ? this.vars.get(token)! : null;
  }

  private num(token: string): number {
    const v = this.value(token);
    return typeof v === 'number' ? v : v === null ? 0 : 1;
  }

  private cond(cond: string, a: string, b: string): boolean {
    const x = this.num(a);
    const y = this.num(b);
    switch (cond) {
      case 'always':
        return true;
      case 'equal':
        return x === y;
      case 'notEqual':
        return x !== y;
      case 'lessThan':
        return x < y;
      case 'lessThanEq':
        return x <= y;
      case 'greaterThan':
        return x > y;
      case 'greaterThanEq':
        return x >= y;
      case 'strictEqual':
        return this.value(a) === this.value(b);
      default:
        throw new Error(`Unsupported condition ${cond}`);
    }
  }

  /** Runs one game tick. */
  tick(): void {
    this.accumulator = Math.min(this.accumulator + this.ipt, this.ipt * 5);
    while (this.accumulator >= 1) {
      this.accumulator--;
      if (this.step()) {
        // Busy-wait loops cannot make progress until the next tick; skip the rest of the budget.
        this.accumulator = 0;
        break;
      }
    }
  }

  /** Executes one instruction; returns true if it is a wait loop that cannot progress this tick. */
  private step(): boolean {
    if (this.pc >= this.program.length) this.pc = 0;
    const ins = this.program[this.pc];
    const a = ins.args;
    this.executed++;
    let next = this.pc + 1;
    switch (ins.op) {
      case 'set':
        this.vars.set(a[0], this.value(a[1]));
        break;
      case 'op': {
        const x = this.num(a[2]);
        const y = this.num(a[3]);
        let r: number;
        switch (a[0]) {
          case 'add':
            r = x + y;
            break;
          case 'sub':
            r = x - y;
            break;
          case 'mul':
            r = x * y;
            break;
          case 'mod':
            r = x % y;
            break;
          default:
            throw new Error(`Unsupported op ${a[0]}`);
        }
        this.vars.set(a[1], r);
        break;
      }
      case 'jump': {
        const target = Number(a[0]);
        if (this.cond(a[1], a[2], a[3])) {
          const waitLoop = this.isWaitLoop(target);
          this.pc = target;
          if (waitLoop) return true;
          return false;
        }
        break;
      }
      case 'read': {
        const src = this.value(a[1]);
        const idx = this.num(a[2]);
        this.vars.set(a[0], typeof src === 'string' && idx >= 0 && idx < src.length ? src.charCodeAt(Math.floor(idx)) : NaN);
        break;
      }
      case 'draw': {
        if (this.buffer.length >= MAX_GRAPHICS_BUFFER) break;
        if (a[0] === 'col') this.buffer.push([0, this.num(a[1])]);
        else if (a[0] === 'color') this.buffer.push([0, (this.num(a[1]) << 16) | (this.num(a[2]) << 8) | this.num(a[3])]);
        else if (a[0] === 'rect') this.buffer.push([1, this.num(a[1]), this.num(a[2]), this.num(a[3]), this.num(a[4])]);
        else throw new Error(`Unsupported draw ${a[0]}`);
        break;
      }
      case 'drawflush': {
        const b = this.value(a[0]);
        const d = b instanceof VmBuilding ? b.display : null;
        if (d) {
          if (this.vm.version === 'v8') {
            const added = Math.min(this.buffer.length, MAX_DISPLAY_BUFFER - d.queue.length);
            d.queue.push(...this.buffer.slice(0, added));
            d.dropped += this.buffer.length - added;
          } else if (d.queue.length + this.buffer.length < MAX_DISPLAY_BUFFER) {
            d.queue.push(...this.buffer);
          } else {
            d.dropped += this.buffer.length;
          }
        }
        this.buffer = [];
        break;
      }
      case 'sensor': {
        const b = this.value(a[1]);
        if (a[2] === '@enabled') {
          this.vars.set(a[0], b instanceof VmBuilding ? (b.enabled ? 1 : 0) : null);
          break;
        }
        if (a[2] !== '@bufferSize' || this.vm.version !== 'v8') throw new Error(`Unsupported sensor ${a[2]}`);
        this.vars.set(a[0], b instanceof VmBuilding && b.display ? b.display.queue.length : null);
        break;
      }
      case 'control': {
        if (a[0] !== 'enabled') throw new Error(`Unsupported control ${a[0]}`);
        const b = this.value(a[1]);
        if (b instanceof VmBuilding) b.enabled = this.num(a[2]) !== 0;
        break;
      }
      case 'setrate':
        if (!this.opts.privileged) throw new Error('setrate on a normal processor');
        if (!this.opts.fixedIpt) this.ipt = this.num(a[0]);
        break;
      case 'getblock': {
        if (!this.opts.privileged) throw new Error('getblock on a normal processor');
        this.vars.set(a[1], this.vm.blockAt(this.num(a[2]), this.num(a[3])));
        break;
      }
      default:
        throw new Error(`Unsupported instruction ${ins.op}`);
    }
    this.pc = next;
    return false;
  }

  /** A backward jump over only sensor/jump instructions cannot make progress until the world changes (next tick). */
  private isWaitLoop(target: number): boolean {
    const key = target * 65536 + this.pc;
    let wait = this.waitLoops.get(key);
    if (wait === undefined) {
      wait = target <= this.pc;
      for (let i = target; wait && i < this.pc; i++) wait = this.program[i].op === 'sensor' || this.program[i].op === 'jump';
      this.waitLoops.set(key, wait);
    }
    return wait;
  }
}

export class Vm {
  tick = 0;
  readonly processors: VmProcessor[] = [];
  private blocks = new Map<string, VmBuilding>();

  constructor(readonly version: 'v7' | 'v8') {}

  addBlock(x: number, y: number, building: VmBuilding): void {
    this.blocks.set(`${x},${y}`, building);
  }

  blockAt(x: number, y: number): VmBuilding | null {
    return this.blocks.get(`${Math.floor(x)},${Math.floor(y)}`) ?? null;
  }

  addProcessor(opts: VmProcessorOptions): VmProcessor {
    const p = new VmProcessor(opts, this);
    this.processors.push(p);
    return p;
  }

  /** Advances one tick: processors update, then displays render (assumes the game runs at 60 fps). */
  step(displays: Iterable<VmDisplay>): void {
    for (const p of this.processors) p.tick();
    for (const d of displays) d.render();
    this.tick++;
  }
}
