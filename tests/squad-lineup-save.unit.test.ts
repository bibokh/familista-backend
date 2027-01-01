import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * The first team's lineup belongs to a match and is kept on the server. Only an explicit save writes it, only the
 * eleven goes, "saved" is what the server answered, and nothing but the coach replaces what he arranged, by a step that a
 * second press on Save cannot be. The screen, with the real server and database, is proved in tools/components/squad-lineup-proof.cjs (P42).
 */
const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const between = (a: string, b: string) => {
  const i = APP.indexOf('\n' + a), j = APP.indexOf('\n' + b, i);
  expect([a, i > 0 && j > i]).toEqual([a, true]);
  return APP.slice(i + 1, j + 1);
};
const TEAM = 'team-1', HOUR = 3600e3, DAY = 24 * HOUR;
const POS = ['GK', 'LB', 'CB', 'CB', 'RB', 'CM', 'CM', 'CM', 'LW', 'RW', 'ST', 'GK', 'CB', 'CM', 'CM', 'ST', 'LW', 'RB'];
const CAT: Record<string, string> = { GK: 'gk', LB: 'df', CB: 'df', RB: 'df', CM: 'mf', LW: 'fw', RW: 'fw', ST: 'fw' };
const player = (i: number) => ({ id: 'p' + i, name: 'Player ' + i, num: i + 1, pos: POS[i], cat: CAT[POS[i]], qual: 90 - i, captain: i === 6 });
const match = (id: string, inMs: number, more: any = {}) => ({ id, scheduledAt: new Date(Date.now() + inMs).toISOString(), status: 'SCHEDULED', isHome: true, homeTeam: 'Ours', awayTeam: 'Theirs ' + id, _count: { lineups: 1 }, ...more });
const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 10, min)).toISOString();

/** The page's own code for the board's seating, the reader and the lineup, with the browser and the server given. */
function page(server: { matches?: any[]; rows?: Record<string, any[]>; put?: (id: string, body: any) => any; list?: (q: string) => any; role?: string; access?: any } = {}) {
  const rows = server.rows || {}, asked: string[] = [], puts: any[] = [], painted: string[] = [], questions: any[] = [];
  const box: any = {
    asked, puts, painted, questions, answer: null, Object, Date,
    _famConfirm: async (o: any) => { questions.push(o); return box.answer; }, _famForm: async (o: any) => { questions.push(o); return box.answer && { lineup: box.answer }; },
    _thRefresh: async () => { box.asked.push('roster'); }, _sqFirstCtx: () => ({ refreshRoster: () => box._sqBuildMy() }),
    window: {}, console, setTimeout, Promise,
    State: { user: { role: server.role || 'HEAD_COACH' } },
    club: 'club-1', _famActiveClubId: () => box.club, _thIsHydrated: () => true, _thTeamIdFor: () => TEAM, _sqSignedIn: () => true,
    _TA: { state: 'ready' }, _taLoad: () => 0, _acRole: () => box.State.user.role, _acAccess: () => server.access || { known: true, canManage: true },
    SQ_DEMO_PLAYERS: POS.map((_, i) => player(i)), SQ_FORM: { mentality: 'Balanced', myFormation: '4-3-3', cmdSim: false }, SQ_MENTALITY: {}, SQ_BENCH_IDS: [], SQ_FORMATIONS_SMALL: {},
    SQ_MY_IDS: null, SQ_POS_MY: {}, SQ_MY_SLOT: {}, _sqCmdMove: null, _sqSubDrag: null, _sqHubPaint: () => 0, _sqBoardRepaint: () => painted.push('board'),
    _sqEsc: (s: any) => String(s).replace(/[<>&"]/g, '?'), _sqDate: (d: string) => String(d).slice(0, 10), _sqHas: (v: any) => typeof v === 'number' && isFinite(v),
    MatchAPI: {
      list: async (q: string, opts: any) => { asked.push(q); if (server.list) await server.list(q); if (!opts || !opts.fresh) throw new Error('a list that was read a moment ago'); const to = /[&?]to=([^&]+)/.exec(q), from = /from=([^&]+)/.exec(q); return { data: (server.matches || []).filter((m) => (from ? m.scheduledAt >= from[1] : m.scheduledAt <= to![1])) }; },
      getLineups: async (id: string) => { asked.push(id); return { data: rows[id] || [] }; },
      setLineup: async (id: string, body: any) => { puts.push({ id, body: JSON.parse(JSON.stringify(body)) }); return server.put!(id, body); },
    },
  };
  box._sqFind = (id: string) => box.SQ_DEMO_PLAYERS.find((p: any) => p.id === id) || null;
  box._sqP = box._sqFind;
  box._sqSlotsFor = (n: string) => box.SQ_FORMATIONS[n] || null;
  vm.createContext(box);
  vm.runInContext(between('function _ln(', 'function _sqBuildOpp() {') + between('// What is on record of', '// Tactics are kept in this browser') + between('/** The finger was not for the players', '/** While a player is held'), box);
  return box;
}
/** What the server keeps of a save, and answers with. */
const keep = (body: any, updatedAt = at(1), id = 'row-1') => ({ id, side: body.side, formation: body.formation ?? null, positions: JSON.parse(JSON.stringify(body.positions)), updatedAt });
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const where = (box: any) => plain(box.SQ_MY_IDS.map((id: string) => [id, box.SQ_POS_MY[id].x, box.SQ_POS_MY[id].y]).sort());
/** A board with one saved lineup on it: a 4-4-2 with a player no rating would pick. */
async function opened(more: any = {}) {
  const coach = page({ matches: [match('next', DAY)] });
  coach._sqBuildMy(); coach._sqSetShape('4-4-2');
  const out = coach.SQ_MY_IDS[3];
  coach.SQ_MY_IDS[3] = 'p15'; coach.SQ_POS_MY.p15 = coach.SQ_POS_MY[out]; coach.SQ_MY_SLOT.p15 = coach.SQ_MY_SLOT[out];
  coach._sqLineupTouched(true); await coach._sqHubLoad();
  const row = keep(coach._sqLineupBody());
  const server = { matches: [match('next', DAY)], rows: { next: [row] } as Record<string, any[]>, ...more };
  const box = page(server); await box._sqHubLoad();
  return { box, row, server, coach };
}

describe('which match, and which lineup', () => {
  const row = (id: string, min: number, side = 'HOME') => ({ id: 'l-' + id, side, formation: '4-4-2', positions: [], updatedAt: at(min) });
  it('a save goes to the nearest match ahead that is still to be played', async () => {
    const box = page({ matches: [match('far', 9 * DAY), match('off', HOUR, { status: 'POSTPONED' }), match('called', 2 * HOUR, { status: 'CANCELLED' }), match('near', 3 * HOUR), match('past', -DAY, { status: 'FT' })] });
    await box._sqHubLoad();
    expect(box._SQ_HUB.next.id).toBe('near');
    expect(box.asked.slice(0, 2).every((q: string) => q.includes('teamId=' + TEAM))).toBe(true);
  });
  it('a match that has begun is not ahead, whatever time it was planned for', async () => {
    const box = page({ matches: [match('live', HOUR, { status: 'LIVE' }), match('break', 2 * HOUR, { status: 'HALFTIME' }), match('near', 3 * HOUR)] });
    await box._sqHubLoad();
    expect(box._SQ_HUB.next.id).toBe('near');
  });
  it('is asked again whenever somebody comes to the page, to one of its boards, or back to the browser’s tab', () => {
    const enter = between('function _pageActivate(', '// The same for whoever comes back'), nav = APP.slice(APP.indexOf("case 'squadNav': {"), APP.indexOf("case 'squadNavHome': {"));
    const read: string[] = [], box: any = { document: { getElementById: (id: string) => ({ id, removeAttribute: () => 0 }) }, _mainLandmarkSoon: () => 0, _sqHubRefresh: () => read.push('read') };
    vm.createContext(box); vm.runInContext(enter, box);
    box._pageActivate('pg-training'); expect(read).toEqual([]);
    box._pageActivate('pg-squad'); expect(read).toEqual(['read']);
    expect(nav.split("_sqHubRefresh();").length).toBe(2);
    const heard: Record<string, () => void> = {}, page2 = { hidden: false, querySelector: () => ({ id: 'pg-squad' }), addEventListener: (n: string, f: () => void) => { heard[n] = f; } };
    vm.runInNewContext(between("if (typeof document !== 'undefined') document.addEventListener('visibilitychange'", '\n// One main landmark'), { document: page2, _sqHubRefresh: () => read.push('tab') });
    heard.visibilitychange(); page2.hidden = true; heard.visibilitychange();
    expect(read).toEqual(['read', 'tab']);
  });
  it('without a lineup of its own it opens the last one saved, before or after it, and never the opponent’s', async () => {
    const matches = [match('past', -DAY, { status: 'FT' }), match('next', DAY), match('theirs', 2 * DAY), match('later', 3 * DAY)];
    const read = async (rows: any) => { const b = page({ matches, rows }); await b._sqHubLoad(); return [b._SQ_HUB.own, b._SQ_HUB.lineup && b._SQ_HUB.lineup.id, b._sqLineupState()]; };
    expect(await read({ past: [row('past', 5)], theirs: [row('theirs', 9, 'AWAY')], later: [row('later', 2)] })).toEqual([null, 'l-past', 'last']);
    expect(await read({ past: [row('past', 5)], later: [row('later', 7)] })).toEqual([null, 'l-later', 'last']);
    expect((await read({ next: [row('next', 1)], past: [row('past', 5)] }))[1]).toBe('l-next');
    expect(await read({ theirs: [row('theirs', 9, 'AWAY')] })).toEqual([null, null, 'none']);
  });
  it('away from home our side is the away side', async () => {
    const box = page({ matches: [match('next', DAY, { isHome: false, homeTeam: 'Hosts' })], rows: { next: [row('x', 1), row('ours', 1, 'AWAY')] } });
    await box._sqHubLoad();
    expect([box._SQ_HUB.own.id, box._sqLineupBody().side]).toEqual(['l-ours', 'AWAY']);
    expect(box._sqLineupControl()).toContain('Hosts');
  });
  it('with none ahead it says so and offers no save', async () => {
    const box = page({ matches: [match('past', -DAY, { status: 'FT' })] });
    await box._sqHubLoad();
    expect(box._sqLineupControl()).toContain('No match ahead');
    expect(box._sqLineupControl()).not.toContain('sqLineupSave');
    await box.sqLineupSave();
    expect(box.puts).toEqual([]);
  });
  it('that nothing could be read is said, with a way to try again, and nothing can be saved', async () => {
    const box = page(); box.MatchAPI.list = async () => { throw { status: 503 }; };
    await box._sqHubLoad();
    expect([box._sqLineupState(), box._sqLineupControl().includes('sqLineupAgain'), box._sqLineupControl().includes('sqLineupSave')]).toEqual(['unread', true, false]);
  });
});

describe('what is sent, and what is read back', () => {
  it('sends the eleven, in the fields the route names, and the version it has seen', async () => {
    const { box, row } = await opened();
    const body = plain(box._sqLineupBody());
    expect(Object.keys(body).sort()).toEqual(['expectedUpdatedAt', 'formation', 'positions', 'side']);
    expect([body.side, body.formation, body.positions.length, body.expectedUpdatedAt]).toEqual(['HOME', '4-4-2', 11, row.updatedAt]);
    for (const p of body.positions) {
      expect(Object.keys(p).filter((k) => !['playerId', 'position', 'x', 'y', 'isStarter', 'captainBand', 'jerseyNumber'].includes(k))).toEqual([]);
      expect(p.isStarter && p.position.length <= 8 && p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100).toBe(true);
    }
    expect(body.positions.filter((p: any) => p.captainBand).map((p: any) => p.playerId)).toEqual(['p6']);
  });
  it('null says that no lineup was seen', async () => {
    const box = page({ matches: [match('next', DAY)] }); box._sqBuildMy(); await box._sqHubLoad();
    expect(box._sqLineupBody().expectedUpdatedAt).toBeNull();
  });
  it('opens the same players, places and formation', async () => {
    const { box, coach } = await opened();
    expect(box.SQ_FORM.myFormation).toBe('4-4-2');
    expect(where(box)).toEqual(where(coach));
    expect(where(box).some((p: any) => p[0] === 'p15')).toBe(true);
    expect(box._sqLineupState()).toBe('saved');
  });
  it('a row from elsewhere, without places or with a formation this board does not have, still opens', () => {
    const box = page();
    box._sqLineupOpen({ id: 'r', side: 'HOME', formation: null, updatedAt: at(1), positions: [{ playerId: 'p0', position: 'GK', isStarter: true }, { playerId: 'p5', isStarter: true, x: 40, y: 50 }, { playerId: 'p9', isStarter: false }] });
    expect(plain([box.SQ_MY_IDS, box.SQ_POS_MY.p5, box.SQ_MY_OPEN])).toEqual([['p0', 'p5'], { x: 40, y: 50 }, []]);
    box._sqLineupOpen({ id: 'r', side: 'HOME', formation: '4-4-2', updatedAt: at(1), positions: [{ playerId: 'p0', position: 'GK', isStarter: true }] });
    expect(box.SQ_MY_OPEN.length).toBe(10);
  });
});

describe('nothing but the coach replaces a lineup', () => {
  it('control: a board nobody touched is seated from the ratings again', () => {
    const box = page(); box._sqBuildMy();
    const before = where(box); box.SQ_FORM.mentality = 'Attacking'; box._sqBuildMy();
    expect(where(box)).not.toEqual(before);
  });
  it('a saved one stays through every other call', async () => {
    const { box, coach } = await opened();
    box.SQ_FORM.mentality = 'Attacking'; box._sqBuildMy(); box._sqBuildMy();
    expect(where(box)).toEqual(where(coach));
    expect(box._sqLineupDirty()).toBe(false);
  });
  it('a new shape keeps the eleven he chose, and is a change', async () => {
    const { box, coach } = await opened();
    box._sqSetShape('3-5-2');
    expect([...box.SQ_MY_IDS].sort()).toEqual([...coach.SQ_MY_IDS].sort());
    expect([box.SQ_FORM.myFormation, box._sqLineupState()]).toEqual(['3-5-2', 'dirty']);
  });
  it('who left the squad leaves his place open, and has it again when he is back', async () => {
    const { box, coach } = await opened();
    const squad = box.SQ_DEMO_PLAYERS;
    box.SQ_DEMO_PLAYERS = squad.filter((p: any) => p.id !== 'p2');
    box._sqBuildMy();
    expect(where(box)).toEqual(where(coach).filter((p: any) => p[0] !== 'p2'));
    expect(plain(box.SQ_MY_OPEN.map((o: any) => [o.pid, o.x, o.y]))).toEqual([['p2', coach.SQ_POS_MY.p2.x, coach.SQ_POS_MY.p2.y]]);
    expect(box._sqLineupBody().positions.some((p: any) => p.playerId === 'p2')).toBe(false);
    box.SQ_DEMO_PLAYERS = squad; box._sqBuildMy();
    expect([where(box), box.SQ_MY_OPEN.length]).toEqual([where(coach), 0]);
  });
  it('a squad that is still being read empties nothing', async () => {
    const { box, coach } = await opened();
    box.SQ_DEMO_PLAYERS = []; box._sqBuildMy();
    expect(where(box)).toEqual(where(coach));
  });
  it('a player who is taken off the squad while the board is open leaves his place open, and nobody is moved for it', async () => {
    const { box, coach } = await opened();
    const id = box.SQ_MY_IDS[4];
    vm.runInContext('var remove = ' + APP.slice(APP.indexOf('function (id) {', APP.indexOf('\n    removePlayer: function (id) {')), APP.indexOf('\n    // Repaint this team', APP.indexOf('\n    removePlayer: function (id) {'))).trim().replace(/,$/, ''), box);
    box._sqSave = () => 0; box._sqBuildBoard = () => box._sqBuildMy();
    expect(box.remove(id).id).toBe(id);
    expect(where(box)).toEqual(where(coach).filter((p: any) => p[0] !== id));
    expect(plain(box.SQ_MY_OPEN.map((o: any) => [o.pid, o.x, o.y]))).toEqual([[id, coach.SQ_POS_MY[id].x, coach.SQ_POS_MY[id].y]]);
  });
  it('another club gets neither the board nor what was stored: the switch itself forgets them', async () => {
    const { box } = await opened();
    box._sqSetShape('4-3-3'); box.sqLineupOpen();
    expect(box.SQ_LU.mine).toHaveLength(1);
    box.club = 'club-2';
    expect(box._sqLineupHeld()).toBe(false);
    box._thResetRoster = () => 0;
    vm.runInContext(between('function _famClearClubScopedState(', '}\n') + '}', box);
    box._famClearClubScopedState();
    expect(plain(box.SQ_LU.mine)).toEqual([]);
    expect(plain([box._SQ_HUB.lineup, box._SQ_HUB.next, box.SQ_LU.row, box.SQ_MY_IDS, box.SQ_POS_MY, box.SQ_MY_OPEN])).toEqual([null, null, null, null, {}, []]);
  });
});

describe('nobody inherits it by signing out', () => {
  it('signing out empties the page and replaces it, and does not wait for a server that is silent', async () => {
    const gone: string[] = [], el = () => ({ style: {}, inert: false });
    const box: any = {
      console, Promise, JSON, Object, setTimeout: (f: () => void) => setTimeout(f, 1), State: { user: null, players: [] }, localStorage: { removeItem: () => 0 }, _famPlatformAuthorityReset: () => 0, _clubIdentReset: () => 0, famClearLoginForm: () => 0,
      FamilistaAPI: { invalidateReadCache: () => 0, endSession: () => null, rawFetch: () => Promise.reject(new Error('silent')), beginSession: () => 0 }, FAM_CONFIG: { API_BASE: '' }, showToast: () => 0,
      document: { getElementById: el, documentElement: { classList: { add: () => 0 } } },
    };
    box.window = { localStorage: { getItem: () => null, setItem: () => 0 }, sessionStorage: { clear: () => 0, setItem: () => 0, getItem: () => null }, addEventListener: () => 0, location: { pathname: '/', replace: (p: string) => gone.push(p) } };
    vm.createContext(box);
    vm.runInContext(between('const FamSession = (function () {', '})();\n') + '})();' + between('function doLogout() {', '}\n') + '}', box);
    Object.assign(box.State, { user: { id: 'u1' }, players: [1], lineup: 'x' });
    box.doLogout(); await new Promise((r) => setTimeout(r, 20));
    expect([gone, plain(box.State)]).toEqual([['/'], { user: null, players: [] }]);
  });
});

const say = (box: any) => box._sqLineupLine(box._sqLineupState()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const buttons = (box: any) => [...box._sqLineupButtons(box._sqLineupState()).matchAll(/class="([^"]*)" data-action="(\w+)"[^>]*aria-disabled="(\w+)"/g)].map((m: any) => (/is-second/.test(m[1]) ? '2 ' : '1 ') + m[2] + (m[3] === 'true' ? ' off' : ''));

describe('saved means the server kept it', () => {
  it('says "Saving…" until the answer, sends one request for two presses, and then says when', async () => {
    let answer: (v: any) => void = () => 0;
    const { box, server } = await opened({ put: () => new Promise((r) => { answer = r; }) });
    box._sqSetShape('4-3-3');
    const first = box.sqLineupSave(); box.sqLineupSave();
    await new Promise((r) => setTimeout(r, 5));
    expect([box.puts.length, box._sqLineupState(), say(box)]).toEqual([1, 'saving', '… Saving…']);
    const row = keep(box.puts[0].body, at(9)); server.rows.next = [row];
    answer({ data: row }); await first;
    expect([box._sqLineupState(), say(box).startsWith('✓ Saved')]).toEqual(['saved', true]);
    expect(box._sqLineupBody().expectedUpdatedAt).toBe(at(9));
  });
  it.each([
    [{ status: 403, code: 'FORBIDDEN' }, 'Not saved: not allowed Ask a club administrator'], [{ status: 404 }, 'Not saved: match or player gone Check the eleven and save again'],
    [{ status: 400 }, 'Not saved: refused by the server Check the eleven and save again'], [{ status: 422 }, 'Not saved: refused by the server Check the eleven and save again'],
    [{ status: 401, code: 'AUTH' }, 'Not saved: session ended Sign in again in another tab, then save'], [{ status: 0, code: 'NETWORK' }, 'Not saved: no connection Check the network and save again'],
    [{ status: 0, code: 'TIMEOUT' }, 'Not saved: no answer from the server Wait a moment and save again'], [{ status: 503 }, 'Not saved: no answer from the server Wait a moment and save again'],
  ])('%j is said as "%s", with the board as it was and the save open again', async (error, words) => {
    const { box } = await opened({ put: async () => { throw error; } });
    box._sqSetShape('4-3-3'); const mine = where(box);
    await box.sqLineupSave();
    expect([box._sqLineupState(), say(box), where(box)]).toEqual(['failed', '! ' + words, mine]);
    expect(box._sqLineupButtons('failed')).toContain('aria-disabled="false"');
    expect(box._sqLineupBody().expectedUpdatedAt).toBe(at(1));
  });
  it('an answer that names no stored version is not "saved"', async () => {
    const { box } = await opened({ put: async () => ({ data: {} }) });
    box._sqSetShape('4-3-3'); await box.sqLineupSave();
    expect(box._sqLineupState()).toBe('failed');
  });
  it('two captains are the reason only when the eleven has two', async () => {
    const { box } = await opened({ put: async () => { throw { status: 400 }; } });
    box._sqSetShape('4-3-3'); await box.sqLineupSave();
    expect(say(box)).toBe('! Not saved: refused by the server Check the eleven and save again');
    box._sqFind(box.SQ_MY_IDS.find((id: string) => id !== 'p6')).captain = true;
    await box.sqLineupSave();
    expect(say(box)).toBe('! Not saved: two captains Put one of them on the bench, then save');
  });
  it('overtaken by itself, because its first answer was lost, it is saved', async () => {
    const { box, server } = await opened({ put: async (_: string, body: any) => { server.rows.next = [keep(body, at(20))]; throw { status: 409 }; } });
    box._sqSetShape('4-3-3'); await box.sqLineupSave();
    expect([box._sqLineupState(), box._sqLineupBody().expectedUpdatedAt]).toEqual(['saved', at(20)]);
  });
  it('a lineup saved elsewhere is opened on an untouched board, and only announced on a changed one', async () => {
    const { box, server } = await opened();
    server.rows.next = [keep({ ...box._sqLineupBody(), formation: '5-3-2' }, at(20))];
    await box._sqHubLoad();
    expect([box.SQ_FORM.myFormation, box._sqLineupState()]).toEqual(['5-3-2', 'saved']);
    box._sqSetShape('4-3-3'); server.rows.next = [keep({ ...box._sqLineupBody(), formation: '3-5-2' }, at(25))];
    await box._sqHubLoad();
    expect([box.SQ_FORM.myFormation, box._sqLineupState()]).toEqual(['4-3-3', 'clash']);
  });
  it('a read that was under way when a save was answered does not undo it', async () => {
    const { box, server } = await opened({ put: async (_: string, body: any) => ({ data: keep(body, at(20)) }) });
    const old = server.rows.next; let release: (v: any) => void = () => 0;
    box.MatchAPI.getLineups = () => new Promise((r) => { release = () => r({ data: old }); });
    const read = box._sqHubLoad(); await new Promise((r) => setTimeout(r, 5));
    box._sqSetShape('4-3-3'); await box.sqLineupSave();
    release(0); await read;
    expect([box._SQ_HUB.own.updatedAt, box.SQ_FORM.myFormation, box._sqLineupState()]).toEqual([at(20), '4-3-3', 'saved']);
  });
  it('an answer that arrives after the club was left changes nothing', async () => {
    const { box } = await opened({ put: async (_: string, body: any) => { box._sqLineupForget(); box.club = 'club-2'; return { data: keep(body, at(20)) }; } });
    box._sqSetShape('4-3-3'); await box.sqLineupSave();
    expect(plain([box._SQ_HUB.lineup, box.SQ_LU.row, box.SQ_LU.hold])).toEqual([null, null, false]);
  });
});

describe('a second press on Save is never a decision', () => {
  /** The coach has arranged a 4-3-3; a colleague's 5-3-2 is stored since. The server decides by the version, as the real one does. */
  async function overtaken() {
    const got = await opened({ put: async (_: string, body: any) => { if (body.expectedUpdatedAt !== got.server.rows.next[0].updatedAt) throw { status: 409 }; return { data: (got.server.rows.next = [keep(body, at(50))])[0] }; } });
    const { box, server } = got;
    const theirs = keep({ ...box._sqLineupBody(), formation: '5-3-2' }, at(20)); server.rows.next = [theirs];
    box._sqSetShape('4-3-3');
    return { box, server, theirs, mine: where(box) };
  }
  it('overtaken by another one: Save stays where it is and is off, and what decides is at the other place', async () => {
    const { box, server, theirs, mine } = await overtaken();
    expect(buttons(box)).toEqual(['1 sqLineupSave']);
    await box.sqLineupSave();
    expect([box._sqLineupState(), buttons(box), where(box)]).toEqual(['clash', ['1 sqLineupSave off', '2 sqLineupDecide'], mine]);
    await box.sqLineupSave(); await box.sqLineupSave();
    expect([box.puts.length, server.rows.next[0], box._sqLineupState(), where(box), box.questions.length]).toEqual([1, theirs, 'clash', mine, 0]);
  });
  it('the focus stays on Save, and goes to the control when the button is gone, never to another button', () => {
    const paint = between('function _sqLineupPaint(', '}\n') + '}';
    const run = (had: string[], has: string[], onIt: string) => {
      const focused: string[] = [];
      const button = (a: string) => ({ a, className: '', getAttribute: () => a, setAttribute: () => 0, focus: () => focused.push(a) });
      const control = (acts: string[]): any => {
        let list = acts.map(button);
        const part = { set innerHTML(_: string) { list = has.map(button); }, get innerHTML() { return ''; } };
        return { querySelectorAll: () => list, contains: (x: any) => x && x.a === onIt, setAttribute: () => 0, getAttribute: () => '', focus: () => focused.push('control'),
          querySelector: (q: string) => { const m = /data-action="(\w+)"/.exec(q); return m ? list.find((b) => b.a === m[1]) || null : q === '.sqtc-save-b' ? part : {}; } };
      };
      const was = control(had), now = control(has);
      vm.runInNewContext(paint + '_sqLineupPaint();', { document: { activeElement: { a: onIt, getAttribute: () => onIt }, querySelector: () => was, createElement: () => ({ firstChild: now }) }, _sqLineupControl: () => '', _sqLineupSay: () => 0 });
      return focused;
    };
    expect(run(['sqLineupSave'], ['sqLineupSave', 'sqLineupDecide'], 'sqLineupSave')).toEqual(['sqLineupSave']);
    expect(run(['sqLineupSave', 'sqLineupBack'], ['sqLineupSave', 'sqLineupDecide'], 'sqLineupBack')).toEqual(['control']);
    expect(run(['sqLineupOpen'], ['sqLineupBack'], 'sqLineupOpen')).toEqual(['control']);
  });
  it('is asked which one stays; to leave the question decides nothing', async () => {
    const { box, server, theirs, mine } = await overtaken(); await box.sqLineupSave();
    await box.sqLineupDecide();
    expect([box.questions[0].subject.startsWith('Theirs next'), box.questions[0].fields[0].required, box.questions[0].fields[0].options.map((o: any) => o[0])]).toEqual([true, true, ['', 'open', 'mine']]);
    expect([box._sqLineupState(), where(box), server.rows.next[0]]).toEqual(['clash', mine, theirs]);
  });
  it('opening theirs can be taken back, and it is still undecided then', async () => {
    const { box, server, theirs, mine } = await overtaken(); await box.sqLineupSave();
    box.answer = 'open'; await box.sqLineupDecide();
    expect([box.SQ_FORM.myFormation, box._sqLineupState(), buttons(box)]).toEqual(['5-3-2', 'saved', ['1 sqLineupSave off', '2 sqLineupBack']]);
    box.sqLineupBack(); box.sqLineupBack();
    expect([box.SQ_FORM.myFormation, where(box), box._sqLineupState(), buttons(box)]).toEqual(['4-3-3', mine, 'clash', ['1 sqLineupSave off', '2 sqLineupDecide']]);
    expect([box.puts.length, server.rows.next[0]]).toEqual([1, theirs]);
  });
  it('what he arranged after opening theirs is not lost by taking his own back', async () => {
    const { box, mine } = await overtaken(); await box.sqLineupSave();
    box.answer = 'open'; await box.sqLineupDecide(); box._sqSetShape('3-5-2'); const later = where(box);
    box.sqLineupBack(); expect(where(box)).toEqual(mine);
    box.answer = 'open'; await box.sqLineupDecide(); box.sqLineupBack(); expect(where(box)).toEqual(mine);
    box.answer = 'open'; await box.sqLineupDecide(); box.SQ_LU.mine.pop(); box.sqLineupBack();
    expect([box.SQ_FORM.myFormation, where(box)]).toEqual(['3-5-2', later]);
  });
  it('his goes over the version he was told about, and not over a third', async () => {
    const { box, server, mine } = await overtaken(); await box.sqLineupSave();
    const ask = box._famForm; box._famForm = async (o: any) => { box._SQ_HUB.own = server.rows.next[0] = keep({ ...box._sqLineupBody(), formation: '5-4-1' }, at(30)); return ask(o); };
    box.answer = 'mine'; await box.sqLineupDecide();
    expect([box.puts.at(-1).body.expectedUpdatedAt, box._sqLineupState(), server.rows.next[0].formation, where(box)]).toEqual([at(20), 'clash', '5-4-1', mine]);
    box._famForm = ask; await box.sqLineupDecide();
    expect([box.puts.at(-1).body.expectedUpdatedAt, box._sqLineupState(), server.rows.next[0].formation]).toEqual([at(30), 'saved', '4-3-3']);
  });
  it('a board nobody had changed is his as well once he pressed Save on it: the colleague’s does not come over it by itself', async () => {
    const { box, server } = await opened({ put: async () => { throw { status: 409 }; } });
    server.matches = [match('new', HOUR), match('next', DAY)]; await box._sqHubLoad();
    expect([box._sqLineupState(), box._SQ_HUB.next.id]).toEqual(['last', 'new']);
    const mine = where(box); server.rows.new = [keep({ ...box._sqLineupBody(), formation: '5-3-2' }, at(20), 'row-2')];
    await box.sqLineupSave(); box._sqLineupFollow(); await box._sqHubLoad();
    expect([box._sqLineupState(), where(box), box.SQ_FORM.myFormation]).toEqual(['clash', mine, '4-4-2']);
  });
});

describe('to the match the control names, or to none', () => {
  const stores = async (_: string, body: any) => ({ data: keep(body, at(50)) });
  it.each([
    ['a nearer one was made', (s: any) => s.matches.unshift(match('near', HOUR)), 'near', '! Not saved: another match is next The next one is named above'],
    ['it has begun', (s: any) => { s.matches = [match('next', -60e3, { status: 'LIVE' }), match('later', 3 * DAY)]; }, 'later', '! Not saved: the match has begun The next one is named above'],
    ['its time has come, whatever it is called', (s: any) => { s.matches = [match('next', -60e3), match('later', 3 * DAY)]; }, 'later', '! Not saved: the match has begun The next one is named above'],
    ['it was called off', (s: any) => { s.matches = [match('next', DAY, { status: 'POSTPONED' }), match('later', 3 * DAY)]; }, 'later', '! Not saved: the match is off The next one is named above'],
    ['it was deleted and there is no other', (s: any) => { s.matches = []; }, null, '! Not saved: the match is off No other match is planned'],
  ])('%s: nothing is saved at one press or two, and he decides about the one that is next', async (_, change, next, words) => {
    const { box, server } = await opened({ put: stores });
    box._sqSetShape('4-3-3'); const mine = where(box); change(server);
    await box.sqLineupSave(); await box.sqLineupSave();
    expect([box.puts.length, say(box), where(box), box._SQ_HUB.next && box._SQ_HUB.next.id]).toEqual([0, words, mine, next]);
    expect(buttons(box)).toEqual(next ? ['1 sqLineupSave off', '2 sqLineupDecide'] : ['1 sqLineupSave off']);
    if (!next) return;
    box.answer = false; await box.sqLineupDecide(); expect(box.puts.length).toBe(0);
    box.answer = true; await box.sqLineupDecide();
    expect([box.puts.map((p: any) => p.id), box._sqLineupState(), box.questions[0].subject.startsWith('Theirs ' + next)]).toEqual([[next], 'saved', true]);
  });
  it('when the one that is next has a lineup already, he is asked about that one', async () => {
    const { box, server } = await opened({ put: stores });
    box._sqSetShape('4-3-3'); const mine = where(box);
    server.matches.unshift(match('near', HOUR)); server.rows.near = [keep({ ...box._sqLineupBody(), formation: '5-3-2' }, at(20), 'row-2')];
    await box.sqLineupSave(); box.answer = null; await box.sqLineupDecide();
    expect([box.questions[0].title, box.puts.length, where(box)]).toEqual(['Which lineup should stay?', 0, mine]);
    box.answer = 'mine'; await box.sqLineupDecide();
    expect([box.puts[0].id, box.puts[0].body.expectedUpdatedAt]).toEqual(['near', at(20)]);
  });
  it('without a connection nobody knows which match is next, so nothing is saved', async () => {
    const { box, server } = await opened({ put: stores });
    box._sqSetShape('4-3-3'); server.list = async () => { throw { status: 0, code: 'NETWORK' }; };
    await box.sqLineupSave();
    expect([box.puts.length, say(box), box._SQ_HUB.next.id, buttons(box)]).toEqual([0, '! Not saved: no connection Check the network and save again', 'next', ['1 sqLineupSave']]);
  });
});

describe('who may save', () => {
  it('a reader is drawn no control to save, in no state', async () => {
    const { box } = await opened({ role: 'MEDICAL_STAFF' });
    for (const st of ['', 'reading', 'unread', 'none', 'last', 'saved', 'dirty', 'saving', 'failed', 'clash', 'loose']) expect([st, /sqLineup(Save|Decide)/.test(box._sqLineupButtons(st))]).toEqual([st, false]);
    box._sqSetShape('4-3-3'); expect(buttons(box)).toEqual(['2 sqLineupOpen']);
    box.sqLineupOpen(); expect([box.SQ_FORM.myFormation, buttons(box)]).toEqual(['4-4-2', ['1 sqLineupBack']]);
    box.sqLineupBack(); expect([box.SQ_FORM.myFormation, buttons(box)]).toEqual(['4-3-3', ['2 sqLineupOpen']]);
  });
  it.each([['PLAYER', ''], ['PARENT', ''], ['ANALYST', 'none']])('%s, to whom the server names no lineup: "%s"', async (role, state) => {
    const box = page({ role, matches: [match('next', DAY)], access: { known: true, canManage: false } }); await box._sqHubLoad();
    expect([box._sqLineupState(), box._sqLineupControl() === '']).toEqual([state, state === '']);
  });
  it.each([
    ['CLUB_ADMIN', { known: true, canManage: true }, true], ['HEAD_COACH', { known: true, canManage: true }, true], ['ASSISTANT_COACH', { known: true, canManage: true }, true],
    ['ANALYST', { known: true, canManage: false }, false], ['HEAD_COACH', { known: true, canManage: false }, false], ['MEDICAL_STAFF', { known: true, canManage: true }, false],
  ])('%s with %j: %s', async (role, access, may) => {
    const { box } = await opened({ role, access });
    box._sqSetShape('4-3-3');
    const html = box._sqLineupControl();
    expect([html.includes('sqLineupSave'), box._sqLineupState()]).toEqual([may, may ? 'dirty' : 'loose']);
    if (!may) { await box.sqLineupSave(); expect(box.puts).toEqual([]); }
  });
});

describe('the Academy draws with the same functions and is not changed by this', () => {
  it('has no open places, no pick from the bench and no control in its context', () => {
    const own = between('function _atFormationCtx(', '}\n');
    expect(own.length).toBeGreaterThan(400);
    expect(own).not.toMatch(/openPlaces|benchPick/);
    expect(APP).toContain("var lineup = side === 'my' && C.type === 'first' ? _sqLineupControl() : '';");
  });
  it('a player’s and a club’s name in the control is escaped and never translated', async () => {
    const box = page({ matches: [match('next', DAY, { awayTeam: '<img src=x>' })] }); await box._sqHubLoad();
    expect(box._sqLineupControl()).not.toContain('<img');
    expect(box._sqLineupControl()).toMatch(/data-user-content[^>]*>\?img/);
  });
});

describe('a finger on the board', () => {
  const finger = (more: any = {}) => ({ wait: 0, held: false, moved: false, ctx: 'board', ...more });
  it('a saved lineup that arrives under a finger waits for it, and opens when the finger was only scrolling', async () => {
    const { server } = await opened(), box = page(server);
    box._sqBuildMy(); box._sqCmdMove = finger({ wait: 1 }); box.clearTimeout = () => 0; box._sqBoardRerender = () => box.painted.push('rerender');
    await box._sqHubLoad();
    expect([box.SQ_FORM.myFormation, box.painted]).toEqual(['4-3-3', []]);
    box._sqLetGo();
    expect([box.SQ_FORM.myFormation, box._sqLineupState(), box.painted, box._sqCmdMove]).toEqual(['4-4-2', 'saved', ['board'], null]);
    box._sqCmdMove = finger({ wait: 1 }); box._sqLetGo();
    expect(box.painted).toEqual(['board']);                              // nothing new: a scroll draws nothing
  });
  it('a player who was taken when the touch ended by itself is drawn where he stood', async () => {
    const { box } = await opened(), before = where(box);
    box.clearTimeout = () => 0; box._sqCmdHideZones = () => 0; box._sqBoardRerender = (c: any) => box.painted.push(c);
    box._sqCmdMove = finger({ held: true, moved: true, at: { x: 1, y: 1 } }); box.painted.length = 0; box._sqLetGo();
    expect([box.painted, where(box), box._sqLineupState()]).toEqual([['board'], before, 'saved']);
  });
});

/**
 * The pitch lies, or stands on a phone held upright; a place is stored as neither. What a coach meets on the screen is
 * proved in tools/components/squad-lineup-phone-proof.cjs (P43).
 */
describe('the pitch lying down and standing up', () => {
  const pitch = (wide = false) => {
    const box: any = { window: { matchMedia: (q: string) => ({ q, matches: wide }) }, document: { querySelectorAll: () => [] } };
    vm.createContext(box);
    vm.runInContext(between('// ── which way the pitch lies', 'function _sqMdField(') + between('var SQ_ZONE_DX', 'function _sqMdZones('), box);
    return box;
  };
  const spots = [0, 3.5, 8, 14, 26.25, 50, 62, 86, 94, 100].flatMap((x) => [0, 5, 22, 38.4, 52, 77, 88, 100].map((y) => ({ x, y })));
  const cut = (v: number, lo: number) => Math.max(lo, Math.min(100 - lo, v));
  it('lying down it is drawn exactly as it always was', () => {
    const p = pitch();
    for (const s of spots) {
      expect(plain(p._sqPitchAt(s, 'my', false))).toEqual({ L: cut(100 - s.y, 6), T: cut(s.x, 6) });
      expect(plain(p._sqPitchAt(s, 'opp', false))).toEqual({ L: cut(s.y, 6), T: cut(s.x, 6) });
    }
    expect(p._sqZoneRectShared({ x: 50, y: 76 }, 'my')).toBe('left:15.0%;top:38.0%;width:18.0%;height:24.0%');
  });
  it('standing up our goal is at the bottom and left stays left, for the player and for his zones', () => {
    const p = pitch(), keeper = p._sqPitchAt({ x: 50, y: 88 }, 'my', true), leftBack = p._sqPitchAt({ x: 14, y: 76 }, 'my', true), theirs = p._sqPitchAt({ x: 50, y: 88 }, 'opp', true);
    expect([keeper.L, keeper.T, leftBack.L, theirs.L, theirs.T]).toEqual([50, 94, 14, 50, 12]);
    expect(p._sqZoneRectShared({ x: 50, y: 76 }, 'my', true)).toBe('left:38.0%;top:67.0%;width:24.0%;height:18.0%');
  });
  it('a point of the drawn pitch is the same place either way, for both teams', () => {
    const p = pitch();
    // On a phone our goal's side ends where a keeper stands: 88 for us, 12 for them. Beyond it he is drawn on that line and stays stored where he is.
    for (const [up, near] of [[false, false], [true, true], [false, true]]) for (const side of ['my', 'opp']) for (const s of spots.concat([{ x: 50, y: 84 }, { x: 38, y: 83 }, { x: 50, y: 17 }]).filter((q) => q.x >= 8 && q.x <= 92 && q.y >= (near ? 12 : 6) && q.y <= (near ? 88 : 94))) {
      const at = p._sqPitchAt(s, side, up, near), back = p._sqPitchPlace(at.L, at.T, side, up, near);
      expect([back.x, back.y].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([s.x, s.y]);
    }
  });
  it('on a phone the keeper stands clear of a defence that sits deep, in the same order from the goal, and only there', () => {
    const p = pitch(), T = (y: number) => p._sqPitchAt({ x: 50, y }, 'my', true, true).T, L = (y: number, near: boolean) => p._sqPitchAt({ x: 50, y }, 'my', false, near).L;
    expect([L(88, false), L(84, false)]).toEqual([12, 16]);              // the desktop, as before
    expect(T(88) - T(84)).toBeGreaterThan(11); expect(L(84, true) - L(88, true)).toBeGreaterThan(11);
    for (let y = 12; y < 88; y++) expect(T(y + 1)).toBeGreaterThan(T(y));
    for (let y = 12; y <= 70; y++) expect(T(y)).toBeCloseTo(y, 9);
  });
  it('the screen’s width decides, and the pitch remembers with which answer it was drawn', () => {
    expect([pitch(true)._sqPitchUp(), pitch(false)._sqPitchUp()]).toEqual([true, false]);
    const drawn = (cls: string) => ({ classList: { contains: (c: string) => cls.split(' ').includes(c) } });
    expect([pitch(false)._sqIsUp(drawn('sqmd-pitch sqmd-pitch--up')), pitch(true)._sqIsUp(drawn('sqmd-pitch')), pitch()._sqIsUp(null)]).toEqual([true, false, false]);
  });
  it('two players in one line never take more than there is between them, nor more than the edge leaves', () => {
    const p = pitch(), line = [8, 26, 42, 58, 74, 92].map((x) => ({ x, y: 52 })), far = { x: 30, y: 76 }, all = [...line, far];
    const room = line.map((s) => p._sqRoom(s, all));
    for (let i = 0; i < 5; i++) expect((room[i] + room[i + 1]) / 2).toBeLessThanOrEqual(line[i + 1].x - line[i].x);
    expect(room[0]).toBeLessThanOrEqual(16); expect(room[5]).toBeLessThanOrEqual(16);
    expect(p._sqRoom(far, all)).toBe(30);
  });
});
