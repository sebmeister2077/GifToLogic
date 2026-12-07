import type { ConvertOptions } from '@giftologic/core';
import { estimate } from '@giftologic/core';
import type { SourceInfo } from '../api';
import { Field, NumberField, Range, Select, Toggle } from './Fields';

interface Props {
  options: ConvertOptions;
  source: SourceInfo | null;
  onChange: (options: ConvertOptions) => void;
}

export function OptionsForm({ options: o, source, onChange }: Props) {
  const set = <K extends keyof ConvertOptions>(key: K, value: ConvertOptions[K]) => {
    const next = { ...o, [key]: value };
    // Keep combinations valid when switching versions.
    if (key === 'gameVersion' && value === 'v7') {
      if (next.displayType === 'tile-logic-display') next.displayType = 'large-logic-display';
      if (next.encoding === 'rom') next.encoding = 'unrolled';
    }
    onChange(next);
  };
  const v8 = o.gameVersion === 'v8';
  const isVideo = source?.kind === 'video';
  const isAnimated = source?.kind === 'animated';
  const est = safeEstimate(o);

  return (
    <div className="options">
      <fieldset>
        <legend>Game</legend>
        <Select
          label="Mindustry version"
          value={o.gameVersion}
          onChange={(v) => set('gameVersion', v)}
          options={[
            { value: 'v7', label: 'v7 (build 146)' },
            { value: 'v8', label: 'v8 (build 147+)' },
          ]}
          hint="v8 adds tile displays, string ROMs and overflow-safe drawing."
        />
        <Field label="Schematic name">
          <input value={o.name} maxLength={64} onChange={(e) => set('name', e.target.value)} />
        </Field>
      </fieldset>

      <fieldset>
        <legend>Display</legend>
        <Select
          label="Display block"
          value={o.displayType}
          onChange={(v) => set('displayType', v)}
          options={[
            { value: 'logic-display', label: 'Logic display (80×80 px)' },
            { value: 'large-logic-display', label: 'Large logic display (176×176 px)' },
            { value: 'tile-logic-display', label: 'Tile logic display (up to 500×500 px, v8)', disabled: !v8 },
          ]}
        />
        {o.displayType === 'tile-logic-display' ? (
          <div className="row">
            <NumberField label="Width (tiles)" value={o.tileWidth} min={1} max={16} onChange={(v) => set('tileWidth', v ?? 1)} />
            <NumberField label="Height (tiles)" value={o.tileHeight} min={1} max={16} onChange={(v) => set('tileHeight', v ?? 1)} />
          </div>
        ) : (
          <div className="row">
            <NumberField label="Columns" value={o.displayColumns} min={1} max={4} onChange={(v) => set('displayColumns', v ?? 1)} />
            <NumberField label="Rows" value={o.displayRows} min={1} max={4} onChange={(v) => set('displayRows', v ?? 1)} />
          </div>
        )}
        <Range
          label="Pixel size"
          value={o.pixelScale}
          min={1}
          max={16}
          onChange={(v) => set('pixelScale', v)}
          format={(v) => `${v}×${v} display px per image pixel`}
          hint="Larger pixels = lower resolution = far fewer processors."
        />
        <div className="row">
          <Select
            label="Fit"
            value={o.fit}
            onChange={(v) => set('fit', v)}
            options={[
              { value: 'contain', label: 'Contain (letterbox)' },
              { value: 'cover', label: 'Cover (crop)' },
              { value: 'stretch', label: 'Stretch' },
            ]}
          />
          <Select
            label="Resampling"
            value={o.resample}
            onChange={(v) => set('resample', v)}
            options={[
              { value: 'smooth', label: 'Smooth' },
              { value: 'nearest', label: 'Nearest (pixel art)' },
            ]}
          />
          <Field label="Background">
            <input type="color" value={o.background} onChange={(e) => set('background', e.target.value)} />
          </Field>
        </div>
      </fieldset>

      <fieldset>
        <legend>Frames &amp; timing</legend>
        {isVideo && (
          <div className="row">
            <NumberField label="Start (s)" value={o.videoStart} min={0} max={36000} step={0.1} onChange={(v) => set('videoStart', v ?? 0)} />
            <NumberField
              label="Duration (s)"
              value={o.videoDuration}
              min={0.1}
              max={600}
              step={0.1}
              nullable
              placeholder="until end"
              onChange={(v) => set('videoDuration', v)}
            />
          </div>
        )}
        <div className="row">
          <NumberField label="First frame" value={o.frameStart} min={0} max={100000} onChange={(v) => set('frameStart', v ?? 0)} />
          <NumberField label="End frame" value={o.frameEnd} min={1} max={100000} nullable placeholder="last" onChange={(v) => set('frameEnd', v)} />
          <NumberField label="Use every Nth" value={o.frameStep} min={1} max={100} onChange={(v) => set('frameStep', v ?? 1)} />
          <NumberField label="Max frames" value={o.maxFrames} min={1} max={1000} onChange={(v) => set('maxFrames', v ?? 1)} />
        </div>
        <div className="row">
          {!isVideo && (
            <Select
              label="Timing"
              value={o.timing}
              onChange={(v) => set('timing', v)}
              options={[
                { value: 'native', label: isAnimated ? 'Use GIF/WebP delays' : 'Native delays' },
                { value: 'fixed', label: 'Fixed frame rate' },
              ]}
            />
          )}
          {(isVideo || o.timing === 'fixed') && (
            <NumberField
              label={isVideo ? 'Sample fps' : 'Frames per second'}
              value={o.fps}
              min={0.1}
              max={60}
              step={0.5}
              onChange={(v) => set('fps', v ?? 10)}
            />
          )}
          <NumberField label="Speed ×" value={o.speed} min={0.1} max={10} step={0.1} onChange={(v) => set('speed', v ?? 1)} />
        </div>
      </fieldset>

      <fieldset>
        <legend>Colour &amp; quality</legend>
        <Range label="Colours" value={o.colors} min={2} max={64} onChange={(v) => set('colors', v)} hint="Fewer colours = bigger rectangles = fewer processors." />
        <div className="row">
          <Select
            label="Dithering"
            value={o.dither}
            onChange={(v) => set('dither', v)}
            options={[
              { value: 'none', label: 'None' },
              { value: 'bayer4', label: 'Ordered 4×4' },
              { value: 'bayer8', label: 'Ordered 8×8' },
            ]}
          />
          {o.dither !== 'none' && (
            <Range label="Strength" value={o.ditherStrength} min={0} max={1} step={0.05} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => set('ditherStrength', v)} />
          )}
        </div>
        <Range
          label="Change threshold"
          value={o.deltaThreshold}
          min={0}
          max={80}
          onChange={(v) => set('deltaThreshold', v)}
          format={(v) => (v === 0 ? 'exact' : String(v))}
          hint="Skip redrawing pixels whose colour barely changed (lossy, saves a lot on video)."
        />
        <NumberField
          label="Keyframe every N frames"
          value={o.keyframeInterval}
          min={0}
          max={1000}
          onChange={(v) => set('keyframeInterval', v ?? 0)}
          hint="0 = never. Keyframes redraw everything so displays recover after reloads, at extra cost."
        />
      </fieldset>

      <fieldset>
        <legend>Processors</legend>
        <Select
          label="Processor"
          value={o.processor}
          onChange={(v) => set('processor', v)}
          options={[
            { value: 'micro-processor', label: 'Micro (120 instr/s, cheap)' },
            { value: 'logic-processor', label: 'Logic (480 instr/s)' },
            { value: 'hyper-processor', label: 'Hyper (1500 instr/s, needs cryofluid)' },
            { value: 'world-processor', label: 'World (editor/sandbox only, very fast)' },
          ]}
        />
        {o.processor === 'world-processor' && (
          <NumberField label="World processor speed (instructions/tick)" value={o.worldIpt} min={1} max={v8 ? 1000 : 500} onChange={(v) => set('worldIpt', v ?? 250)} />
        )}
        <Select
          label="Encoding"
          value={o.encoding}
          onChange={(v) => set('encoding', v)}
          options={[
            { value: 'unrolled', label: 'Unrolled (fast drawing)' },
            { value: 'rom', label: 'String ROM (3× denser, 13× slower, v8)', disabled: !v8 },
          ]}
        />
        <Toggle
          label="Keep up with the frame rate"
          value={o.realtime}
          onChange={(v) => set('realtime', v)}
          hint="Adds processors until every frame is drawn in time. Off = fewest processors, slower playback."
        />
      </fieldset>

      {est && (
        <div className="estimate">
          <strong>
            {est.imageWidth}×{est.imageHeight} image pixels · {est.processorIps} instr/s per processor
          </strong>
          {est.rectsPerFramePerProcessor !== null && <div>≈ {est.rectsPerFramePerProcessor} rectangles per frame per processor</div>}
          {est.errors.map((e) => (
            <div key={e} className="error">
              {e}
            </div>
          ))}
          {est.notes.map((n) => (
            <div key={n} className="note">
              {n}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function safeEstimate(o: ConvertOptions) {
  try {
    return estimate(o);
  } catch {
    return null;
  }
}
