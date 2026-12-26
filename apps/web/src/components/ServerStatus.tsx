import type { ServerHealth } from '../api';

export type ServerState = 'waking' | 'online' | 'offline';

export function formatWait(seconds: number): string {
  return seconds < 60 ? 'under a minute' : `~${Math.round(seconds / 60)} min`;
}

function summary(state: ServerState, h: ServerHealth | null): { level: string; text: string } {
  if (state === 'waking') return { level: 'waking', text: 'Waking up the server… (can take ~1 min)' };
  if (state === 'offline') return { level: 'offline', text: 'Server unreachable. Retrying… (it may be restarting)' };
  if (!h?.load) return { level: 'online', text: 'Server online' };
  if (h.load === 'full') return { level: 'offline', text: 'Server full: the queue is at its limit, try again in a few minutes' };
  if (h.load === 'idle') return { level: 'online', text: 'Server online · idle' };
  const parts = [`${h.running ?? 0} converting`];
  if (h.queued) parts.push(`${h.queued} waiting`);
  const wait = h.estimatedWaitSeconds ? ` · a new conversion starts in ${formatWait(h.estimatedWaitSeconds)}` : '';
  return { level: 'busy', text: `Server busy · ${parts.join(', ')}${wait}` };
}

/** Live server badge: load, memory and the operator's notice, so people know what to expect from the small free server. */
export function ServerStatus({ state, health }: { state: ServerState; health: ServerHealth | null }) {
  const { level, text } = summary(state, health);
  const memory = state === 'online' ? health?.memory : undefined;
  const share = memory ? Math.min(1, memory.usedMb / memory.limitMb) : 0;
  const memoryLevel = share >= 0.85 ? 'high' : share >= 0.6 ? 'medium' : 'low';
  return (
    <div className="server-status" role="status">
      <div className="server-row">
        <span className={`server ${level}`}>
          <span className="dot" aria-hidden />
          {text}
        </span>
        {memory && (
          <span className="memory" title="Memory used by the server. Conversions fail or restart the server when it runs out.">
            <span className="memory-label">
              Memory {memory.usedMb} / {memory.limitMb} MB
            </span>
            <span className={`memory-bar ${memoryLevel}`}>
              <span style={{ width: `${Math.round(share * 100)}%` }} />
            </span>
          </span>
        )}
      </div>
      {health?.notice && <p className="server-notice">{health.notice}</p>}
      <p className="hint server-note">
        GifToLogic runs on one small free server ({health?.memory?.limitMb ?? 512} MB of memory) shared by everyone, so conversions take turns. Big
        ones (long videos, high resolution, many colours or displays) need the most memory and can make the server restart, which stops every
        conversion in progress. If that happens, wait a minute and try again with lighter settings.
      </p>
    </div>
  );
}
