import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * Who is fit to play is told to the staff. A parent or a player is answered `null` with the part named, and the club
 * pages must say that: not "Available", not "Healthy", not a dash (nobody recorded it) and above all not "0 injured".
 */
const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
/** A top-level function as it stands in the app, whether it is written on one line or many. */
const fn = (name: string): string => {
  const at = APP.indexOf(`\nfunction ${name}(`) + 1;
  expect([name, at > 0]).toEqual([name, true]);
  const line = APP.slice(at, APP.indexOf('\n', at));
  return line.endsWith('}') ? line : APP.slice(at, APP.indexOf('\n}', at) + 2);
};
const decl = (start: string): string => { const at = APP.indexOf(`\n${start}`) + 1; expect([start, at > 0]).toEqual([start, true]); return APP.slice(at, APP.indexOf(';\n', at) + 1); };

const box: any = {
  SQ_POSREV: { ST: 'ST' }, SQ_CATOF: { ST: 'fw' }, SQ_MORALE: {}, _sqFlagOf: () => '', _sqCtx: (c: object) => c, _sqSlotsFor: () => [], _sqRankTag: () => '',
  _trCtx: () => ({}), _trRoster: () => box.roster, _trAllSessions: () => box.sessions, _trnNorm: (s: object) => s, _trT: () => Date.now(), _TR_DASH: 'dash', _MCX_RING: { AVAILABLE: 'a', INJURED: 'i' },
};
vm.createContext(box);
vm.runInContext([
  ...["var _TR_MARK_DN", 'var _TR_HELD', 'var _TR_AVAIL ='].map(decl),
  ...['_isRestricted', '_orRestricted', '_sqHas', '_sqOr', '_sqAvg', '_sqMoralePct', '_sqMoraleKnown', '_sqFmtValue', '_sqAgeFromDob', '_sqAdaptBackendPlayer', '_sqLuAvail', '_sqLuAvailOf', '_sqLineupStats', '_sqLuDash',
    '_sqLuPillHeld', '_trAvail', '_trAvailLabel', '_trAvailTone', '_trOut', '_trFitText', '_trMarkOf', '_trMarks', '_trUntold', '_trHeldOr', '_trRecorded', '_trPlayerAgg', '_trnStat', '_trFix', '_trnExecKpis', '_atLuAvailOf',
    '_mcHeld', '_mcAvailability', '_mcAvailableText'].map(fn),
].join('\n'), box);

const row = (id: string, over: object) => ({ id, firstName: 'A', lastName: id, position: 'ST', number: 9, overallRating: 70, condition: 61, medicalStatus: 'HEALTHY', isInjured: false, ...over });
const held = (id: string) => row(id, { condition: null, medicalStatus: null, isInjured: null, restricted: ['fitness'] });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('a withheld answer is shown as withheld', () => {
  const squad = (rows: object[]) => ({ roster: rows.map((r) => box._sqAdaptBackendPlayer(r)), starterIds: [] });

  it('the Squad says Restricted, and offers no filter that would find nobody', () => {
    const mine = squad([held('p1'), held('p2')]), stats = box._sqLineupStats(mine);
    expect([mine.roster[0].availability, stats.injured, stats.suspended, stats.available, stats.fit]).toEqual([null, null, null, null, null]);
    const dash = text(box._sqLuDash(mine));
    for (const card of ['Average fitness', 'Injured', 'Suspended', 'Available']) expect(dash).toContain(`${card} Restricted`);
    expect(['fit', 'available', 'injured', 'suspended', 'all'].map((k) => box._sqLuPillHeld(k, mine))).toEqual([true, true, true, true, false]);
  });

  it('control: the staff read the counts, a true zero among them', () => {
    const theirs = squad([row('p1', { isInjured: true, medicalStatus: 'INJURED' }), row('p2', {})]);
    const dash = text(box._sqLuDash(theirs));
    expect(dash).toContain('Injured 1');
    expect(dash).toContain('Suspended 0');
    expect(dash).not.toContain('Restricted');
    expect(box._sqLuPillHeld('injured', theirs)).toBe(false);
  });

  it('the Academy does not turn it into "available"', () => {
    expect([null, 'Injured', 'Available'].map((availability) => box._atLuAvailOf({ availability }))).toEqual([null, 'injured', 'available']);
  });

  it('Training words it, colours it as neither good nor bad, and calls nobody out', () => {
    const p = box._sqAdaptBackendPlayer(held('p1'));
    expect([box._trAvail(p), box._trAvailLabel(null), box._trAvailTone(null), box._trOut(null), box._trFitText({ fitHeld: true, fitness: null })]).toEqual([null, 'Restricted', 'n', false, 'Restricted']);
    expect([box._trAvailTone('available'), box._trAvailTone('injured'), box._trOut('injured'), box._trFitText({ fitness: null })]).toEqual(['green', 'red', true, '—']);
    expect(text(box._trnStat('Injured', box._TR_HELD, '%', 'red'))).toBe('Injured Restricted');
    expect(box._trnStat('Injured', box._TR_HELD, '%', 'red')).toContain('trn-stat--n');
  });

  it('the executive figures say Restricted with no unit after it, and never "null/14"', () => {
    const team = (held: boolean) => ({ n: 14, held, fitHeld: held, available: held ? null : 11, show: held ? { injured: box._TR_HELD, fitness: box._TR_HELD } : { injured: 3, fitness: 85 } });
    const last = (held: boolean) => box._trnExecKpis({ comp: [], due: 0, t: team(held) }).slice(-3).map((k: [string, unknown, string]) => [k[0], text(box._sqOr(k[1], k[2]))]);
    expect(last(true)).toEqual([['Available', 'Restricted'], ['Injured', 'Restricted'], ['Team condition', 'Restricted']]);
    expect(last(false)).toEqual([['Available', '11/14'], ['Injured', '3'], ['Team condition', '85%']]);
  });

  it('a register with withheld marks counts neither as nought, and leaves the attendance rate alone', () => {
    const items = [{ playerId: 'a', mark: 'PRESENT' }, { playerId: 'b', mark: 'ABSENT' }, { playerId: 'c', mark: null, restricted: ['fitness'] }, { playerId: 'd', mark: null }];
    const attendance = Object.fromEntries(items.map((it) => [it.playerId, box._trMarkOf(it)]));
    expect(attendance).toEqual({ a: 'present', b: 'absent', c: 'withheld', d: null });
    const session = { status: 'completed', players: ['a', 'b', 'c', 'd'], attendance };
    expect(box._trMarks([session])).toEqual({ present: 1, late: 0, absent: 1, excused: null, injured: null, total: 3 });
    expect([box._trPlayerAgg('c', [session]).injured, box._trPlayerAgg('c', [session]).attendancePct, box._trPlayerAgg('a', [session]).injured, box._trPlayerAgg('a', [session]).attendancePct]).toEqual([null, null, 0, 100]);
    expect(text(box._trHeldOr(null))).toBe('Restricted');
    expect(box._trMarks([{ ...session, attendance: { a: 'injured' } }])).toMatchObject({ injured: 1, excused: 0, total: 1 });
  });

  it('the Match Centre keeps the size of a squad and says the rest is restricted', () => {
    const theirs = box._mcAvailability([held('p1'), held('p2')]);
    expect(theirs).toEqual({ total: 2, held: true, available: null, injured: null, suspended: null, recovering: null, unavailable: null });
    expect(text(box._mcAvailableText(theirs))).toBe('Availability Restricted');
    const ours = box._mcAvailability([row('p1', { isInjured: true, medicalStatus: 'INJURED' }), row('p2', {})]);
    expect(ours).toMatchObject({ total: 2, held: false, available: 1, injured: 1 });
    expect(text(box._mcAvailableText(ours))).toBe('1 of 2 available');
  });

  it('and no screen reads the injury flag of a player without asking whether it was withheld', () => {
    // "isInjured ? … : 'Available'" is how a null becomes good news.
    const careless = /isInjured\s*\?[^:]*:\s*'?(Available|Healthy|Fit)\b/;
    const lines = APP.split('\n').filter((l) => careless.test(l) && !/_orRestricted\(|=== null \?/.test(l)).map((l) => l.trim().slice(0, 120));
    expect(lines).toEqual([]);
    expect(careless.test("status: p.isInjured ? 'Injured' : 'Available',")).toBe(true);
  });
});
