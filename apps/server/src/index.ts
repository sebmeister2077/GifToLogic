import ffmpegStatic from 'ffmpeg-static';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';

const config = loadConfig();
const ffmpegPath = config.ffmpegPath ?? (ffmpegStatic as unknown as string | null);
if (!ffmpegPath) throw new Error('No ffmpeg binary found. Set FFMPEG_PATH.');

const { app } = await buildApp(config, ffmpegPath);
await app.listen({ port: config.port, host: config.host });

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}
