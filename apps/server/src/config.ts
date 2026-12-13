import os from 'node:os';
import path from 'node:path';

export interface ServerConfig {
  port: number;
  host: string;
  /** Allowed browser origins; requests without an Origin header (the mod) are always allowed. */
  allowedOrigins: string[];
  maxUploadBytes: number;
  /** How long uploads and job results are kept. */
  ttlMs: number;
  /** Max conversion time per job. */
  jobTimeoutMs: number;
  concurrency: number;
  maxQueue: number;
  tempDir: string;
  ffmpegPath: string | null;
  rateLimitPerMinute: number;
  uploadsPerMinute: number;
  /** Cap on frames * width * height per job (bounds memory). */
  maxTotalPixels: number;
  /** PostHog project API key; usage analytics are off when null. */
  posthogKey: string | null;
  posthogHost: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const num = (key: string, fallback: number) => {
    const v = Number(env[key]);
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  return {
    port: num('PORT', 8787),
    host: env.HOST ?? '0.0.0.0',
    allowedOrigins: (env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    maxUploadBytes: num('MAX_UPLOAD_MB', 50) * 1024 * 1024,
    ttlMs: num('JOB_TTL_MINUTES', 15) * 60_000,
    jobTimeoutMs: num('JOB_TIMEOUT_SECONDS', 180) * 1000,
    concurrency: num('JOB_CONCURRENCY', 1),
    maxQueue: num('MAX_QUEUE', 20),
    tempDir: env.TEMP_DIR ?? path.join(os.tmpdir(), 'giftologic'),
    ffmpegPath: env.FFMPEG_PATH ?? null,
    rateLimitPerMinute: num('RATE_LIMIT_PER_MINUTE', 240),
    uploadsPerMinute: num('UPLOADS_PER_MINUTE', 10),
    maxTotalPixels: num('MAX_TOTAL_PIXELS', 20_000_000),
    posthogKey: env.POSTHOG_KEY?.trim() || null,
    posthogHost: (env.POSTHOG_HOST?.trim() || 'https://us.i.posthog.com').replace(/\/+$/, ''),
  };
}
