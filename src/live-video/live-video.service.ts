// Familista — live video for a club's own match or training session
// ─────────────────────────────────────────────────────────────────────────
// One question: may this viewer watch this session live, and if so, what is
// actually on air? The first half is the rule the live data streams already
// keep (src/realtime/live-access.ts). The second is asked of the media
// server's own API every time; nothing here remembers or assumes that a feed
// is up, so a page can never show a camera as live that is not.
//
// Configuration (all optional; without them the answer is "not configured",
// which is the truth on any deployment that has no media server):
//   LIVE_VIDEO_API_URL      MediaMTX control API, reachable from this host only
//   LIVE_VIDEO_WEBRTC_URL   MediaMTX WebRTC (WHEP) listener, private
//   LIVE_VIDEO_HLS_URL      MediaMTX HLS listener, private
// The browser never talks to those: it reaches them through this backend's
// /api/v1/live-video/play proxy, so the page's CSP stays 'self'.

import { prisma } from '../config/database';
import { mayWatchMatchLive, mayWatchTrainingLive, LiveViewer } from '../realtime/live-access';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import { FeedOrigin, LiveSessionKind, originOf, parseLivePath, sessionPrefix } from './live-path';
import { mintPlaybackToken } from './playback-token';

export const PLAY_ROUTE = '/api/v1/live-video/play';

export interface LiveFeed {
  path: string;
  feed: string;
  origin: FeedOrigin;
  /** The media server reports the feed as publishing right now. */
  online: boolean;
  onlineSince: string | null;
  ingest: string | null;
  codecs: string[];
  readers: number;
  inboundBytes: number;
  whep: string;
  hls: string;
}

export type Unavailable = 'NOT_CONFIGURED' | 'MEDIA_SERVER_UNREACHABLE' | 'NO_FEED';

export interface PlaybackDescriptor {
  session: { kind: LiveSessionKind; id: string };
  available: boolean;
  reason: Unavailable | null;
  /** Set only when at least one feed is online. */
  token: string | null;
  expiresAt: string | null;
  feeds: LiveFeed[];
  checkedAt: string;
}

interface MtxPathItem {
  name?: string;
  online?: boolean;
  ready?: boolean;
  onlineTime?: string | null;
  readyTime?: string | null;
  source?: { type?: string } | null;
  tracks2?: Array<{ codec?: string }>;
  tracks?: string[];
  readerCount?: number;
  readers?: unknown[];
  inboundBytes?: number;
  bytesReceived?: number;
}

export function mediaConfig(env: NodeJS.ProcessEnv = process.env) {
  const api = env.LIVE_VIDEO_API_URL?.replace(/\/+$/, '');
  const webrtc = env.LIVE_VIDEO_WEBRTC_URL?.replace(/\/+$/, '');
  const hls = env.LIVE_VIDEO_HLS_URL?.replace(/\/+$/, '');
  return api && webrtc && hls ? { api, webrtc, hls } : null;
}

async function loadSession(kind: LiveSessionKind, id: string) {
  const args = { where: { id }, select: { id: true, clubId: true, teamId: true } } as const;
  return kind === 'match' ? prisma.match.findUnique(args) : prisma.trainingSession.findUnique(args);
}

/** The session's feeds as the media server reports them, or null when it cannot be asked. */
export async function feedsOf(apiBase: string, prefix: string, fetchImpl: typeof fetch = fetch): Promise<LiveFeed[] | null> {
  let items: MtxPathItem[];
  try {
    const res = await fetchImpl(`${apiBase}/v3/paths/list?itemsPerPage=1000`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return null;
    items = ((await res.json()) as { items?: MtxPathItem[] }).items ?? [];
  } catch {
    return null;
  }
  return items
    .filter((it) => typeof it.name === 'string' && it.name.startsWith(`${prefix}/`) && parseLivePath(it.name))
    .map((it) => {
      const path = it.name as string;
      const feed = path.slice(prefix.length + 1);
      return {
        path,
        feed,
        origin: originOf(feed),
        online: Boolean(it.online ?? it.ready),
        onlineSince: it.onlineTime ?? it.readyTime ?? null,
        ingest: it.source?.type ?? null,
        codecs: it.tracks2 ? it.tracks2.map((t) => String(t.codec ?? '')).filter(Boolean) : (it.tracks ?? []),
        readers: it.readerCount ?? it.readers?.length ?? 0,
        inboundBytes: it.inboundBytes ?? it.bytesReceived ?? 0,
        whep: `${PLAY_ROUTE}/${path}/whep`,
        hls: `${PLAY_ROUTE}/${path}/index.m3u8`,
      };
    })
    .sort((a, b) => a.feed.localeCompare(b.feed));
}

export async function playbackFor(
  viewer: LiveViewer & { userId: string },
  kind: LiveSessionKind,
  id: string,
  deps: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; now?: number } = {},
): Promise<PlaybackDescriptor> {
  const session = await loadSession(kind, id);
  if (!session) throw new NotFoundError(kind === 'match' ? 'Match' : 'Training session');
  const cleared = kind === 'match' ? await mayWatchMatchLive(viewer, session) : await mayWatchTrainingLive(viewer, session);
  if (!cleared) throw new ForbiddenError('You do not have access to this session');

  const now = deps.now ?? Date.now();
  const base: PlaybackDescriptor = {
    session: { kind, id }, available: false, reason: null, token: null, expiresAt: null, feeds: [], checkedAt: new Date(now).toISOString(),
  };
  const cfg = mediaConfig(deps.env);
  if (!cfg) return { ...base, reason: 'NOT_CONFIGURED' };

  const prefix = sessionPrefix(session.clubId, kind, session.id);
  const feeds = await feedsOf(cfg.api, prefix, deps.fetchImpl);
  if (!feeds) return { ...base, reason: 'MEDIA_SERVER_UNREACHABLE' };
  if (!feeds.some((f) => f.online)) return { ...base, feeds, reason: 'NO_FEED' };

  const grant = mintPlaybackToken(viewer.userId, prefix, now);
  return { ...base, available: true, token: grant.token, expiresAt: grant.expiresAt, feeds };
}
