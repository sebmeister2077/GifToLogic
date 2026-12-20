# Usage analytics (PostHog)

The GifToLogic server can send **anonymous usage events** to [PostHog](https://posthog.com), so the maintainer can see how much the API is used and whether people use the website or the mod. It is **off unless `POSTHOG_KEY` is set**, so forks and self-hosted servers send nothing by default.

Only the server sends events. The website has no PostHog script, cookies or tracking pixels, and the mod sends nothing to PostHog.

## What is sent

One event per action, from [`apps/server/src/jobs.ts`](../apps/server/src/jobs.ts) via [`apps/server/src/analytics.ts`](../apps/server/src/analytics.ts):

| Event | When | Properties |
| --- | --- | --- |
| `file_uploaded` | A file was accepted. | client, source kind/format, frame count, width, height, size in KB |
| `upload_rejected` | A file couldn't be read. | client, file extension, size in KB |
| `job_rejected` | The queue was full (`503`). | client, queue length |
| `conversion_finished` | A conversion ended. | client, source properties, `status` (`done` / `error` / `cancelled`), error message, queue wait and run time, the main settings (game version, display type and grid, processor, encoding, colours, pixel size, dither, realtime, on/off switch) and result stats (frames, processors, schematic size, estimated fps, simulated accuracy) |

Every event also carries `server_version`.

`client` comes from the `X-Client` header: the site sends `web`, the mod sends `mod/<version>` (from `mod.json`). Requests without the header count as `web` if they have an `Origin` header (only browsers send one), otherwise as `unknown` (mod versions before the header was added, or scripts calling the API directly).

## What is not sent

- File contents, file names, schematic names or descriptions.
- IP addresses or locations. Events come from the server, so PostHog only sees the server's own IP, and GeoIP lookup is turned off (`$geoip_disable`).
- Any user or device identifier. Each event gets a random `distinct_id` and no person profile (`$process_person_profile: false`), so events can't be linked to each other or to a person. PostHog counts conversions, not unique users.

The server's own request logs leave out client IP addresses too (custom `req` serializer in [`apps/server/src/app.ts`](../apps/server/src/app.ts)). This is what the public [privacy policy](https://gif-to-logic.vercel.app/privacy) promises, so update it (`apps/web/src/components/Legal.tsx`) whenever this page changes.

## How it works

- Events are sent with a single `fetch` to PostHog's capture endpoint (`POST <POSTHOG_HOST>/i/v0/e/`). Nothing waits for it, so it adds no delay to requests and needs no extra memory or SDK.
- If PostHog is unreachable, the event is dropped and one warning is logged; conversions are never affected.
- Pending events are flushed when the server shuts down.

## Configuration

| Env var | Default | Description |
| --- | --- | --- |
| `POSTHOG_KEY` | (unset: off) | Project API key (`phc_…`) from PostHog → *Project settings*. It's a write-only key that PostHog designs to be public, but keep it in the host's environment rather than in the repo. |
| `POSTHOG_HOST` | `https://us.i.posthog.com` | Ingestion host of your PostHog region. Use `https://eu.i.posthog.com` for an EU Cloud project. |

To turn analytics off, remove `POSTHOG_KEY` and redeploy.

## Useful insights

In PostHog, go to *Product analytics → New insight → Trends*:

- **Conversions per day by client:** event `conversion_finished`, breakdown by `client`.
- **Mod versions in use:** event `conversion_finished`, filter `client = mod`, breakdown by `client_version`.
- **Failure rate:** event `conversion_finished`, breakdown by `status`; check `error` for the common causes.
- **Capacity:** count of `job_rejected` (queue full) and the average `duration_ms` / `wait_ms` of `conversion_finished`.
- **Popular settings:** breakdown of `conversion_finished` by `processor`, `display_type` or `game_version`.
