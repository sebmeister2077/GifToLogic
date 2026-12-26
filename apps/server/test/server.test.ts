import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import ffmpegStatic from 'ffmpeg-static';
import { unzlibSync } from 'fflate';
// @ts-expect-error gifenc ships without type declarations
import { GIFEncoder } from 'gifenc';
import { fromBase64, readSchematic } from '@giftologic/core';
import { buildApp } from '../src/app.js';
import type { AppContext } from '../src/app.js';
import { createAnalytics } from '../src/analytics.js';
import type { AnalyticsProps } from '../src/analytics.js';
import { loadConfig } from '../src/config.js';

const ffmpegPath = ffmpegStatic as unknown as string;
let ctx: AppContext;
let tmp: string;
const events: { event: string; props: AnalyticsProps }[] = [];

function makeGif(width: number, height: number, frames: number): Uint8Array {
  const gif = GIFEncoder();
  const palette = [
    [0, 0, 0],
    [255, 0, 0],
    [0, 255, 0],
    [0, 0, 255],
  ];
  for (let k = 0; k < frames; k++) {
    const index = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) index[y * width + x] = x >= k * 4 && x < k * 4 + 8 ? 1 + (k % 3) : 0;
    gif.writeFrame(index, width, height, { palette, delay: 100 });
  }
  gif.finish();
  return gif.bytes();
}

async function upload(data: Uint8Array, filename: string) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/uploads',
    headers: { 'content-type': 'application/octet-stream', 'x-filename': filename },
    payload: Buffer.from(data),
  });
}

async function runJob(uploadId: string, options: Record<string, unknown>) {
  const created = await ctx.app.inject({ method: 'POST', url: '/api/jobs', payload: { uploadId, options } });
  expect(created.statusCode, created.body).toBe(202);
  const id = created.json().id as string;
  for (let i = 0; i < 600; i++) {
    const status = (await ctx.app.inject({ method: 'GET', url: `/api/jobs/${id}` })).json();
    if (status.status === 'done' || status.status === 'error') return { id, status };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Job timed out');
}

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'giftologic-test-'));
  const config = { ...loadConfig({ ALLOWED_ORIGINS: 'https://giftologic.example', STATUS_NOTICE: 'Maintenance tonight' }), tempDir: tmp };
  ctx = await buildApp(config, ffmpegPath, { capture: (event, props) => events.push({ event, props }), flush: async () => {} });
});

afterAll(async () => {
  await ctx.app.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe('server', () => {
  it('converts an animated GIF and serves the schematic and preview', async () => {
    const up = await upload(makeGif(40, 40, 6), 'test.gif');
    expect(up.statusCode, up.body).toBe(201);
    expect(up.json().info).toMatchObject({ kind: 'animated', format: 'gif', frames: 6, width: 40, height: 40 });

    const { id, status } = await runJob(up.json().uploadId, { displayType: 'logic-display', pixelScale: 4, resample: 'nearest' });
    expect(status.error).toBeNull();
    expect(status.stats.frames).toBe(6);
    expect(status.stats.simulatedAccuracy).toBe(1);

    const result = (await ctx.app.inject({ method: 'GET', url: `/api/jobs/${id}/result` })).json();
    const schem = readSchematic(fromBase64(result.base64));
    expect(schem.tiles.filter((t) => t.block === 'logic-display')).toHaveLength(1);
    // Workers plus the controller of the in-game switch.
    expect(schem.tiles.filter((t) => t.block === 'switch')).toHaveLength(1);
    expect(schem.tiles.filter((t) => t.block === 'micro-processor').length).toBe(status.stats.processors + 1);

    const file = await ctx.app.inject({ method: 'GET', url: `/api/jobs/${id}/result?format=msch` });
    expect(file.headers['content-disposition']).toContain('.msch');
    expect(file.rawPayload.subarray(0, 4).toString()).toBe('msch');

    const preview = (await ctx.app.inject({ method: 'GET', url: `/api/jobs/${id}/preview` })).json();
    const rgb = unzlibSync(fromBase64(preview.data));
    expect(rgb.length).toBe(preview.width * preview.height * 3 * preview.delays.length);
  });

  it('warns when Max frames cuts the animation short', async () => {
    const up = await upload(makeGif(40, 40, 6), 'long.gif');
    const { status } = await runJob(up.json().uploadId, { displayType: 'logic-display', pixelScale: 8, maxFrames: 4 });
    expect(status.stats.sourceFrames).toBe(4);
    expect(status.warnings.some((w: string) => w.startsWith('Only the first 4 of 6 frames'))).toBe(true);
  });

  it('converts a still PNG and previews it once the first draw has finished', async () => {
    const w = 30;
    const h = 20;
    const raw = Buffer.alloc(w * h * 3);
    for (let i = 0; i < w * h; i++) raw.set([(i % w) * 8, Math.floor(i / w) * 12, 50], i * 3);
    const png = await sharp(raw, { raw: { width: w, height: h, channels: 3 } })
      .png()
      .toBuffer();
    const up = await upload(png, 'still.png');
    expect(up.json().info.kind).toBe('still');
    const { status } = await runJob(up.json().uploadId, { displayType: 'logic-display', pixelScale: 4, resample: 'nearest' });
    expect(status.status).toBe('done');
    expect(status.stats.frames).toBe(1);
    // The first draw takes longer than two 100ms loops, which is all the preview used to simulate.
    expect(status.stats.startupMs).toBeGreaterThan(300);
    expect(status.stats.simulatedAccuracy).toBe(1);
  });

  it('samples videos with ffmpeg at the requested fps', async () => {
    const mp4 = path.join(tmp, 'clip.mp4');
    execFileSync(ffmpegPath, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x48:rate=10', '-t', '2', '-pix_fmt', 'yuv420p', mp4]);
    const up = await upload(readFileSync(mp4), 'clip.mp4');
    expect(up.statusCode, up.body).toBe(201);
    expect(up.json().info).toMatchObject({ kind: 'video', width: 64, height: 48 });
    const { status } = await runJob(up.json().uploadId, { displayType: 'logic-display', pixelScale: 8, fps: 4, maxFrames: 5, colors: 8, processor: 'hyper-processor' });
    expect(status.error).toBeNull();
    expect(status.stats.sourceFrames).toBe(5);
  });

  it('cancels a job and keeps serving later jobs', async () => {
    const up = await upload(makeGif(80, 80, 12), 'cancel.gif');
    const created = await ctx.app.inject({ method: 'POST', url: '/api/jobs', payload: { uploadId: up.json().uploadId, options: { pixelScale: 1, colors: 32 } } });
    const id = created.json().id as string;
    const cancelled = await ctx.app.inject({ method: 'POST', url: `/api/jobs/${id}/cancel` });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe('cancelled');
    // Give the aborted work time to unwind; it must not overwrite the status.
    await new Promise((r) => setTimeout(r, 500));
    expect((await ctx.app.inject({ method: 'GET', url: `/api/jobs/${id}` })).json().status).toBe('cancelled');
    expect((await ctx.app.inject({ method: 'GET', url: `/api/jobs/${id}/result` })).statusCode).toBe(409);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/jobs/nope/cancel' })).statusCode).toBe(404);

    const { status } = await runJob(up.json().uploadId, { displayType: 'logic-display', pixelScale: 8 });
    expect(status.status).toBe('done');
  });

  it('rejects bad input with helpful errors', async () => {
    const garbage = await upload(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), 'x.bin');
    expect(garbage.statusCode).toBe(415);

    const up = await upload(makeGif(16, 16, 2), 'a.gif');
    const bad = await ctx.app.inject({
      method: 'POST',
      url: '/api/jobs',
      payload: { uploadId: up.json().uploadId, options: { gameVersion: 'v7', displayType: 'tile-logic-display' } },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toMatch(/v8/);

    const invalid = await ctx.app.inject({ method: 'POST', url: '/api/jobs', payload: { uploadId: up.json().uploadId, options: { colors: 9999 } } });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error).toMatch(/colors/);

    expect((await ctx.app.inject({ method: 'GET', url: '/api/jobs/nope' })).statusCode).toBe(404);
  });

  it('reports load, memory and the operator notice, and explains jobs lost to a restart', async () => {
    const health = (await ctx.app.inject({ method: 'GET', url: '/api/health' })).json();
    expect(health).toMatchObject({ ok: true, load: 'idle', running: 0, queued: 0, estimatedWaitSeconds: 0, notice: 'Maintenance tonight', memory: { limitMb: 512 } });
    expect(health.memory.usedMb).toBeGreaterThan(0);
    // Earlier tests finished jobs, so the average comes from real run times.
    expect(health.averageJobSeconds).toBeLessThan(30);

    const lost = await ctx.app.inject({ method: 'GET', url: '/api/jobs/from-before-a-restart' });
    expect(lost.statusCode).toBe(404);
    expect(lost.json().error).toMatch(/server restarted \d+ seconds ago/);
  });

  it('fails a job that runs out of memory without taking the server down', async () => {
    const small = await buildApp({ ...loadConfig({}), tempDir: tmp, workerMemoryMb: 4 }, ffmpegPath, { capture: () => {}, flush: async () => {} });
    try {
      const up = await small.app.inject({
        method: 'POST',
        url: '/api/uploads',
        headers: { 'content-type': 'application/octet-stream' },
        payload: Buffer.from(makeGif(80, 80, 12)),
      });
      const created = await small.app.inject({ method: 'POST', url: '/api/jobs', payload: { uploadId: up.json().uploadId, options: { pixelScale: 1, colors: 32 } } });
      let status = created.json();
      for (let i = 0; i < 600 && status.status !== 'error' && status.status !== 'done'; i++) {
        await new Promise((r) => setTimeout(r, 100));
        status = (await small.app.inject({ method: 'GET', url: `/api/jobs/${status.id}` })).json();
      }
      expect(status.status).toBe('error');
      expect(status.error).toMatch(/ran out of memory/);
      expect((await small.app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    } finally {
      await small.app.close();
    }
  });

  it('allows the mod (no Origin) and the configured site, but not other origins', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    const ok = await ctx.app.inject({ method: 'GET', url: '/api/health', headers: { origin: 'https://giftologic.example' } });
    expect(ok.headers['access-control-allow-origin']).toBe('https://giftologic.example');
    const blocked = await ctx.app.inject({ method: 'GET', url: '/api/health', headers: { origin: 'https://evil.example' } });
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('reports anonymous usage events tagged with the client', async () => {
    const up = await ctx.app.inject({
      method: 'POST',
      url: '/api/uploads',
      headers: { 'content-type': 'application/octet-stream', 'x-filename': 'secret-name.gif', 'x-client': 'mod/2.1.0' },
      payload: Buffer.from(makeGif(16, 16, 2)),
    });
    const uploadId = up.json().uploadId as string;
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/jobs',
      headers: { origin: 'https://giftologic.example' },
      payload: { uploadId, options: { displayType: 'logic-display', pixelScale: 8 } },
    });
    const id = created.json().id as string;
    for (let i = 0; i < 600 && !events.some((e) => e.event === 'conversion_finished' && e.props.client === 'web'); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }

    const uploaded = events.find((e) => e.event === 'file_uploaded' && e.props.client === 'mod');
    expect(uploaded?.props).toMatchObject({ client_version: '2.1.0', source_format: 'gif', source_frames: 2 });
    const finished = events.find((e) => e.event === 'conversion_finished' && e.props.client === 'web');
    expect(finished?.props).toMatchObject({ status: 'done', client_version: null, display_type: 'logic-display', source_format: 'gif' });
    expect(finished?.props.processors).toBe((await ctx.app.inject({ method: 'GET', url: `/api/jobs/${id}` })).json().stats.processors);
    expect(JSON.stringify(events)).not.toContain('secret-name');
  });

  it('sends events to the PostHog capture API without person profiles', async () => {
    const received: { url?: string; body: Record<string, unknown> }[] = [];
    const server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (c) => (data += c));
      req.on('end', () => {
        received.push({ url: req.url, body: JSON.parse(data) });
        res.end('{"status":"Ok"}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const analytics = createAnalytics({ posthogKey: 'phc_test', posthogHost: `http://127.0.0.1:${port}` }, { server_version: '9.9.9' });
    analytics.capture('conversion_finished', { client: 'mod', status: 'done' });
    await analytics.flush();
    server.close();

    expect(received).toHaveLength(1);
    expect(received[0]!.url).toBe('/i/v0/e/');
    expect(received[0]!.body).toMatchObject({
      api_key: 'phc_test',
      event: 'conversion_finished',
      properties: { client: 'mod', status: 'done', server_version: '9.9.9', $process_person_profile: false },
    });
  });
});
