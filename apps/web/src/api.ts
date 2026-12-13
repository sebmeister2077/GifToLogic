import type { ConvertOptions } from '@giftologic/core';

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? 'http://localhost:8787';

/** Lets the server count site and mod usage separately (see docs/analytics.md). */
const CLIENT_HEADER = 'web';

export interface SourceInfo {
  kind: 'animated' | 'still' | 'video' | 'sequence';
  format: string;
  width: number | null;
  height: number | null;
  frames: number | null;
  durationMs: number | null;
  fps: number | null;
}

export interface UploadResponse {
  uploadId: string;
  filename: string;
  size: number;
  info: SourceInfo;
  expiresAt: number;
}

export interface JobStats {
  frames: number;
  sourceFrames: number;
  colors: number;
  imageWidth: number;
  imageHeight: number;
  displays: number;
  processors: number;
  processorType: string;
  schematicWidth: number;
  schematicHeight: number;
  totalInstructions: number;
  totalRects: number;
  loopMs: number;
  targetFps: number;
  estimatedFps: number;
  startupMs: number;
  realtime: boolean;
  toggle: boolean;
  batchSize: number;
  buildCost: Record<string, number>;
  schematicBytes: number;
  simulatedAccuracy: number;
  droppedCommands: number;
}

export interface JobStatus {
  id: string;
  status: 'queued' | 'decoding' | 'converting' | 'done' | 'error' | 'cancelled';
  stage: string;
  progress: number;
  queuePosition: number;
  error: string | null;
  stats: JobStats | null;
  warnings: string[];
}

export interface JobResult {
  name: string;
  base64: string;
  stats: JobStats;
  warnings: string[];
}

export interface PreviewData {
  width: number;
  height: number;
  delays: number[];
  data: string;
  accuracy: number[];
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

export function health(): Promise<{ ok: boolean; version: string; queue: number }> {
  return request('/api/health');
}

export function limits(): Promise<{ maxUploadMb: number; ttlMinutes: number }> {
  return request('/api/limits');
}

/** Uses XHR because fetch cannot report upload progress. Rejects with an AbortError when `signal` fires. */
export function uploadFile(file: File, onProgress: (fraction: number) => void, signal?: AbortSignal): Promise<UploadResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Upload cancelled', 'AbortError'));
      return;
    }
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_URL}/api/uploads`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Filename', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Client', CLIENT_HEADER);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    xhr.onload = () => {
      let body: UploadResponse & { error?: string };
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
        return;
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error(body.error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Could not reach the server.'));
    xhr.send(file);
  });
}

export function createJob(uploadId: string, options: ConvertOptions): Promise<JobStatus> {
  return request('/api/jobs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Client': CLIENT_HEADER },
    body: JSON.stringify({ uploadId, options }),
  });
}

export function getJob(id: string): Promise<JobStatus> {
  return request(`/api/jobs/${id}`);
}

export function cancelJob(id: string): Promise<JobStatus> {
  return request(`/api/jobs/${id}/cancel`, { method: 'POST' });
}

export function getResult(id: string): Promise<JobResult> {
  return request(`/api/jobs/${id}/result`);
}

export function getPreview(id: string): Promise<PreviewData> {
  return request(`/api/jobs/${id}/preview`);
}

export function mschUrl(id: string): string {
  return `${API_URL}/api/jobs/${id}/result?format=msch`;
}
