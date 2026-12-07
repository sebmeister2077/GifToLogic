import { DISPLAYS, MAX_DRAW_COORD, TILE_DISPLAY_MAX_TILES, tileDisplayPixels } from './limits.js';
import type { ConvertOptions } from './options.js';

/** Region of the source image, in image pixels (y grows downwards). */
export interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One physical display and the part of the image it shows. */
export interface DisplayCell {
  index: number;
  /** Image-space region shown by this display. */
  region: Region;
  /** Display pixel size. */
  pixelWidth: number;
  pixelHeight: number;
  /** Display-space offset of the image (centered). */
  offsetX: number;
  offsetY: number;
  /** Grid position (row 0 = top). */
  column: number;
  row: number;
}

export interface DisplayGeometry {
  /** Source image resolution after scaling. */
  imageWidth: number;
  imageHeight: number;
  pixelScale: number;
  cells: DisplayCell[];
}

export function computeGeometry(options: ConvertOptions): DisplayGeometry {
  const s = options.pixelScale;
  if (options.displayType === 'tile-logic-display') {
    const tw = Math.min(options.tileWidth, TILE_DISPLAY_MAX_TILES);
    const th = Math.min(options.tileHeight, TILE_DISPLAY_MAX_TILES);
    const pw = tileDisplayPixels(tw);
    const ph = tileDisplayPixels(th);
    const cw = Math.max(1, Math.floor(pw / s));
    const ch = Math.max(1, Math.floor(ph / s));
    return {
      imageWidth: cw,
      imageHeight: ch,
      pixelScale: s,
      cells: [
        {
          index: 0,
          region: { x: 0, y: 0, w: cw, h: ch },
          pixelWidth: pw,
          pixelHeight: ph,
          offsetX: Math.floor((pw - cw * s) / 2),
          offsetY: Math.floor((ph - ch * s) / 2),
          column: 0,
          row: 0,
        },
      ],
    };
  }

  const px = DISPLAYS[options.displayType].pixels;
  const cw = Math.max(1, Math.floor(px / s));
  const ch = cw;
  const offset = Math.floor((px - cw * s) / 2);
  const cells: DisplayCell[] = [];
  for (let row = 0; row < options.displayRows; row++) {
    for (let column = 0; column < options.displayColumns; column++) {
      cells.push({
        index: cells.length,
        region: { x: column * cw, y: row * ch, w: cw, h: ch },
        pixelWidth: px,
        pixelHeight: px,
        offsetX: offset,
        offsetY: offset,
        column,
        row,
      });
    }
  }
  return {
    imageWidth: cw * options.displayColumns,
    imageHeight: ch * options.displayRows,
    pixelScale: s,
    cells,
  };
}

/** Converts an image-space rect to display draw coordinates (origin bottom-left). */
export function toDisplayRect(cell: DisplayCell, scale: number, r: Region): Region {
  const lx = r.x - cell.region.x;
  const ly = r.y - cell.region.y;
  const out = {
    x: cell.offsetX + lx * scale,
    y: cell.offsetY + (cell.region.h - ly - r.h) * scale,
    w: r.w * scale,
    h: r.h * scale,
  };
  if (out.x > MAX_DRAW_COORD || out.y > MAX_DRAW_COORD || out.w > MAX_DRAW_COORD || out.h > MAX_DRAW_COORD) {
    throw new Error(`Draw rect out of range: ${JSON.stringify(out)}`);
  }
  return out;
}
