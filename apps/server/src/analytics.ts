import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import type { ServerConfig } from './config.js';

export type AnalyticsProps = Record<string, string | number | boolean | null | undefined>;

/** Anonymous usage events (see docs/analytics.md). Capturing never throws and never delays a request. */
export interface Analytics {
  capture(event: string, properties: AnalyticsProps): void;
  /** Waits for events that are still being sent. */
  flush(): Promise<void>;
}

export interface ClientInfo {
  /** `mod`, `web`, or `unknown` (older mods and other API users send no `X-Client` header). */
  client: string;
  clientVersion: string | null;
}

export const noAnalytics: Analytics = { capture: () => {}, flush: async () => {} };

/** Reads `X-Client: mod/2.0.0` or `X-Client: web`; falls back to the Origin header, which only browsers send. */
export function clientInfo(headers: IncomingHttpHeaders): ClientInfo {
  const raw = headers['x-client'];
  const match = /^(mod|web)(?:\/([\w.+-]{1,32}))?$/.exec(String(Array.isArray(raw) ? raw[0] : (raw ?? '')).trim());
  if (match) return { client: match[1]!, clientVersion: match[2] ?? null };
  return { client: headers.origin ? 'web' : 'unknown', clientVersion: null };
}

/** Sends events to PostHog's capture API when POSTHOG_KEY is set; otherwise does nothing. */
export function createAnalytics(
  config: Pick<ServerConfig, 'posthogKey' | 'posthogHost'>,
  common: AnalyticsProps = {},
  warn: (message: string) => void = () => {},
): Analytics {
  const key = config.posthogKey;
  if (!key) return noAnalytics;
  const url = `${config.posthogHost}/i/v0/e/`;
  const pending = new Set<Promise<void>>();
  let warned = false;
  return {
    capture(event, properties) {
      const body = JSON.stringify({
        api_key: key,
        event,
        // Events are not tied to people: each one gets its own random id and no person profile.
        distinct_id: randomUUID(),
        timestamp: new Date().toISOString(),
        properties: { ...common, ...properties, $process_person_profile: false, $geoip_disable: true },
      });
      const sent = fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(10_000) })
        .then((res) => {
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
        })
        .catch((e: unknown) => {
          if (warned) return;
          warned = true;
          warn(`PostHog capture failed (${e instanceof Error ? e.message : e}); check POSTHOG_KEY and POSTHOG_HOST. Further failures are not logged.`);
        })
        .finally(() => pending.delete(sent));
      pending.add(sent);
    },
    async flush() {
      await Promise.all([...pending]);
    },
  };
}
