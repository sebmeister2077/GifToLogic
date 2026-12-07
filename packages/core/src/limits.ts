// Mindustry engine limits, verified against Anuken/Mindustry v146 and master (v8) sources.

export type GameVersion = 'v7' | 'v8';

/** LExecutor.maxInstructions: the parser stops after this many statements. */
export const MAX_INSTRUCTIONS = 1000;
/** LExecutor.maxGraphicsBuffer: draw commands a processor can buffer before drawflush. */
export const MAX_GRAPHICS_BUFFER = 256;
/** LExecutor.maxDisplayBuffer: commands a display can hold before it is rendered. */
export const MAX_DISPLAY_BUFFER = 1024;
/** Draw coordinates are packed as 9 bits + sign. */
export const MAX_DRAW_COORD = 511;
/** LogicBlock.maxByteLen: uncompressed code bytes. */
export const MAX_CODE_BYTES = 1024 * 100;
/** LogicBlock.maxCompressedLen (v8 only): configs above this are rejected. A margin is kept for re-serialization. */
export const MAX_COMPRESSED_CONFIG = 16_000;
export const SAFE_COMPRESSED_CONFIG = 14_500;
/** LParser: modified UTF-8 length limit for a single string literal (v8). */
export const MAX_STRING_LITERAL_UTF = 65_535;
/** Schematics.read rejects schematics wider/taller than this. */
export const MAX_SCHEMATIC_SIZE = 128;
/** Vars.maxSchematicSize: the largest area that can be copied in-game. */
export const COPYABLE_SCHEMATIC_SIZE = 64;
export const TICKS_PER_SECOND = 60;
export const TILE_SIZE = 8;

export type ProcessorType = 'micro-processor' | 'logic-processor' | 'hyper-processor' | 'world-processor';
export type DisplayType = 'logic-display' | 'large-logic-display' | 'tile-logic-display';

export interface ProcessorSpec {
  size: number;
  instructionsPerTick: number;
  /** Link range in world units (8 per tile). */
  range: number;
  privileged: boolean;
  requirements: Record<string, number>;
}

export const PROCESSORS: Record<ProcessorType, ProcessorSpec> = {
  'micro-processor': {
    size: 1,
    instructionsPerTick: 2,
    range: 8 * 10,
    privileged: false,
    requirements: { copper: 90, lead: 50, silicon: 50 },
  },
  'logic-processor': {
    size: 2,
    instructionsPerTick: 8,
    range: 8 * 22,
    privileged: false,
    requirements: { lead: 320, silicon: 80, graphite: 60, thorium: 50 },
  },
  'hyper-processor': {
    size: 3,
    instructionsPerTick: 25,
    range: 8 * 42,
    privileged: false,
    requirements: { lead: 450, silicon: 150, thorium: 75, 'surge-alloy': 50 },
  },
  'world-processor': {
    size: 1,
    instructionsPerTick: 8,
    range: Number.POSITIVE_INFINITY,
    privileged: true,
    requirements: {},
  },
};

/** Max `setrate` for world processors per version. */
export const WORLD_MAX_IPT: Record<GameVersion, number> = { v7: 500, v8: 1000 };

export interface DisplaySpec {
  /** Block size in tiles (tile displays are 1x1 and merge). */
  size: number;
  /** Pixel resolution for fixed-size displays. */
  pixels: number;
  versions: GameVersion[];
  requirements: Record<string, number>;
}

export const DISPLAYS: Record<DisplayType, DisplaySpec> = {
  'logic-display': {
    size: 3,
    pixels: 80,
    versions: ['v7', 'v8'],
    requirements: { lead: 100, silicon: 50, metaglass: 50 },
  },
  'large-logic-display': {
    size: 6,
    pixels: 176,
    versions: ['v7', 'v8'],
    requirements: { lead: 200, silicon: 150, metaglass: 100, 'phase-fabric': 75 },
  },
  'tile-logic-display': {
    size: 1,
    pixels: 32,
    versions: ['v8'],
    requirements: { lead: 8, silicon: 8, metaglass: 8, 'phase-fabric': 3 },
  },
};

/** TileableLogicDisplay: max merged size in tiles and frame border in pixels. */
export const TILE_DISPLAY_MAX_TILES = 16;
export const TILE_DISPLAY_FRAME = 6;

export function tileDisplayPixels(tiles: number): number {
  return 32 * tiles - 2 * TILE_DISPLAY_FRAME;
}
