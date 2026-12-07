import { useEffect, useMemo, useRef, useState } from 'react';
import { unzlibSync } from 'fflate';
import { fromBase64 } from '@giftologic/core';
import type { PreviewData } from '../api';

/** Plays the simulated display output (what the processors actually draw at real speed). */
export function Preview({ preview }: { preview: PreviewData }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(true);
  const frames = useMemo(() => {
    const rgb = unzlibSync(fromBase64(preview.data));
    const size = preview.width * preview.height;
    return preview.delays.map((_, k) => {
      const img = new ImageData(preview.width, preview.height);
      for (let i = 0; i < size; i++) {
        img.data[i * 4] = rgb[(k * size + i) * 3];
        img.data[i * 4 + 1] = rgb[(k * size + i) * 3 + 1];
        img.data[i * 4 + 2] = rgb[(k * size + i) * 3 + 2];
        img.data[i * 4 + 3] = 255;
      }
      return img;
    });
  }, [preview]);

  useEffect(() => {
    canvas.current?.getContext('2d')?.putImageData(frames[frame], 0, 0);
  }, [frames, frame]);

  useEffect(() => {
    if (!playing || frames.length < 2) return;
    const t = setTimeout(() => setFrame((f) => (f + 1) % frames.length), preview.delays[frame]);
    return () => clearTimeout(t);
  }, [playing, frame, frames, preview.delays]);

  const scale = Math.max(1, Math.floor(352 / Math.max(preview.width, preview.height)));
  return (
    <div className="preview">
      <canvas ref={canvas} width={preview.width} height={preview.height} style={{ width: preview.width * scale, height: preview.height * scale }} />
      <div className="preview-controls">
        <button type="button" onClick={() => setPlaying((p) => !p)} disabled={frames.length < 2}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <input
          type="range"
          min={0}
          max={frames.length - 1}
          value={frame}
          onChange={(e) => {
            setPlaying(false);
            setFrame(Number(e.target.value));
          }}
        />
        <span>
          {frame + 1}/{frames.length} · {Math.round((preview.accuracy[frame] ?? 1) * 100)}% drawn
        </span>
      </div>
    </div>
  );
}
