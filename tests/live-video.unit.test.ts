/**
 * tests/live-video.unit.test.ts
 *
 * Live video for a club's own match or training session (src/live-video).
 *
 *   · the path contract is the tenant boundary, and anything outside it is refused;
 *   · a playback grant is its own kind of token, lives five minutes and covers
 *     exactly one session;
 *   · the media server's question is answered from that grant (read), the
 *     camera registry (publish) or the media host itself (test pattern, API);
 *   · /playback takes the live-session rule, and reports the feeds the media
 *     server reports — never a feed it does not, never a grant with nothing on air;
 *   · /play reaches only the media server's WHEP and LL-HLS endpoints, and only
 *     with a grant for that session.
 *
 * Real router, real access service and real token signing; the database and the
 * media server are fixtures.
 */

import http from 'http';
import { AddressInfo } from 'net';
import { createHmac } from 'crypto';
import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';

const CLUB_A = '11111111-1111-4111-8111-111111111111';
const CLUB_B = '11111111-1111-4111-8111-bbbbbbbbbbbb';
const TEAM_1 = '33333333-3333-4333-8333-333333333331';
const TEAM_2 = '33333333-3333-4333-8333-333333333332';
const MATCH = '22222222-2222-4222-8222-222222222221';
const MATCH_B = '22222222-2222-4222-8222-2222222222bb';
const TRAINING = '44444444-4444-4444-8444-444444444441';
const CAM = '55555555-5555-4555-8555-555555555551';
const CAM_KEY = Buffer.from('camera-key-for-tests-0123456789ab').toString('base64');

type Person = { id: string; role: string; clubId: string; memberships: Array<{ teamId: string | null; role: string }> };
const people: Record<string, Person> = {
  'coach-on-team':   { id: 'coach-on-team', role: 'HEAD_COACH', clubId: CLUB_A, memberships: [{ teamId: TEAM_1, role: 'HEAD_COACH' }] },
  'coach-elsewhere': { id: 'coach-elsewhere', role: 'HEAD_COACH', clubId: CLUB_A, memberships: [{ teamId: TEAM_2, role: 'HEAD_COACH' }] },
  'coach-club-b':    { id: 'coach-club-b', role: 'HEAD_COACH', clubId: CLUB_B, memberships: [{ teamId: null, role: 'HEAD_COACH' }] },
};
const MATCHES: Record<string, { id: string; clubId: string; teamId: string | null }> = {
  [MATCH]: { id: MATCH, clubId: CLUB_A, teamId: TEAM_1 },
  [MATCH_B]: { id: MATCH_B, clubId: CLUB_B, teamId: null },
};
const TRAININGS: Record<string, { id: string; clubId: string; teamId: string | null }> = {
  [TRAINING]: { id: TRAINING, clubId: CLUB_A, teamId: TEAM_1 },
};
const CAMERAS: Record<string, { id: string; clubId: string; status: string; secretRef: null; hmacSecret: string }> = {
  [CAM]: { id: CAM, clubId: CLUB_A, status: 'ACTIVE', secretRef: null, hmacSecret: CAM_KEY },
};

jest.mock('../src/config/database', () => ({
  prisma: {
    team: { findUnique: async ({ where }: { where: { id: string } }) => ({ [TEAM_1]: { id: TEAM_1, clubId: CLUB_A }, [TEAM_2]: { id: TEAM_2, clubId: CLUB_A } } as Record<string, unknown>)[where.id] ?? null },
    membership: { findMany: async ({ where }: { where: { userId: string; clubId: string } }) => (people[where.userId]?.clubId === where.clubId ? people[where.userId].memberships : []) },
    platformAdmin: { findUnique: async () => null },
    match: { findUnique: async ({ where }: { where: { id: string } }) => MATCHES[where.id] ?? null },
    trainingSession: { findUnique: async ({ where }: { where: { id: string } }) => TRAININGS[where.id] ?? null },
    camera: { findUnique: async ({ where }: { where: { id: string } }) => CAMERAS[where.id] ?? null },
  },
}));

jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req: { headers: Record<string, string>; user?: unknown }, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) => {
    const p = people[req.headers['x-test-user']];
    if (!p) { res.status(401).json({ success: false }); return; }
    req.user = { id: p.id, role: p.role, clubId: p.clubId };
    next();
  },
}));

import { formatLivePath, parseLivePath, sessionPrefix } from '../src/live-video/live-path';
import { PLAYBACK_TTL_SEC, grantCovers, mintPlaybackToken, readPlaybackToken } from '../src/live-video/playback-token';
import { decideMediaMtx, publishMessage } from '../src/live-video/mediamtx-auth';
import { signToken, verifyToken } from '../src/security/jwt-tokens';
import liveVideoRoutes from '../src/routes/live-video.routes';

const PREFIX_A = `club/${CLUB_A}/match/${MATCH}`;
const PATH_TEST = `${PREFIX_A}/test`;
const PATH_CAM = `${PREFIX_A}/cam-${CAM}`;
const ENV = { LIVE_VIDEO_TEST_PUBLISH_KEY: 'test-publish-key' } as NodeJS.ProcessEnv;
const camSig = (path: string, key = CAM_KEY) => createHmac('sha256', Buffer.from(key, 'base64')).update(publishMessage(path)).digest('base64url');

describe('the path contract', () => {
  it('parses a session feed and nothing else', () => {
    expect(parseLivePath(PATH_TEST)).toEqual({ clubId: CLUB_A, kind: 'match', sessionId: MATCH, feed: 'test' });
    expect(parseLivePath(`/${PATH_CAM}/`)).toMatchObject({ feed: `cam-${CAM}` });
    for (const bad of [
      `club/${CLUB_A}/match/${MATCH}`, `${PATH_TEST}/extra`, `club/${CLUB_A}/match/../test`,
      `club/${CLUB_A}/friendly/${MATCH}/test`, `club/${CLUB_A}/match/${MATCH}/cam`, `club/${CLUB_A}/match/${MATCH}/rtsp`,
      `team/${CLUB_A}/match/${MATCH}/test`, `club/a b/match/${MATCH}/test`, '', null,
    ]) expect(parseLivePath(bad)).toBeNull();
    expect(() => formatLivePath({ clubId: CLUB_A, kind: 'match', sessionId: MATCH, feed: '../x' })).toThrow();
  });
});

describe('the playback grant', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');

  it('covers exactly one session, for five minutes', () => {
    const { token } = mintPlaybackToken('coach-on-team', PREFIX_A, now);
    const grant = readPlaybackToken(token, now + 1000)!;
    expect(grant).toEqual({ userId: 'coach-on-team', scope: PREFIX_A });
    expect(grantCovers(grant, parseLivePath(PATH_CAM)!)).toBe(true);
    expect(grantCovers(grant, parseLivePath(`club/${CLUB_A}/match/${MATCH_B}/test`)!)).toBe(false);
    expect(grantCovers(grant, parseLivePath(`club/${CLUB_B}/match/${MATCH}/test`)!)).toBe(false);
    expect(grantCovers(grant, parseLivePath(`club/${CLUB_A}/training/${MATCH}/test`)!)).toBe(false);
    expect(readPlaybackToken(token, now + (PLAYBACK_TTL_SEC + 1) * 1000)).toBeNull();
  });

  it('is its own kind: refused as a session, and a session is refused as it', () => {
    const { token } = mintPlaybackToken('coach-on-team', PREFIX_A, now);
    expect(() => verifyToken('access', token, now)).toThrow();
    expect(() => verifyToken('ws-ticket', token, now)).toThrow();
    const access = signToken('access', { sub: 'coach-on-team', scope: PREFIX_A, iat: Math.floor(now / 1000) }, { expiresIn: 600 });
    expect(readPlaybackToken(access, now)).toBeNull();
    expect(readPlaybackToken('not-a-token', now)).toBeNull();
    expect(readPlaybackToken(undefined, now)).toBeNull();
  });
});

describe('the media server question', () => {
  const now = Date.now();
  const grant = mintPlaybackToken('coach-on-team', PREFIX_A, now).token;

  it('read: a current grant for that session, by header token, password or query', async () => {
    expect(await decideMediaMtx({ action: 'read', path: PATH_TEST, token: grant, ip: '203.0.113.9' }, ENV, now)).toMatchObject({ allow: true });
    expect(await decideMediaMtx({ action: 'read', path: PATH_CAM, password: grant }, ENV, now)).toMatchObject({ allow: true });
    expect(await decideMediaMtx({ action: 'read', path: PATH_TEST, query: `token=${grant}` }, ENV, now)).toMatchObject({ allow: true });
  });

  it('read: refused without a grant, with an expired one, or one for another session', async () => {
    const other = mintPlaybackToken('coach-club-b', `club/${CLUB_B}/match/${MATCH_B}`, now).token;
    const expired = mintPlaybackToken('coach-on-team', PREFIX_A, now - (PLAYBACK_TTL_SEC + 5) * 1000).token;
    const session = signToken('access', { sub: 'coach-on-team' }, { expiresIn: 600 });
    for (const token of [undefined, other, expired, session]) {
      expect(await decideMediaMtx({ action: 'read', path: PATH_TEST, token }, ENV, now)).toMatchObject({ allow: false });
    }
    expect(await decideMediaMtx({ action: 'read', path: `club/${CLUB_A}/match/${MATCH}`, token: grant }, ENV, now)).toMatchObject({ allow: false });
  });

  it('publish test: only the labelled test publisher, only from the media host, only into a real session of that club', async () => {
    const ok = { action: 'publish', path: PATH_TEST, ip: '127.0.0.1', user: 'test-pattern', password: 'test-publish-key' };
    expect(await decideMediaMtx(ok, ENV, now)).toEqual({ allow: true, as: 'test-pattern' });
    expect(await decideMediaMtx({ ...ok, ip: '203.0.113.9' }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, password: 'wrong' }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, user: 'someone' }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx(ok, {} as NodeJS.ProcessEnv, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, path: `club/${CLUB_A}/match/${MATCH_B}/test` }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, path: `club/${CLUB_A}/match/99999999-9999-4999-8999-999999999999/test` }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, token: grant }, ENV, now)).toEqual({ allow: true, as: 'test-pattern' });
  });

  it('publish camera: a registered, unretired camera of that club, proving its own key over that exact path', async () => {
    const ok = { action: 'publish', path: PATH_CAM, ip: '203.0.113.9', user: CAM, password: camSig(PATH_CAM) };
    expect(await decideMediaMtx(ok, ENV, now)).toEqual({ allow: true, as: `camera:${CAM}` });
    expect(await decideMediaMtx({ ...ok, password: camSig(PATH_TEST) }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, password: camSig(PATH_CAM, Buffer.from('another-key-entirely-0123456789').toString('base64')) }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, user: 'someone-else' }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ ...ok, password: grant }, ENV, now)).toMatchObject({ allow: false });

    CAMERAS[CAM].status = 'RETIRED';
    expect(await decideMediaMtx(ok, ENV, now)).toMatchObject({ allow: false });
    CAMERAS[CAM].status = 'ACTIVE';

    const pathB = `club/${CLUB_B}/match/${MATCH_B}/cam-${CAM}`;
    expect(await decideMediaMtx({ ...ok, path: pathB, password: camSig(pathB) }, ENV, now)).toMatchObject({ allow: false });
  });

  it('control actions only from the media host; nothing else is offered', async () => {
    expect(await decideMediaMtx({ action: 'api', ip: '127.0.0.1' }, ENV, now)).toMatchObject({ allow: true });
    expect(await decideMediaMtx({ action: 'metrics', ip: '::1' }, ENV, now)).toMatchObject({ allow: true });
    expect(await decideMediaMtx({ action: 'api', ip: '10.0.0.5' }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ action: 'playback', path: PATH_TEST, token: grant }, ENV, now)).toMatchObject({ allow: false });
    expect(await decideMediaMtx({ action: 'delete', path: PATH_TEST, token: grant }, ENV, now)).toMatchObject({ allow: false });
  });
});

// ── The routes ─────────────────────────────────────────────────────────────

type Upstream = { server: http.Server; base: string; seen: Array<{ method: string; url: string; auth?: string; body: string }>; paths: unknown[]; down: boolean };
const upstream: Upstream = { server: http.createServer(), base: '', seen: [], paths: [], down: false };

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/v1/live-video', liveVideoRoutes);
  a.use((err: { statusCode?: number; message: string }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.statusCode ?? 500).json({ success: false, message: err.message });
  });
  return a;
}

beforeAll(async () => {
  upstream.server.on('request', (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      upstream.seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization, body });
      if (req.url!.startsWith('/v3/paths/list')) {
        if (upstream.down) { res.statusCode = 500; res.end(); return; }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ items: upstream.paths }));
        return;
      }
      if (req.method === 'POST' && req.url!.endsWith('/whep')) {
        res.statusCode = 201;
        res.setHeader('Content-Type', 'application/sdp');
        res.setHeader('Location', `/${req.url!.slice(1, -5)}/whep/0b0d6a3e-1c2f-4a5b-9c8d-7e6f5a4b3c2d`);
        res.setHeader('ETag', '"ufrag"');
        res.end('v=0 answer');
        return;
      }
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end('#EXTM3U');
    });
  });
  await new Promise<void>((r) => upstream.server.listen(0, '127.0.0.1', r));
  upstream.base = `http://127.0.0.1:${(upstream.server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  upstream.server.closeAllConnections();
  await new Promise((r) => upstream.server.close(r));
});

const configure = () => {
  process.env.LIVE_VIDEO_API_URL = upstream.base;
  process.env.LIVE_VIDEO_WEBRTC_URL = upstream.base;
  process.env.LIVE_VIDEO_HLS_URL = upstream.base;
};
const unconfigure = () => {
  delete process.env.LIVE_VIDEO_API_URL;
  delete process.env.LIVE_VIDEO_WEBRTC_URL;
  delete process.env.LIVE_VIDEO_HLS_URL;
};
beforeEach(() => { upstream.seen = []; upstream.down = false; upstream.paths = []; configure(); });
afterEach(unconfigure);

const playback = (who: string | null, body: unknown) => {
  const r = request(app()).post('/api/v1/live-video/playback');
  return (who ? r.set('x-test-user', who) : r).send(body as object);
};

describe('POST /playback', () => {
  it('needs a session and a well-formed request', async () => {
    expect((await playback(null, { kind: 'match', id: MATCH })).status).toBe(401);
    expect((await playback('coach-on-team', { kind: 'friendly', id: MATCH })).status).toBe(400);
    expect((await playback('coach-on-team', { kind: 'match', id: '../x' })).status).toBe(400);
    expect((await playback('coach-on-team', { kind: 'match', id: '99999999-9999-4999-8999-999999999999' })).status).toBe(404);
  });

  it('takes the live-session rule: another team, another club → 403, and the media server is never asked', async () => {
    expect((await playback('coach-elsewhere', { kind: 'match', id: MATCH })).status).toBe(403);
    expect((await playback('coach-club-b', { kind: 'match', id: MATCH })).status).toBe(403);
    expect((await playback('coach-elsewhere', { kind: 'training', id: TRAINING })).status).toBe(403);
    expect(upstream.seen).toHaveLength(0);
  });

  it('says plainly when there is no media server, or it cannot be reached — and grants nothing', async () => {
    unconfigure();
    const none = await playback('coach-on-team', { kind: 'match', id: MATCH });
    expect(none.status).toBe(200);
    expect(none.body.data).toMatchObject({ available: false, reason: 'NOT_CONFIGURED', token: null, feeds: [] });

    configure();
    upstream.down = true;
    const down = await playback('coach-on-team', { kind: 'match', id: MATCH });
    expect(down.body.data).toMatchObject({ available: false, reason: 'MEDIA_SERVER_UNREACHABLE', token: null });
  });

  it('reports only this session\'s feeds, as the media server reports them; no grant while nothing is on air', async () => {
    upstream.paths = [
      { name: PATH_CAM, online: false, source: null, tracks2: [], readerCount: 0, inboundBytes: 0 },
      { name: `club/${CLUB_B}/match/${MATCH_B}/test`, online: true },
      { name: `${PREFIX_A}x/test`, online: true },
      { name: 'some/other/path', online: true },
    ];
    const idle = await playback('coach-on-team', { kind: 'match', id: MATCH });
    expect(idle.body.data).toMatchObject({ available: false, reason: 'NO_FEED', token: null });
    expect(idle.body.data.feeds.map((f: { path: string }) => f.path)).toEqual([PATH_CAM]);

    upstream.paths.push({ name: PATH_TEST, online: true, onlineTime: '2026-12-08T12:00:00Z', source: { type: 'rtspSession' }, tracks2: [{ codec: 'H264' }], readerCount: 2, inboundBytes: 1234 });
    const live = await playback('coach-on-team', { kind: 'match', id: MATCH });
    expect(live.status).toBe(200);
    expect(live.headers['cache-control']).toBe('no-store');
    const d = live.body.data;
    expect(d).toMatchObject({ available: true, reason: null });
    expect(d.feeds).toEqual([
      expect.objectContaining({ feed: `cam-${CAM}`, origin: 'CAMERA', online: false }),
      expect.objectContaining({ feed: 'test', origin: 'TEST_PATTERN', online: true, ingest: 'rtspSession', codecs: ['H264'], readers: 2, inboundBytes: 1234,
        whep: `/api/v1/live-video/play/${PATH_TEST}/whep`, hls: `/api/v1/live-video/play/${PATH_TEST}/index.m3u8` }),
    ]);
    expect(readPlaybackToken(d.token)).toEqual({ userId: 'coach-on-team', scope: PREFIX_A });
  });

  it('a training session works the same way', async () => {
    upstream.paths = [{ name: `club/${CLUB_A}/training/${TRAINING}/test`, online: true }];
    const r = await playback('coach-on-team', { kind: 'training', id: TRAINING });
    expect(r.body.data).toMatchObject({ available: true });
    expect(readPlaybackToken(r.body.data.token)!.scope).toBe(sessionPrefix(CLUB_A, 'training', TRAINING));
  });
});

describe('POST /mediamtx-auth', () => {
  const basic = (pass: string) => `Basic ${Buffer.from(`mediamtx:${pass}`).toString('base64')}`;
  const grant = () => mintPlaybackToken('coach-on-team', PREFIX_A).token;
  afterEach(() => { delete process.env.MEDIAMTX_AUTH_KEY; });

  it('is closed when no key is configured, and to a caller without it', async () => {
    expect((await request(app()).post('/api/v1/live-video/mediamtx-auth').send({ action: 'read', path: PATH_TEST, token: grant() })).status).toBe(503);
    process.env.MEDIAMTX_AUTH_KEY = 'k'.repeat(32);
    expect((await request(app()).post('/api/v1/live-video/mediamtx-auth').send({ action: 'read', path: PATH_TEST, token: grant() })).status).toBe(401);
    expect((await request(app()).post('/api/v1/live-video/mediamtx-auth').set('Authorization', basic('wrong')).send({ action: 'read', path: PATH_TEST, token: grant() })).status).toBe(401);
  });

  it('answers the media server with the decision', async () => {
    process.env.MEDIAMTX_AUTH_KEY = 'k'.repeat(32);
    const ask = (body: object) => request(app()).post('/api/v1/live-video/mediamtx-auth').set('Authorization', basic('k'.repeat(32))).send(body);
    expect((await ask({ action: 'read', path: PATH_TEST, token: grant() })).status).toBe(200);
    expect((await ask({ action: 'read', path: PATH_TEST })).status).toBe(401);
    expect((await ask({ action: 'publish', path: PATH_TEST, ip: '203.0.113.9', user: 'test-pattern', password: 'x' })).status).toBe(401);
  });
});

describe('/play', () => {
  const play = (path: string, token?: string) => {
    const r = request(app()).get(`/api/v1/live-video/play/${path}`);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };

  it('refuses without a grant for that session, before the media server is asked', async () => {
    const other = mintPlaybackToken('coach-club-b', `club/${CLUB_B}/match/${MATCH_B}`).token;
    const session = signToken('access', { sub: 'coach-on-team' }, { expiresIn: 600 });
    expect((await play(`${PATH_TEST}/index.m3u8`)).status).toBe(401);
    expect((await play(`${PATH_TEST}/index.m3u8`, other)).status).toBe(401);
    expect((await play(`${PATH_TEST}/index.m3u8`, session)).status).toBe(401);
    expect(upstream.seen).toHaveLength(0);
  });

  it('reaches only WHEP and LL-HLS files under the contract', async () => {
    const t = mintPlaybackToken('coach-on-team', PREFIX_A).token;
    expect((await play(`${PATH_TEST}/../../x/index.m3u8`, t)).status).toBe(404);
    expect((await play(`${PATH_TEST}/v3/paths/list`, t)).status).toBe(404);
    expect((await play(`${PATH_TEST}/index.html`, t)).status).toBe(404);
    expect((await play(`${PREFIX_A}/index.m3u8`, t)).status).toBe(404);
    expect((await play(`${PATH_TEST}/whep`, t)).status).toBe(404);   // GET is not a WHEP verb
    expect(upstream.seen).toHaveLength(0);
  });

  it('forwards LL-HLS with the grant, and only the blocking-reload parameters', async () => {
    const t = mintPlaybackToken('coach-on-team', PREFIX_A).token;
    const sid = '0b0d6a3e-1c2f-4a5b-9c8d-7e6f5a4b3c2d';
    const r = await play(`${PATH_TEST}/video1_stream.m3u8?session=${sid}&_HLS_msn=12&_HLS_part=3&token=leak&x=1`, t);
    expect(r.status).toBe(200);
    expect(r.text).toBe('#EXTM3U');
    expect(upstream.seen).toEqual([expect.objectContaining({ method: 'GET', url: `/${PATH_TEST}/video1_stream.m3u8?_HLS_msn=12&_HLS_part=3&session=${sid}`, auth: `Bearer ${t}` })]);
    await play(`${PATH_TEST}/index.m3u8?session=../../v3&_HLS_msn=1;rm`, t);
    expect(upstream.seen[1].url).toBe(`/${PATH_TEST}/index.m3u8`);
  });

  it('forwards a WHEP offer and points the session back through itself', async () => {
    const t = mintPlaybackToken('coach-on-team', PREFIX_A).token;
    const r = await request(app()).post(`/api/v1/live-video/play/${PATH_TEST}/whep`)
      .set('Authorization', `Bearer ${t}`).set('Content-Type', 'application/sdp').send('v=0 offer');
    expect(r.status).toBe(201);
    expect(r.headers.location).toBe(`/api/v1/live-video/play/${PATH_TEST}/whep/0b0d6a3e-1c2f-4a5b-9c8d-7e6f5a4b3c2d`);
    expect(upstream.seen[0]).toMatchObject({ method: 'POST', url: `/${PATH_TEST}/whep`, auth: `Bearer ${t}`, body: 'v=0 offer' });
  });
});
