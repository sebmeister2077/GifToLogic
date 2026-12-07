import { z } from 'zod';

export const convertOptionsSchema = z.object({
  name: z.string().trim().min(1).max(64).default('GifToLogic'),
  description: z.string().max(500).default(''),

  gameVersion: z.enum(['v7', 'v8']).default('v7'),

  displayType: z.enum(['logic-display', 'large-logic-display', 'tile-logic-display']).default('large-logic-display'),
  /** Grid of fixed-size displays (logic-display / large-logic-display). */
  displayColumns: z.number().int().min(1).max(4).default(1),
  displayRows: z.number().int().min(1).max(4).default(1),
  /** Size of a merged tile-logic-display in tiles (v8). */
  tileWidth: z.number().int().min(1).max(16).default(6),
  tileHeight: z.number().int().min(1).max(16).default(6),
  /** Each source pixel is drawn as an NxN block of display pixels. */
  pixelScale: z.number().int().min(1).max(16).default(2),
  fit: z.enum(['contain', 'cover', 'stretch']).default('contain'),
  /** smooth = area/lanczos downscaling, nearest = keep hard pixel edges (pixel art). */
  resample: z.enum(['smooth', 'nearest']).default('smooth'),
  background: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#000000'),

  frameStart: z.number().int().min(0).default(0),
  /** Exclusive end frame index; null means until the end. */
  frameEnd: z.number().int().min(1).nullable().default(null),
  frameStep: z.number().int().min(1).max(100).default(1),
  maxFrames: z.number().int().min(1).max(1000).default(120),
  /** Seconds of video to read (video inputs). */
  videoStart: z.number().min(0).default(0),
  videoDuration: z.number().min(0.1).max(600).nullable().default(null),

  /** native = use the source frame delays (GIF/WebP), fixed = constant fps. */
  timing: z.enum(['native', 'fixed']).default('native'),
  fps: z.number().min(0.1).max(60).default(10),
  /** Playback speed multiplier applied to all delays. */
  speed: z.number().min(0.1).max(10).default(1),

  colors: z.number().int().min(2).max(256).default(16),
  dither: z.enum(['none', 'bayer4', 'bayer8']).default('none'),
  ditherStrength: z.number().min(0).max(1).default(0.5),
  /** Skip redrawing pixels whose colour changed less than this (redmean distance, 0 = exact). */
  deltaThreshold: z.number().min(0).max(255).default(0),
  /** A full redraw every N frames (0 = only the first frame). Heals displays after reloads. */
  keyframeInterval: z.number().int().min(0).max(1000).default(0),

  processor: z.enum(['micro-processor', 'logic-processor', 'hyper-processor', 'world-processor']).default('micro-processor'),
  /** Instructions per tick for world processors (setrate). */
  worldIpt: z.number().int().min(1).max(1000).default(250),
  /** unrolled = 1 instruction per rect (v7+v8); rom = data packed in strings (v8, dense but ~12x slower). */
  encoding: z.enum(['unrolled', 'rom']).default('unrolled'),
  /** Split work across enough processors to keep up with the frame rate. */
  realtime: z.boolean().default(true),
  /** Adds a switch that turns the animation on and off in-game. */
  toggle: z.boolean().default(true),
});

export type ConvertOptions = z.output<typeof convertOptionsSchema>;
export type ConvertOptionsInput = z.input<typeof convertOptionsSchema>;

export function parseOptions(input: unknown): ConvertOptions {
  return convertOptionsSchema.parse(input ?? {});
}

export const defaultOptions: ConvertOptions = convertOptionsSchema.parse({});
