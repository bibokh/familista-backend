/**
 * tests/academy-real-teams.unit.test.ts
 *
 * The Academy shows the club's own teams and only what is recorded about them.
 *
 * It used to fill itself in the browser: about ninety invented players in
 * localStorage, invented coaches, and an invented height, morale, form and
 * injury for a real player who had none on his record. The functions are run
 * here as the page runs them, on rows shaped as the server sends them.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

const APP = readFileSync(join(__dirname, '..', 'public', 'app.js'), 'utf8');
const between = (from: string, to: string) => {
  const a = APP.indexOf(from), b = APP.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`not found: ${a < 0 ? from : to}`);
  return APP.slice(a, b);
};
const BLOCK = between("// ACADEMY — the club's age-group teams", "// TRANSFERS — the club's recruitment workspace");
const CODES = between('var SQ_POSREV =', 'var SQ_CATOF') + between('var SQ_CATOF', '\n')
  // what counts as a recorded condition or medical status is one rule for every page
  + between('function _cndOf(p) {', 'function _cndAvg(') + between('function _medStatus(p) {', '\n}\n') + '\n}\n';

type Row = Record<string, unknown>;
const team = (id: string, name: string, kind: string, access: Partial<Row> = {}, extra: Row = {}) => ({
  teamId: id, name, kind, isAcademy: kind !== 'SENIOR', isActive: true,
  access: { canView: true, canViewPrivate: true, canManage: true, reason: '', ...access }, ...extra,
});
const player = (id: string, teamId: string, over: Row = {}): Row => ({
  id, teamId, firstName: 'Arne', lastName: 'Voss', number: 10, position: 'ST', isActive: true,
  // as the server answers for a player nobody has said more about: a default nobody named arrives as null (tests/player-recorded)
  overallRating: 70, potential: 70, condition: null, medicalStatus: null, ...over,
});

function academy(o: { teams?: unknown[]; full?: Row[]; players?: Row[]; role?: string; state?: string; club?: boolean; store?: Record<string, string>; clubManager?: boolean } = {}) {
  const store = new Map(Object.entries(o.store || {}));
  const localStorage = {
    get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); },
  };
  const State = { players: o.players || [], user: { role: o.role || 'CLUB_ADMIN' } };
  const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const run = new Function('window', 'State', '_TH', 'E', `
    var _access = E.access, _thIsHydrated = function () { return _TH.state === 'ready'; }, _thRosterIsCurrent = function () { return E.current; };
    var _sqFlag = function () { return 'flag'; }, _lgPanel = E.panel, _lgEmpty = E.empty, _dirArrow = function () { return ''; }, _mcLocale = function () { return 'en-GB'; };
    var t = function (k) { return k; }, _famInlineToData = function (h) { return h; }, _famActiveClubId = function () { return 'club-a'; };
    var _famOwn = function (k) { return k; };   // whose the boards are: tests/session-lifecycle.unit.test.ts
    ${CODES}\n${BLOCK}
    return { TA: _TA, F: _ACF, AT: AT, stage: _acStage, ages: _acAges, access: _acAccess, write: _acCanWrite, roster: _atRoster, ready: _atRosterReady, from: _atFromServer,
      portal: _acPortal, injured: _acInjured, ahead: _acAhead, lineup: _atLineup, team: _atTeam, shape: _atChosenFormation, responsible: _acResponsible, body: _atProfileBody, age: _atAgeFromDob, staffCount: _acStaffCount };`);
  const A = run({ localStorage, State }, State, { state: o.state || 'ready', clubId: o.club === false ? null : 'club-a', teams: o.full || [] },
    { access: () => o.clubManager !== false, current: true, panel: (_: string, __: string, inner: string) => inner, empty: (a: string, b: string) => esc(a) + '|' + esc(b) });
  A.TA.state = 'ready'; A.TA.teams = o.teams || [];
  (o.teams as { teamId: string }[] || []).forEach((x) => { A.TA.byTeamId[x.teamId] = x; });
  return { ...A, store };
}

describe('a card is a team, and its age band comes from its record', () => {
  const A = academy({
    teams: [team('n', 'U15 North', 'ACADEMY_U15'), team('s', 'U15 South', 'ACADEMY_U15'), team('m', 'Nordhafen Minis', 'ACADEMY_U9'), team('r', 'U14–U16', 'ACADEMY_U15'), team('f', 'First Team', 'SENIOR'),
      team('k', 'Kickers', 'ACADEMY_U13')],
    full: [{ id: 'k', ageMin: 17, ageMax: 19 }],
  });

  it('reads the range in the name, the ages on the record, one age in the name, then the kind', () => {
    expect(A.ages('r')).toEqual({ min: 14, max: 16, label: 'U14–U16' });
    expect(A.ages('k')).toMatchObject({ min: 17, max: 19 });
    expect(A.ages('n').label).toBe('U15');
    expect(A.ages('m').label).toBe('U9');
    expect(A.ages('f')).toBeNull();                      // the First Team is no academy team
    expect([A.stage('n').id, A.stage('s').id, A.stage('m').id, A.stage('k').id]).toEqual(['performance', 'performance', 'discovery', 'elite']);
  });

  it('draws two cards for two teams of one band, and a quiet one for a band without a team', () => {
    const html: string = A.portal();
    expect(html.match(/data-ac-open="/g)).toHaveLength(5);
    expect(html).toContain('<b data-user-content>U15 North</b>');
    expect(html).toContain('<b data-user-content>U15 South</b>');
    expect(html.match(/No teams yet/g)).toHaveLength(2);
    expect(html).toContain('data-action="tmTeamForm" data-level="development"');
  });

  it('offers a new team only to somebody who may create one, and escapes a name', () => {
    const B = academy({ clubManager: false, teams: [team('x', 'U9 <img src=x>', 'ACADEMY_U9')] });
    expect(B.portal()).not.toContain('tmTeamForm');
    expect(B.portal()).not.toContain('<img');
  });

  it('says a failed read is a failed read, with a way to try again and no card', () => {
    const B = academy(); B.TA.state = 'failed';
    expect(B.portal()).toContain('data-ac-retry');
    expect(B.portal()).not.toContain('ac-tcard');
    B.TA.state = 'loading';
    expect(B.portal()).toContain('aria-busy="true"');
    expect(B.portal()).not.toMatch(/No teams yet|data-ac-open/);
  });
});

describe('the squad is the server\'s, and an unrecorded field stays unrecorded', () => {
  const teams = [team('n', 'U15 North', 'ACADEMY_U15'), team('s', 'U15 South', 'ACADEMY_U15')];

  it('holds the players of that team and of no other', () => {
    const A = academy({ teams, players: [player('1', 'n'), player('2', 's'), player('3', 'n', { isActive: false }), player('4', 'n')] });
    expect(A.roster('n').map((p: Row) => p.id)).toEqual(['1', '4']);
  });

  it('shows nobody before this club\'s roster has been read', () => {
    for (const o of [{ state: 'seeding' }, { club: false }]) {
      const A = academy({ teams, players: [player('1', 'n')], ...o });
      expect(A.ready()).toBe(false);
      expect(A.roster('n')).toEqual([]);
      expect(A.portal()).toContain('<b>—</b><span>Players</span>');    // a dash, not a zero
    }
  });

  it('keeps null for what nobody filled in, the column defaults included', () => {
    const p = academy({ teams }).from(player('1', 'n', { height: null, weight: null, number: null }), 'n');
    for (const k of ['height', 'weight', 'nationality', 'foot', 'dob', 'age', 'form', 'morale', 'overall', 'condition', 'photo', 'number']) expect([k, p[k]]).toEqual([k, null]);
    expect(p.availability).toBe('Available');
  });

  it('and shows what was filled in', () => {
    const p = academy({ teams }).from(player('1', 'n', { height: 168, overallRating: 74, condition: 82, morale: 'GOOD', preferredFoot: 'LEFT', isInjured: true, isCaptain: true, position: 'DC' }), 'n');
    expect(p).toMatchObject({ name: 'Arne Voss', height: 168, overall: 74, condition: 82, morale: 'GOOD', foot: 'Left', availability: 'Injured', captain: true, pos: 'CB', cat: 'df' });
  });

  it('does not tell a reader without medical access who is injured, or that nobody is', () => {
    const A = academy({ teams, players: [player('1', 'n', { restricted: ['injuries', 'contact'], notes: null })] });
    const r = A.roster('n');
    expect(r[0].availability).toBeNull();
    expect(A.injured(r)).toBeNull();
    expect(A.injured([])).toBe(0);
  });

  it('counts an age from the date of birth, and not without one', () => {
    const A = academy();
    const d = new Date(); d.setFullYear(d.getFullYear() - 14); d.setDate(d.getDate() - 2);
    expect(A.age(d.toISOString())).toBe(14);
    expect(A.age(null)).toBeNull();
  });
});

describe('what stands beside the squad', () => {
  const A = academy({ teams: [team('n', 'U15 North', 'ACADEMY_U15'), team('s', 'U15 South', 'ACADEMY_U15', { canViewPrivate: false, canManage: false })] });
  const at = (days: number) => new Date(Date.now() + days * 864e5).toISOString();

  it('names the head coach on record, or nobody', () => {
    expect(A.responsible('n')).toBe('—');
    A.F.staff = { n: { teamId: 'n', staffCount: 2, headCoach: { name: 'Jonas Reuter' } } };
    expect(A.responsible('n')).toBe('Jonas Reuter');
    expect(A.staffCount('n')).toBe(2);
    expect(A.staffCount('s')).toBeNull();                  // not this reader's team: unknown, not zero
  });

  it('lists the team\'s own coming sessions, and says unknown when the read stopped short of today', () => {
    A.F.sessions = [{ teamId: 'n', scheduledAt: at(3) }, { teamId: 'n', scheduledAt: at(1) }, { teamId: 's', scheduledAt: at(1) }, { teamId: 'n', scheduledAt: at(-3) }];
    expect(A.ahead('n').map((s: Row) => s.scheduledAt)).toEqual([A.F.sessions[1].scheduledAt, A.F.sessions[0].scheduledAt]);
    expect(A.ahead('s')).toBeNull();
    A.F.sessions = Array.from({ length: 200 }, () => ({ teamId: 'n', scheduledAt: at(5) }));
    expect(A.ahead('n')).toBeNull();
  });
});

describe('who may do what is the server\'s answer', () => {
  it('no row is no access, whatever the role', () => {
    const A = academy({ role: 'SUPER_ADMIN' });
    expect(A.access('elsewhere')).toMatchObject({ canView: false, canViewPrivate: false, canManage: false, reason: 'NO_TEAM_RECORD' });
  });

  it('a record is written by the roles the player and training routes accept, on a team they manage', () => {
    const teams = [team('n', 'U15 North', 'ACADEMY_U15'), team('s', 'U15 South', 'ACADEMY_U15', { canManage: false })];
    expect(academy({ teams, role: 'HEAD_COACH' }).write('n')).toBe(true);
    expect(academy({ teams, role: 'HEAD_COACH' }).write('s')).toBe(false);
    expect(academy({ teams, role: 'ASSISTANT_COACH' }).write('n')).toBe(false);
    expect(academy({ teams, role: 'PARENT' }).write('n')).toBe(false);
  });

  it('notes closed to a reader are said to be closed, not empty', () => {
    expect(BLOCK).toContain("if (closed('contact')) return _restrictedNote(_RESTRICTED_VIEW);");
    expect(BLOCK).toContain('if (p.medical == null) return _restrictedNote(_RESTRICTED_MEDICAL);');
  });
});

describe('nothing invented is stored, and what was stored before is neither read nor deleted', () => {
  it('a team\'s board keeps the board\'s own fields, and the old stores stay as they were: somebody may have typed notes there', () => {
    const old = {
      'familista.academy.v1': '{"players":["Invented Name"]}', 'familista.academy.playerhistory.v1': '{}', 'familista.training.data.v2::academy:elite': '{}',
      'familista.training.mednotes.v1::academy:elite': '[{"text":"typed"}]', 'familista.training.matchnotes.v1::academy:elite': '[{"text":"typed"}]',
      'familista.training.templates.v1::academy:elite': '[]', 'familista.squad.lineup.v1': 'mine',
    };
    const A = academy({ store: {
      ...old,
      'familista.academy.teams.v1': JSON.stringify({ teams: { performance: { id: 'performance', players: { ac1: {} }, staff: [{}], formation: { name: '3-3-2' } } } }),
    } });
    expect([...A.store.keys()].sort()).toEqual([...Object.keys(old), 'familista.academy.teams.v1'].sort());
    expect(Object.fromEntries(Object.keys(old).map((k) => [k, A.store.get(k)]))).toEqual(old);
    expect(JSON.stringify([A.TA, A.team('performance')])).not.toMatch(/Invented Name|typed/);
    expect(JSON.parse(A.store.get('familista.academy.teams.v1')!).teams.performance).toEqual({ id: 'performance', formation: { name: '3-3-2' } });
  });

  it('a board filed under the band goes to the team that carries the band\'s name, once', () => {
    const A = academy({ teams: [team('r', 'U14–U16', 'ACADEMY_U15'), team('n', 'U15 North', 'ACADEMY_U15')],
      store: { 'familista.academy.teams.v1': JSON.stringify({ teams: { performance: { id: 'performance', formation: { name: '3-3-2' } } } }) } });
    expect(A.team('n').formation.name).not.toBe('3-3-2');
    expect(A.team('r')).toMatchObject({ id: 'r', formation: { name: '3-3-2' } });
    expect(Object.keys(JSON.parse(A.store.get('familista.academy.teams.v1')!).teams).sort()).toEqual(['n', 'r']);
  });

  it('the shape a board opens in is not a formation somebody chose', () => {
    const A = academy({ teams: [team('n', 'U15 North', 'ACADEMY_U15')] });
    const opens = A.team('n').formation.name;
    expect(opens).toMatch(/^\d(-\d)+$/);
    expect(A.shape('n')).toBeNull();                 // so the card and a new session say "—"
    A.team('n').formationSet = true;                 // what the formation list records
    expect(A.shape('n')).toBe(opens);
    A.team('n').formationSet = false; A.team('n').formation.name = '1-1-1';      // chosen before the mark was kept
    expect(A.shape('n')).toBe('1-1-1');
  });

  it('a lineup is empty until somebody chooses it, and forgets a player who left', () => {
    const A = academy({ teams: [team('n', 'U15 North', 'ACADEMY_U15')], players: [player('1', 'n')] });
    expect(A.lineup('n')).toMatchObject({ starters: [], subs: [], captain: null, gk: null });
    A.team('n').lineup = { starters: ['1', 'gone'], subs: ['1'], captain: 'gone', gk: null };
    expect(A.lineup('n')).toMatchObject({ starters: ['1'], subs: [], captain: null });
  });

  it('no Academy screen makes up a person or a figure', () => {
    expect(BLOCK).not.toMatch(/Math\.random|AC_COACHES|_acSeed|_atEnrich|_atDefaultStaff|_atOppScout|_atPlayerHistory|scouted: true/);
  });

  it('a team and a player are added through the platform\'s own forms, and what they change is redrawn here', () => {
    expect(BLOCK).toContain('data-action="tmTeamForm" data-level="');
    expect(BLOCK).toMatch(/sqEditPlayerOpen\(p\.id\)/);
    expect(BLOCK).toMatch(/sqDeleteConfirm\(p\.id\)/);
    expect(BLOCK).toMatch(/sqAddPlayer\(AT\.active\)/);
    expect(BLOCK).not.toMatch(/_thApi\('(POST', '\/(teams|players)'|DELETE)/);
    expect(between('function _sqReadBack() {', '\n}\n')).toContain('_acReadBack()');
    expect(APP).not.toMatch(/_thSampleAcademy|_thBootstrapPayload/);
  });

  it('a condition is what was measured, zero included, and a dash when nobody measured one', () => {
    const cond = (condition: unknown) => (academy({ teams: [team('n', 'U15 North', 'ACADEMY_U15')], players: [player('1', 'n', { condition })] }) as any).roster('n')[0].condition;
    expect([cond(0), cond(62), cond(null), cond(undefined)]).toEqual([0, 62, null, null]);
  });

  it('the shared form shows a player as recorded: no stand-in for a form, morale or height nobody entered', () => {
    const src = between('function _sqClubPlayer(id) {', '\n}\n') + '\n}';
    const read = (raw: Record<string, unknown>) => new Function('_TH', '_sqFind', 'window', 'State', src + '; return _sqClubPlayer("a");')(
      { byTeam: { t: [{ id: 'a', form: 6, morale: 'Good', height: '1.80m', cond: 85 }] } }, () => null, { State: 1 }, { players: [{ id: 'a', ...raw }] });
    expect(read({})).toMatchObject({ form: null, morale: null, height: null, cond: null });
    expect(read({ form: 3, morale: 'Poor', height: 180, condition: 0 })).toMatchObject({ form: 3, morale: 'Poor', height: '1.80m', cond: 0 });
  });
});
