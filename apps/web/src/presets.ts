import type { ConvertOptions } from '@giftologic/core';

export interface Preset {
  id: string;
  label: string;
  description: string;
  /** Only look/cost settings; the display size, frame range and game version are left alone. */
  options: Partial<ConvertOptions>;
}

export const PRESETS: Preset[] = [
  {
    id: 'pixel-art',
    label: 'Pixel art',
    description: 'Hard pixel edges and exact colours. Best for small sprites and pixel-art GIFs.',
    options: { resample: 'nearest', pixelScale: 2, colors: 16, dither: 'none', deltaThreshold: 0, timing: 'native', realtime: true },
  },
  {
    id: 'video',
    label: 'Video / meme clip',
    description: 'Smooth scaling, lower resolution and skips tiny colour changes so busy footage stays affordable.',
    options: { resample: 'smooth', pixelScale: 4, colors: 12, dither: 'none', deltaThreshold: 24, keyframeInterval: 30, fps: 10, realtime: true },
  },
  {
    id: 'cheap',
    label: 'Cheapest build',
    description: 'Fewest processors on a survival budget. The animation may play slower than the original.',
    options: { processor: 'micro-processor', pixelScale: 4, colors: 8, dither: 'none', deltaThreshold: 32, keyframeInterval: 0, realtime: false },
  },
  {
    id: 'quality',
    label: 'Best quality (map editor)',
    description:
      'Full resolution with world processors. These can only be placed in the map editor, or on v8 with the "Allow Editing World Processors" rule; sandbox alone is not enough.',
    options: { processor: 'world-processor', worldIpt: 500, pixelScale: 1, colors: 64, dither: 'none', deltaThreshold: 0, keyframeInterval: 30, realtime: true },
  },
];
