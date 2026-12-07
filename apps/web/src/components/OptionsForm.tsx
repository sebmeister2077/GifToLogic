import type { ConvertOptions } from '@giftologic/core';
import { estimate, HYPER_COOLING_NOTE, summarizeFrames, worldProcessorNote } from '@giftologic/core';
import type { SourceInfo } from '../api';
import { PRESETS } from '../presets';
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
  const usesFixedRate = isVideo || source?.kind === 'sequence' || o.timing === 'fixed';
  const est = safeEstimate(o);
  const activePreset = PRESETS.find((p) => Object.entries(p.options).every(([k, v]) => o[k as keyof ConvertOptions] === v));

  return (
    <div className="options-form">
      <div className="presets">
        <span className="field-label">Quick start:</span>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className={activePreset?.id === p.id ? 'active' : undefined}
            title={p.description}
            onClick={() => onChange({ ...o, ...p.options })}
          >
            {p.label}
          </button>
        ))}
        <p className="field-hint">{activePreset ? activePreset.description : 'Pick a starting point, then fine-tune the settings below.'}</p>
      </div>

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
            hint="Pick the version you play. v8 adds tile displays and smoother drawing."
          />
          <Field label="Schematic name" hint="Taken from the file name; edit it before converting to change it.">
            <input value={o.name} maxLength={64} onChange={(e) => set('name', e.target.value)} />
          </Field>
        </fieldset>

        <fieldset>
          <legend>Screen size</legend>
          <Select
            label="Display block"
            value={o.displayType}
            onChange={(v) => set('displayType', v)}
            options={[
              { value: 'logic-display', label: 'Logic display (80×80 px)' },
              { value: 'large-logic-display', label: 'Large logic display (176×176 px)' },
              { value: 'tile-logic-display', label: 'Tile logic display (up to 500×500 px, v8)', disabled: !v8 },
            ]}
            hint="Bigger screens show more detail but need more processors."
          />
          {o.displayType === 'tile-logic-display' ? (
            <div className="row">
              <NumberField label="Width (blocks)" value={o.tileWidth} min={1} max={16} onChange={(v) => set('tileWidth', v ?? 1)} />
              <NumberField label="Height (blocks)" value={o.tileHeight} min={1} max={16} onChange={(v) => set('tileHeight', v ?? 1)} />
            </div>
          ) : (
            <div className="row">
              <NumberField label="Displays across" value={o.displayColumns} min={1} max={4} onChange={(v) => set('displayColumns', v ?? 1)} />
              <NumberField label="Displays down" value={o.displayRows} min={1} max={4} onChange={(v) => set('displayRows', v ?? 1)} />
            </div>
          )}
          <Range
            label="Pixel size"
            value={o.pixelScale}
            min={1}
            max={16}
            onChange={(v) => set('pixelScale', v)}
            format={(v) => (est ? `${v}× (picture is ${est.imageWidth}×${est.imageHeight} px)` : `${v}×`)}
            hint="Draws each picture pixel as a bigger block. Higher = blockier picture but far fewer processors."
          />
        </fieldset>

        <fieldset>
          <legend>Frames &amp; timing</legend>
          {isVideo && (
            <div className="row">
              <NumberField
                label="Start at (s)"
                value={o.videoStart}
                min={0}
                max={36000}
                step={0.1}
                onChange={(v) => set('videoStart', v ?? 0)}
              />
              <NumberField
                label="Length (s)"
                value={o.videoDuration}
                min={0.1}
                max={600}
                step={0.1}
                nullable
                placeholder="until end"
                onChange={(v) => set('videoDuration', v)}
              />
              <NumberField
                label="Frames per second"
                value={o.fps}
                min={0.1}
                max={60}
                step={0.5}
                onChange={(v) => set('fps', v ?? 10)}
                hint="Lower = choppier but cheaper."
              />
            </div>
          )}
          <div className="row">
            <NumberField
              label="Max frames"
              value={o.maxFrames}
              min={1}
              max={1000}
              onChange={(v) => set('maxFrames', v ?? 1)}
              hint="Anything after this many frames is cut off."
            />
            <NumberField
              label="Speed ×"
              value={o.speed}
              min={0.1}
              max={10}
              step={0.1}
              onChange={(v) => set('speed', v ?? 1)}
              hint="2 = twice as fast, 0.5 = half speed."
            />
          </div>
          <FrameSummary source={source} options={o} />
        </fieldset>

        <fieldset>
          <legend>Colours</legend>
          <Range
            label="Colours"
            value={o.colors}
            min={2}
            max={64}
            onChange={(v) => set('colors', v)}
            hint="Fewer colours = flatter look but bigger same-colour areas, so far fewer processors."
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
              { value: 'world-processor', label: 'World (map editor only, very fast)' },
            ]}
            hint="Faster processors cost more each, but far fewer are needed."
          />
          {o.processor === 'world-processor' && <p className="field-warning">⚠ {worldProcessorNote(o.gameVersion)}</p>}
          {o.processor === 'hyper-processor' && <p className="field-hint">{HYPER_COOLING_NOTE}</p>}
          {o.processor === 'world-processor' && (
            <NumberField
              label="World processor speed (instructions/tick)"
              value={o.worldIpt}
              min={1}
              max={v8 ? 1000 : 500}
              onChange={(v) => set('worldIpt', v ?? 250)}
            />
          )}
          <Toggle
            label="Keep up with the frame rate"
            value={o.realtime}
            onChange={(v) => set('realtime', v)}
            hint="Adds processors until every frame is drawn on time. Off = fewest processors, but playback may be slower."
          />
          <Toggle
            label="In-game on/off switch"
            value={o.toggle}
            onChange={(v) => set('toggle', v)}
            hint="Adds a switch by the display (plus a small processor) to turn the animation off and on. Costs very little."
          />
        </fieldset>
      </div>

      <details className="advanced">
        <summary>Advanced settings</summary>
        <div className="options">
          <fieldset>
            <legend>Picture</legend>
            <Select
              label="Fit"
              value={o.fit}
              onChange={(v) => set('fit', v)}
              options={[
                { value: 'contain', label: 'Contain (add bars)' },
                { value: 'cover', label: 'Cover (crop edges)' },
                { value: 'stretch', label: 'Stretch' },
              ]}
              hint="What to do when the file and the screen have different shapes."
            />
            <Select
              label="Scaling"
              value={o.resample}
              onChange={(v) => set('resample', v)}
              options={[
                { value: 'smooth', label: 'Smooth (photos, video)' },
                { value: 'nearest', label: 'Sharp (pixel art)' },
              ]}
              hint="Sharp keeps hard pixel edges when the picture is resized."
            />
            <Field label="Background" hint="Fills transparent areas and the bars added by Contain.">
              <input type="color" value={o.background} onChange={(e) => set('background', e.target.value)} />
            </Field>
          </fieldset>

          <fieldset>
            <legend>Frames</legend>
            <div className="row">
              <NumberField
                label="First frame"
                value={o.frameStart}
                min={0}
                max={100000}
                onChange={(v) => set('frameStart', v ?? 0)}
                hint="Skip frames at the start (counting from 0)."
              />
              <NumberField
                label="Stop before frame"
                value={o.frameEnd}
                min={1}
                max={100000}
                nullable
                placeholder="end"
                onChange={(v) => set('frameEnd', v)}
                hint="Leave empty to play to the end."
              />
            </div>
            <NumberField
              label="Keep every Nth frame"
              value={o.frameStep}
              min={1}
              max={100}
              onChange={(v) => set('frameStep', v ?? 1)}
              hint={
                usesFixedRate
                  ? `Drops frames, so the clip plays N× faster. To keep the speed, lower the frames per second instead.`
                  : 'Drops frames to save processors; the clip keeps its length but looks choppier.'
              }
            />
            {!isVideo && source?.kind !== 'sequence' && (
              <Select
                label="Timing"
                value={o.timing}
                onChange={(v) => set('timing', v)}
                options={[
                  { value: 'native', label: isAnimated ? "Use the GIF/WebP's own timing" : "Use the file's own timing" },
                  { value: 'fixed', label: 'Fixed frame rate' },
                ]}
                hint="Fixed ignores the file's frame delays and plays at the rate below."
              />
            )}
            {!isVideo && usesFixedRate && (
              <NumberField label="Frames per second" value={o.fps} min={0.1} max={60} step={0.5} onChange={(v) => set('fps', v ?? 10)} />
            )}
          </fieldset>

          <fieldset>
            <legend>Colour tricks</legend>
            <div className="row">
              <Select
                label="Dithering"
                value={o.dither}
                onChange={(v) => set('dither', v)}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'bayer4', label: 'Fine pattern (4×4)' },
                  { value: 'bayer8', label: 'Soft pattern (8×8)' },
                ]}
                hint="Mixes dots to fake extra colours. Smoother gradients, but several times more processors."
              />
              {o.dither !== 'none' && (
                <Range
                  label="Strength"
                  value={o.ditherStrength}
                  min={0}
                  max={1}
                  step={0.05}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => set('ditherStrength', v)}
                />
              )}
            </div>
            <Range
              label="Ignore small changes"
              value={o.deltaThreshold}
              min={0}
              max={80}
              onChange={(v) => set('deltaThreshold', v)}
              format={(v) => (v === 0 ? 'off' : String(v))}
              hint="Don't redraw pixels whose colour barely changed between frames. Much cheaper for video, at the cost of slight colour smearing."
            />
            <NumberField
              label="Full redraw every N frames"
              value={o.keyframeInterval}
              min={0}
              max={1000}
              onChange={(v) => set('keyframeInterval', v ?? 0)}
              hint="Repaints the whole picture now and then so it fixes itself after a reload or glitch. 0 = never. Costs extra processors."
            />
          </fieldset>

          <fieldset>
            <legend>Code</legend>
            <Select
              label="Encoding"
              value={o.encoding}
              onChange={(v) => set('encoding', v)}
              options={[
                { value: 'unrolled', label: 'Unrolled (fast drawing)' },
                { value: 'rom', label: 'String ROM (3× denser, 13× slower, v8)', disabled: !v8 },
              ]}
              hint="Leave on Unrolled unless you use world processors or a long, slow clip."
            />
          </fieldset>
        </div>
      </details>

      {est && (
        <div className="estimate">
          <strong>
            {est.imageWidth}×{est.imageHeight} picture pixels · {est.processorIps} instr/s per processor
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

function FrameSummary({ source, options }: { source: SourceInfo | null; options: ConvertOptions }) {
  if (!source) return <p className="field-hint">Upload a file to see how many frames will be used.</p>;
  if (source.kind === 'still') return <p className="field-hint">Still image: 1 frame.</p>;
  const s = summarizeFrames(source, options);
  if (s.used === null || s.available === null) return null;
  const loop = s.loopMs !== null && s.used > 1 ? ` · ≈ ${(s.loopMs / 1000).toFixed(1)} s loop at ${((s.used / s.loopMs) * 1000).toFixed(1)} fps` : '';
  return (
    <div className="frame-summary">
      <span>
        Uses <b>{s.used}</b> of {s.available} frames{loop}
      </span>
      {s.truncated && (
        <span className="warning">
          ⚠ The animation is cut off after {options.maxFrames} frames. Raise Max frames
          {source.kind === 'video' ? ', shorten the clip or lower the frames per second' : ', or keep every 2nd frame (Advanced)'} to include all of it. More
          frames need more processors.
        </span>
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
