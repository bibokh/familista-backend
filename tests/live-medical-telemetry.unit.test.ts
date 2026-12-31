/**
 * tests/live-medical-telemetry.unit.test.ts
 *
 * S1 — heart rate, ECG and the figures computed from them reach only a role
 * the field registry lets read biometrics, and AI alerts only a role the AI
 * read policy lets read them, on every exit: the match WebSocket, the match
 * SSE stream, the tactical state, the match brain, the fusion frame, replay,
 * the raw packet list and the predictions.
 *
 * S2 — a live match subscription meets the same club-then-team rule as a
 * request to the match: an assignment to the match's team, not membership of
 * the club, opens it.
 *
 * Before: the WebSocket and the SSE stream checked the club only, passed every
 * non-AI event through verbatim (a heart-rate insight, a raw ECG packet relayed
 * by the big-data publisher), and the REST exits returned heart rate, TAI,
 * BLI, medical alerts and heart-rate predictions to any role in the club.
 *
 * Driven over real HTTP and WebSocket servers with the real access service,
 * the real AI read policy and the real field registry; only the database is
 * a fixture.
 */

process.env.AUTH_IDENTITY_TTL_MS = '0';

import http from 'http';
import express from 'express';
import WebSocket from 'ws';
import type { AddressInfo } from 'net';
import type { MembershipRole, UserRole } from '@prisma/client';

const CLUB_A = '11111111-1111-4111-8111-111111111111';
const CLUB_B = '11111111-1111-4111-8111-bbbbbbbbbbbb';
const TEAM_1 = '33333333-3333-4333-8333-333333333331';
const TEAM_2 = '33333333-3333-4333-8333-333333333332';
const MATCH_TEAM = '22222222-2222-4222-8222-222222222221';   // club A, filed against TEAM_1
const MATCH_CLUB = '22222222-2222-4222-8222-222222222222';   // club A, no team
const MATCH_B = '22222222-2222-4222-8222-22222222222b';      // club B
const TRAINING_TEAM = '55555555-5555-4555-8555-555555555551';  // club A, TEAM_1
const TRAINING_CLUB = '55555555-5555-4555-8555-555555555552';  // club A, no team
const SESSION_TEAM = '44444444-4444-4444-8444-444444444444';   // club A, a sensor session of TEAM_1
const TRAININGS: Record<string, { id: string; clubId: string; teamId: string | null }> = {
  [TRAINING_TEAM]: { id: TRAINING_TEAM, clubId: CLUB_A, teamId: TEAM_1 },
  [TRAINING_CLUB]: { id: TRAINING_CLUB, clubId: CLUB_A, teamId: null },
};

type UserRow = { id: string; email: string; role: string; clubId: string; isActive: boolean; currentClubId: string | null; currentTeamId: string | null; tokenVersion: number; platformAdmin: null };
const users = new Map<string, UserRow>();
const memberships = new Map<string, Array<{ teamId: string | null; role: string }>>();

const MATCHES: Record<string, { id: string; clubId: string; teamId: string | null }> = {
  [MATCH_TEAM]: { id: MATCH_TEAM, clubId: CLUB_A, teamId: TEAM_1 },
  [MATCH_CLUB]: { id: MATCH_CLUB, clubId: CLUB_A, teamId: null },
  [MATCH_B]:    { id: MATCH_B,    clubId: CLUB_B, teamId: null },
};
const TEAMS: Record<string, { id: string; clubId: string }> = {
  [TEAM_1]: { id: TEAM_1, clubId: CLUB_A },
  [TEAM_2]: { id: TEAM_2, clubId: CLUB_A },
};

/** Whose lineups a live bundle carries, as its publisher says it: the first team's, in a match that has begun. */
const OURS = { clubId: CLUB_A, teamId: TEAM_1 };
const UNDER_WAY = { begun: true, HOME: OURS, AWAY: OURS, formationHome: OURS, formationAway: OURS, opponentNotes: OURS, picture: OURS };

const replayRows = { timeline: [] as unknown[], snapshots: [] as unknown[], alerts: [] as unknown[], frames: [] as unknown[] };
const predictionWheres: unknown[] = [];

jest.mock('../src/config/database', () => ({
  prisma: {
    user: {
      findFirst: async ({ where }: { where: { id: string; isActive?: boolean } }) => {
        const u = users.get(where.id);
        return u && (where.isActive === undefined || u.isActive === where.isActive) 
          ? { ...u, memberships: (memberships.get(u.id) ?? []).map((m) => ({ clubId: u.clubId, ...m })) } : null;
      },
    },
    match: {
      findUnique: async ({ where }: { where: { id: string } }) => MATCHES[where.id] ?? null,
      findMany: async ({ where }: { where: { id?: { in: string[] } } }) => (where.id?.in ?? []).map((id) => ({ ...MATCHES[id], isHome: true, status: 'LIVE' })),
    },
    // The teams the match has left: none.
    $queryRaw: async () => [],
    fixture: { findMany: async () => [] },
    matchLineup: { findMany: async () => [] },
    player: { findMany: async () => [] },
    trainingSession: { findUnique: async ({ where }: { where: { id: string } }) => TRAININGS[where.id] ?? null },
    team: { findUnique: async ({ where }: { where: { id: string } }) => TEAMS[where.id] ?? null },
    club: { findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id, lifecycle: 'ACTIVE' }) },
    deviceSession: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === SESSION_TEAM ? { clubId: CLUB_A, teamId: TEAM_1, matchId: null, trainingSessionId: null } : null) },
    membership: {
      findMany: async ({ where }: { where: { userId: string; clubId: string } }) =>
        users.get(where.userId)?.clubId === where.clubId ? (memberships.get(where.userId) ?? []) : [],
    },
    platformAdmin: { findUnique: async () => null },
    matchTimeline: { findMany: async () => replayRows.timeline },
    matchTacticalSnapshot: { findMany: async () => replayRows.snapshots },
    aIAlert: { findMany: async () => replayRows.alerts },
    digitalTwinFrame: { findMany: async () => replayRows.frames },
    prediction: {
      findMany: async (args: { where: unknown }) => { predictionWheres.push(args.where); return []; },
      count: async () => 0,
    },
  },
}));

// The live tactical state as tactical-state.ts computes it: one picture for
// every reader, carrying a measured heart rate, a TAI and the alert level
// computed from them, a medical rules alert and an operational one.
const now = new Date('2026-12-08T12:00:00Z').toISOString();
function liveState() {
  return {
    matchId: MATCH_TEAM,
    generatedAt: Date.parse(now),
    players: [{ playerId: 'p-9', number: 9, name: 'Test Nine', position: 'ST', x: 50, y: 40, hr: 172, sprint: 1, tai: 0.71, alert: 'CAUTION', staleMs: 200 }],
    openAlerts: [
      { id: 'al-med', kind: 'FATIGUE_CRITICAL', agent: null, healthContent: true, severity: 'CRITICAL', title: '#9 heart rate 192', createdAt: now },
      { id: 'al-ops', kind: 'FORMATION_DRIFT', agent: null, healthContent: false, severity: 'WARN', title: 'Back line drifting', createdAt: now },
    ],
  };
}
jest.mock('../src/realtime/tactical-state', () => ({ getState: async () => liveState() }));
jest.mock('../src/realtime/match-brain', () => ({ buildMatchBrain: async () => ({ ...liveState(), momentum: { index: 0.2 } }) }));
jest.mock('../src/fusion/fusion.service', () => ({
  computeFusionFrameForMatch: async () => ({
    matchId: MATCH_TEAM,
    packetCounts: { GPS: 10, HEART_RATE: 5, ECG: 2 },
    rows: [{
      player: { id: 'p-9', number: 9, firstName: 'Test', lastName: 'Nine' },
      state: { playerId: 'p-9', x: 50, y: 40, hr: 160, distM: 512, sprint: 1 },
      bli: { value: 0.42, components: { accelMagSqSum: 3, hrStressIntegral: 9 } },
      tai: { value: 0.61, components: { injuryRiskP: 0.2, biochemFatigueDelta: 0.1 } },
    }],
  }),
}));
jest.mock('../src/services/device-session.service', () => ({
  getSession: async (id: string, clubId: string) => {
    if (clubId !== CLUB_A) { const { ForbiddenError } = jest.requireActual('../src/utils/errors'); throw new ForbiddenError(); }
    return { id, clubId: CLUB_A, teamId: TEAM_1 };
  },
  listPackets: async () => [
    { id: 'k1', kind: 'GPS', capturedAt: now, payload: { playerId: 'p-9', x: 50, y: 40, speed: 7.1 } },
    { id: 'k2', kind: 'HEART_RATE', capturedAt: now, payload: { playerId: 'p-9', bpm: 172 } },
    { id: 'k3', kind: 'ECG', capturedAt: now, payload: { playerId: 'p-9', ecg: [1, 2, 3] } },
    { id: 'k4', kind: 'HEALTH_BUNDLE', capturedAt: now, payload: { playerId: 'p-9', lactateMmol: 4.1 } },
  ],
}));
jest.mock('../src/intel/predictive.service', () => ({
  ...jest.requireActual('../src/intel/predictive.service'),
  predictAll: async () => ['TACTICAL_COLLAPSE', 'INJURY_RISK', 'FATIGUE_TRAJECTORY', 'POSITIONING_DEGRADATION']
    .map((kind) => ({ kind, score: 0.5, horizonMs: 1, components: {}, rationale: '', id: null, matchId: MATCH_TEAM, playerId: null })),
}));

import { mountMatchWebSocket } from '../src/realtime/match-ws';
import { matchLiveSse, trainingLiveSse } from '../src/realtime/match-sse';
import { issueWsTicket } from '../src/realtime/ws-ticket';
import { publish } from '../src/realtime/match-channel';
import { emitSensorPacket, emitSensorBatch } from '../src/fusion/realtime-ingest';
import { signToken } from '../src/security/jwt-tokens';
import { forgetIdentity } from '../src/middleware/auth.middleware';
import { mayReadBiometrics, presentLiveEvent, presentTacticalState } from '../src/security/biometric-telemetry';
import { liveViewOf } from '../src/realtime/live-access';
import { getTacticalState, getMatchBrain, getReplay } from '../src/controllers/realtime.controller';
import { getFusionFrame } from '../src/controllers/fusion.controller';
import deviceSessionRoutes from '../src/routes/device-session.routes';
import { errorHandler } from '../src/middleware/error.middleware';
import { listPredictionsCtl, runPredictors } from '../src/controllers/predictive.controller';

// ── People ──────────────────────────────────────────────────────────────────

function person(id: string, role: string, clubId: string, teamIds: Array<string | null>, memberRole = role): void {
  users.set(id, { id, email: `${id}@test.invalid`, role, clubId, isActive: true, currentClubId: null, currentTeamId: null, tokenVersion: 0, platformAdmin: null });
  memberships.set(id, teamIds.map((teamId) => ({ teamId, role: memberRole })));
  forgetIdentity(id);
}
beforeEach(() => {
  users.clear(); memberships.clear();
  person('coach-on-team',  'HEAD_COACH',    CLUB_A, [TEAM_1]);
  person('coach-elsewhere', 'HEAD_COACH',   CLUB_A, [TEAM_2]);
  person('medic-on-team',  'MEDICAL_STAFF', CLUB_A, [TEAM_1]);
  person('admin-club',     'CLUB_ADMIN',    CLUB_A, [null]);
  person('coach-club-b',   'HEAD_COACH',    CLUB_B, [null]);
});

const ticket = (sub: string) => issueWsTicket(sub, 0).ticket;
const token = (sub: string) => {
  const u = users.get(sub)!;
  return signToken('access', { sub, email: u.email, role: u.role, clubId: u.clubId, tv: 0 }, { expiresIn: '15m' });
};

// ── Servers ─────────────────────────────────────────────────────────────────

let server: http.Server;
let port: number;
beforeAll(async () => {
  const app = express();
  app.get('/api/v1/matches/:id/live', matchLiveSse);
  app.get('/api/v1/training/:trainingId/live', trainingLiveSse);
  app.use('/api/v1/devices', deviceSessionRoutes);
  app.use(errorHandler);
  server = http.createServer(app);
  mountMatchWebSocket(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }));

const until = async (cond: () => boolean, ms = 3000) => {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise((r) => setTimeout(r, 10)); }
};

interface Wire { messages: Array<{ kind: string; payload: any }>; close: () => void }

function openWs(matchId: string, sub: string): Promise<Wire> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/match/${matchId}?ticket=${ticket(sub)}`);
    const messages: Wire['messages'] = [];
    ws.on('message', (m) => {
      const msg = JSON.parse(String(m));
      if (msg.type === 'event') messages.push({ kind: msg.event.kind, payload: msg.event.payload });
    });
    ws.on('open', () => resolve({ messages, close: () => ws.close() }));
    ws.on('unexpected-response', (_req, res) => reject(Object.assign(new Error('refused'), { status: res.statusCode })));
    ws.on('error', () => undefined);
  });
}

function openSse(matchId: string, sub: string, path = `/api/v1/matches/${matchId}/live`): Promise<Wire & { status: number; hello?: unknown }> {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}${path}?token=${token(sub)}`, (res) => {
      const messages: Wire['messages'] = [];
      if (res.statusCode !== 200) { res.resume(); return resolve({ status: res.statusCode ?? 0, messages, close: () => req.destroy() }); }
      let buf = '';
      res.on('data', (chunk) => {
        buf += String(chunk);
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const rec = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(rec)?.[1];
          const data = /^data: (.+)$/m.exec(rec)?.[1];
          if (!ev || !data) continue;
          const parsed = JSON.parse(data);
          // The bootstrap is the state itself; channel events are the envelope.
          messages.push(ev === 'LIVE_STATE_UPDATE' && !('kind' in parsed) ? { kind: ev, payload: parsed } : { kind: parsed.kind ?? ev, payload: parsed.payload ?? parsed });
        }
      });
      resolve({ status: 200, messages, close: () => req.destroy() });
    });
    req.on('error', (err) => { if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err); });
  });
}

/** Publishes the same telemetry the platform publishes, then a marker, and waits for the marker. */
async function publishTelemetry(matchId: string, wires: Wire[]): Promise<void> {
  const ctx = { clubId: CLUB_A, matchId };
  emitSensorPacket(ctx, { kind: 'HEART_RATE', capturedAt: now, payload: { playerId: 'p-9', bpm: 172 } });
  emitSensorPacket(ctx, { kind: 'GPS', capturedAt: now, payload: { playerId: 'p-9', x: 50, y: 40, speed: 7.1 } });
  emitSensorBatch(ctx, [
    { kind: 'GPS', capturedAt: now, payload: {} }, { kind: 'GPS', capturedAt: now, payload: {} },
    { kind: 'ECG', capturedAt: now, payload: {} },
  ]);
  // The big-data publisher's in-process relay (big-data/publisher.ts), as sensor-ingest.controller.ts feeds it.
  publish({ kind: 'BIG_DATA_PUBLISH', matchId, clubId: CLUB_A, payload: { type: 'SENSOR_PACKET', clubId: CLUB_A, matchId, ts: now, payload: { sessionId: 's1', packet: { kind: 'ECG', capturedAt: now, payload: { playerId: 'p-9', ecg: [512, 530, 498] } } } } });
  publish({ kind: 'BIG_DATA_PUBLISH', matchId, clubId: CLUB_A, payload: { type: 'SENSOR_PACKET', clubId: CLUB_A, matchId, ts: now, payload: { sessionId: 's1', packet: { kind: 'GPS', capturedAt: now, payload: { playerId: 'p-9', x: 51, y: 41, hr: 171 } } } } });
  publish({ kind: 'RULES_ALERT', matchId, clubId: CLUB_A, payload: { agent: null, kind: 'FATIGUE_CRITICAL', title: '#9 heart rate 192', payload: { hr: 192 } } });
  publish({ kind: 'LIVE_STATE_UPDATE', matchId, clubId: CLUB_A, lineups: UNDER_WAY, payload: liveState() });
  publish({ kind: 'INTEL_UPDATE', matchId, clubId: CLUB_A, lineups: UNDER_WAY, payload: { fatigueRisk: { riskPlayers: [{ name: 'Test Nine', fatigueIndex: 81, minutesPlayed: 70 }] } } });
  publish({ kind: 'SCORE_CHANGED', matchId, clubId: CLUB_A, payload: { marker: true } });
  await until(() => wires.every((w) => w.messages.some((m) => m.kind === 'SCORE_CHANGED')));
}

const sensorKinds = (w: Wire) => w.messages.filter((m) => m.kind === 'AI_INSIGHT' && m.payload.what === 'SENSOR_PACKET').map((m) => m.payload.sensorKind);
const relayedKinds = (w: Wire) => w.messages.filter((m) => m.kind === 'BIG_DATA_PUBLISH').map((m) => m.payload.payload.packet.kind);
const stateOf = (w: Wire) => w.messages.filter((m) => m.kind === 'LIVE_STATE_UPDATE').map((m) => m.payload);

// ── S2: who may open a live subscription ────────────────────────────────────

describe('S2 — a live subscription meets the club-then-team rule', () => {
  it.each([
    ['WebSocket', async (m: string, s: string) => { try { (await openWs(m, s)).close(); return 101; } catch (e) { return (e as { status: number }).status; } }],
    ['SSE',       async (m: string, s: string) => { const w = await openSse(m, s); w.close(); return w.status; }],
  ])('%s: assigned opens; same club unassigned, another club refused', async (_name, open) => {
    const ok = _name === 'WebSocket' ? 101 : 200;
    // Authorized controls.
    expect(await open(MATCH_TEAM, 'coach-on-team')).toBe(ok);
    expect(await open(MATCH_TEAM, 'medic-on-team')).toBe(ok);
    expect(await open(MATCH_TEAM, 'admin-club')).toBe(ok);          // club-wide managing membership
    expect(await open(MATCH_CLUB, 'coach-elsewhere')).toBe(ok);     // a match filed against no team keeps the club scope
    // Refusals.
    expect(await open(MATCH_TEAM, 'coach-elsewhere')).toBe(403);   // same club, assigned to another team
    expect(await open(MATCH_TEAM, 'coach-club-b')).toBe(403);      // another club
    expect(await open(MATCH_B, 'coach-on-team')).toBe(403);        // another club's match
  });
});

// ── S1: what a subscriber receives ──────────────────────────────────────────

describe('S1 — live telemetry reaches only a role that may read it', () => {
  it('WebSocket: a coach gets positions, never heart rate or ECG; a medic gets both', async () => {
    const coach = await openWs(MATCH_TEAM, 'coach-on-team');
    const medic = await openWs(MATCH_TEAM, 'medic-on-team');
    await publishTelemetry(MATCH_TEAM, [coach, medic]);

    expect(sensorKinds(coach)).toEqual(['GPS']);
    expect(sensorKinds(medic)).toEqual(['HEART_RATE', 'GPS']);
    expect(relayedKinds(coach)).toEqual(['GPS']);
    expect(relayedKinds(medic)).toEqual(['ECG', 'GPS']);
    // A GPS packet that carried a heart rate reaches the coach without it.
    expect(coach.messages.find((m) => m.kind === 'BIG_DATA_PUBLISH')!.payload.payload.packet.payload).toEqual({ playerId: 'p-9', x: 51, y: 41 });
    // The batch summary loses the biometric kinds for the coach only.
    expect(coach.messages.find((m) => m.payload?.what === 'SENSOR_BATCH')!.payload).toMatchObject({ n: 2, counts: { GPS: 2 } });
    expect(medic.messages.find((m) => m.payload?.what === 'SENSOR_BATCH')!.payload).toMatchObject({ n: 3, counts: { GPS: 2, ECG: 1 } });
    // The medical rules alert: the medic only (AI read policy).
    expect(coach.messages.some((m) => m.kind === 'RULES_ALERT')).toBe(false);
    expect(medic.messages.some((m) => m.kind === 'RULES_ALERT')).toBe(true);
    // A state update: the coach's has no heart rate, TAI or level; the medic's does.
    expect(stateOf(coach)[0].players[0]).toMatchObject({ x: 50, y: 40, sprint: 1, hr: null, tai: null, alert: null });
    expect(stateOf(medic)[0].players[0]).toMatchObject({ hr: 172, tai: 0.71, alert: 'CAUTION' });
    // Operational intelligence is not over-redacted.
    expect(coach.messages.find((m) => m.kind === 'INTEL_UPDATE')!.payload.fatigueRisk.riskPlayers[0].fatigueIndex).toBe(81);
    expect(JSON.stringify(coach.messages)).not.toMatch(/"(bpm|ecg|hr)":\s*[\d[]/);
    coach.close(); medic.close();
  });

  it('SSE: the bootstrap and every event are presented for the subscriber', async () => {
    const coach = await openSse(MATCH_TEAM, 'coach-on-team');
    const medic = await openSse(MATCH_TEAM, 'medic-on-team');
    await until(() => [coach, medic].every((w) => stateOf(w).length > 0));
    // Bootstrap.
    expect(stateOf(coach)[0]).toMatchObject({ biometricsWithheld: true, players: [{ hr: null, tai: null, alert: null, x: 50 }] });
    expect(stateOf(coach)[0].openAlerts.map((a: { id: string }) => a.id)).toEqual(['al-ops']);
    expect(stateOf(medic)[0].players[0]).toMatchObject({ hr: 172, tai: 0.71, alert: 'CAUTION' });
    expect(stateOf(medic)[0].openAlerts.map((a: { id: string }) => a.id)).toEqual(['al-med', 'al-ops']);

    await publishTelemetry(MATCH_TEAM, [coach, medic]);
    expect(sensorKinds(coach)).toEqual(['GPS']);
    expect(sensorKinds(medic)).toEqual(['HEART_RATE', 'GPS']);
    expect(relayedKinds(coach)).toEqual(['GPS']);
    expect(relayedKinds(medic)).toEqual(['ECG', 'GPS']);
    expect(coach.messages.some((m) => m.kind === 'RULES_ALERT')).toBe(false);
    expect(JSON.stringify(coach.messages)).not.toMatch(/"(bpm|ecg|hr)":\s*[\d[]/);
    coach.close(); medic.close();
  });
});

// ── Training: the same channel, its own topic, its own read rule ────────────

describe('training sessions stream live under the training read rule', () => {
  const openTraining = (id: string, sub: string) => openSse(id, sub, `/api/v1/training/${id}/live`);

  it('assigned opens; same club unassigned and another club refused; a team-less session takes any team assignment', async () => {
    const status = async (id: string, sub: string) => { const w = await openTraining(id, sub); w.close(); return w.status; };
    expect(await status(TRAINING_TEAM, 'coach-on-team')).toBe(200);
    expect(await status(TRAINING_TEAM, 'medic-on-team')).toBe(200);
    expect(await status(TRAINING_TEAM, 'coach-elsewhere')).toBe(403);
    expect(await status(TRAINING_TEAM, 'coach-club-b')).toBe(403);
    expect(await status(TRAINING_CLUB, 'coach-elsewhere')).toBe(200);
    expect(await status(TRAINING_CLUB, 'coach-club-b')).toBe(403);
  });

  it('a device session filed against the training session publishes on its topic, presented per role', async () => {
    const coach = await openTraining(TRAINING_TEAM, 'coach-on-team');
    const medic = await openTraining(TRAINING_TEAM, 'medic-on-team');
    const match = await openSse(MATCH_TEAM, 'coach-on-team');
    await until(() => [coach, medic, match].every((w) => w.status === 200));
    const ctx = { clubId: CLUB_A, matchId: null, trainingSessionId: TRAINING_TEAM };
    emitSensorPacket(ctx, { kind: 'HEART_RATE', capturedAt: now, payload: { playerId: 'p-9', bpm: 166 } });
    emitSensorPacket(ctx, { kind: 'GPS', capturedAt: now, payload: { playerId: 'p-9', x: 20, y: 30, speed: 4 } });
    await until(() => sensorKinds(medic).length === 2 && sensorKinds(coach).length === 1);
    expect(sensorKinds(coach)).toEqual(['GPS']);
    expect(sensorKinds(medic)).toEqual(['HEART_RATE', 'GPS']);
    // Nothing crosses to the match topic, and nothing at all without a filing.
    emitSensorPacket({ clubId: CLUB_A }, { kind: 'GPS', capturedAt: now, payload: { playerId: 'p-9' } });
    await new Promise((r) => setTimeout(r, 100));
    expect(sensorKinds(match)).toEqual([]);
    expect(sensorKinds(coach)).toEqual(['GPS']);
    coach.close(); medic.close(); match.close();
  });
});

// ── S1: the policy, case by case ────────────────────────────────────────────

describe('S1 — the two existing policies, each on its own records', () => {
  it('biometric telemetry follows the field registry (MEDIC roles)', () => {
    expect(['SUPER_ADMIN', 'CLUB_ADMIN', 'MEDICAL_STAFF'].every(mayReadBiometrics)).toBe(true);
    expect(['HEAD_COACH', 'ASSISTANT_COACH', 'COACH', 'ANALYST', 'MANAGER', 'SCOUT', 'PLAYER', 'PARENT', null, undefined].some(mayReadBiometrics)).toBe(false);
  });

  it('a club admin reads heart rate but not a medical AI alert (AI policy: MEDICAL is the medic\'s)', () => {
    const s = presentTacticalState('CLUB_ADMIN', liveState());
    expect(s.players[0].hr).toBe(172);
    expect(s.openAlerts.map((a) => a.id)).toEqual(['al-ops']);
  });

  it('an older frame whose alert predates the agent and health fields is judged conservatively', () => {
    const legacy = { ...liveState(), openAlerts: [{ id: 'old', kind: 'FORMATION_DRIFT', severity: 'WARN', title: 'x', createdAt: now }] };
    expect(presentTacticalState('HEAD_COACH', legacy).openAlerts).toEqual([]);
    expect(presentTacticalState('MEDICAL_STAFF', legacy).openAlerts.map((a) => a.id)).toEqual(['old']);
  });

  it('a big-data AI alert relay follows the AI policy for every role', () => {
    const ev = { kind: 'BIG_DATA_PUBLISH', payload: { type: 'AI_ALERT', payload: { agent: 'MEDICAL', kind: 'X' } } };
    const as = (role: UserRole) => presentLiveEvent({ role, readsLoad: true }, ev);
    expect(as('CLUB_ADMIN')).toBeNull();
    expect(as('HEAD_COACH')).toBeNull();
    expect(as('MEDICAL_STAFF')).not.toBeNull();
  });

  it('the match picture goes out without the players’ load to a subscriber who does not work with it', () => {
    const calm = { spacingAnomalies: [], width: 40, depth: 40, compactness: 60 };
    const bundle = {
      fatigueIndicators: [{ playerId: 'p-9', name: 'Test Nine', fatigueIndex: 81 }],
      coachRecommendations: [{ priority: 'HIGH', area: 'Fitness', suggestion: 'Rest Test Nine' }, { priority: 'LOW', area: 'Shape', suggestion: 'Narrow' }],
      spatialAnalysis: { homeShape: calm, awayShape: calm, overloadZones: [] }, momentum: { index: 0 }, predictions: { fatigueRisk: { peakRisk: 'HIGH', riskPlayers: [{ name: 'Test Nine' }] } },
    };
    const ev = { kind: 'INTEL_UPDATE', payload: bundle, lineups: UNDER_WAY };
    expect(presentLiveEvent({ role: 'HEAD_COACH', readsLoad: true }, ev)!.payload).toEqual(bundle);
    const seen = presentLiveEvent({ role: 'PLAYER', readsLoad: false }, ev)!.payload as unknown as typeof bundle & { restricted: string[] };
    expect(JSON.stringify(seen)).not.toContain('Test Nine');
    expect([seen.restricted, seen.predictions.fatigueRisk, seen.coachRecommendations.map((r) => r.area)]).toEqual([['load'], null, ['Shape']]);
  });

  it('a live picture shows where the players stand to those its publisher says may see it, and to nobody when it does not say', () => {
    const reader = { role: 'HEAD_COACH' as UserRole, clubId: CLUB_A, clubAssignments: [{ role: 'HEAD_COACH' as MembershipRole, teamId: TEAM_1 }] };
    const parent = { role: 'PARENT' as UserRole, clubId: CLUB_A, clubAssignments: [{ role: 'PARENT' as MembershipRole, teamId: TEAM_1 }] };
    const x = (who: typeof reader | typeof parent, lineups?: typeof UNDER_WAY) => {
      const seen = presentLiveEvent({ ...liveViewOf(who, TEAM_1), readsLoad: true }, { kind: 'LIVE_STATE_UPDATE', payload: liveState(), ...(lineups && { lineups }) })!;
      return [(seen.payload as ReturnType<typeof liveState>).players[0].x, 'lineups' in seen];
    };
    expect([x(reader, { ...UNDER_WAY, begun: false }), x(parent, { ...UNDER_WAY, begun: false }), x(parent, UNDER_WAY), x(reader)]).toEqual([[50, false], [null, false], [50, false], [null, false]]);
  });

  it('a subscriber sees a team’s channel in the role held for that team', () => {
    const reader = { role: 'MEDICAL_STAFF' as UserRole, clubRoles: ['MEDICAL_STAFF', 'PARENT'] as MembershipRole[], clubAssignments: [{ role: 'MEDICAL_STAFF' as MembershipRole, teamId: TEAM_1 }, { role: 'PARENT' as MembershipRole, teamId: TEAM_2 }] };
    expect([liveViewOf(reader, TEAM_1), liveViewOf(reader, TEAM_2)]).toEqual([{ role: 'MEDICAL_STAFF', readsLoad: true, reader }, { role: 'PARENT', readsLoad: false, reader }]);
    const owner = { role: 'SUPER_ADMIN' as UserRole, isPlatformOwner: true, clubRoles: [] };
    expect(liveViewOf(owner, TEAM_2)).toEqual({ role: 'SUPER_ADMIN', readsLoad: true, reader: owner });
  });
});

// ── S1: the REST exits ──────────────────────────────────────────────────────

function call(handler: (req: any, res: any, next: any) => unknown, sub: string, extra: { params?: Record<string, string>; query?: Record<string, string>; body?: unknown } = {}) {
  const u = users.get(sub)!;
  return new Promise<{ status: number; body: any; error?: unknown }>((resolve) => {
    const res: any = {
      statusCode: 200,
      status(c: number) { this.statusCode = c; return this; },
      json(b: unknown) { resolve({ status: this.statusCode, body: b }); return this; },
    };
    const req: any = { params: { id: MATCH_TEAM, ...(extra.params ?? {}) }, query: extra.query ?? {}, body: extra.body ?? {}, user: { id: sub, userId: sub, role: u.role, clubId: u.clubId } };
    void handler(req, res, (err: unknown) => resolve({ status: 0, body: null, error: err }));
  });
}

describe('S1 — REST exits are presented for the reader', () => {
  it('tactical state and match brain', async () => {
    for (const h of [getTacticalState, getMatchBrain]) {
      const coach = await call(h, 'coach-on-team');
      const medic = await call(h, 'medic-on-team');
      expect(coach.body.data.players[0]).toMatchObject({ hr: null, tai: null, alert: null, x: 50 });
      expect(coach.body.data.openAlerts.map((a: { id: string }) => a.id)).toEqual(['al-ops']);
      expect(medic.body.data.players[0]).toMatchObject({ hr: 172, tai: 0.71, alert: 'CAUTION' });
    }
  });

  it('fusion frame: no heart rate, BLI, TAI or biometric packet counts for a coach', async () => {
    const coach = (await call(getFusionFrame, 'coach-on-team')).body.data;
    const medic = (await call(getFusionFrame, 'medic-on-team')).body.data;
    expect(coach.biometricsWithheld).toBe(true);
    expect(coach.rows[0].state).toEqual({ playerId: 'p-9', x: 50, y: 40, distM: 512, sprint: 1 });
    expect(coach.rows[0].bli).toBeUndefined();
    expect(coach.rows[0].tai).toBeUndefined();
    expect(coach.packetCounts).toEqual({ GPS: 10 });
    expect(medic.rows[0]).toMatchObject({ state: { hr: 160 }, bli: { value: 0.42 }, tai: { value: 0.61 } });
  });

  it('replay: medical alerts by the AI policy, frames and timeline without biometrics', async () => {
    replayRows.alerts = [
      { id: 'r-med', kind: 'FATIGUE_CRITICAL', agent: null, severity: 'CRITICAL', title: '#9 heart rate 192', message: 'hr 192', status: 'OPEN', playerId: 'p-9', payload: { hr: 192 }, clubId: CLUB_A, matchId: MATCH_TEAM, createdAt: new Date(now) },
      { id: 'r-ops', kind: 'FORMATION_DRIFT', agent: null, severity: 'WARN', title: 'Back line', message: 'drift', status: 'OPEN', playerId: null, payload: { drift: 3 }, clubId: CLUB_A, matchId: MATCH_TEAM, createdAt: new Date(now) },
    ];
    replayRows.frames = [{ id: 'f1', takenAtMs: BigInt(Date.parse(now)), version: 1, kind: 'TACTICAL', state: liveState(), createdAt: new Date(now) }];
    replayRows.timeline = [{ id: 't1', kind: 'SPRINT', side: 'HOME', createdAt: new Date(now), occurredAtMin: 12, payload: { hr: 181, speed: 8.2 } }];
    const coach = (await call(getReplay, 'coach-on-team')).body.data.events;
    const medic = (await call(getReplay, 'medic-on-team')).body.data.events;
    expect(coach.filter((e: any) => e.kind === 'ALERT').map((e: any) => e.id)).toEqual(['r-ops']);
    expect(medic.filter((e: any) => e.kind === 'ALERT').map((e: any) => e.id)).toEqual(['r-med', 'r-ops']);
    expect(coach.find((e: any) => e.kind === 'TWIN_FRAME').payload.state.players[0]).toMatchObject({ hr: null, tai: null, alert: null });
    expect(coach.find((e: any) => e.kind === 'TIMELINE').payload.payload).toEqual({ speed: 8.2 });
    expect(medic.find((e: any) => e.kind === 'TWIN_FRAME').payload.state.players[0].hr).toBe(172);
    expect(medic.find((e: any) => e.kind === 'TIMELINE').payload.payload.hr).toBe(181);
  });

  it('raw packets: team assignment first, then biometric packets only for a medic role', async () => {
    const read = async (who: string) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/v1/devices/sessions/${SESSION_TEAM}/packets`, { headers: { Authorization: `Bearer ${token(who)}` } });
      return { status: res.status, body: await res.json() as any };
    };
    const [coach, medic, elsewhere] = await Promise.all(['coach-on-team', 'medic-on-team', 'coach-elsewhere'].map(read));
    expect(coach.body.data.map((p: { kind: string }) => p.kind)).toEqual(['GPS']);
    expect(medic.body.data.map((p: { kind: string }) => p.kind)).toEqual(['GPS', 'HEART_RATE', 'ECG', 'HEALTH_BUNDLE']);
    expect([elsewhere.status, elsewhere.body.data]).toEqual([403, undefined]);
  });

  it('predictions: injury risk and fatigue trajectory only for a role that may read them', async () => {
    predictionWheres.length = 0;
    await call(listPredictionsCtl, 'coach-on-team');
    await call(listPredictionsCtl, 'coach-on-team', { query: { kind: 'INJURY_RISK' } });
    await call(listPredictionsCtl, 'medic-on-team');
    const [coachAll, coachNamed, medicAll] = predictionWheres as Array<{ kind: { in: string[] }; AND: Array<{ OR: unknown[] }> }>;
    // And only what is about their own team, or the club's.
    for (const where of [coachAll, coachNamed, medicAll]) expect(where.AND[0].OR[0]).toEqual({ teamId: { in: [TEAM_1] } });
    expect(coachAll.kind.in).toEqual(['TACTICAL_COLLAPSE', 'POSITIONING_DEGRADATION', 'MOMENTUM_SHIFT', 'SUBSTITUTION_WINDOW']);
    expect(coachNamed.kind.in).toEqual([]);
    expect(medicAll.kind.in).toEqual(expect.arrayContaining(['INJURY_RISK', 'FATIGUE_TRAJECTORY']));

    const ran = await call(runPredictors, 'coach-on-team');
    expect(ran.body.data.map((p: { kind: string }) => p.kind)).toEqual(['TACTICAL_COLLAPSE', 'POSITIONING_DEGRADATION']);
    const ranMedic = await call(runPredictors, 'medic-on-team');
    expect(ranMedic.body.data).toHaveLength(4);
  });
});
