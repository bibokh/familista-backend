// Familista — live video (mounted at /api/v1/live-video)
// ─────────────────────────────────────────────────────────────────────────
//   POST /playback        signed in; the live-session rule; what is on air
//                         and a five-minute grant to watch it
//   POST /mediamtx-auth   the media server's own question (authMethod: http),
//                         authenticated with MEDIAMTX_AUTH_KEY as HTTP Basic
//                         credentials; refused outright when the key is unset
//   /play/<path>/…        the browser's only way to the media server: WHEP
//                         offer and session, LL-HLS playlists and parts. Each
//                         request carries the grant; the media server checks
//                         it again through /mediamtx-auth.

import { Readable } from 'stream';
import express, { NextFunction, Request, Response, Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { logger } from '../utils/logger';
import { isLiveId, isLiveKind, parseLivePath } from '../live-video/live-path';
import { decideMediaMtx, sameSecret } from '../live-video/mediamtx-auth';
import { grantCovers, readPlaybackToken } from '../live-video/playback-token';
import { PLAY_ROUTE, mediaConfig, playbackFor } from '../live-video/live-video.service';

const router = Router();

router.post('/playback', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { kind, id } = (req.body ?? {}) as { kind?: unknown; id?: unknown };
    if (!isLiveKind(kind) || !isLiveId(id)) {
      res.status(400).json({ success: false, message: 'kind must be match or training, with a session id' });
      return;
    }
    const u = req.user!;
    const data = await playbackFor({ userId: u.id, clubId: u.clubId, role: u.role }, kind, id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

function basicPassword(header: string | undefined): string | null {
  if (!header?.startsWith('Basic ')) return null;
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  return i < 0 ? null : decoded.slice(i + 1);
}

router.post('/mediamtx-auth', async (req: Request, res: Response) => {
  const key = process.env.MEDIAMTX_AUTH_KEY;
  if (!key) { res.status(503).end(); return; }
  if (!sameSecret(basicPassword(req.headers.authorization), key)) { res.status(401).end(); return; }
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
    const decision = await decideMediaMtx({
      ip: str(body.ip), user: str(body.user), password: str(body.password), token: str(body.token),
      action: str(body.action), path: str(body.path), protocol: str(body.protocol), query: str(body.query),
    });
    if (decision.allow) { res.status(200).end(); return; }
    logger.info('[live-video] media action refused', { action: body.action, path: body.path, protocol: body.protocol, reason: decision.reason });
    res.status(401).end();
  } catch (err) {
    logger.error('[live-video] media auth failed closed', { err: (err as Error).message });
    res.status(500).end();
  }
});

// ── The proxy ──────────────────────────────────────────────────────────────

const HLS_FILE = /^[A-Za-z0-9_.-]+\.(?:m3u8|mp4|m4s)$/;
const WHEP_SESSION = /^whep\/[0-9a-f-]{36}$/;
// LL-HLS blocking-reload parameters, and the media server's own HLS session id.
const HLS_QUERY: Record<string, RegExp> = {
  _HLS_msn: /^\d{1,10}$/, _HLS_part: /^\d{1,6}$/, _HLS_skip: /^(?:YES|v2)$/, session: /^[0-9a-f-]{36}$/,
};
const PASS_HEADERS = ['content-type', 'etag', 'cache-control', 'accept-patch', 'link', 'content-length'];

function upstreamFor(method: string, rest: string, cfg: { webrtc: string; hls: string }, path: string, query: Request['query']): string | null {
  if (rest === 'whep' && method === 'POST') return `${cfg.webrtc}/${path}/whep`;
  if (WHEP_SESSION.test(rest) && (method === 'PATCH' || method === 'DELETE')) return `${cfg.webrtc}/${path}/${rest}`;
  if (HLS_FILE.test(rest) && method === 'GET') {
    const q = new URLSearchParams();
    for (const [k, shape] of Object.entries(HLS_QUERY)) {
      const v = query[k];
      if (typeof v === 'string' && shape.test(v)) q.set(k, v);
    }
    const qs = q.toString();
    return `${cfg.hls}/${path}/${rest}${qs ? `?${qs}` : ''}`;
  }
  return null;
}

async function playProxy(req: Request, res: Response): Promise<void> {
  const m = /^\/play\/(club\/[^/]+\/[^/]+\/[^/]+\/[^/]+)\/(.+)$/.exec(req.path);
  const path = m ? parseLivePath(m[1]) : null;
  if (!m || !path) { res.status(404).end(); return; }

  const auth = req.headers.authorization;
  const token = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
  const grant = readPlaybackToken(token);
  if (!grant || !grantCovers(grant, path)) { res.status(401).end(); return; }

  const cfg = mediaConfig();
  if (!cfg) { res.status(503).end(); return; }
  const target = upstreamFor(req.method, m[2], cfg, m[1], req.query);
  if (!target) { res.status(404).end(); return; }

  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    const ct = req.headers['content-type'];
    if (ct) headers['Content-Type'] = ct;
    const ifMatch = req.headers['if-match'];
    if (typeof ifMatch === 'string') headers['If-Match'] = ifMatch;
    const hasBody = req.method === 'POST' || req.method === 'PATCH';
    const up = await fetch(target, {
      method: req.method,
      headers,
      body: hasBody && typeof req.body === 'string' ? req.body : undefined,
      signal: abort.signal,
    });

    res.status(up.status);
    for (const h of PASS_HEADERS) {
      const v = up.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    const loc = up.headers.get('location');
    if (loc) {
      const s = /\/(whep\/[0-9a-f-]{36})(?:\?.*)?$/.exec(loc);
      if (s) res.setHeader('Location', `${PLAY_ROUTE}/${m[1]}/${s[1]}`);
    }
    if (!up.headers.get('cache-control')) res.setHeader('Cache-Control', 'no-store');
    if (!up.body) { res.end(); return; }
    Readable.fromWeb(up.body as import('stream/web').ReadableStream).on('error', () => res.destroy()).pipe(res);
  } catch (err) {
    if (abort.signal.aborted) return;
    logger.warn('[live-video] media server did not answer', { err: (err as Error).message });
    if (!res.headersSent) res.status(502).end();
    else res.destroy();
  }
}

const sdp = express.text({ type: ['application/sdp', 'application/trickle-ice-sdpfrag'], limit: '64kb' });
router.get('/play/*', playProxy);
router.post('/play/*', sdp, playProxy);
router.patch('/play/*', sdp, playProxy);
router.delete('/play/*', playProxy);

export default router;
