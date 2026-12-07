import { describe, expect, it } from 'vitest';
import { Schematic, Tile } from 'msch';
import { computeGeometry, convert, parseOptions, readProcessorConfig, readSchematic, simulate, fromBase64, MAX_INSTRUCTIONS, MAX_GRAPHICS_BUFFER } from '../src/index.js';
import type { ConvertOptionsInput } from '../src/index.js';
import { animation } from './fixtures.js';

function convertAnimation(options: ConvertOptionsInput, frames = 8, delayMs = 100) {
  let size: [number, number] = [8, 8];
  try {
    const g = computeGeometry(parseOptions(options));
    size = [g.imageWidth, g.imageHeight];
  } catch {
    // Let convert() report invalid options.
  }
  return convert(animation(size[0], size[1], frames, delayMs), options);
}

/** Checks every sampled frame; realistic runs skip the first loop, whose start-up frame is not time-budgeted. */
function expectExact(result: ReturnType<typeof convert>, opts: Parameters<typeof simulate>[1]) {
  const sim = simulate(result.build, opts);
  expect(sim.dropped).toBe(0);
  const skip = opts?.fast ? 0 : result.build.delays.length;
  expect(sim.accuracy.length).toBeGreaterThan(skip);
  sim.accuracy.slice(skip).forEach((a, k) => expect(a, `frame ${k + skip}`).toBe(1));
  return sim;
}

describe('convert + simulate', () => {
  it('v7 micro processors on a logic display draw every frame exactly', () => {
    const result = convertAnimation({ gameVersion: 'v7', displayType: 'logic-display', pixelScale: 4, processor: 'micro-processor' });
    expect(result.stats.processors).toBeGreaterThan(1);
    for (const w of result.build.workers) expect(w.code.split('\n').length).toBeLessThanOrEqual(MAX_INSTRUCTIONS);
    expectExact(result, { fast: true, loops: 2 });
    // With real instruction rates the planner splits work so every frame is finished in time.
    expect(result.stats.realtime).toBe(true);
    expectExact(result, { loops: 2 });
  });

  it('starts mid-animation from the latest keyframe', () => {
    const result = convertAnimation({ gameVersion: 'v7', displayType: 'logic-display', pixelScale: 4, keyframeInterval: 3 }, 10);
    const sim = simulate(result.build, { fast: true, startTimeMs: 550 });
    expect(sim.accuracy.length).toBeGreaterThan(0);
    sim.accuracy.forEach((a) => expect(a).toBe(1));
  });

  it('v7 shrinks draw batches when many processors share a display', () => {
    const result = convertAnimation({ gameVersion: 'v7', displayType: 'large-logic-display', pixelScale: 4, processor: 'micro-processor' }, 6, 50);
    expect(result.stats.batchSize).toBeLessThan(MAX_GRAPHICS_BUFFER - 6);
    expectExact(result, { loops: 2 });
  });

  it('v8 tile display with throttled flushes', () => {
    const result = convertAnimation({ gameVersion: 'v8', displayType: 'tile-logic-display', tileWidth: 3, tileHeight: 2, pixelScale: 3 });
    expect(result.build.displays).toHaveLength(6);
    expect(result.build.workers[0].code).toContain('@bufferSize');
    expectExact(result, { loops: 2 });
  });

  it('v8 ROM encoding decodes string data', () => {
    const result = convertAnimation({ gameVersion: 'v8', displayType: 'logic-display', pixelScale: 4, encoding: 'rom', realtime: false }, 6);
    expect(result.build.workers[0].code).toContain('read c rom i');
    expectExact(result, { fast: true, loops: 2 });
  });

  it('world processors locate the display with getblock', () => {
    for (const gameVersion of ['v7', 'v8'] as const) {
      const result = convertAnimation({ gameVersion, displayType: 'logic-display', pixelScale: 2, processor: 'world-processor', worldIpt: 200 });
      expect(result.build.workers.every((w) => w.link === null)).toBe(true);
      expectExact(result, { loops: 2 });
    }
  });

  it('display grids split the image between displays', () => {
    const result = convertAnimation({ gameVersion: 'v7', displayType: 'logic-display', displayColumns: 2, displayRows: 2, pixelScale: 8, processor: 'logic-processor' });
    expect(result.stats.displays).toBe(4);
    expectExact(result, { fast: true });
  });

  it('hyper processors are fed by a cryofluid network with one inlet on the bottom edge', () => {
    for (const gameVersion of ['v7', 'v8'] as const) {
      const result = convertAnimation({ gameVersion, displayType: 'large-logic-display', pixelScale: 1, colors: 32, processor: 'hyper-processor' }, 8, 50);
      expect(result.stats.processors).toBeGreaterThan(4);
      const s = readSchematic(result.schematic);
      const routers = new Set(s.tiles.filter((t) => t.block === 'liquid-router').map((t) => `${t.x},${t.y}`));
      for (const p of s.tiles.filter((t) => t.block === 'hyper-processor')) {
        const touches = [-1, 0, 1].some((d) => routers.has(`${p.x - 2},${p.y + d}`) || routers.has(`${p.x + 2},${p.y + d}`));
        expect(touches, `processor at ${p.x},${p.y}`).toBe(true);
      }
      expect(s.tiles.filter((t) => t.y === 0)).toEqual([expect.objectContaining({ block: 'liquid-router' })]);
      expect(result.stats.uncooledProcessors).toBe(0);
      expect(result.stats.buildCost.graphite).toBeGreaterThan(0);
      // v7 drops some batches when this many fast processors share one display (warned about separately).
      if (gameVersion === 'v8') expectExact(result, { loops: 2 });
    }
  });

  it('rejects options that do not exist in the chosen version', () => {
    expect(() => convertAnimation({ gameVersion: 'v7', displayType: 'tile-logic-display' })).toThrow(/v8/);
    expect(() => convertAnimation({ gameVersion: 'v7', encoding: 'rom' })).toThrow(/v8/);
  });
});

describe('schematic output', () => {
  it('is readable by an independent msch implementation', () => {
    const result = convertAnimation({ gameVersion: 'v7', displayType: 'logic-display', pixelScale: 4 });
    expect(result.base64.startsWith('bXNjaA')).toBe(true);
    const parsed = Schematic.read(Buffer.from(fromBase64(result.base64)));
    if (typeof parsed === 'string') throw new Error(parsed);
    expect(parsed.width).toBe(result.stats.schematicWidth);
    expect(parsed.height).toBe(result.stats.schematicHeight);
    expect(parsed.tags.name).toBe('GifToLogic');

    const tiles = Schematic.unsortTiles(parsed.tiles).filter((t): t is Tile => t !== null);
    const processors = tiles.filter((t) => t.name === 'micro-processor');
    expect(processors).toHaveLength(result.stats.processors);
    expect(tiles.filter((t) => t.name === 'logic-display')).toHaveLength(1);

    const display = tiles.find((t) => t.name === 'logic-display')!;
    for (const p of processors) {
      const { code, links } = Tile.decompressLogicConfig(p.config as never);
      const expected = result.build.workers.find((w) => w.code === code.join('\n'));
      expect(expected).toBeDefined();
      expect(links).toHaveLength(1);
      expect(links[0].name).toBe('display1');
      // Links are stored relative to the processor and must point at the display origin.
      expect(p.x + links[0].x).toBe(display.x);
      expect(p.y + links[0].y).toBe(display.y);
      // Micro processor range is 10 tiles plus half the display size.
      expect(Math.hypot(links[0].x, links[0].y)).toBeLessThanOrEqual(10 + 1.5);
    }
  });

  it('round-trips through the built-in reader', () => {
    const result = convertAnimation({ gameVersion: 'v8', displayType: 'tile-logic-display', tileWidth: 2, tileHeight: 2, pixelScale: 4 });
    const s = readSchematic(result.schematic);
    expect(s.tiles.filter((t) => t.block === 'tile-logic-display')).toHaveLength(4);
    const proc = s.tiles.find((t) => t.block === 'micro-processor')!;
    const { links } = readProcessorConfig(proc.config!);
    const target = s.tiles.find((t) => t.x === proc.x + links[0].x && t.y === proc.y + links[0].y);
    expect(target?.block).toBe('tile-logic-display');
    // No block overlaps another.
    const used = new Set<string>();
    for (const t of s.tiles) {
      const size = t.block === 'micro-processor' || t.block === 'tile-logic-display' ? 1 : 3;
      const off = -Math.floor((size - 1) / 2);
      for (let dy = 0; dy < size; dy++) {
        for (let dx = 0; dx < size; dx++) {
          const k = `${t.x + off + dx},${t.y + off + dy}`;
          expect(used.has(k)).toBe(false);
          used.add(k);
          expect(t.x + off + dx).toBeGreaterThanOrEqual(0);
          expect(t.y + off + dy).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });
});
