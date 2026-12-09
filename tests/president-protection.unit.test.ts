/**
 * tests/president-protection.unit.test.ts
 *
 * The presidency is the Platform Owner's to give and to change.
 *
 * CLUB_OWNER outranks every role a club can hand out. A club account that could
 * grant it, demote it, suspend it, remove it, restore it or move it would hold
 * authority above its own — an administrator could crown themselves, and a
 * president could crown a friend. This pins the rule on every door that writes
 * a membership or a president's invitation:
 *
 *   1 · escalation through the services: administrators and sitting presidents
 *       are refused, the Platform Owner is not, and a refusal changes nothing;
 *   2 · direct API access: the same requests sent to the real routers, through
 *       the real `authorize` / `requireMembership` and controllers (only token
 *       verification is replaced by a test identity);
 *   3 · tenant isolation: another club's memberships, invitations and teams
 *       are out of reach whatever the role;
 *   4 · legitimate club administration of ordinary staff still works.
 */

import express from 'express';
import request from 'supertest';
import {
  MembershipRole, MembershipStatus, UserRole, ClubInvitationStatus,
} from '@prisma/client';

type Row = Record<string, any>;

const CLUB = 'club-a';
const OTHER = 'club-b';
// GUID-shaped, as the API's schemas require of user and team ids.
const T_FIRST = 'b0000000-0000-4000-8000-000000000001';
const T_U19 = 'b0000000-0000-4000-8000-000000000002';
const T_OTHER = 'b0000000-0000-4000-8000-000000000003';

// Every account is a fixture in an in-memory store; nothing here is real data.
const OWNER = 'a0000000-0000-4000-8000-000000000001';      // PlatformAdmin row, ordinary account role
const SUPER = 'a0000000-0000-4000-8000-000000000002';     // platform authority by account role alone
const PRESIDENT = 'a0000000-0000-4000-8000-000000000003';
const PRESIDENT_2 = 'a0000000-0000-4000-8000-000000000004';
const ADMIN = 'a0000000-0000-4000-8000-000000000005';
const COACH = 'a0000000-0000-4000-8000-000000000006';
const NEWCOMER = 'a0000000-0000-4000-8000-000000000007';
const OTHER_ADMIN = 'a0000000-0000-4000-8000-000000000008';

const state = {
  users: [] as Row[], memberships: [] as Row[], clubs: [] as Row[], teams: [] as Row[],
  invitations: [] as Row[], audits: [] as Row[], refreshTokens: [] as Row[], platformAdmins: [] as Row[],
};

let seq = 0;
const nid = (p: string) => `${p}-${++seq}`;

const match = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([k, v]) => {
    if (k === 'OR') return (v as Row[]).some((w) => match(row, w));
    if (k === 'AND') return (v as Row[]).every((w) => match(row, w));
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v) return row[k] !== (v as Row).not;
      if ('in' in v) return ((v as Row).in as unknown[]).includes(row[k]);
      if ('gt' in v) return row[k] > (v as Row).gt;
      if ('lt' in v) return row[k] < (v as Row).lt;
    }
    return row[k] === v;
  });

const clubOf = (clubId: string) => state.clubs.find((c) => c.id === clubId) ?? null;

const db: Row = {
  user: {
    findUnique: async ({ where }: Row) => {
      const u = state.users.find((x) => (where.id ? x.id === where.id : x.email === where.email));
      return u ? { ...u, club: clubOf(u.clubId), currentClub: clubOf(u.currentClubId), currentTeam: null } : null;
    },
    findFirst: async ({ where = {} }: Row = {}) => state.users.find((u) => match(u, where)) ?? null,
    update: async ({ where, data }: Row) => Object.assign(state.users.find((x) => x.id === where.id)!, data),
  },
  membership: {
    findMany: async ({ where = {} }: Row = {}) => state.memberships.filter((m) => match(m, where)).map((m) => ({
      ...m, club: clubOf(m.clubId), team: state.teams.find((t) => t.id === m.teamId) ?? null,
      user: state.users.find((u) => u.id === m.userId) ?? null,
    })),
    findFirst: async ({ where = {} }: Row = {}) => state.memberships.find((m) => match(m, where)) ?? null,
    findUnique: async ({ where }: Row) => state.memberships.find((m) => m.id === where.id) ?? null,
    count: async ({ where = {} }: Row = {}) => state.memberships.filter((m) => match(m, where)).length,
    create: async ({ data }: Row) => {
      const m = { id: nid('m'), isActive: true, status: MembershipStatus.ACTIVE, joinedAt: new Date(), leftAt: null, teamId: null, ...data };
      state.memberships.push(m);
      return m;
    },
    update: async ({ where, data }: Row) => Object.assign(state.memberships.find((x) => x.id === where.id)!, data),
  },
  club: { findUnique: async ({ where }: Row) => clubOf(where.id) },
  team: {
    findUnique: async ({ where }: Row) => state.teams.find((t) => t.id === where.id) ?? null,
    findMany: async ({ where = {} }: Row = {}) => state.teams.filter((t) => match(t, where)),
  },
  clubInvitation: {
    findUnique: async ({ where }: Row) => state.invitations.find(
      (i) => (where.id ? i.id === where.id : i.tokenHash === where.tokenHash)) ?? null,
    findFirst: async ({ where = {} }: Row = {}) => state.invitations.find((i) => match(i, where)) ?? null,
    findMany: async ({ where = {} }: Row = {}) => state.invitations.filter((i) => match(i, where)),
    create: async ({ data }: Row) => {
      const i = {
        id: nid('inv'), status: ClubInvitationStatus.PENDING, additionalTeamIds: [], teamId: null,
        deliveryState: 'CREATED', deliveryProvider: null, deliveryFailureCode: null, deliveryFailureClass: null,
        deliveryAttempts: 0, deliveryLocale: null, acceptedAt: null, acceptedByUserId: null,
        revokedAt: null, revokedByUserId: null, message: null, createdAt: new Date(), ...data,
      };
      state.invitations.push(i);
      return i;
    },
    update: async ({ where, data }: Row) => Object.assign(state.invitations.find((x) => x.id === where.id)!, data),
    updateMany: async ({ where, data }: Row) => {
      const rows = state.invitations.filter((i) => match(i, where));
      rows.forEach((i) => Object.assign(i, data));
      return { count: rows.length };
    },
  },
  membershipAuditLog: {
    create: async ({ data }: Row) => { const a = { id: nid('a'), createdAt: new Date(), ...data }; state.audits.push(a); return a; },
    findMany: async ({ where = {} }: Row = {}) => state.audits.filter((a) => match(a, where)),
    count: async ({ where = {} }: Row = {}) => state.audits.filter((a) => match(a, where)).length,
  },
  refreshToken: {
    deleteMany: async ({ where }: Row) => {
      const before = state.refreshTokens.length;
      state.refreshTokens = state.refreshTokens.filter((r) => !match(r, where));
      return { count: before - state.refreshTokens.length };
    },
  },
  platformAdmin: {
    findUnique: async ({ where }: Row) => state.platformAdmins.find((a) => a.userId === where.userId) ?? null,
  },
  $transaction: async (fn: any) => (typeof fn === 'function' ? fn(db) : Promise.all(fn)),
};

jest.mock('../src/config/database', () => ({ prisma: db }));
jest.mock('../src/security/security-event.service', () => ({ logSecurityEvent: jest.fn() }));
jest.mock('../src/identity/invitation-mail.service', () => ({
  deliverInvitation: async () => ({ state: 'SENT', provider: 'test', failureClass: null, failureCode: null, locale: 'en', notConfigured: false }),
  acceptanceUrl: (t: string) => `https://example.test/invite/accept?token=${encodeURIComponent(t)}`,
}));
// Token verification is covered by the authentication suites. Here the
// identity a verified token would carry is read from a header, so the routers,
// `authorize`, `requireMembership`, the controllers and the services below are
// the real ones.
jest.mock('../src/middleware/auth.middleware', () => {
  const real = jest.requireActual('../src/middleware/auth.middleware');
  return {
    ...real,
    authenticate: (req: Row, _res: unknown, next: (e?: unknown) => void) => {
      const u = state.users.find((x) => x.id === req.headers['x-test-user']);
      if (!u) {
        const { UnauthorizedError } = jest.requireActual('../src/utils/errors');
        return next(new UnauthorizedError());
      }
      req.user = {
        id: u.id, email: u.email, role: u.role, clubId: u.currentClubId,
        firstName: u.firstName, lastName: u.lastName,
        // The real middleware's rule (auth.middleware loadIdentity): the platform
        // account role, or an active PLATFORM_OWNER row — never a scoped role.
        isPlatformOwner: u.role === UserRole.SUPER_ADMIN
          || state.platformAdmins.some((a) => a.userId === u.id && a.isActive && a.role === 'PLATFORM_OWNER'),
      };
      return next();
    },
  };
});

import * as members from '../src/services/membership.service';
import * as invites from '../src/identity/invitation.service';
import { resetInvitationThrottle } from '../src/identity/invitation-throttle';
import { forgetPlatformAuthority } from '../src/platform/access-levels';
import membershipRoutes from '../src/routes/membership.routes';
import invitationRoutes from '../src/routes/invitation.routes';
import { errorHandler } from '../src/middleware/error.middleware';

const actor = (userId: string, clubId = CLUB) => ({
  userId, clubId, role: state.users.find((u) => u.id === userId)?.role, ipAddress: null, userAgent: null,
});

const user = (id: string, role: UserRole, clubId: string | null = CLUB): Row => ({
  id, email: `${id}@familista.test`, role, clubId, currentClubId: clubId, currentTeamId: null,
  isActive: true, firstName: 'Test', lastName: id, tokenVersion: 0, lastLoginAt: null, avatar: null,
});
const membership = (id: string, userId: string, role: MembershipRole, clubId = CLUB, extra: Row = {}): Row => ({
  id, userId, clubId, teamId: null, role, isActive: true, status: MembershipStatus.ACTIVE,
  joinedAt: new Date(), leftAt: null, ...extra,
});

beforeEach(() => {
  seq = 0;
  resetInvitationThrottle();
  forgetPlatformAuthority();
  state.clubs = [
    { id: CLUB, name: 'Fixture Club A', isActive: true, lifecycle: 'ACTIVE', plan: 'BASIC', defaultLocale: 'en-GB' },
    { id: OTHER, name: 'Fixture Club B', isActive: true, lifecycle: 'ACTIVE', plan: 'BASIC', defaultLocale: 'en-GB' },
  ];
  state.teams = [
    { id: T_FIRST, clubId: CLUB, name: 'First Team', isActive: true },
    { id: T_U19, clubId: CLUB, name: 'U19', isActive: true },
    { id: T_OTHER, clubId: OTHER, name: 'Their First Team', isActive: true },
  ];
  state.users = [
    user(OWNER, UserRole.CLUB_ADMIN, null),
    user(SUPER, UserRole.SUPER_ADMIN, null),
    user(PRESIDENT, UserRole.CLUB_ADMIN),
    user(PRESIDENT_2, UserRole.CLUB_ADMIN),
    user(ADMIN, UserRole.CLUB_ADMIN),
    user(COACH, UserRole.COACH),
    user(NEWCOMER, UserRole.COACH, null),
    user(OTHER_ADMIN, UserRole.CLUB_ADMIN, OTHER),
  ];
  state.memberships = [
    membership('ms-pres', PRESIDENT, MembershipRole.CLUB_OWNER),
    membership('ms-pres-2', PRESIDENT_2, MembershipRole.CLUB_OWNER),
    membership('ms-admin', ADMIN, MembershipRole.CLUB_ADMIN),
    membership('ms-coach', COACH, MembershipRole.HEAD_COACH, CLUB, { teamId: T_FIRST }),
    membership('ms-other-admin', OTHER_ADMIN, MembershipRole.CLUB_ADMIN, OTHER),
    membership('ms-other-pres', NEWCOMER, MembershipRole.CLUB_OWNER, OTHER),
  ];
  state.invitations = [];
  state.audits = [];
  state.refreshTokens = [];
  state.platformAdmins = [{ userId: OWNER, role: 'PLATFORM_OWNER', isActive: true }];
});

/** Memberships and invitations, as a value: a refusal must leave both exactly as they were. */
const inventory = () => JSON.stringify({
  m: state.memberships.map((m) => [m.id, m.userId, m.clubId, m.role, m.teamId, m.isActive, m.status]),
  i: state.invitations.map((i) => [i.id, i.role, i.status, i.tokenHash]),
  a: state.audits.length,
});

/** A pending president's invitation, written as the Platform Owner would write it. */
async function presidentInvitation(clubId = CLUB, by = OWNER) {
  return invites.createInvitation(actor(by, clubId), { email: `candidate-${clubId}@familista.test`, role: MembershipRole.CLUB_OWNER } as any);
}

const PRESIDENCY = /Platform Owner/;

// ─────────────────────────────────────────────────────────────────────────────
// 1 · Escalation through the services
// ─────────────────────────────────────────────────────────────────────────────

describe('a club administrator cannot touch the presidency', () => {
  const attempts = (): Array<[string, () => Promise<unknown>]> => [
    ['grant themselves president', () => members.grantMembership(actor(ADMIN), { userId: ADMIN, role: MembershipRole.CLUB_OWNER })],
    ['grant somebody else president', () => members.grantMembership(actor(ADMIN), { userId: COACH, role: MembershipRole.CLUB_OWNER })],
    ['promote themselves', () => members.changeRole(actor(ADMIN), 'ms-admin', { role: MembershipRole.CLUB_OWNER })],
    ['promote somebody else', () => members.changeRole(actor(ADMIN), 'ms-coach', { role: MembershipRole.CLUB_OWNER })],
    ['demote a president', () => members.changeRole(actor(ADMIN), 'ms-pres-2', { role: MembershipRole.PLAYER })],
    ['suspend a president', () => members.suspendMembership(actor(ADMIN), 'ms-pres')],
    ['remove a president', () => members.revokeMembership(actor(ADMIN), 'ms-pres')],
    ['move a president to a team', () => members.changeTeam(actor(ADMIN), 'ms-pres', T_U19)],
    ['invite a president', () => invites.createInvitation(actor(ADMIN), { email: 'crown@familista.test', role: MembershipRole.CLUB_OWNER } as any)],
  ];

  test.each(attempts().map(([name]) => [name]))('refuses: %s', async (name) => {
    const [, run] = attempts().find(([n]) => n === name)!;
    const before = inventory();
    await expect(run()).rejects.toMatchObject({ statusCode: 403, message: expect.stringMatching(PRESIDENCY) });
    expect(inventory()).toBe(before);
  });

  test('cannot restore a president the Platform Owner suspended', async () => {
    await members.suspendMembership(actor(OWNER), 'ms-pres');
    const before = inventory();
    await expect(members.reactivateMembership(actor(ADMIN), 'ms-pres')).rejects.toThrow(PRESIDENCY);
    expect(inventory()).toBe(before);
  });

  test("cannot resend or withdraw a president's invitation", async () => {
    const { invitation } = await presidentInvitation();
    const before = inventory();
    await expect(invites.resendInvitation(actor(ADMIN), invitation.id)).rejects.toThrow(PRESIDENCY);
    await expect(invites.revokeInvitation(actor(ADMIN), invitation.id)).rejects.toThrow(PRESIDENCY);
    expect(inventory()).toBe(before);
  });

  // That the server never offers it the role (`canAppointPresident: false`) is
  // pinned with the rest of the context in tests/identity-separation.
});

describe('a sitting president cannot appoint or change a president either', () => {
  test.each([
    ['grant', () => members.grantMembership(actor(PRESIDENT), { userId: COACH, role: MembershipRole.CLUB_OWNER })],
    ['promote', () => members.changeRole(actor(PRESIDENT), 'ms-admin', { role: MembershipRole.CLUB_OWNER })],
    ['demote a fellow president', () => members.changeRole(actor(PRESIDENT), 'ms-pres-2', { role: MembershipRole.CLUB_ADMIN })],
    ['suspend a fellow president', () => members.suspendMembership(actor(PRESIDENT), 'ms-pres-2')],
    ['invite', () => invites.createInvitation(actor(PRESIDENT), { email: 'friend@familista.test', role: MembershipRole.CLUB_OWNER } as any)],
  ] as Array<[string, () => Promise<unknown>]>)('refuses: %s', async (_name, run) => {
    const before = inventory();
    await expect(run()).rejects.toThrow(PRESIDENCY);
    expect(inventory()).toBe(before);
  });

});

describe('the Platform Owner appoints and changes presidents', () => {
  test('by PlatformAdmin row: grants, demotes, suspends and restores', async () => {
    const granted = await members.grantMembership(actor(OWNER), { userId: COACH, role: MembershipRole.CLUB_OWNER });
    expect(granted.role).toBe(MembershipRole.CLUB_OWNER);
    await expect(members.changeRole(actor(OWNER), 'ms-pres-2', { role: MembershipRole.CLUB_ADMIN })).resolves.toBeTruthy();
    await expect(members.suspendMembership(actor(OWNER), 'ms-pres')).resolves.toBeTruthy();
    await expect(members.reactivateMembership(actor(OWNER), 'ms-pres')).resolves.toMatchObject({ isActive: true });
  });

  test('by platform account role alone', async () => {
    await expect(members.changeRole(actor(SUPER), 'ms-admin', { role: MembershipRole.CLUB_OWNER }))
      .resolves.toMatchObject({ role: MembershipRole.CLUB_OWNER });
  });

  test('still cannot leave a club without a president', async () => {
    await members.changeRole(actor(OWNER), 'ms-pres-2', { role: MembershipRole.CLUB_ADMIN });
    await expect(members.suspendMembership(actor(OWNER), 'ms-pres')).rejects.toThrow(/last active owner/i);
  });

  test("a president's invitation from the Platform Owner is accepted as a presidency", async () => {
    const { token } = await presidentInvitation();
    const out = await invites.acceptInvitation(
      { userId: NEWCOMER, email: `candidate-${CLUB}@familista.test`, ipAddress: null, userAgent: null } as any, token);
    const row = state.memberships.find((m) => m.id === out.membershipId)!;
    expect(row).toMatchObject({ userId: NEWCOMER, clubId: CLUB, role: MembershipRole.CLUB_OWNER, isActive: true });
  });

  test('and so is one written by a platform account role with no PlatformAdmin row', async () => {
    const { token } = await presidentInvitation(CLUB, SUPER);
    await expect(invites.acceptInvitation(
      { userId: NEWCOMER, email: `candidate-${CLUB}@familista.test`, ipAddress: null, userAgent: null } as any, token))
      .resolves.toBeTruthy();
  });

  test('an invitation does not outlive the authority that wrote it', async () => {
    // A president's invitation written by a club account before this rule —
    // the shape a stored legacy row has — is refused when it is used.
    const { token } = await presidentInvitation();
    state.invitations[0].invitedByUserId = PRESIDENT;
    const before = state.memberships.length;
    await expect(invites.acceptInvitation(
      { userId: NEWCOMER, email: `candidate-${CLUB}@familista.test`, ipAddress: null, userAgent: null } as any, token))
      .rejects.toThrow(PRESIDENCY);
    expect(state.memberships.length).toBe(before);
    expect(state.invitations[0].status).toBe(ClubInvitationStatus.PENDING);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2 · Direct API access
// ─────────────────────────────────────────────────────────────────────────────

function api() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/memberships', membershipRoutes);
  app.use('/api/v1/invitations', invitationRoutes);
  app.use(errorHandler);
  return app;
}
const send = (as: string, method: 'post' | 'patch' | 'delete', path: string, body?: Row) =>
  request(api())[method](`/api/v1${path}`).set('x-test-user', as).send(body ?? {});

describe('the API refuses the same requests, whatever the client sends', () => {
  test.each([
    ['POST /memberships (self, president)', 'post', '/memberships', { userId: ADMIN, role: 'CLUB_OWNER' }],
    ['POST /memberships (other, president)', 'post', '/memberships', { userId: COACH, role: 'CLUB_OWNER' }],
    ['PATCH /memberships/:id/role (self → president)', 'patch', '/memberships/ms-admin/role', { role: 'CLUB_OWNER' }],
    ['PATCH /memberships/:id/role (president → player)', 'patch', '/memberships/ms-pres-2/role', { role: 'PLAYER' }],
    ['PATCH /memberships/:id/team (president)', 'patch', '/memberships/ms-pres/team', { teamId: T_U19 }],
    ['POST /memberships/:id/suspend (president)', 'post', '/memberships/ms-pres/suspend', {}],
    ['DELETE /memberships/:id (president)', 'delete', '/memberships/ms-pres', {}],
    ['POST /invitations (president)', 'post', '/invitations', { email: 'crown@familista.test', role: 'CLUB_OWNER' }],
  ] as Array<[string, 'post' | 'patch' | 'delete', string, Row]>)('club administrator: %s → 403', async (_n, method, path, body) => {
    const before = inventory();
    const res = await send(ADMIN, method, path, body);
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toMatch(PRESIDENCY);
    expect(inventory()).toBe(before);
  });

  test("club administrator: resend and withdraw a president's invitation → 403", async () => {
    const { invitation } = await presidentInvitation();
    const before = inventory();
    expect((await send(ADMIN, 'post', `/invitations/${invitation.id}/resend`)).status).toBe(403);
    expect((await send(ADMIN, 'delete', `/invitations/${invitation.id}`)).status).toBe(403);
    expect(inventory()).toBe(before);
  });

  test('a sitting president promoting an administrator → 403', async () => {
    const res = await send(PRESIDENT, 'patch', '/memberships/ms-admin/role', { role: 'CLUB_OWNER' });
    expect(res.status).toBe(403);
    expect(state.memberships.find((m) => m.id === 'ms-admin')!.role).toBe(MembershipRole.CLUB_ADMIN);
  });

  test('a coach is stopped before the service, by the existing role gate', async () => {
    const res = await send(COACH, 'post', '/memberships', { userId: COACH, role: 'CLUB_OWNER' });
    expect(res.status).toBe(403);
  });

  test('without a session there is no door at all', async () => {
    const res = await request(api()).post('/api/v1/memberships').send({ userId: ADMIN, role: 'CLUB_OWNER' });
    expect(res.status).toBe(401);
  });

  test('the Platform Owner, having entered the club, may through the same API', async () => {
    state.users.find((u) => u.id === OWNER)!.currentClubId = CLUB;
    const res = await send(OWNER, 'patch', '/memberships/ms-pres-2/role', { role: 'CLUB_ADMIN' });
    expect(res.status).toBe(200);
    expect(state.memberships.find((m) => m.id === 'ms-pres-2')!.role).toBe(MembershipRole.CLUB_ADMIN);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3 · Tenant isolation
// ─────────────────────────────────────────────────────────────────────────────

describe("another club's people are out of reach", () => {
  test.each([
    ['suspend their administrator', () => members.suspendMembership(actor(ADMIN), 'ms-other-admin')],
    ['remove their administrator', () => members.revokeMembership(actor(ADMIN), 'ms-other-admin')],
    ['change their administrator’s role', () => members.changeRole(actor(ADMIN), 'ms-other-admin', { role: MembershipRole.PLAYER })],
    ['demote their president', () => members.changeRole(actor(ADMIN), 'ms-other-pres', { role: MembershipRole.PLAYER })],
    ['grant into one of their teams', () => members.grantMembership(actor(ADMIN), { userId: COACH, teamId: T_OTHER, role: MembershipRole.ANALYST })],
    ['move a member into one of their teams', () => members.changeTeam(actor(ADMIN), 'ms-coach', T_OTHER)],
  ] as Array<[string, () => Promise<unknown>]>)('refuses: %s', async (_n, run) => {
    const before = inventory();
    await expect(run()).rejects.toMatchObject({ statusCode: expect.any(Number) });
    expect(inventory()).toBe(before);
  });

  test('their invitations cannot be resent or withdrawn', async () => {
    const theirs = await invites.createInvitation(actor(OTHER_ADMIN, OTHER),
      { email: 'their-coach@familista.test', role: MembershipRole.HEAD_COACH } as any);
    const before = inventory();
    await expect(invites.resendInvitation(actor(ADMIN), theirs.invitation.id)).rejects.toMatchObject({ statusCode: 404 });
    await expect(invites.revokeInvitation(actor(ADMIN), theirs.invitation.id)).rejects.toMatchObject({ statusCode: 404 });
    expect(inventory()).toBe(before);
  });

  test('and over HTTP, a membership id from another club answers 403 and changes nothing', async () => {
    const before = inventory();
    const res = await send(ADMIN, 'post', '/memberships/ms-other-admin/suspend', {});
    expect(res.status).toBe(403);
    expect(inventory()).toBe(before);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4 · Legitimate club administration
// ─────────────────────────────────────────────────────────────────────────────

describe('a club administrator still runs the club’s staff', () => {
  test('invites, resends and withdraws a staff invitation', async () => {
    const { invitation } = await invites.createInvitation(actor(ADMIN),
      { email: 'new-analyst@familista.test', role: MembershipRole.ANALYST, teamIds: [T_U19] } as any);
    expect(invitation.role).toBe(MembershipRole.ANALYST);
    await expect(invites.resendInvitation(actor(ADMIN), invitation.id)).resolves.toBeTruthy();
    await expect(invites.revokeInvitation(actor(ADMIN), invitation.id)).resolves.toMatchObject({ status: 'REVOKED' });
  });

  test('grants, changes the role and the team of, suspends, restores and removes ordinary staff', async () => {
    const m = await members.grantMembership(actor(ADMIN), { userId: NEWCOMER, teamId: T_U19, role: MembershipRole.ANALYST });
    await expect(members.changeRole(actor(ADMIN), m.id, { role: MembershipRole.ASSISTANT_COACH })).resolves.toMatchObject({ role: MembershipRole.ASSISTANT_COACH });
    await expect(members.changeTeam(actor(ADMIN), 'ms-coach', T_U19)).resolves.toMatchObject({ teamId: T_U19 });
    await expect(members.suspendMembership(actor(ADMIN), 'ms-coach')).resolves.toMatchObject({ isActive: false });
    await expect(members.reactivateMembership(actor(ADMIN), 'ms-coach')).resolves.toMatchObject({ isActive: true });
    await expect(members.revokeMembership(actor(ADMIN), m.id)).resolves.toBeUndefined();
  });

  test('and over HTTP', async () => {
    expect((await send(ADMIN, 'patch', '/memberships/ms-coach/role', { role: 'ANALYST' })).status).toBe(200);
    expect((await send(ADMIN, 'post', '/memberships/ms-coach/suspend', {})).status).toBe(200);
    expect((await send(ADMIN, 'post', '/memberships/ms-coach/reactivate', {})).status).toBe(200);
    const inv = await send(ADMIN, 'post', '/invitations', { email: 'scout@familista.test', role: 'SCOUT' });
    expect(inv.status).toBe(201);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5 · The club screen offers nothing the server would refuse
// ─────────────────────────────────────────────────────────────────────────────

describe('People & Access shows a protected presidency instead of controls', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const PA: string = require('fs').readFileSync(require('path').join(__dirname, '..', 'public/people-access.js'), 'utf8');

  test("a president's membership row and pending invitation carry the label, not the buttons", () => {
    const rowGuard = PA.indexOf("if (isOwner && !canAppointPresident())");
    expect(rowGuard).toBeGreaterThan(-1);
    expect(PA.slice(rowGuard, rowGuard + 120)).toContain('PRESIDENT_PROTECTED');
    expect(PA).toContain("v.role === 'CLUB_OWNER' && !canAppointPresident()");
    expect(PA).toContain('Protected · managed by the Platform Owner');
  });

  test('the capability is read from the server, never decided by the client', () => {
    const fn = PA.slice(PA.indexOf('function canAppointPresident()'), PA.indexOf('function invitableRoles()'));
    expect(fn).toContain('ea.canAppointPresident === true');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6 · The club hierarchy: nobody manages a peer, a senior or themselves
// ─────────────────────────────────────────────────────────────────────────────

const ADMIN_2 = 'a0000000-0000-4000-8000-000000000009';
const HIERARCHY = /below your own/;

describe('two club administrators cannot act on each other', () => {
  beforeEach(() => {
    state.users.push(user(ADMIN_2, UserRole.CLUB_ADMIN));
    state.memberships.push(membership('ms-admin-2', ADMIN_2, MembershipRole.CLUB_ADMIN));
  });

  test.each([
    ['suspend a fellow administrator', () => members.suspendMembership(actor(ADMIN), 'ms-admin-2')],
    ['remove a fellow administrator', () => members.revokeMembership(actor(ADMIN), 'ms-admin-2')],
    ['demote a fellow administrator', () => members.changeRole(actor(ADMIN), 'ms-admin-2', { role: MembershipRole.SCOUT })],
    ['move a fellow administrator to a team', () => members.changeTeam(actor(ADMIN), 'ms-admin-2', T_U19)],
    ['suspend themselves', () => members.suspendMembership(actor(ADMIN), 'ms-admin')],
    ['change their own role', () => members.changeRole(actor(ADMIN), 'ms-admin', { role: MembershipRole.HEAD_COACH })],
    ['grant somebody an equal role', () => members.grantMembership(actor(ADMIN), { userId: NEWCOMER, role: MembershipRole.CLUB_ADMIN })],
    ['promote staff to an equal role', () => members.changeRole(actor(ADMIN), 'ms-coach', { role: MembershipRole.CLUB_ADMIN })],
    ['invite somebody into an equal role', () => invites.createInvitation(actor(ADMIN), { email: 'peer@familista.test', role: MembershipRole.CLUB_ADMIN } as any)],
  ] as Array<[string, () => Promise<unknown>]>)('refuses: %s', async (_n, run) => {
    const before = inventory();
    await expect(run()).rejects.toMatchObject({ statusCode: 403, message: expect.stringMatching(HIERARCHY) });
    expect(inventory()).toBe(before);
  });

  test('cannot restore a fellow administrator the president suspended', async () => {
    await members.suspendMembership(actor(PRESIDENT), 'ms-admin-2');
    const before = inventory();
    await expect(members.reactivateMembership(actor(ADMIN), 'ms-admin-2')).rejects.toThrow(HIERARCHY);
    expect(inventory()).toBe(before);
  });

  test("cannot resend or withdraw the president's invitation of an administrator", async () => {
    const { invitation } = await invites.createInvitation(actor(PRESIDENT), { email: 'new-admin@familista.test', role: MembershipRole.CLUB_ADMIN } as any);
    const before = inventory();
    await expect(invites.resendInvitation(actor(ADMIN), invitation.id)).rejects.toThrow(HIERARCHY);
    await expect(invites.revokeInvitation(actor(ADMIN), invitation.id)).rejects.toThrow(HIERARCHY);
    expect(inventory()).toBe(before);
  });

  test('over HTTP the same requests answer 403 and change nothing', async () => {
    const before = inventory();
    expect((await send(ADMIN, 'post', '/memberships/ms-admin-2/suspend', {})).status).toBe(403);
    expect((await send(ADMIN, 'delete', '/memberships/ms-admin-2', {})).status).toBe(403);
    expect((await send(ADMIN, 'patch', '/memberships/ms-admin-2/role', { role: 'SCOUT' })).status).toBe(403);
    expect((await send(ADMIN, 'post', '/invitations', { email: 'peer@familista.test', role: 'CLUB_ADMIN' })).status).toBe(403);
    expect(inventory()).toBe(before);
  });
});

describe('the president runs the club administration, and the Owner stays above it', () => {
  beforeEach(() => {
    state.users.push(user(ADMIN_2, UserRole.CLUB_ADMIN));
    state.memberships.push(membership('ms-admin-2', ADMIN_2, MembershipRole.CLUB_ADMIN));
  });

  test('a president suspends, restores, re-roles and removes an administrator, and appoints one', async () => {
    await expect(members.suspendMembership(actor(PRESIDENT), 'ms-admin-2')).resolves.toMatchObject({ isActive: false });
    await expect(members.reactivateMembership(actor(PRESIDENT), 'ms-admin-2')).resolves.toMatchObject({ isActive: true });
    await expect(members.changeRole(actor(PRESIDENT), 'ms-admin-2', { role: MembershipRole.HEAD_COACH })).resolves.toMatchObject({ role: MembershipRole.HEAD_COACH });
    await expect(members.revokeMembership(actor(PRESIDENT), 'ms-admin-2')).resolves.toBeUndefined();
    await expect(members.grantMembership(actor(PRESIDENT), { userId: NEWCOMER, role: MembershipRole.CLUB_ADMIN })).resolves.toMatchObject({ role: MembershipRole.CLUB_ADMIN });
    await expect(invites.createInvitation(actor(PRESIDENT), { email: 'deputy@familista.test', role: MembershipRole.CLUB_ADMIN } as any)).resolves.toBeTruthy();
  });

  test('the Platform Owner manages an administrator in any club', async () => {
    await expect(members.suspendMembership(actor(OWNER), 'ms-admin-2')).resolves.toMatchObject({ isActive: false });
    await expect(members.suspendMembership(actor(OWNER, OTHER), 'ms-other-admin')).resolves.toMatchObject({ isActive: false });
  });

  test('staff manage nobody, even if they reach the service directly', async () => {
    state.memberships.push(membership('ms-coach-2', NEWCOMER, MembershipRole.HEAD_COACH));
    await expect(members.suspendMembership(actor(COACH), 'ms-coach-2')).rejects.toThrow(HIERARCHY);
  });

  test('an invitation does not outlive the hierarchy that allowed it', async () => {
    // Written by an administrator into an equal role — the shape a row stored
    // before this rule has — and refused when it is used.
    const { token } = await invites.createInvitation(actor(PRESIDENT), { email: 'late@familista.test', role: MembershipRole.CLUB_ADMIN } as any);
    state.invitations[0].invitedByUserId = ADMIN;
    await expect(invites.acceptInvitation({ userId: NEWCOMER, email: 'late@familista.test', ipAddress: null, userAgent: null } as any, token))
      .rejects.toThrow(HIERARCHY);
    // And a staff invitation whose writer has since left the club is void too.
    const staff = await invites.createInvitation(actor(ADMIN), { email: 'analyst@familista.test', role: MembershipRole.ANALYST } as any);
    await members.revokeMembership(actor(PRESIDENT), 'ms-admin');
    await expect(invites.acceptInvitation({ userId: NEWCOMER, email: 'analyst@familista.test', ipAddress: null, userAgent: null } as any, staff.token))
      .rejects.toThrow(HIERARCHY);
    expect(state.memberships.filter((m) => m.userId === NEWCOMER && m.clubId === CLUB)).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7 · Owner authority is the Owner's: a scoped platform role is not the Owner
// ─────────────────────────────────────────────────────────────────────────────

import { isPlatformOwner, diagnosePlatformAuthority } from '../src/platform/access-levels';

describe('only an active PLATFORM_OWNER assignment, or the platform account role, is the Owner', () => {
  const SCOPED = 'a0000000-0000-4000-8000-00000000000a';
  beforeEach(() => { state.users.push(user(SCOPED, UserRole.CLUB_ADMIN)); });

  test.each(['PLATFORM_ADMIN', 'PLATFORM_SUPPORT', 'PLATFORM_BILLING', 'PLATFORM_READ_ONLY'])(
    'an active %s row is not Owner authority', async (role) => {
      state.platformAdmins.push({ userId: SCOPED, role, isActive: true });
      expect(await isPlatformOwner({ userId: SCOPED })).toBe(false);
      const why = await diagnosePlatformAuthority({ userId: SCOPED, role: UserRole.CLUB_ADMIN });
      expect(why).toMatchObject({ granted: false, platformAdminRow: 'ACTIVE', platformAdminRole: role });
      await expect(members.assertMayAppointPresident({ userId: SCOPED, clubId: CLUB, role: UserRole.CLUB_ADMIN })).rejects.toThrow(PRESIDENCY);
    });

  test('a retired PLATFORM_OWNER row is not Owner authority either', async () => {
    state.platformAdmins.push({ userId: SCOPED, role: 'PLATFORM_OWNER', isActive: false });
    expect(await isPlatformOwner({ userId: SCOPED })).toBe(false);
  });

  test('and over HTTP a scoped administrator does not cross into a club it is not a member of', async () => {
    state.platformAdmins.push({ userId: SCOPED, role: 'PLATFORM_ADMIN', isActive: true });
    state.users.find((u) => u.id === SCOPED)!.currentClubId = CLUB;
    const res = await send(SCOPED, 'post', '/memberships/ms-coach/suspend', {});
    expect(res.status).toBe(403);
    expect(state.memberships.find((m) => m.id === 'ms-coach')!.isActive).toBe(true);
  });

  test('the identity flag the real middleware sets reads the role, not only the row', () => {
    const SRC = require('fs').readFileSync(require('path').join(__dirname, '..', 'src/middleware/auth.middleware.ts'), 'utf8');
    expect(SRC).toContain('isOwnerAssignment(user.platformAdmin)');
    expect(SRC).toContain('platformAdmin: { select: { isActive: true, role: true } }');
  });
});
