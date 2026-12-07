import type { GameVersion } from './limits.js';

// Hyper processors need cryofluid (ConsumeLiquid 0.08/tick) and stop completely without it, but blocks only pass
// liquid to their neighbours. Hyper workers are therefore placed in a comb below the displays: every processor
// touches a 1-tile lane of liquid routers, the lanes hang from a one-way conduit trunk along the bottom edge, and
// one inlet router sticks out of the middle of that edge.

export interface CoolantTile {
  block: 'liquid-router' | 'conduit';
  x: number;
  y: number;
  /** 0 = right, 2 = left (conduits only). */
  rotation: number;
}

export interface CoolantLayout {
  tiles: CoolantTile[];
  /** The router where the player connects the cryofluid supply. */
  inlet: { x: number; y: number };
}

export const HYPER_COOLANT_PER_SECOND = 0.08 * 60;
export const CRYOFLUID_MIXER_PER_SECOND = 12;
export const HYPER_COOLING_NOTE =
  'Hyper processors stop without cryofluid (4.8/s each). They are placed below the display with liquid routers between them; connect your supply to the router sticking out of the bottom edge.';
export const COOLANT_REQUIREMENTS: Record<CoolantTile['block'], Record<string, number>> = {
  'liquid-router': { graphite: 4, metaglass: 2 },
  conduit: { metaglass: 1 },
};

/** Liquid capacities per version (v146 / v8 Blocks.java; processors default to 10 or 10 x consumption per second). */
const LIQUID: Record<GameVersion, { router: number; conduit: number; processor: number }> = {
  v7: { router: 20, conduit: 10, processor: 10 },
  v8: { router: 120, conduit: 20, processor: 48 },
};
const USE_PER_TICK = 0.08;
const LANE_PERIOD = 7;
const HYPER_SIZE = 3;

/** Deepest comb (in processor rows) whose lanes stay cooled when the inlet is fed; v7 routers hold far less. */
export const MAX_COOLED_ROWS: Record<GameVersion, number> = { v7: 8, v8: 13 };

export interface HyperSlot {
  /** Origin tile of a 3x3 processor. */
  x: number;
  y: number;
}

/**
 * Candidate processor origins in the comb under the displays (`minY` is the lowest display tile).
 * Lanes sit at `laneX + 7k`; each gap holds two processor columns, each touching one lane.
 */
export function hyperSlots(laneX: number, minY: number, rows: number, lanesEachSide: number): HyperSlot[] {
  const slots: HyperSlot[] = [];
  for (let k = -lanesEachSide; k < lanesEachSide; k++) {
    const lane = laneX + k * LANE_PERIOD;
    for (let row = 0; row < rows; row++) {
      const y = minY - 2 - row * HYPER_SIZE;
      slots.push({ x: lane + 2, y }, { x: lane + 5, y });
    }
  }
  return slots;
}

/** Lane that a processor placed by `hyperSlots` touches. */
function laneOf(p: HyperSlot, laneX: number): number {
  return (((p.x - 2 - laneX) % LANE_PERIOD) + LANE_PERIOD) % LANE_PERIOD === 0 ? p.x - 2 : p.x + 2;
}

export function buildCoolant(processors: HyperSlot[], laneX: number): CoolantLayout {
  const bottom = Math.min(...processors.map((p) => p.y - 1));
  const trunkY = bottom - 1;
  const laneTop = new Map<number, number>();
  for (const p of processors) {
    const lane = laneOf(p, laneX);
    laneTop.set(lane, Math.max(laneTop.get(lane) ?? -Infinity, p.y + 1));
  }
  const lanes = [...laneTop.keys()].sort((a, b) => a - b);
  const inletLane = lanes.reduce((best, l) => (Math.abs(l - laneX) < Math.abs(best - laneX) ? l : best), lanes[0]);

  const tiles: CoolantTile[] = [];
  for (const [lane, top] of laneTop) for (let y = trunkY + 1; y <= top; y++) tiles.push({ block: 'liquid-router', x: lane, y, rotation: 0 });
  const laneSet = new Set(lanes);
  for (let x = lanes[0]; x <= lanes[lanes.length - 1]; x++) {
    if (laneSet.has(x)) tiles.push({ block: 'liquid-router', x, y: trunkY, rotation: 0 });
    // One-way trunk: conduits never push liquid back towards the inlet.
    else tiles.push({ block: 'conduit', x, y: trunkY, rotation: x > inletLane ? 0 : 2 });
  }
  const inlet = { x: inletLane, y: trunkY - 1 };
  tiles.push({ block: 'liquid-router', x: inlet.x, y: inlet.y, rotation: 0 });
  return { tiles, inlet };
}

interface LiquidBuilding {
  kind: 'router' | 'conduit' | 'processor';
  cap: number;
  amount: number;
  neighbours: LiquidBuilding[];
  front: LiquidBuilding | null;
  dump: number;
  efficiency: number;
}

/**
 * Steady-state cooling of every processor when the inlet is fed by a full conduit, following Mindustry's
 * dumpLiquid (routers), moveLiquidForward (conduits) and ConsumeLiquid rules. Returns the mean efficiency
 * of each processor over the last ticks (1 = always cooled).
 */
export function simulateCooling(version: GameVersion, processors: HyperSlot[], coolant: CoolantLayout, ticks = 6000): number[] {
  const caps = LIQUID[version];
  const grid = new Map<string, LiquidBuilding>();
  const key = (x: number, y: number) => `${x},${y}`;
  const make = (kind: LiquidBuilding['kind'], cap: number): LiquidBuilding => ({
    kind,
    cap,
    amount: 0,
    neighbours: [],
    front: null,
    dump: 0,
    efficiency: 0,
  });
  const footprints = new Map<LiquidBuilding, [number, number][]>();
  const procs = processors.map((p) => {
    const b = make('processor', caps.processor);
    const tiles: [number, number][] = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) tiles.push([p.x + dx, p.y + dy]);
    footprints.set(b, tiles);
    return b;
  });
  const pipes = coolant.tiles.map((t) => {
    const b = make(t.block === 'conduit' ? 'conduit' : 'router', t.block === 'conduit' ? caps.conduit : caps.router);
    footprints.set(b, [[t.x, t.y]]);
    return b;
  });
  for (const [b, tiles] of footprints) for (const [x, y] of tiles) grid.set(key(x, y), b);
  for (const [b, tiles] of footprints) {
    const set = new Set<LiquidBuilding>();
    for (const [x, y] of tiles) {
      for (const [dx, dy] of [
        [1, 0],
        [0, 1],
        [-1, 0],
        [0, -1],
      ]) {
        const o = grid.get(key(x + dx, y + dy));
        if (o && o !== b) set.add(o);
      }
    }
    b.neighbours = [...set];
  }
  coolant.tiles.forEach((t, i) => {
    if (t.block === 'conduit') pipes[i].front = grid.get(key(t.x + (t.rotation === 0 ? 1 : -1), t.y)) ?? null;
  });
  const accepts = (to: LiquidBuilding, from: LiquidBuilding) => to.kind !== 'conduit' || to.front !== from;
  const inlet = grid.get(key(coolant.inlet.x, coolant.inlet.y))!;
  const order = [...pipes, ...procs];
  const sampleFrom = ticks - 600;
  const totals = new Map<LiquidBuilding, number>();

  for (let t = 0; t < ticks; t++) {
    // Supply: a full conduit pointing into the inlet.
    inlet.amount += Math.min(Math.max(0, Math.min(1, 1 - inlet.amount / inlet.cap)) * caps.conduit, inlet.cap - inlet.amount);
    for (const b of order) {
      if (b.kind === 'router') {
        if (b.amount <= 0.0001) continue;
        const n = b.neighbours.length;
        const start = b.dump;
        for (let i = 0; i < n; i++) {
          b.dump = (b.dump + 1) % n;
          const o = b.neighbours[(i + start) % n];
          const of = o.amount / o.cap;
          const f = b.amount / b.cap;
          if (of < f && accepts(o, b)) {
            const flow = Math.min(o.cap - o.amount, ((f - of) * b.cap) / 2);
            o.amount += flow;
            b.amount -= flow;
          }
        }
      } else if (b.kind === 'conduit') {
        const o = b.front;
        if (!o || b.amount <= 0.0001) continue;
        const of = o.amount / o.cap;
        const f = b.amount / b.cap;
        const flow = Math.min(Math.max(0, Math.min(1, f - of)) * b.cap, b.amount, o.cap - o.amount);
        if (flow > 0 && accepts(o, b)) {
          o.amount += flow;
          b.amount -= flow;
        }
      } else {
        b.efficiency = Math.min(b.amount / USE_PER_TICK, 1);
        b.amount -= USE_PER_TICK * b.efficiency;
        if (t >= sampleFrom) totals.set(b, (totals.get(b) ?? 0) + b.efficiency);
      }
    }
  }
  return procs.map((p) => (totals.get(p) ?? 0) / (ticks - sampleFrom));
}
