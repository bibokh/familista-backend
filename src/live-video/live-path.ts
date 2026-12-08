// Familista — the live-video path contract
// ─────────────────────────────────────────────────────────────────────────
// Every live feed lives at one path on the media server, and the path is the
// tenant boundary:
//
//   club/<clubId>/<match|training>/<sessionId>/<feed>
//
//   feed = test           a controlled test pattern published from the media
//                         host itself. Never a camera; always labelled so.
//        | cam-<cameraId> a camera from the club's registry (Camera), publishing
//                         with a credential derived from its own key.
//
// A playback grant covers one session's prefix, so a viewer cleared for a match
// can open each of its feeds and nothing else. Anything that does not parse is
// refused, which is how a path outside the contract is kept off the server.

export type LiveSessionKind = 'match' | 'training';
export type FeedOrigin = 'TEST_PATTERN' | 'CAMERA';

export interface LivePath {
  clubId: string;
  kind: LiveSessionKind;
  sessionId: string;
  feed: string;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const FEED = /^(?:test|cam-[A-Za-z0-9_-]{1,64})$/;

export const isLiveId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);
export const isLiveKind = (v: unknown): v is LiveSessionKind => v === 'match' || v === 'training';

/** The prefix every feed of one session shares, and the scope a playback grant names. */
export function sessionPrefix(clubId: string, kind: LiveSessionKind, sessionId: string): string {
  if (!isLiveId(clubId) || !isLiveKind(kind) || !isLiveId(sessionId)) throw new Error('invalid live session');
  return `club/${clubId}/${kind}/${sessionId}`;
}

export function formatLivePath(p: LivePath): string {
  if (!FEED.test(p.feed)) throw new Error('invalid live feed');
  return `${sessionPrefix(p.clubId, p.kind, p.sessionId)}/${p.feed}`;
}

/** The path, or null for anything outside the contract. Never throws. */
export function parseLivePath(raw: unknown): LivePath | null {
  if (typeof raw !== 'string') return null;
  const parts = raw.replace(/^\/+|\/+$/g, '').split('/');
  if (parts.length !== 5 || parts[0] !== 'club') return null;
  const [, clubId, kind, sessionId, feed] = parts;
  if (!isLiveId(clubId) || !isLiveKind(kind) || !isLiveId(sessionId) || !FEED.test(feed)) return null;
  return { clubId, kind, sessionId, feed };
}

export const originOf = (feed: string): FeedOrigin => (feed === 'test' ? 'TEST_PATTERN' : 'CAMERA');
export const cameraIdOf = (feed: string): string | null => (feed.startsWith('cam-') ? feed.slice(4) : null);
