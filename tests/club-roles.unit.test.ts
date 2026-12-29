/**
 * Club roles: the rules by themselves, without a database or a request.
 *   · which club somebody acts in and what they are there (identity/club-standing.ts);
 *   · which teams their memberships reach;
 *   · which roles a kind of work belongs to (security/club-roles.ts);
 *   · what a player's record leaves out for whom (security/player-record.ts).
 * tests/club-role-authorization.integration.test.ts proves the same on PostgreSQL through the application.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { MembershipRole as R, UserRole } from '@prisma/client';

jest.mock('../src/config/database', () => ({ prisma: {} }));

import { accountRoleFor, administersAClub, standingOf, teamsReached, type HeldMembership } from '../src/identity/club-standing';
import {
  AVAILABILITY_ROLES, CLUB_ADMINISTRATORS, CLUB_STAFF, FINANCE_ROLES, holdsClubRole, MEDICAL_ROLES, PERFORMANCE_ROLES,
  RECRUITMENT_ROLES, TECHNICAL_ROLES, teamsHeldFor, VALUATION_ROLES, VIDEO_PUBLISHING_ROLES,
} from '../src/security/club-roles';
import {
  PLAYER_ON_A_TEAM_SHEET, presentAttendance, presentClubOverview, presentMatchSquads, presentPlayer, presentPlayerAnalytics, presentPlayerAudit, presentTeamAnalytics,
  presentTeamRecord, presentTeamSheet, presentTrainingReport, teamsFilterableBy,
} from '../src/security/player-record';
import { actingRoleOf, holdsForTeamsNamed, roleReaches, teamReached, teamsOfRoles, WHOLE_CLUB } from '../src/security/role-reach';
import { actingIdentityOf, authorize } from '../src/middleware/auth.middleware';

const m = (clubId: string, role: R, teamId: string | null = null): HeldMembership => ({ clubId, teamId, role });
const person = (clubId: string, currentClubId: string | null = null) => ({ clubId, currentClubId });

describe('the club somebody acts in, and what they are there', () => {
  it('takes the open club, then the only club, then the account’s own — always one they belong to', () => {
    const two = [m('a', R.PARENT), m('b', R.CLUB_ADMIN)];
    expect(standingOf(person('b', 'a'), two)).toEqual({ clubId: 'a', role: 'PARENT', clubRoles: ['PARENT'] });
    expect(standingOf(person('b'), two)).toEqual({ clubId: 'b', role: 'CLUB_ADMIN', clubRoles: ['CLUB_ADMIN'] });
    expect(standingOf(person('z', 'z'), [m('a', R.SCOUT)])).toMatchObject({ clubId: 'a', role: 'SCOUT' });
    // Two clubs, neither open nor the account's own: not a guess.
    expect(standingOf(person('z'), two)).toEqual({ clubId: 'z', role: null, clubRoles: [] });
    expect(standingOf(person('a', 'a'), [])).toEqual({ clubId: 'a', role: null, clubRoles: [] });
  });

  it('several memberships of one club: the most senior names the role, and every one is kept', () => {
    const s = standingOf(person('a'), [m('a', R.PARENT), m('a', R.MEDICAL_STAFF), m('a', R.HEAD_COACH, 't1'), m('b', R.CLUB_OWNER)]);
    expect(s.role).toBe('HEAD_COACH');
    expect([...s.clubRoles].sort()).toEqual(['HEAD_COACH', 'MEDICAL_STAFF', 'PARENT']);
  });

  it('the account role decides nothing for anybody but the platform owner', () => {
    const row = (role: UserRole, memberships: HeldMembership[], platformAdmin: unknown = null) =>
      actingIdentityOf({ role, clubId: 'a', currentClubId: null, currentTeamId: null, platformAdmin, memberships } as never);
    expect(row(UserRole.CLUB_ADMIN, [m('a', R.PLAYER)])).toMatchObject({ role: 'PLAYER', hasStanding: true, isPlatformOwner: false });
    expect(row(UserRole.PLAYER, [m('a', R.CLUB_OWNER)])).toMatchObject({ role: 'CLUB_ADMIN', hasStanding: true, mfaRole: 'CLUB_ADMIN' });
    expect(row(UserRole.CLUB_ADMIN, [])).toMatchObject({ role: 'PLAYER', clubRoles: [], clubTeamIds: [], hasStanding: false });
    expect(row(UserRole.SUPER_ADMIN, [])).toMatchObject({ role: 'SUPER_ADMIN', clubTeamIds: null, hasStanding: true, isPlatformOwner: true });
  });

  it('a manager is an administrator’s appointment with the title, in the title’s own club: narrower, never wider', () => {
    const titled = (clubId: string, currentClubId: string | null = null) => ({ clubId, currentClubId, role: UserRole.MANAGER });
    expect(standingOf(titled('a'), [m('a', R.CLUB_ADMIN)])).toEqual({ clubId: 'a', role: 'MANAGER', clubRoles: ['CLUB_ADMIN'] });
    expect(standingOf(titled('a'), [m('a', R.CLUB_ADMIN), m('a', R.PHYSIO)]).role).toBe('MANAGER');
    expect(standingOf(titled('a'), [m('a', R.CLUB_OWNER), m('a', R.CLUB_ADMIN)]).role).toBe('CLUB_ADMIN');
    expect(standingOf(titled('a', 'b'), [m('a', R.CLUB_ADMIN), m('b', R.CLUB_ADMIN)]).role).toBe('CLUB_ADMIN');
    for (const r of [R.HEAD_COACH, R.ANALYST, R.PARENT, R.PLAYER]) expect(standingOf(titled('a'), [m('a', r)]).role).toBe(r);

    const passes = (user: object, ...roles: UserRole[]) => { let refused: unknown; authorize(...roles)({ user } as never, {} as never, (e?: unknown) => { refused = e; }); return !refused; };
    const manager = { role: UserRole.MANAGER, clubRoles: [R.CLUB_ADMIN, R.PHYSIO] };
    expect([passes(manager, 'CLUB_ADMIN'), passes(manager, 'CLUB_ADMIN', 'MANAGER'), passes(manager, 'COACH')]).toEqual([false, true, true]);
    expect(passes({ role: UserRole.CLUB_ADMIN, clubRoles: [R.CLUB_ADMIN] }, 'CLUB_ADMIN')).toBe(true);
    // Head coach and medical staff of one club: both jobs, and no third.
    const two = { role: UserRole.HEAD_COACH, clubRoles: [R.HEAD_COACH, R.MEDICAL_STAFF] };
    expect([passes(two, 'MEDICAL_STAFF'), passes(two, 'HEAD_COACH'), passes(two, 'CLUB_ADMIN')]).toEqual([true, true, false]);
  });

  it('an administrator of any club is one for the second factor, whichever club is open', () => {
    expect(administersAClub([m('a', R.PARENT), m('b', R.CLUB_ADMIN)])).toBe(true);
    expect(administersAClub([m('a', R.HEAD_COACH)])).toBe(false);
    expect(actingIdentityOf({ role: 'PARENT', clubId: 'a', currentClubId: 'a', currentTeamId: null, platformAdmin: null, memberships: [m('a', R.PARENT), m('b', R.CLUB_OWNER)] } as never))
      .toMatchObject({ role: 'PARENT', mfaRole: 'CLUB_ADMIN' });
  });

  it('no membership role answers to platform authority', () => {
    const roles = Object.fromEntries(Object.values(R).map((r) => [r, accountRoleFor(r)]));
    expect(Object.values(roles)).not.toContain('SUPER_ADMIN');
    expect(roles).toMatchObject({ CLUB_OWNER: 'CLUB_ADMIN', CLUB_ADMIN: 'CLUB_ADMIN', PHYSIO: 'COACH', FINANCE_MANAGER: 'COACH', PARENT: 'PARENT', DEVICE: 'PLAYER' });
  });
});

describe('the teams a membership reaches', () => {
  it('an appointment to the whole club, or the teams it names', () => {
    expect(teamsReached([m('a', R.HEAD_COACH, 't1'), m('a', R.SCOUT, 't2')])).toEqual(new Set(['t1', 't2']));
    expect(teamsReached([m('a', R.HEAD_COACH, 't1'), m('a', R.CLUB_ADMIN)])).toBeNull();
    expect(teamsReached([])).toEqual(new Set());
  });

  it('being a parent or a player in the club lifts no coach’s boundary', () => {
    for (const r of [R.PARENT, R.PLAYER, R.DEVICE]) expect(teamsReached([m('a', R.HEAD_COACH, 't1'), m('a', r)])).toEqual(new Set(['t1']));
  });
});

describe('who a kind of work belongs to', () => {
  const GROUPS = { CLUB_ADMINISTRATORS, MEDICAL_ROLES, FINANCE_ROLES, TECHNICAL_ROLES, VIDEO_PUBLISHING_ROLES, PERFORMANCE_ROLES, RECRUITMENT_ROLES, VALUATION_ROLES };

  it('every group is staff, and holds the administrators', () => {
    for (const [name, roles] of Object.entries(GROUPS)) {
      expect([name, roles.filter((r) => !CLUB_STAFF.includes(r))]).toEqual([name, []]);
      expect([name, CLUB_ADMINISTRATORS.every((r) => roles.includes(r)), new Set(roles).size]).toEqual([name, true, roles.length]);
    }
    expect(CLUB_STAFF).not.toEqual(expect.arrayContaining([R.PARENT]));
    expect(CLUB_STAFF.filter((r) => ([R.PLAYER, R.PARENT, R.DEVICE] as R[]).includes(r))).toEqual([]);
  });

  it('medical, money and publishing are the written lists', () => {
    expect([...MEDICAL_ROLES].sort()).toEqual(['CLUB_ADMIN', 'CLUB_OWNER', 'MEDICAL_STAFF', 'PHYSIO']);
    expect([...FINANCE_ROLES].sort()).toEqual(['CLUB_ADMIN', 'CLUB_OWNER', 'FINANCE_MANAGER']);
    expect([...VIDEO_PUBLISHING_ROLES].sort()).toEqual(['ANALYST', 'CLUB_ADMIN', 'CLUB_OWNER', 'HEAD_COACH']);
  });

  it('is asked of the membership roles, not of the role’s name', () => {
    expect(holdsClubRole({ role: 'CLUB_ADMIN', clubRoles: [R.PARENT] }, MEDICAL_ROLES)).toBe(false);
    expect(holdsClubRole({ role: 'CLUB_ADMIN' }, MEDICAL_ROLES)).toBe(false);
    expect(holdsClubRole(null, MEDICAL_ROLES)).toBe(false);
    expect(holdsClubRole({ role: 'PLAYER', clubRoles: [R.PHYSIO] }, MEDICAL_ROLES)).toBe(true);
    expect(holdsClubRole({ role: 'PLAYER', isPlatformOwner: true }, MEDICAL_ROLES)).toBe(true);
  });
});

describe('a role and the team it was given for', () => {
  const coachAndParent = [{ role: R.HEAD_COACH, teamId: 't1' }, { role: R.PARENT, teamId: 't2' }];
  const asked = (clubAssignments: unknown, more: object = {}) => ({ user: { role: 'HEAD_COACH', clubAssignments, ...more } }) as never;
  const coach = (r: R) => r === R.HEAD_COACH, anybody = () => true;

  it('the gate and the guard are answered by one membership, whichever runs first', () => {
    const gateFirst = asked(coachAndParent);
    expect([roleReaches(gateFirst, coach), teamReached(gateFirst, 't1'), teamReached(gateFirst, 't2')]).toEqual([true, true, false]);
    // Every role asked for counts, not the last one.
    const twoGates = asked(coachAndParent);
    expect([roleReaches(twoGates, coach), roleReaches(twoGates, anybody), teamReached(twoGates, 't2')]).toEqual([true, true, false]);
    const guardFirst = asked(coachAndParent);
    expect([teamReached(guardFirst, 't2'), roleReaches(guardFirst, anybody), roleReaches(guardFirst, coach)]).toEqual([true, true, false]);
  });

  it('an appointment to the whole club covers every team and the club itself', () => {
    const whole = asked([{ role: R.HEAD_COACH, teamId: null }]);
    expect([roleReaches(whole, coach), teamReached(whole, 't9'), teamReached(whole, WHOLE_CLUB), teamsOfRoles(whole)]).toEqual([true, true, true, null]);
    const one = asked(coachAndParent);
    expect([roleReaches(one, coach), teamReached(one, WHOLE_CLUB)]).toEqual([true, false]);
  });

  it('a list is as wide as the roles it asked for', () => {
    const r = asked(coachAndParent);
    expect(teamsOfRoles(r)).toBeNull(); // nothing asked yet: the caller's own teams decide
    roleReaches(r, anybody);
    expect(teamsOfRoles(r)).toEqual(['t1', 't2']);
    roleReaches(r, coach);
    expect(teamsOfRoles(r)).toEqual(['t1']);
  });

  it('a role asked for after several teams were named is held for each of them', () => {
    const two = asked(coachAndParent);
    expect([teamReached(two, 't1'), teamReached(two, 't2'), roleReaches(two, coach), holdsForTeamsNamed(two, [R.HEAD_COACH])]).toEqual([true, true, false, false]);
    const one = asked(coachAndParent, { clubRoles: [R.HEAD_COACH, R.PARENT] });
    expect([teamReached(one, 't1'), holdsForTeamsNamed(one, [R.HEAD_COACH]), holdsForTeamsNamed(one, [R.PARENT])]).toEqual([true, true, false]);
  });

  it('from there on the request acts in the role held for the team it names', () => {
    const role = (r: unknown) => (r as { user: { role: string } }).user.role;
    const medicAndScout = asked([{ role: R.HEAD_COACH, teamId: 't1' }, { role: R.PARENT, teamId: 't2' }, { role: R.SCOUT, teamId: null }]);
    teamReached(medicAndScout, 't2');
    expect([role(medicAndScout), actingRoleOf(medicAndScout)]).toEqual(['SCOUT', 'HEAD_COACH']);
    const child = asked(coachAndParent);
    expect([role(child), actingRoleOf(child)]).toEqual(['HEAD_COACH', 'HEAD_COACH']);
    teamReached(child, 't2');
    expect([role(child), actingRoleOf(child)]).toEqual(['PARENT', 'HEAD_COACH']);
    // Two teams named: what this person is for both of them, in whichever order they came.
    for (const order of [['t1', 't2'], ['t2', 't1']]) {
      const both = asked(coachAndParent);
      order.forEach((team) => teamReached(both, team));
      expect(role(both)).toBe('PARENT');
    }
    // A manager stays one: narrowed by title, never widened by the team.
    const manager = asked([{ role: R.CLUB_ADMIN, teamId: null }], { role: 'MANAGER' });
    teamReached(manager, 't1');
    expect(role(manager)).toBe('MANAGER');
  });

  it('the teams a kind of work covers: the club, the named ones, or none', () => {
    const who = (clubAssignments: Array<{ role: R; teamId: string | null }>) => teamsHeldFor({ clubRoles: clubAssignments.map((a) => a.role), clubAssignments }, PERFORMANCE_ROLES);
    expect(who([{ role: R.PHYSIO, teamId: null }])).toBeNull();
    expect(who([{ role: R.PHYSIO, teamId: 't1' }, { role: R.SCOUT, teamId: null }])).toEqual(['t1']);
    expect(who([{ role: R.SCOUT, teamId: null }])).toEqual([]);
    expect(teamsHeldFor({ clubRoles: [], isPlatformOwner: true }, PERFORMANCE_ROLES)).toBeNull();
    expect(teamsHeldFor(null, PERFORMANCE_ROLES)).toEqual([]);
  });

  it('a team is asked for through the request, where the role is asked with it', () => {
    // These read by team and carry no role of their own beyond the route’s; anything new goes through team-scope.middleware.
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const asks = files('src').filter((f) => f.endsWith('.ts') && /assertCan(ViewTeamPrivate|ManageTeam)\(/.test(readFileSync(f, 'utf8')));
    expect(asks.map((f) => f.replace(/^src\//, '')).sort()).toEqual([
      'competition/match-center.service.ts', 'controllers/match.controller.ts', 'controllers/player.controller.ts', 'controllers/training.controller.ts',
      'identity/team-access.service.ts', 'middleware/team-scope.middleware.ts', 'realtime/live-access.ts', 'routes/familista-vision.routes.ts', 'video/video-asset.service.ts',
    ]);
  });

  it('platform authority is not asked for a membership', () => {
    const owner = asked([], { isPlatformOwner: true });
    expect([roleReaches(owner, coach), teamReached(owner, 't1'), teamsOfRoles(owner)]).toEqual([true, true, null]);
  });
});

describe('a player’s record, as the reader may have it', () => {
  const RECORD = {
    id: 'p', firstName: 'A', weeklyWage: 900, marketValue: 5, contractUntil: 'x', email: 'e', parentEmail: 'f', notes: 'n', gpsData: [1],
    injuries: [{ id: 'i', bodyPart: 'Knee', injuryType: 'Strain', notes: 'q', severity: 'MINOR', injuredAt: 'd', expectedReturn: 'r' }],
  };
  const read = (...clubRoles: R[]) => presentPlayer({ clubRoles }, RECORD) as typeof RECORD & { restricted?: string[] };

  it('is whole for administrators and the platform, and never changes the stored object', () => {
    expect(read(R.CLUB_ADMIN)).toEqual(RECORD);
    expect(presentPlayer({ isPlatformOwner: true }, RECORD)).toEqual(RECORD);
    const before = JSON.stringify(RECORD);
    read(R.PARENT); read(R.HEAD_COACH);
    expect(JSON.stringify(RECORD)).toBe(before);
  });

  it('names what it leaves out, so a gap never reads as "not recorded"', () => {
    expect(read(R.HEAD_COACH)).toMatchObject({ weeklyWage: null, marketValue: 5, restricted: ['wage', 'injuries'], injuries: [{ bodyPart: null, injuryType: null, notes: null, severity: 'MINOR', expectedReturn: 'r' }] });
    expect(read(R.PHYSIO)).toMatchObject({ weeklyWage: null, restricted: ['wage'], injuries: RECORD.injuries });
    expect(read(R.FINANCE_MANAGER)).toMatchObject({ weeklyWage: 900, gpsData: [], restricted: ['injuries', 'load'] });
    // One person, two appointments: each opens its own part.
    expect(read(R.FINANCE_MANAGER, R.PHYSIO)).toEqual(RECORD);
    for (const r of [R.PARENT, R.PLAYER]) {
      expect(read(r)).toMatchObject({ firstName: 'A', weeklyWage: null, marketValue: null, contractUntil: null, email: null, parentEmail: null, notes: null, gpsData: [], injuries: [], restricted: ['wage', 'injuries', 'load', 'terms', 'contact', 'fitness'] });
    }
  });

  it('leaves a withheld field out of the record of changes too', () => {
    const entry = { id: 'x', before: { weeklyWage: 1, number: 9 }, after: { weeklyWage: 2, number: 10 } };
    expect(presentPlayerAudit({ clubRoles: [R.HEAD_COACH] }, null, entry)).toEqual({ id: 'x', before: { number: 9 }, after: { number: 10 } });
    expect(presentPlayerAudit({ clubRoles: [R.FINANCE_MANAGER] }, null, entry)).toEqual(entry);
  });

  it('is read as the role held for that player’s team', () => {
    const reader = { clubRoles: [R.MEDICAL_STAFF, R.SCOUT, R.PARENT], clubAssignments: [{ role: R.MEDICAL_STAFF, teamId: 't1' }, { role: R.SCOUT, teamId: 't2' }, { role: R.PARENT, teamId: null }] };
    const of = (teamId: string) => (presentPlayer(reader, { ...RECORD, teamId }) as { restricted?: string[] }).restricted;
    expect([of('t1'), of('t2'), of('t3')]).toEqual([['wage'], ['wage', 'injuries', 'load'], ['wage', 'injuries', 'load', 'terms', 'contact', 'fitness']]);
  });

  it('analytics keep the figures and leave out the medical file', () => {
    const injury = { bodyLocation: 'Knee', mechanism: 'Contact', severity: 'MINOR' };
    const player = { form: 7, gpsTrend: [1], injuryImpact: { totalInjuries: 1, activeInjury: injury, byBodyLocation: { Knee: 1 }, history: [injury] } };
    const asRole = (r: R) => presentPlayerAnalytics({ clubRoles: [r] }, null, player);
    expect(asRole(R.PHYSIO)).toEqual(player);
    const plain = { bodyLocation: null, mechanism: null, severity: 'MINOR' };
    expect(asRole(R.HEAD_COACH)).toEqual({ form: 7, gpsTrend: [1], injuryImpact: { totalInjuries: 1, activeInjury: plain, byBodyLocation: {}, history: [plain] }, restricted: ['injuries'] });
    expect(asRole(R.SCOUT)).toMatchObject({ gpsTrend: [], injuryImpact: { totalInjuries: 1 }, restricted: ['injuries', 'load'] });
    expect(asRole(R.PLAYER)).toEqual({ form: 7, gpsTrend: [], injuryImpact: null, restricted: ['injuries', 'load', 'fitness'] });

    const team = { injurySummary: { totalInjuries: 3, byBodyLocation: { Knee: 3 }, byMechanism: { Contact: 3 }, recentInjuries: [injury] } };
    expect(presentTeamAnalytics({ clubRoles: [R.CLUB_ADMIN] }, null, team)).toEqual(team);
    const without = { injurySummary: { totalInjuries: 3, byBodyLocation: {}, byMechanism: {}, recentInjuries: [] }, restricted: ['injuries'] };
    expect(presentTeamAnalytics({ clubRoles: [R.ANALYST] }, null, team)).toEqual(without);
    // Medical staff of one team: the file of that team, not of a list that covers others or the club.
    const medic = { clubRoles: [R.ANALYST, R.MEDICAL_STAFF], clubAssignments: [{ role: R.ANALYST, teamId: null }, { role: R.MEDICAL_STAFF, teamId: 't1' }] };
    expect([['t1'], ['t1', 't2'], null].map((teams) => presentTeamAnalytics(medic, teams, team))).toEqual([team, without, without]);
  });

  it('a team sheet names the player and none of the withheld fields', () => {
    for (const f of ['weeklyWage', 'marketValue', 'contractUntil', 'paymentStatus', 'email', 'parentName', 'parentEmail', 'parentPhone', 'notes', 'injuries']) expect(PLAYER_ON_A_TEAM_SHEET).not.toHaveProperty(f);
  });
});

describe('who is fit to play', () => {
  const FIT = { condition: 61, medicalStatus: 'RECOVERING', isInjured: true }, WITHHELD = { condition: null, medicalStatus: null, isInjured: null, restricted: ['fitness'] };
  // Written out in full: a role that is added to the platform fails here until somebody decides what it is told.
  const STAFF = [
    R.CLUB_OWNER, R.CLUB_ADMIN, R.ANALYST, R.SCOUT, R.MEDICAL_STAFF, R.PHYSIO, R.FINANCE_MANAGER, R.HEAD_COACH, R.ASSISTANT_COACH, R.GOALKEEPING_COACH,
    R.FITNESS_COACH, R.TECHNICAL_COACH, R.TACTICAL_COACH, R.YOUTH_COACH, R.PERFORMANCE_COACH,
  ];
  const OTHERS = [R.PARENT, R.PLAYER, R.DEVICE];
  const holding = (role: R, teamId: string | null = null, clubId = 'A') => ({ clubId, clubRoles: [role], clubAssignments: [{ role, teamId }] });
  const line = (teamId: string) => ({ goals: 1, player: { id: 'p', firstName: 'A', teamId, ...FIT } });

  it('one list says who is told, and a member who is not staff is not on it', () => {
    expect([...AVAILABILITY_ROLES].sort()).toEqual([...STAFF].sort());
    expect([...STAFF, ...OTHERS].sort()).toEqual(Object.values(R).sort());
    for (const r of STAFF) expect([r, presentPlayer(holding(r), { teamId: 't1', ...FIT })]).toEqual([r, expect.objectContaining(FIT)]);
    for (const reader of [...OTHERS.map((r) => holding(r)), {}, null, undefined]) expect(presentPlayer(reader, { teamId: 't1', ...FIT })).toMatchObject({ condition: null, medicalStatus: null, isInjured: null });
  });

  it('a sheet keeps its line and loses the fitness; the staff of the sheet’s team or of the player’s own read both', () => {
    const sheet = { id: 'm', teamId: 't1', playerStats: [line('t1'), line('t2')] };
    const told = (reader: object | null) => presentTeamSheet(reader, sheet).playerStats.map((l) => (l.player as { condition: number | null }).condition);
    expect([told(holding(R.HEAD_COACH, 't1')), told(holding(R.HEAD_COACH, 't2')), told(holding(R.HEAD_COACH, 't3')), told(holding(R.PARENT, 't1')), told(null)])
      .toEqual([[61, 61], [null, 61], [null, null], [null, null], [null, null]]);
    expect(presentTeamSheet(holding(R.PARENT), sheet).playerStats[0]).toEqual({ goals: 1, player: { id: 'p', firstName: 'A', teamId: 't1', ...WITHHELD } });
    expect(sheet.playerStats[0].player.condition).toBe(61);
  });

  it('a register says who came; that somebody was injured or excused, and how many, is the staff’s', () => {
    const items = ['PRESENT', 'LATE', 'ABSENT', 'EXCUSED', 'INJURED', null].map((mark, i) => ({ playerId: `p${i}`, mark, notes: null }));
    const register = { teamId: 't1', items, summary: { total: 6, present: 1, late: 1, absent: 1, excused: 1, injured: 1, attendancePct: 67 } };
    expect(presentAttendance(holding(R.PHYSIO, 't1'), register)).toEqual(register);
    const parent = presentAttendance(holding(R.PARENT, 't1'), register) as { restricted?: string[]; summary: object; items: Array<{ mark: string | null; restricted?: string[] }> };
    // The two withheld marks cannot be told apart, and neither reads as "nobody marked him".
    expect(parent.items.map((i) => [i.mark, i.restricted])).toEqual([['PRESENT', undefined], ['LATE', undefined], ['ABSENT', undefined], [null, ['fitness']], [null, ['fitness']], [null, undefined]]);
    expect([parent.summary, parent.restricted]).toEqual([{ ...register.summary, excused: null, injured: null }, ['fitness']]);

    const report = { attendance: { present: 4, excused: 2, injured: 3 } };
    const read = (reader: object, teams: string[] | null) => presentTrainingReport(reader, teams, report).attendance;
    expect([read(holding(R.HEAD_COACH, 't1'), ['t1']), read(holding(R.CLUB_ADMIN), null)]).toEqual([report.attendance, report.attendance]);
    for (const [reader, teams] of [[holding(R.PARENT, 't1'), ['t1']], [holding(R.HEAD_COACH, 't1'), ['t1', 't2']], [holding(R.HEAD_COACH, 't1'), null], [holding(R.PARENT), []]] as Array<[object, string[] | null]>) {
      expect(read(reader, teams)).toEqual({ present: 4, excused: null, injured: null });
    }
  });

  it('the club in figures keeps its results and leaves out how many are injured', () => {
    const data = { overview: { wins: 3, injuredCount: 2, teamCondition: 71 }, topPerformers: [{ id: 'a', teamId: 't1', condition: 61 }, { id: 'b', teamId: 't2', condition: 52 }] };
    expect(presentClubOverview(holding(R.PARENT), data)).toMatchObject({ overview: { wins: 3, injuredCount: null, teamCondition: null }, topPerformers: [{ condition: null }, { condition: null }], restricted: ['fitness'] });
    expect(presentClubOverview(holding(R.HEAD_COACH, 't1'), data)).toMatchObject({ overview: { injuredCount: 2 }, topPerformers: [{ condition: 61 }, { condition: null }] });
    expect(presentClubOverview(holding(R.CLUB_ADMIN), data)).toEqual(data);
  });

  it('between two clubs, an appointment to every team covers the teams of the club that made it', () => {
    const detail = { home: { clubId: 'A', teamId: 't1' }, away: { clubId: 'B', teamId: 't9' }, squads: { home: [{ id: 'h', ...FIT }], away: [{ id: 'w', ...FIT }] } };
    const sees = (reader: object | null) => { const { squads } = presentMatchSquads(reader, detail); return [squads.home[0], squads.away[0]].map((p) => (p as { isInjured: boolean | null }).isInjured); };
    expect(sees(holding(R.PHYSIO))).toEqual([true, null]);
    expect(sees(holding(R.PHYSIO, null, 'B'))).toEqual([null, true]);
    expect(sees(holding(R.HEAD_COACH, 't2'))).toEqual([null, null]);
    expect(sees(holding(R.PARENT, 't1'))).toEqual([null, null]);
    expect(sees({ clubRoles: [R.PHYSIO], clubAssignments: [{ role: R.PHYSIO, teamId: null }] })).toEqual([null, null]);
    expect(sees({ isPlatformOwner: true })).toEqual([true, true]);
    // A side that is not known yet is nobody's.
    expect(presentMatchSquads(holding(R.CLUB_ADMIN), { ...detail, home: null }).squads.home).toEqual([{ id: 'h', ...WITHHELD }]);

    const record = { identity: detail.away, played: 4, availability: { total: 20, available: 15, injured: 3, suspended: 1, recovering: 1 } };
    expect(presentTeamRecord(holding(R.CLUB_ADMIN, null, 'B'), record)).toEqual(record);
    expect(presentTeamRecord(holding(R.CLUB_ADMIN), record)).toEqual({ ...record, availability: { total: 20, available: null, injured: null, suspended: null, recovering: null }, restricted: ['fitness'] });
  });

  it('a list is filtered by what it withholds only where the reader may read it', () => {
    const coachAndParent = { clubRoles: [R.HEAD_COACH, R.PARENT], clubAssignments: [{ role: R.HEAD_COACH, teamId: 't1' }, { role: R.PARENT, teamId: 't2' }] };
    expect([teamsFilterableBy(holding(R.PARENT), {}), teamsFilterableBy(holding(R.CLUB_ADMIN), { isInjured: 'true' })]).toEqual([null, null]);
    for (const f of [{ isInjured: 'true' }, { isInjured: 'false' }, { medicalStatus: 'HEALTHY' }, { paymentStatus: 'PAID' }]) {
      expect([teamsFilterableBy(holding(R.PARENT, 't1'), f), teamsFilterableBy(holding(R.PLAYER), f), teamsFilterableBy(coachAndParent, f)]).toEqual([[], [], ['t1']]);
    }
  });
});
