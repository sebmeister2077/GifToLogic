import type { ConvertOptions } from './options.js';
import { parseOptions } from './options.js';
import { computeGeometry } from './geometry.js';
import { validateOptions } from './convert.js';
import { DISPLAYS, MAX_INSTRUCTIONS, PROCESSORS, TICKS_PER_SECOND, WORLD_MAX_IPT } from './limits.js';

export interface StaticEstimate {
  imageWidth: number;
  imageHeight: number;
  displays: number;
  /** Draw instructions per second one processor can execute. */
  processorIps: number;
  /** Rough upper bound of rects one processor can store. */
  rectsPerProcessor: number;
  /** Frame delay in ms for fixed timing. */
  frameDelayMs: number | null;
  /** Rects per frame one processor can draw in real time (fixed timing). */
  rectsPerFramePerProcessor: number | null;
  errors: string[];
  notes: string[];
}

/** Quick, frame-independent estimate used for live hints in the UI. */
export function estimate(input: unknown): StaticEstimate {
  const options: ConvertOptions = parseOptions(input);
  const geometry = computeGeometry(options);
  const spec = PROCESSORS[options.processor];
  const ipt = spec.privileged ? Math.min(options.worldIpt, WORLD_MAX_IPT[options.gameVersion]) : spec.instructionsPerTick;
  const ips = ipt * TICKS_PER_SECOND;
  const errors = validateOptions(options);
  const notes: string[] = [];
  const delay = options.timing === 'fixed' ? 1000 / options.fps / options.speed : null;
  const romFactor = options.encoding === 'rom' ? 13 : 1;

  if (spec.privileged) notes.push('World processors can only be placed in the editor/sandbox (or with world-processor editing enabled).');
  if (options.processor === 'hyper-processor') notes.push('Hyper processors need cryofluid to run.');
  if (options.displayType === 'tile-logic-display') notes.push('Tile logic displays merge automatically when placed next to each other (v8).');
  if (options.gameVersion === 'v7' && options.displayType !== 'tile-logic-display' && options.displayColumns * options.displayRows > 1) {
    notes.push('Displays in a grid show visible borders between them.');
  }
  if (options.dither !== 'none') notes.push('Dithering creates many small rects; expect several times more processors.');
  if (options.encoding === 'rom') notes.push('ROM encoding stores ~3x more per processor but draws ~13x slower; best for world processors or long, slow clips.');

  return {
    imageWidth: geometry.imageWidth,
    imageHeight: geometry.imageHeight,
    displays: options.displayType === 'tile-logic-display' ? options.tileWidth * options.tileHeight : geometry.cells.length,
    processorIps: ips,
    rectsPerProcessor: options.encoding === 'rom' ? 3000 : MAX_INSTRUCTIONS - 30,
    frameDelayMs: delay,
    rectsPerFramePerProcessor: delay === null ? null : Math.floor((ips * delay) / 1000 / romFactor),
    errors,
    notes: [...notes, `${DISPLAYS[options.displayType].versions.join('/')} display, ${geometry.imageWidth}x${geometry.imageHeight} image pixels.`],
  };
}
