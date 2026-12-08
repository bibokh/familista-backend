// Familista — the playback grant
// ─────────────────────────────────────────────────────────────────────────
// A viewer who has passed the live-session rule (src/realtime/live-access.ts)
// receives a token that lets them pull that one session's feeds for five
// minutes. It is signed in the one place every Familista token is
// (security/jwt-tokens.ts), under its own audience, so it is refused as a
// session, a WebSocket ticket or anything else — and anything else is refused
// as it. The page asks for a fresh one before it lapses; an open WebRTC
// connection is not cut when it does, a new one is not admitted.

import { signToken, verifyToken } from '../security/jwt-tokens';
import { LivePath, sessionPrefix } from './live-path';

export const PLAYBACK_TTL_SEC = 300;

export interface PlaybackGrant {
  userId: string;
  /** `club/<clubId>/<kind>/<sessionId>` */
  scope: string;
}

export function mintPlaybackToken(userId: string, scope: string, now: number = Date.now()): { token: string; expiresAt: string } {
  const token = signToken('playback', { sub: userId, scope, iat: Math.floor(now / 1000) }, { expiresIn: PLAYBACK_TTL_SEC });
  return { token, expiresAt: new Date(now + PLAYBACK_TTL_SEC * 1000).toISOString() };
}

/** The grant a token carries, or null for any token that is not a valid, current playback grant. */
export function readPlaybackToken(token: unknown, now: number = Date.now()): PlaybackGrant | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 4096) return null;
  try {
    const p = verifyToken<{ sub?: unknown; scope?: unknown }>('playback', token, now);
    if (typeof p.sub !== 'string' || typeof p.scope !== 'string') return null;
    return { userId: p.sub, scope: p.scope };
  } catch {
    return null;
  }
}

/** Whether a grant reaches this feed: its session, exactly — never a neighbour sharing a prefix. */
export function grantCovers(grant: PlaybackGrant, path: LivePath): boolean {
  return grant.scope === sessionPrefix(path.clubId, path.kind, path.sessionId);
}
