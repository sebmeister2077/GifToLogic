import Fastify from 'fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { defaultOptions } from '@giftologic/core';
import type { ServerConfig } from './config.js';
import { clientInfo, createAnalytics } from './analytics.js';
import type { Analytics } from './analytics.js';
import { HttpError, JobManager } from './jobs.js';
import type { Job } from './jobs.js';

export const VERSION = '1.0.0';

export interface AppContext {
  app: FastifyInstance;
  jobs: JobManager;
}

function jobView(job: Job, jobs: JobManager) {
  const queuePosition = job.status === 'queued' ? jobs.queuePosition(job) : 0;
  return {
    id: job.id,
    status: job.status,
    stage: job.stage,
    progress: Math.round(job.progress * 1000) / 1000,
    queuePosition,
    estimatedWaitSeconds: queuePosition > 0 ? Math.round(jobs.estimatedWaitMs(jobs.load.running + queuePosition - 1) / 1000) : 0,
    error: job.error,
    stats: job.result?.stats ?? null,
    warnings: job.result?.warnings ?? [],
  };
}

function ago(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} seconds ago`;
  return `${Math.round(s / 60)} minutes ago`;
}

export async function buildApp(config: ServerConfig, ffmpegPath: string, analytics?: Analytics): Promise<AppContext> {
  const app = Fastify({
    // Fastify's default request log includes the client IP; leave it out (see the privacy policy).
    logger: process.env.NODE_ENV !== 'test' && { serializers: { req: (req: FastifyRequest) => ({ method: req.method, url: req.url }) } },
    bodyLimit: 1024 * 1024,
  });
  const events = analytics ?? createAnalytics(config, { server_version: VERSION }, (m) => app.log.warn(m));
  if (!analytics) {
    app.log.info(
      config.posthogKey
        ? `Usage analytics on: sending to ${config.posthogHost} with key ${config.posthogKey.slice(0, 8)}…`
        : 'Usage analytics off (POSTHOG_KEY is not set).',
    );
  }
  const jobs = new JobManager(config, ffmpegPath, events);
  app.addHook('onClose', async () => {
    await jobs.close();
    await events.flush();
  });

  await app.register(cors, {
    // The mod sends no Origin header; browsers must come from an allowed origin.
    origin: (origin, cb) => {
      if (!origin || config.allowedOrigins.includes('*') || config.allowedOrigins.includes(origin)) cb(null, true);
      else cb(new Error('Origin not allowed'), false);
    },
    methods: ['GET', 'POST'],
  });
  await app.register(rateLimit, { max: config.rateLimitPerMinute, timeWindow: '1 minute' });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: config.maxUploadBytes }, (_req, body, done) =>
    done(null, body),
  );

  app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => {
    const status = error instanceof HttpError ? error.statusCode : (error.statusCode ?? 500);
    if (status >= 500) app.log.error(error);
    const message =
      status === 413 ? `File too large (max ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB).` : status >= 500 && !(error instanceof HttpError) ? 'Internal server error' : error.message;
    void reply.status(status).send({ error: message });
  });

  // Polled by the site and the mod to show how loaded the server is (and wakes a sleeping Render instance).
  app.get('/api/health', async () => {
    const { running, queued } = jobs.load;
    return {
      ok: true,
      version: VERSION,
      queue: running + queued,
      running,
      queued,
      maxQueue: config.maxQueue,
      load: queued >= config.maxQueue ? 'full' : running + queued > 0 ? 'busy' : 'idle',
      estimatedWaitSeconds: Math.round(jobs.estimatedWaitMs(running + queued) / 1000),
      averageJobSeconds: Math.round(jobs.averageJobMs / 1000),
      memory: { usedMb: Math.round(process.memoryUsage.rss() / 1024 / 1024), limitMb: config.memoryLimitMb },
      uptimeSeconds: Math.round((Date.now() - jobs.startedAt) / 1000),
      notice: config.statusNotice,
    };
  });

  app.get('/api/limits', async () => ({
    maxUploadMb: Math.round(config.maxUploadBytes / 1024 / 1024),
    maxTotalPixels: config.maxTotalPixels,
    ttlMinutes: Math.round(config.ttlMs / 60_000),
    defaults: defaultOptions,
  }));

  app.post(
    '/api/uploads',
    { config: { rateLimit: { max: config.uploadsPerMinute, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const body = req.body;
      if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, 'Send the file as the raw request body (Content-Type: application/octet-stream).');
      const header = req.headers['x-filename'];
      const filename = decodeURIComponent(String(Array.isArray(header) ? header[0] : (header ?? 'upload'))).slice(0, 200);
      const upload = await jobs.addUpload(body, filename, clientInfo(req.headers));
      return reply.status(201).send({
        uploadId: upload.id,
        filename: upload.filename,
        size: upload.size,
        info: upload.info,
        expiresAt: upload.createdAt + config.ttlMs,
      });
    },
  );

  app.post('/api/jobs', async (req, reply) => {
    const body = (req.body ?? {}) as { uploadId?: unknown; options?: unknown };
    if (typeof body.uploadId !== 'string') throw new HttpError(400, 'uploadId is required.');
    const job = jobs.createJob(body.uploadId, body.options ?? {}, clientInfo(req.headers));
    return reply.status(202).send(jobView(job, jobs));
  });

  const getJob = (id: string): Job => {
    const job = jobs.jobs.get(id);
    if (job) return job;
    // Jobs live in memory, so a restart (usually running out of memory) loses them; say so instead of "expired".
    const uptime = Date.now() - jobs.startedAt;
    if (uptime < config.ttlMs) {
      throw new HttpError(
        404,
        `Job not found: the server restarted ${ago(uptime)}, which stops all conversions. It runs on a small free server and restarts when it runs out of memory. Please convert again, with lighter settings if it keeps happening.`,
      );
    }
    throw new HttpError(404, 'Job not found or expired.');
  };

  const getResult = (id: string) => {
    const job = getJob(id);
    if (job.status === 'error') throw new HttpError(422, job.error ?? 'Conversion failed.');
    if (job.status === 'cancelled') throw new HttpError(409, 'The job was cancelled.');
    if (!job.result) throw new HttpError(409, 'The job is not finished yet.');
    return { job, result: job.result };
  };

  app.get<{ Params: { id: string } }>('/api/jobs/:id', { config: { rateLimit: false } }, async (req) => jobView(getJob(req.params.id), jobs));

  app.post<{ Params: { id: string } }>('/api/jobs/:id/cancel', async (req) => jobView(jobs.cancel(req.params.id), jobs));

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>('/api/jobs/:id/result', async (req, reply) => {
    const { job, result } = getResult(req.params.id);
    if (req.query.format === 'msch') {
      const name = job.options.name.replace(/[^\w.-]+/g, '_') || 'schematic';
      return reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Disposition', `attachment; filename="${name}.msch"`)
        .send(Buffer.from(result.schematic));
    }
    return { name: job.options.name, base64: result.base64, stats: result.stats, warnings: result.warnings };
  });

  app.get<{ Params: { id: string } }>('/api/jobs/:id/preview', async (req) => getResult(req.params.id).result.preview);

  return { app, jobs };
}
