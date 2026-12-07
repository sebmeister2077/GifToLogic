import type { DisplayGeometry } from './geometry.js';
import { DISPLAYS, MAX_SCHEMATIC_SIZE, PROCESSORS, TILE_SIZE } from './limits.js';
import type { DisplayType, GameVersion, ProcessorType } from './limits.js';
import type { LogicLink, SchematicTile } from './msch.js';
import { buildCoolant, hyperSlots, MAX_COOLED_ROWS } from './cooling.js';
import type { CoolantLayout, CoolantTile } from './cooling.js';

export interface LayoutDisplay {
  block: DisplayType;
  /** Origin tile of the building. */
  x: number;
  y: number;
  size: number;
  cellIndex: number;
}

export interface WorkerPlacement {
  x: number;
  y: number;
  /** Link to the display (normal processors). */
  link: LogicLink | null;
  /** Display tile offset for world processors (getblock). */
  displayOffset: { dx: number; dy: number } | null;
}

export interface LayoutResult {
  displays: LayoutDisplay[];
  workers: WorkerPlacement[];
}

/** Footprint start offset of a block relative to its origin tile (Block.offset in tiles). */
export function footprintOffset(size: number): number {
  return -Math.floor((size - 1) / 2);
}

function center(x: number, size: number): number {
  return x + (size % 2 === 0 ? 0.5 : 0);
}

export function layoutDisplays(geometry: DisplayGeometry, displayType: DisplayType, tileWidth: number, tileHeight: number): LayoutDisplay[] {
  const displays: LayoutDisplay[] = [];
  if (displayType === 'tile-logic-display') {
    for (let y = 0; y < tileHeight; y++) {
      for (let x = 0; x < tileWidth; x++) displays.push({ block: displayType, x, y, size: 1, cellIndex: 0 });
    }
    return displays;
  }
  const size = DISPLAYS[displayType].size;
  const rows = Math.max(...geometry.cells.map((c) => c.row)) + 1;
  for (const cell of geometry.cells) {
    const minX = cell.column * size;
    const minY = (rows - 1 - cell.row) * size;
    displays.push({ block: displayType, x: minX - footprintOffset(size), y: minY - footprintOffset(size), size, cellIndex: cell.index });
  }
  return displays;
}

/**
 * Places worker processors as close as possible to their display while staying in link range.
 * `workerCells[i]` is the display cell each worker draws to.
 */
export function layoutWorkers(
  displays: LayoutDisplay[],
  workerCells: number[],
  processor: ProcessorType,
  version: GameVersion = 'v8',
): { workers: WorkerPlacement[]; coolant: CoolantLayout | null } {
  const spec = PROCESSORS[processor];
  const size = spec.size;
  const off = footprintOffset(size);
  const occupied = new Set<string>();
  const key = (x: number, y: number) => `${x},${y}`;
  for (const d of displays) {
    const o = footprintOffset(d.size);
    for (let dy = 0; dy < d.size; dy++) for (let dx = 0; dx < d.size; dx++) occupied.add(key(d.x + o + dx, d.y + o + dy));
  }
  const fits = (x: number, y: number) => {
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) if (occupied.has(key(x + off + dx, y + off + dy))) return false;
    return true;
  };
  const occupy = (x: number, y: number) => {
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) occupied.add(key(x + off + dx, y + off + dy));
  };

  const minX = Math.min(...displays.map((d) => d.x + footprintOffset(d.size)));
  const minY = Math.min(...displays.map((d) => d.y + footprintOffset(d.size)));
  const maxX = Math.max(...displays.map((d) => d.x + footprintOffset(d.size) + d.size - 1));
  const maxY = Math.max(...displays.map((d) => d.y + footprintOffset(d.size) + d.size - 1));

  if (spec.privileged) return { workers: layoutWorldProcessors(displays, workerCells, minX, minY, maxX, fits, occupy), coolant: null };

  const cooled = processor === 'hyper-processor';
  const laneX = Math.round((minX + maxX) / 2);
  const reach = Math.ceil(spec.range / TILE_SIZE) + size + 1;
  const positions: { x: number; y: number }[] = [];
  if (cooled) positions.push(...hyperSlots(laneX, minY, MAX_COOLED_ROWS[version], Math.ceil(reach / 7) + 1));
  else for (let y = minY - reach; y <= maxY + reach; y++) for (let x = minX - reach; x <= maxX + reach; x++) positions.push({ x, y });
  const cells = [...new Set(workerCells)];
  const candidates = new Map<number, { x: number; y: number; dist: number; link: LogicLink }[]>();
  for (const cellIndex of cells) {
    const targets = displays.filter((d) => d.cellIndex === cellIndex);
    const list: { x: number; y: number; dist: number; link: LogicLink }[] = [];
    for (const { x, y } of positions) {
      const cx = center(x, size);
      const cy = center(y, size);
      let best: { dist: number; target: LayoutDisplay } | null = null;
      for (const t of targets) {
        const dist = Math.hypot(center(t.x, t.size) - cx, center(t.y, t.size) - cy);
        // LogicBlock.validLink: within(range + other.block.size * tilesize / 2)
        if (dist * TILE_SIZE <= spec.range + (t.size * TILE_SIZE) / 2 && (!best || dist < best.dist)) best = { dist, target: t };
      }
      if (best) list.push({ x, y, dist: best.dist, link: { name: 'display1', x: best.target.x - x, y: best.target.y - y } });
    }
    list.sort((a, b) => a.dist - b.dist || a.y - b.y || a.x - b.x);
    candidates.set(cellIndex, list);
  }

  const placements: WorkerPlacement[] = new Array(workerCells.length);
  const cursors = new Map<number, number>();
  // Round-robin over displays so neighbouring displays share the space fairly.
  const queues = new Map<number, number[]>();
  workerCells.forEach((c, i) => {
    if (!queues.has(c)) queues.set(c, []);
    queues.get(c)!.push(i);
  });
  let remaining = workerCells.length;
  while (remaining > 0) {
    for (const [cellIndex, queue] of queues) {
      const worker = queue.shift();
      if (worker === undefined) continue;
      const list = candidates.get(cellIndex)!;
      let cursor = cursors.get(cellIndex) ?? 0;
      while (cursor < list.length && !fits(list[cursor].x, list[cursor].y)) cursor++;
      if (cursor >= list.length) {
        throw new Error(
          `Not enough room within link range for ${workerCells.filter((c) => c === cellIndex).length} processors around display ${cellIndex + 1}. ` +
            (cooled
              ? 'Hyper processors are kept in a cooled block below the displays; use fewer displays, frames or colours, or a lower resolution.'
              : 'Use a larger processor type, fewer displays, fewer frames/colours, or a lower resolution.'),
        );
      }
      const c = list[cursor];
      occupy(c.x, c.y);
      cursors.set(cellIndex, cursor + 1);
      placements[worker] = { x: c.x, y: c.y, link: c.link, displayOffset: null };
      remaining--;
    }
  }
  return { workers: placements, coolant: cooled ? buildCoolant(placements, laneX) : null };
}

/** World processors have unlimited range: pack them in rows under the displays. */
function layoutWorldProcessors(
  displays: LayoutDisplay[],
  workerCells: number[],
  minX: number,
  minY: number,
  maxX: number,
  fits: (x: number, y: number) => boolean,
  occupy: (x: number, y: number) => void,
): WorkerPlacement[] {
  const width = Math.max(8, maxX - minX + 1);
  return workerCells.map((cellIndex, i) => {
    let x = minX + (i % width);
    let y = minY - 2 - Math.floor(i / width);
    while (!fits(x, y)) y--;
    occupy(x, y);
    const target = displays.find((d) => d.cellIndex === cellIndex)!;
    return { x, y, link: null, displayOffset: { dx: target.x - x, dy: target.y - y } };
  });
}

/** In-game on/off switch and the processors that copy its state onto the displays. */
export interface ToggleLayout {
  switchTile: { x: number; y: number };
  controllers: { block: ProcessorType; x: number; y: number; targets: LayoutDisplay[] }[];
}

export const SWITCH_REQUIREMENTS: Record<string, number> = { copper: 5, graphite: 5 };

/** How many free tiles near the displays to try as the switch position. */
const SWITCH_CANDIDATES = 24;
const TOGGLE_MARGIN = 4;

/**
 * Places a switch near the bottom of the displays and enough controllers (each linked to the switch) to reach
 * every display building in `targets`. World processors use one controller with unlimited range.
 * Returns null if there is no room.
 */
export function layoutToggle(
  displays: LayoutDisplay[],
  targets: LayoutDisplay[],
  workers: WorkerPlacement[],
  processor: ProcessorType,
  coolant: CoolantTile[] = [],
): ToggleLayout | null {
  const psize = PROCESSORS[processor].size;
  const boxes = [
    ...displays.map((d) => ({ x: d.x + footprintOffset(d.size), y: d.y + footprintOffset(d.size), size: d.size })),
    ...workers.map((w) => ({ x: w.x + footprintOffset(psize), y: w.y + footprintOffset(psize), size: psize })),
    ...coolant.map((c) => ({ x: c.x, y: c.y, size: 1 })),
  ];
  const occupied = new Set<string>();
  const key = (x: number, y: number) => `${x},${y}`;
  for (const b of boxes) for (let dy = 0; dy < b.size; dy++) for (let dx = 0; dx < b.size; dx++) occupied.add(key(b.x + dx, b.y + dy));
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const maxX = Math.max(...boxes.map((b) => b.x + b.size - 1));
  const maxY = Math.max(...boxes.map((b) => b.y + b.size - 1));
  // Stay close to the layout without growing the schematic past the size limit.
  const area = {
    x0: Math.max(minX - TOGGLE_MARGIN, maxX - MAX_SCHEMATIC_SIZE + 1),
    x1: Math.min(maxX + TOGGLE_MARGIN, minX + MAX_SCHEMATIC_SIZE - 1),
    y0: Math.max(minY - TOGGLE_MARGIN, maxY - MAX_SCHEMATIC_SIZE + 1),
    y1: Math.min(maxY + TOGGLE_MARGIN, minY + MAX_SCHEMATIC_SIZE - 1),
  };
  const fits = (x: number, y: number, size: number, taken: Set<string>) => {
    const o = footprintOffset(size);
    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const tx = x + o + dx;
        const ty = y + o + dy;
        if (tx < area.x0 || tx > area.x1 || ty < area.y0 || ty > area.y1 || occupied.has(key(tx, ty)) || taken.has(key(tx, ty))) return false;
      }
    }
    return true;
  };

  const dMinX = Math.min(...displays.map((d) => d.x + footprintOffset(d.size)));
  const dMaxX = Math.max(...displays.map((d) => d.x + footprintOffset(d.size) + d.size - 1));
  const dMinY = Math.min(...displays.map((d) => d.y + footprintOffset(d.size)));
  const anchor = { x: (dMinX + dMaxX) / 2, y: dMinY - 1 };
  const free: { x: number; y: number; dist: number }[] = [];
  for (let y = area.y0; y <= area.y1; y++) {
    for (let x = area.x0; x <= area.x1; x++) if (!occupied.has(key(x, y))) free.push({ x, y, dist: Math.hypot(x - anchor.x, y - anchor.y) });
  }
  free.sort((a, b) => a.dist - b.dist || a.y - b.y || a.x - b.x);
  const switches = free.slice(0, SWITCH_CANDIDATES);

  if (PROCESSORS[processor].privileged) {
    const sw = switches[0];
    const ctrl = sw && free.find((f) => f !== sw);
    if (!sw || !ctrl) return null;
    return { switchTile: { x: sw.x, y: sw.y }, controllers: [{ block: processor, x: ctrl.x, y: ctrl.y, targets }] };
  }

  for (const block of ['micro-processor', 'logic-processor'] as const) {
    const spec = PROCESSORS[block];
    const size = spec.size;
    const reach = Math.ceil(spec.range / TILE_SIZE) + size;
    for (const sw of switches) {
      const taken = new Set([key(sw.x, sw.y)]);
      const options: { x: number; y: number; dist: number; covers: number[] }[] = [];
      for (let y = sw.y - reach; y <= sw.y + reach; y++) {
        for (let x = sw.x - reach; x <= sw.x + reach; x++) {
          const dist = Math.hypot(center(x, size) - sw.x, center(y, size) - sw.y);
          // LogicBlock.validLink: within(range + other.block.size * tilesize / 2); the switch is 1x1.
          if (dist * TILE_SIZE > spec.range + TILE_SIZE / 2 || !fits(x, y, size, taken)) continue;
          const covers: number[] = [];
          targets.forEach((t, i) => {
            const d = Math.hypot(center(t.x, t.size) - center(x, size), center(t.y, t.size) - center(y, size));
            if (d * TILE_SIZE <= spec.range + (t.size * TILE_SIZE) / 2) covers.push(i);
          });
          if (covers.length > 0) options.push({ x, y, dist, covers });
        }
      }
      const uncovered = new Set(targets.map((_, i) => i));
      const controllers: ToggleLayout['controllers'] = [];
      while (uncovered.size > 0) {
        let best: (typeof options)[number] | null = null;
        let bestGain = 0;
        for (const o of options) {
          const gain = o.covers.filter((i) => uncovered.has(i)).length;
          if (gain === 0 || (best && (gain < bestGain || (gain === bestGain && o.dist >= best.dist)))) continue;
          if (!fits(o.x, o.y, size, taken)) continue;
          best = o;
          bestGain = gain;
        }
        if (!best) break;
        const mine = best.covers.filter((i) => uncovered.has(i));
        mine.forEach((i) => uncovered.delete(i));
        const o = footprintOffset(size);
        for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) taken.add(key(best.x + o + dx, best.y + o + dy));
        controllers.push({ block, x: best.x, y: best.y, targets: mine.map((i) => targets[i]) });
      }
      if (uncovered.size === 0) return { switchTile: { x: sw.x, y: sw.y }, controllers };
    }
  }
  return null;
}

/** An extra building added to the schematic (switch, toggle controllers). */
export interface ExtraTile {
  block: string;
  x: number;
  y: number;
  size: number;
  config: Uint8Array | null;
}

/** Shifts everything so the schematic starts at (0,0) and builds the tile list. */
export function buildTiles(
  displays: LayoutDisplay[],
  workers: (WorkerPlacement & { config: Uint8Array })[],
  processor: ProcessorType,
  coolant: CoolantTile[] = [],
  extra: ExtraTile[] = [],
): { tiles: SchematicTile[]; width: number; height: number } {
  const psize = PROCESSORS[processor].size;
  const boxes = [
    ...displays.map((d) => ({ x: d.x + footprintOffset(d.size), y: d.y + footprintOffset(d.size), size: d.size })),
    ...workers.map((w) => ({ x: w.x + footprintOffset(psize), y: w.y + footprintOffset(psize), size: psize })),
    ...coolant.map((c) => ({ x: c.x, y: c.y, size: 1 })),
    ...extra.map((e) => ({ x: e.x + footprintOffset(e.size), y: e.y + footprintOffset(e.size), size: e.size })),
  ];
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const width = Math.max(...boxes.map((b) => b.x + b.size)) - minX;
  const height = Math.max(...boxes.map((b) => b.y + b.size)) - minY;
  if (width > MAX_SCHEMATIC_SIZE || height > MAX_SCHEMATIC_SIZE) {
    throw new Error(`Schematic would be ${width}x${height}; Mindustry only loads schematics up to ${MAX_SCHEMATIC_SIZE}x${MAX_SCHEMATIC_SIZE}.`);
  }
  const tiles: SchematicTile[] = [
    ...displays.map((d) => ({ block: d.block, x: d.x - minX, y: d.y - minY, config: null, rotation: 0 })),
    ...workers.map((w) => ({ block: processor, x: w.x - minX, y: w.y - minY, config: w.config, rotation: 0 })),
    ...coolant.map((c) => ({ block: c.block, x: c.x - minX, y: c.y - minY, config: null, rotation: c.rotation })),
    ...extra.map((e) => ({ block: e.block, x: e.x - minX, y: e.y - minY, config: e.config, rotation: 0 })),
  ];
  return { tiles, width, height };
}
