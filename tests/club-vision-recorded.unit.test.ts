/**
 * tests/club-vision-recorded.unit.test.ts
 *
 * Club Video Intelligence reads Familista Vision's recorded sessions through
 * the Vision API, under the same rule as every other team surface: the club
 * (vision-access.ts), then, for a session the owner filed against a team,
 * private sight of that team (team-access.service.ts). A session's recorded
 * video is the club's video asset filed against the session's match or
 * training session, and it is synchronised with the tracks only when it is
 * provably the processed file. A team's video asset takes the same team gate.
 *
 * Real router, real access service; the engine's session store, the session
 * auth and the database are fixtures.
 */

import express from 'express';
import request from 'supertest';

const CLUB_A = '11111111-1111-4111-8111-111111111111';
const CLUB_B = '11111111-1111-4111-8111-bbbbbbbbbbbb';
const TEAM_1 = '33333333-3333-4333-8333-333333333331';
const TEAM_2 = '33333333-3333-4333-8333-333333333332';
const MATCH = '22222222-2222-4222-8222-222222222221';
const SHA = 'ab'.repeat(32);

type Person = { id: string; role: string; clubId: string; memberships: Array<{ teamId: string | null; role: string }> };
const people: Record<string, Person> = {
  'owner':           { id: 'owner', role: 'SUPER_ADMIN', clubId: CLUB_A, memberships: [] },
  'coach-on-team':   { id: 'coach-on-team', role: 'HEAD_COACH', clubId: CLUB_A, memberships: [{ teamId: TEAM_1, role: 'HEAD_COACH' }] },
  'coach-elsewhere': { id: 'coach-elsewhere', role: 'HEAD_COACH', clubId: CLUB_A, memberships: [{ teamId: TEAM_2, role: 'HEAD_COACH' }] },
  'coach-club-b':    { id: 'coach-club-b', role: 'HEAD_COACH', clubId: CLUB_B, memberships: [{ teamId: null, role: 'HEAD_COACH' }] },
};

function summary(ref: string, scope: { clubId: string | null; teamId: string | null; matchId?: string | null; trainingSessionId?: string | null; videoAssetId?: string | null }) {
  return {
    sessionId: `vs_${ref}`, sessionRef: ref, deviceId: 'dev', processingTarget: 'LOCAL_SERVER', schema: 's', pipelineVersion: null,
    generatedAt: null, importedAt: '2026-12-08T00:00:00Z', matchId: null, trainingSessionId: null, videoAssetId: null, ...scope,
    source: { sourceId: 'src', sourceType: 'VIDEO_FILE', displayName: 'clip', mediaRef: null, sha256: SHA, width: 1920, height: 1080, fps: 25, rotationDegrees: 0, qualityBand: null, qualityScore: null },
    providers: [], models: [],
  };
}
const SESSIONS: Record<string, ReturnType<typeof summary>> = {
  team:     summary('team', { clubId: CLUB_A, teamId: TEAM_1, matchId: MATCH }),
  club:     summary('club', { clubId: CLUB_A, teamId: null, trainingSessionId: 'tr-1', videoAssetId: 'va-declared' }),
  other:    summary('other', { clubId: CLUB_B, teamId: null }),
  platform: summary('platform', { clubId: null, teamId: null }),
};

const videoWheres: unknown[] = [];
const ASSETS: Record<string, { id: string; clubId: string; teamId: string | null }> = {
  'va-team': { id: 'va-team', clubId: CLUB_A, teamId: TEAM_1 },
  'va-club': { id: 'va-club', clubId: CLUB_A, teamId: null },
};

jest.mock('../src/config/database', () => ({
  prisma: {
    team: { findUnique: async ({ where }: { where: { id: string } }) => ({ [TEAM_1]: { id: TEAM_1, clubId: CLUB_A }, [TEAM_2]: { id: TEAM_2, clubId: CLUB_A } } as Record<string, unknown>)[where.id] ?? null },
    membership: { findMany: async ({ where }: { where: { userId: string; clubId: string } }) => (people[where.userId]?.clubId === where.clubId ? people[where.userId].memberships : []) },
    platformAdmin: { findUnique: async ({ where }: { where: { userId: string } }) => (where.userId === 'owner' ? { isActive: true, role: 'PLATFORM_OWNER' } : null) },
    videoAsset: {
      findMany: async (args: { where: unknown }) => {
        videoWheres.push(args.where);
        return [
          { id: 'va-declared', title: 'Training camera', status: 'READY', durationSec: 600, durationMs: null, fps: 25, widthPx: 1920, heightPx: 1080, checksum: null, hlsManifestKey: 'k', matchId: null, trainingSessionId: 'tr-1' },
          { id: 'va-same-file', title: 'Upload', status: 'READY', durationSec: null, durationMs: 90000, fps: 25, widthPx: 1920, heightPx: 1080, checksum: SHA.toUpperCase(), hlsManifestKey: 'k', matchId: MATCH, trainingSessionId: null },
          { id: 'va-other-angle', title: 'Broadcast', status: 'TRANSCODING', durationSec: 5400, durationMs: null, fps: 50, widthPx: null, heightPx: null, checksum: 'ff'.repeat(32), hlsManifestKey: null, matchId: MATCH, trainingSessionId: null },
        ];
      },
      findUnique: async ({ where }: { where: { id: string } }) => ASSETS[where.id] ?? null,
    },
  },
}));
jest.mock('../src/middleware/auth.middleware', () => ({
  authenticate: (req: any, _res: unknown, next: () => void) => {
    const p = people[String(req.headers['x-test-user'])];
    req.user = { id: p.id, userId: p.id, role: p.role, clubId: p.clubId };
    next();
  },
}));
jest.mock('../src/platform/system.service', () => ({
  assertPlatformOwner: async (actor: { userId: string }) => { if (actor.userId !== 'owner') throw new Error('not the owner'); },
}));
jest.mock('../src/vision-platform/session-store.service', () => ({
  listSessions: async () => Object.values(SESSIONS),
  loadSession: async (ref: string) => (SESSIONS[ref]
    ? { summary: SESSIONS[ref], tracks: [], ball: [], calibration: [], events: [], roles: [] }
    : { status: 'NOT_AVAILABLE', reason: 'no such session' }),
}));

import router from '../src/routes/familista-vision.routes';
import { streamHlsFile } from '../src/video/video-asset.service';

const app = express();
app.use('/familista-vision', router);
app.use((err: { statusCode?: number; message?: string }, _req: unknown, res: any, _next: unknown) => res.status(err.statusCode ?? 500).json({ error: err.message }));
const as = (who: string) => ({ get: (path: string) => request(app).get(path).set('x-test-user', who) });
const refs = (body: { sessions: Array<{ sessionRef: string }> }) => body.sessions.map((s) => s.sessionRef).sort();

describe('the sessions a reader may list', () => {
  it('owner: every session; club: its own, and a team session only with sight of the team', async () => {
    expect(refs((await as('owner').get('/familista-vision/sessions')).body)).toEqual(['club', 'other', 'platform', 'team']);
    expect(refs((await as('coach-on-team').get('/familista-vision/sessions')).body)).toEqual(['club', 'team']);
    expect(refs((await as('coach-elsewhere').get('/familista-vision/sessions')).body)).toEqual(['club']);
    expect(refs((await as('coach-club-b').get('/familista-vision/sessions')).body)).toEqual(['other']);
  });
});

describe('a session read meets the same rule, and a refusal is "no such session"', () => {
  it.each(['summary', 'tracks', 'timeline', 'events', 'media', 'export'])('/sessions/:id/%s', async (leaf) => {
    expect((await as('coach-on-team').get(`/familista-vision/sessions/team/${leaf}`)).status).toBe(200);
    expect((await as('owner').get(`/familista-vision/sessions/team/${leaf}`)).status).toBe(200);
    expect((await as('coach-elsewhere').get(`/familista-vision/sessions/team/${leaf}`)).status).toBe(404);
    expect((await as('coach-club-b').get(`/familista-vision/sessions/team/${leaf}`)).status).toBe(404);
    expect((await as('coach-on-team').get(`/familista-vision/sessions/platform/${leaf}`)).status).toBe(404);
  });
});

describe('a session\'s recorded video', () => {
  beforeEach(() => { videoWheres.length = 0; });

  it('is the club\'s assets filed against the session, the team\'s or the club-wide ones', async () => {
    const res = await as('coach-on-team').get('/familista-vision/sessions/team/media');
    expect(videoWheres[0]).toEqual({ AND: [{ clubId: CLUB_A }, { OR: [{ matchId: MATCH }] }, { OR: [{ teamId: null }, { teamId: TEAM_1 }] }] });
    expect(res.body.assets.map((a: { id: string }) => a.id)).toHaveLength(3);
    await as('coach-on-team').get('/familista-vision/sessions/club/media');
    expect(videoWheres[1]).toEqual({ AND: [{ clubId: CLUB_A }, { OR: [{ trainingSessionId: 'tr-1' }, { id: 'va-declared' }] }] });
  });

  it('is synchronised only when it is provably the processed file', async () => {
    const assets = (await as('coach-on-team').get('/familista-vision/sessions/club/media')).body.assets as Array<{ id: string; synchronised: boolean; syncBasis: string | null; playable: boolean; durationSec: number | null }>;
    const by = Object.fromEntries(assets.map((a) => [a.id, a]));
    expect(by['va-declared']).toMatchObject({ synchronised: true, syncBasis: 'DECLARED', playable: true });
    expect(by['va-same-file']).toMatchObject({ synchronised: true, syncBasis: 'CHECKSUM', durationSec: 90 });
    // Same fixture, another file: shown, never synchronised by guesswork; not playable until transcoded.
    expect(by['va-other-angle']).toMatchObject({ synchronised: false, syncBasis: null, playable: false });
  });

  it('a session filed against nothing has none, and says why', async () => {
    const res = await as('owner').get('/familista-vision/sessions/other/media');
    expect(res.body).toMatchObject({ ok: true, assets: [], reason: expect.stringMatching(/filed against no match/) });
    expect(videoWheres).toHaveLength(0);
  });
});

describe('a team\'s video asset takes the team gate', () => {
  const actor = (who: string) => ({ userId: people[who].id, clubId: people[who].clubId, role: people[who].role });
  it('refuses a same-club reader without sight of the team, before any byte is read', async () => {
    await expect(streamHlsFile(actor('coach-elsewhere'), 'va-team', 'index.m3u8')).rejects.toMatchObject({ statusCode: 403 });
    await expect(streamHlsFile(actor('coach-club-b'), 'va-club', 'index.m3u8')).rejects.toMatchObject({ statusCode: 403 });
  });
  it('lets an assigned reader past the gate (the next refusal is the asset\'s readiness, not access)', async () => {
    await expect(streamHlsFile(actor('coach-on-team'), 'va-team', 'index.m3u8')).rejects.toThrow(/not ready for streaming/);
    await expect(streamHlsFile(actor('coach-elsewhere'), 'va-club', 'index.m3u8')).rejects.toThrow(/not ready for streaming/);
  });
});
