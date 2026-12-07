import type { ConvertOptions } from './options.js';
import { parseOptions } from './options.js';
import type { FrameSet } from './frames.js';
import { computeGeometry } from './geometry.js';
import type { DisplayGeometry } from './geometry.js';
import { colorDistance, flattenFrame, parseHexColor, quantize } from './quantize.js';
import { buildNearMatrix } from './encode.js';
import type { EncodeContext } from './encode.js';
import { generateProgram, planWorkers } from './planner.js';
import type { PlanParams, PlannedWorker } from './planner.js';
import { buildTiles, layoutDisplays, layoutToggle, layoutWorkers, SWITCH_REQUIREMENTS } from './layout.js';
import type { ExtraTile, LayoutDisplay, WorkerPlacement } from './layout.js';
import { processorConfig, toBase64, writeSchematic } from './msch.js';
import type { LogicLink } from './msch.js';
import { generateToggleController } from './mlog.js';
import {
  COPYABLE_SCHEMATIC_SIZE,
  DISPLAYS,
  MAX_DISPLAY_BUFFER,
  MAX_GRAPHICS_BUFFER,
  PROCESSORS,
  TICKS_PER_SECOND,
  WORLD_MAX_IPT,
} from './limits.js';
import { Vm, VmBuilding, VmDisplay } from './vm.js';
import { COOLANT_REQUIREMENTS, CRYOFLUID_MIXER_PER_SECOND, HYPER_COOLANT_PER_SECOND, simulateCooling } from './cooling.js';
import type { CoolantTile } from './cooling.js';
import type { ProcessorType } from './limits.js';

export type ProgressStage = 'quantize' | 'plan' | 'layout' | 'write';
export type ProgressCallback = (stage: ProgressStage, fraction: number) => void;

export interface ConvertStats {
  frames: number;
  sourceFrames: number;
  colors: number;
  imageWidth: number;
  imageHeight: number;
  displays: number;
  processors: number;
  processorType: string;
  schematicWidth: number;
  schematicHeight: number;
  totalInstructions: number;
  totalRects: number;
  loopMs: number;
  targetFps: number;
  /** Estimated playback speed if the slowest processor is the bottleneck. */
  estimatedFps: number;
  /** Time until every processor has drawn the first frame in full after being placed. */
  startupMs: number;
  /** Hyper processors that the cooling simulation could not keep supplied from the single inlet. */
  uncooledProcessors: number;
  /** Whether the schematic has an in-game on/off switch. */
  toggle: boolean;
  realtime: boolean;
  batchSize: number;
  buildCost: Record<string, number>;
  schematicBytes: number;
}

export interface ConvertResult {
  schematic: Uint8Array;
  base64: string;
  stats: ConvertStats;
  warnings: string[];
  /**
   * v7 only: in the worst case (every processor flushing in the same tick) a display's queue could
   * overflow and drop a batch. Use `simulate` to see whether it happens at 60 fps.
   */
  overflowRisk: boolean;
  palette: number[];
  /** Data needed to simulate the result. */
  build: BuildArtifacts;
}

export interface BuildArtifacts {
  options: ConvertOptions;
  geometry: DisplayGeometry;
  displays: LayoutDisplay[];
  workers: (WorkerPlacement & { code: string; cellIndex: number })[];
  delays: number[];
  /** Quantized frames as 0xRRGGBB (image space). */
  expected: Uint32Array[];
  toggle: ToggleBuild | null;
}

export interface ToggleBuild {
  switchTile: { x: number; y: number };
  controllers: { block: ProcessorType; x: number; y: number; code: string; links: LogicLink[] }[];
}

/** Where world processors can be placed; anywhere else only the displays of the schematic get built. */
export function worldProcessorNote(version: 'v7' | 'v8'): string {
  return version === 'v8'
    ? 'World processors can only be placed in the map editor, or in a game with the "Allow Editing World Processors" rule on (Custom game → Rules → Resources & Building). Sandbox alone is not enough: only the displays would be built.'
    : 'World processors can only be placed in the map editor (v7). In any other game, sandbox included, only the displays would be built.';
}

export function validateOptions(options: ConvertOptions): string[] {
  const errors: string[] = [];
  if (!DISPLAYS[options.displayType].versions.includes(options.gameVersion)) {
    errors.push(`${options.displayType} is only available in ${DISPLAYS[options.displayType].versions.join('/')}.`);
  }
  if (options.encoding === 'rom' && options.gameVersion !== 'v8') errors.push('ROM encoding needs v8 (reading characters from strings).');
  return errors;
}

/** Converts frames (already resized to the geometry's image size) into a schematic. */
export function convert(frameSet: FrameSet, optionsInput: unknown, onProgress?: ProgressCallback): ConvertResult {
  const options = parseOptions(optionsInput);
  const errors = validateOptions(options);
  if (errors.length) throw new Error(errors.join(' '));
  const geometry = computeGeometry(options);
  if (frameSet.width !== geometry.imageWidth || frameSet.height !== geometry.imageHeight) {
    throw new Error(`Frames are ${frameSet.width}x${frameSet.height} but the displays need ${geometry.imageWidth}x${geometry.imageHeight}.`);
  }
  if (frameSet.frames.length === 0) throw new Error('No frames to convert.');
  const warnings: string[] = [];

  onProgress?.('quantize', 0);
  const background = parseHexColor(options.background);
  const flat = frameSet.frames.map((f) => flattenFrame(f.data, background));
  const q = quantize(flat, geometry.imageWidth, {
    colors: options.colors,
    dither: options.dither,
    ditherStrength: options.ditherStrength,
    background,
  });

  // Merge consecutive identical frames into one longer frame.
  const indexed: Uint8Array[] = [];
  const delays: number[] = [];
  for (let i = 0; i < q.indexed.length; i++) {
    const prev = indexed[indexed.length - 1];
    if (prev && equalBytes(prev, q.indexed[i])) delays[delays.length - 1] += frameSet.frames[i].delayMs;
    else {
      indexed.push(q.indexed[i]);
      delays.push(frameSet.frames[i].delayMs);
    }
  }
  if (options.encoding === 'rom') roundDelaysInPlace(delays);
  onProgress?.('quantize', 1);

  const keyframes = new Set<number>([0]);
  if (options.keyframeInterval > 0) for (let k = options.keyframeInterval; k < indexed.length; k += options.keyframeInterval) keyframes.add(k);
  const ctx: EncodeContext = {
    indexed,
    imageWidth: geometry.imageWidth,
    paletteSize: q.palette.length,
    keyframes,
    near: buildNearMatrix(q.palette, options.deltaThreshold, colorDistance),
  };

  const spec = PROCESSORS[options.processor];
  const world = spec.privileged;
  const ipt = world ? Math.min(options.worldIpt, WORLD_MAX_IPT[options.gameVersion]) : spec.instructionsPerTick;
  const maxWorkers = world ? 2000 : 1500;

  // v7 drops a whole drawflush if the display queue would overflow, and workers flush in lockstep,
  // so the batch size shrinks as more workers share a display. v8 workers throttle on @bufferSize instead.
  let batchSize = MAX_GRAPHICS_BUFFER - 6;
  let workers: PlannedWorker[] = [];
  let planParams: PlanParams | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    planParams = {
      encoding: options.encoding,
      ips: ipt * TICKS_PER_SECOND,
      realtime: options.realtime,
      maxWorkers,
      codegen: {
        version: options.gameVersion,
        palette: q.palette,
        delays,
        scale: geometry.pixelScale,
        batchSize,
        world: world ? { rate: ipt, dx: 0, dy: 0 } : null,
        maxEntries: 16,
        toggle: options.toggle,
      },
      onProgress: (done, total) => onProgress?.('plan', (attempt === 0 ? 0 : 0.5) + (done / total) * (attempt === 0 ? 1 : 0.5)),
    };
    workers = planWorkers(ctx, geometry, planParams);
    if (options.gameVersion === 'v8') break;
    const perDisplay = Math.max(...geometry.cells.map((c) => workers.filter((w) => w.cell.index === c.index).length));
    const safe = Math.max(8, Math.min(MAX_GRAPHICS_BUFFER - 6, Math.floor((MAX_DISPLAY_BUFFER - 24) / perDisplay)));
    if (safe >= batchSize) break;
    batchSize = safe;
  }

  let overflowRisk = false;
  if (options.gameVersion === 'v7') {
    const perDisplay = Math.max(...geometry.cells.map((c) => workers.filter((w) => w.cell.index === c.index).length));
    overflowRisk = perDisplay * Math.max(batchSize, ipt) > MAX_DISPLAY_BUFFER;
  }

  onProgress?.('layout', 0);
  const displays = layoutDisplays(geometry, options.displayType, options.tileWidth, options.tileHeight);
  const { workers: placements, coolant } = layoutWorkers(
    displays,
    workers.map((w) => w.cell.index),
    options.processor,
    options.gameVersion,
  );
  const finalWorkers = workers.map((w, i) => {
    const p = placements[i];
    let code = w.program.code;
    if (world && planParams) {
      // World processors locate their display with getblock; the offset is only known after layout.
      const params = { ...planParams, codegen: { ...planParams.codegen, world: { rate: ipt, dx: p.displayOffset!.dx, dy: p.displayOffset!.dy } } };
      code = generateProgram(w.cell, w.encoding, params).code;
    }
    return { ...p, code, cellIndex: w.cell.index, config: processorConfig(code, p.link ? [p.link] : []) };
  });
  let toggle: ToggleBuild | null = null;
  if (options.toggle) {
    toggle = buildToggle(displays, placements, options.processor, coolant?.tiles ?? []);
    if (!toggle) warnings.push('There was no room for the in-game on/off switch, so it was left out.');
  }
  onProgress?.('layout', 1);

  onProgress?.('write', 0);
  const extra: ExtraTile[] = toggle
    ? [
        { block: 'switch', ...toggle.switchTile, size: 1, config: null },
        ...toggle.controllers.map((c) => ({ block: c.block, x: c.x, y: c.y, size: PROCESSORS[c.block].size, config: processorConfig(c.code, c.links) })),
      ]
    : [];
  const { tiles, width, height } = buildTiles(displays, finalWorkers, options.processor, coolant?.tiles, extra);
  const description = options.description || `Generated by GifToLogic: ${indexed.length} frames, ${q.palette.length} colours.`;
  const schematic = writeSchematic({ width, height, tags: { name: options.name, description }, tiles });
  onProgress?.('write', 1);

  if (width > COPYABLE_SCHEMATIC_SIZE || height > COPYABLE_SCHEMATIC_SIZE) {
    warnings.push(`The schematic is ${width}x${height}; it can be pasted, but in-game copy is limited to ${COPYABLE_SCHEMATIC_SIZE}x${COPYABLE_SCHEMATIC_SIZE}.`);
  }
  if (world) warnings.push(worldProcessorNote(options.gameVersion));
  let uncooled = 0;
  if (coolant) {
    const perSecond = workers.length * HYPER_COOLANT_PER_SECOND;
    warnings.push(
      `Cooling: connect cryofluid to the liquid router sticking out of the bottom edge. ${workers.length} hyper processors use ${Math.round(perSecond)}/s ` +
        `(about ${Math.ceil(perSecond / CRYOFLUID_MIXER_PER_SECOND)} cryofluid mixers); without it they stop drawing.`,
    );
    uncooled = simulateCooling(options.gameVersion, placements, coolant).filter((e) => e < 0.99).length;
    if (uncooled > 0) {
      warnings.push(
        `In simulation, ${uncooled} of ${workers.length} hyper processors don't get enough cryofluid through a single inlet. ` +
          'Also feed some of the liquid routers along the bottom edge, or use fewer processors (lower resolution, fewer colours).',
      );
    }
  }
  const overBudget = workers.filter((w) => w.overBudget).length;
  if (overBudget > 0) warnings.push(`${overBudget} processors cannot keep up with the frame rate even with the smallest region; playback will lag.`);

  const loopMs = delays.reduce((a, b) => a + b, 0);
  const ips = ipt * TICKS_PER_SECOND;
  const slowestLoopMs = Math.max(...workers.map((w) => (w.program.loopCost / ips) * 1000));
  const effectiveLoopMs = Math.max(loopMs, slowestLoopMs);
  const keepsUp = workers.every((w) => w.program.steps.every((s) => s.cost <= (ips * s.budgetMs) / 1000));
  if (!options.realtime && slowestLoopMs > loopMs * 1.05) {
    warnings.push(`Processors need ${(slowestLoopMs / 1000).toFixed(1)}s to draw one loop of ${(loopMs / 1000).toFixed(1)}s; playback will be slower than the source.`);
  }
  if (options.keyframeInterval === 0 && indexed.length > 1) {
    warnings.push(
      'No periodic keyframes: if a display loses its image (reload, rebuilt, or off-screen for long), it stays glitched until the processors restart. Set a keyframe interval to self-heal.',
    );
  }

  const buildCost: Record<string, number> = {};
  const addCost = (req: Record<string, number>, n: number) => {
    for (const [k, v] of Object.entries(req)) buildCost[k] = (buildCost[k] ?? 0) + v * n;
  };
  addCost(DISPLAYS[options.displayType].requirements, displays.length);
  addCost(spec.requirements, workers.length);
  for (const t of coolant?.tiles ?? []) addCost(COOLANT_REQUIREMENTS[t.block], 1);
  if (toggle) {
    addCost(SWITCH_REQUIREMENTS, 1);
    for (const c of toggle.controllers) addCost(PROCESSORS[c.block].requirements, 1);
  }

  let totalRects = 0;
  for (const w of workers) for (const f of w.encoding.loop) for (const r of f.runs) totalRects += r.rects.length;

  const expected = indexed.map((ix) => {
    const out = new Uint32Array(ix.length);
    for (let i = 0; i < ix.length; i++) out[i] = q.palette[ix[i]];
    return out;
  });

  return {
    schematic,
    base64: toBase64(schematic),
    warnings,
    overflowRisk,
    palette: q.palette,
    stats: {
      frames: indexed.length,
      sourceFrames: frameSet.frames.length,
      colors: q.palette.length,
      imageWidth: geometry.imageWidth,
      imageHeight: geometry.imageHeight,
      displays: displays.length,
      processors: workers.length,
      processorType: options.processor,
      schematicWidth: width,
      schematicHeight: height,
      totalInstructions: workers.reduce((a, w) => a + w.program.lines, 0),
      totalRects,
      loopMs,
      targetFps: (indexed.length / loopMs) * 1000,
      estimatedFps: (indexed.length / effectiveLoopMs) * 1000,
      startupMs: Math.max(...workers.map((w) => (w.program.entryCost / ips) * 1000)),
      uncooledProcessors: uncooled,
      toggle: toggle !== null,
      realtime: keepsUp,
      batchSize,
      buildCost,
      schematicBytes: schematic.length,
    },
    build: {
      options,
      geometry,
      displays,
      workers: finalWorkers.map(({ config: _config, ...w }) => w),
      delays,
      expected,
      toggle,
    },
  };
}

/** Places the switch and controllers; they control every display building the workers draw to (and sense). */
function buildToggle(
  displays: LayoutDisplay[],
  placements: WorkerPlacement[],
  processor: ProcessorType,
  coolant: CoolantTile[],
): ToggleBuild | null {
  const targets = [
    ...new Set(
      placements.map((p) =>
        p.link
          ? displays.find((d) => d.x === p.x + p.link!.x && d.y === p.y + p.link!.y)!
          : displays.find((d) => d.x === p.x + p.displayOffset!.dx && d.y === p.y + p.displayOffset!.dy)!,
      ),
    ),
  ];
  const layout = layoutToggle(displays, targets, placements, processor, coolant);
  if (!layout) return null;
  const sw = layout.switchTile;
  return {
    switchTile: sw,
    controllers: layout.controllers.map((c) => {
      if (PROCESSORS[c.block].privileged) {
        const code = generateToggleController(
          { dx: sw.x - c.x, dy: sw.y - c.y },
          c.targets.map((t) => ({ dx: t.x - c.x, dy: t.y - c.y })),
        );
        return { block: c.block, x: c.x, y: c.y, code, links: [] };
      }
      const links: LogicLink[] = [
        { name: 'switch1', x: sw.x - c.x, y: sw.y - c.y },
        ...c.targets.map((t, i) => ({ name: `display${i + 1}`, x: t.x - c.x, y: t.y - c.y })),
      ];
      const code = generateToggleController(
        'switch1',
        c.targets.map((_, i) => `display${i + 1}`),
      );
      return { block: c.block, x: c.x, y: c.y, code, links };
    }),
  };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Rounds delays to whole ms while keeping the running total accurate (ROM stores integer delays). */
function roundDelaysInPlace(delays: number[]): void {
  let exact = 0;
  let rounded = 0;
  for (let i = 0; i < delays.length; i++) {
    exact += delays[i];
    const target = Math.round(exact);
    delays[i] = Math.max(1, target - rounded);
    rounded += delays[i];
  }
}

export interface SimulationResult {
  /** Display content sampled at the end of each frame, mapped back to image pixels (0xRRGGBB, -1 = undrawn). */
  frames: Int32Array[];
  /** Fraction of sampled pixels that matched the expected quantized frame. */
  accuracy: number[];
  dropped: number;
  instructions: number;
}

/**
 * Runs the generated processors in the VM for `loops` animation loops and samples every frame.
 * `fast` gives every processor a huge instruction budget to check correctness independently of timing.
 * `warmupMs` runs that long (rounded up to whole loops) before sampling, e.g. to skip the first full draw.
 */
export function simulate(
  build: BuildArtifacts,
  opts: { loops?: number; fast?: boolean; startTimeMs?: number; warmupMs?: number; switchOff?: { fromMs: number; toMs?: number } } = {},
): SimulationResult {
  const { options, geometry } = build;
  const vm = new Vm(options.gameVersion);
  const spec = PROCESSORS[options.processor];
  const cellDisplays = geometry.cells.map((c) => new VmDisplay(c.pixelWidth, c.pixelHeight));
  // Every display block (each tile of a tile display) is its own building, merged tiles share one picture.
  for (const d of build.displays) {
    const building = new VmBuilding(cellDisplays[d.cellIndex]);
    const size = d.size;
    const off = -Math.floor((size - 1) / 2);
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) vm.addBlock(d.x + off + dx, d.y + off + dy, building);
  }
  const resolveLinks = (x: number, y: number, links: LogicLink[]) => {
    const out: Record<string, VmBuilding> = {};
    for (const l of links) {
      const b = vm.blockAt(x + l.x, y + l.y);
      if (!b) throw new Error(`Link ${l.name} of the processor at ${x},${y} points at nothing.`);
      out[l.name] = b;
    }
    return out;
  };
  const switchBlock = new VmBuilding();
  if (build.toggle) {
    vm.addBlock(build.toggle.switchTile.x, build.toggle.switchTile.y, switchBlock);
    for (const c of build.toggle.controllers) {
      const cs = PROCESSORS[c.block];
      // Controllers run at their real rate even in fast mode: they never wait, so a huge budget would only waste time.
      vm.addProcessor({ code: c.code, ipt: cs.instructionsPerTick, privileged: cs.privileged, tileX: c.x, tileY: c.y, links: resolveLinks(c.x, c.y, c.links) });
    }
  }
  for (const w of build.workers) {
    vm.addProcessor({
      code: w.code,
      ipt: opts.fast ? 100_000 : spec.instructionsPerTick,
      fixedIpt: opts.fast,
      privileged: spec.privileged,
      tileX: w.x,
      tileY: w.y,
      links: resolveLinks(w.x, w.y, w.link ? [w.link] : []),
    });
  }

  const loops = opts.loops ?? 1;
  const startTick = Math.round(((opts.startTimeMs ?? 0) / 1000) * TICKS_PER_SECOND);
  vm.tick = startTick;
  const cum = [0];
  for (const d of build.delays) cum.push(cum[cum.length - 1] + d);
  const total = cum[cum.length - 1];
  const loopStart = Math.floor((opts.startTimeMs ?? 0) / total) * total;
  const skipLoops = Math.ceil((opts.warmupMs ?? 0) / total);

  const frames: Int32Array[] = [];
  const accuracy: number[] = [];
  for (let loop = skipLoops; loop < skipLoops + loops; loop++) {
    for (let k = 0; k < build.delays.length; k++) {
      const frameEndMs = loopStart + loop * total + cum[k + 1];
      if (frameEndMs <= (opts.startTimeMs ?? 0)) continue;
      // Run every tick whose @time is before the next frame starts.
      while ((vm.tick / TICKS_PER_SECOND) * 1000 < frameEndMs) {
        if (opts.switchOff) {
          const t = (vm.tick / TICKS_PER_SECOND) * 1000;
          switchBlock.enabled = !(t >= opts.switchOff.fromMs && t < (opts.switchOff.toMs ?? Infinity));
        }
        vm.step(cellDisplays);
      }
      const sampled = sampleImage(geometry, cellDisplays);
      frames.push(sampled);
      const exp = build.expected[k];
      let match = 0;
      for (let i = 0; i < exp.length; i++) if (sampled[i] === exp[i]) match++;
      accuracy.push(match / exp.length);
    }
  }
  return {
    frames,
    accuracy,
    dropped: cellDisplays.reduce((a, d) => a + d.dropped, 0),
    instructions: vm.processors.reduce((a, p) => a + p.executed, 0),
  };
}

function sampleImage(geometry: DisplayGeometry, displays: VmDisplay[]): Int32Array {
  const out = new Int32Array(geometry.imageWidth * geometry.imageHeight);
  const s = geometry.pixelScale;
  for (const cell of geometry.cells) {
    const d = displays[cell.index];
    for (let y = 0; y < cell.region.h; y++) {
      for (let x = 0; x < cell.region.w; x++) {
        const dx = cell.offsetX + x * s;
        const dy = cell.offsetY + (cell.region.h - 1 - y) * s;
        out[(cell.region.y + y) * geometry.imageWidth + cell.region.x + x] = d.get(dx, dy);
      }
    }
  }
  return out;
}
