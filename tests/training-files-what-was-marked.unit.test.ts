import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * The Training page writes to the club's own records. A session belongs to the
 * team it is held for, a mark is one somebody made, a choice keeps its value in
 * every language, and "Saved" is said only after the server has answered.
 */
const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const lift = (name: string) => {
  const at = APP.search(new RegExp(`\\n(async )?function ${name}\\(`));
  expect([name, at > 0]).toEqual([name, true]);
  const eol = APP.indexOf('\n', at + 1);
  const one = APP.slice(at + 1, eol);
  return one.trimEnd().endsWith('}') && one.split('{').length === one.split('}').length ? one : APP.slice(at + 1, APP.indexOf('\n}\n', at) + 2);
};
const row = (start: string) => { const at = APP.indexOf('\n' + start); expect([start, at > 0]).toEqual([start, true]); return APP.slice(at + 1, APP.indexOf('\n', at + 1)); };
const sandbox = (names: string[], rows: string[], given: Record<string, unknown>) => {
  const box: any = { ...given };
  vm.createContext(box);
  vm.runInContext([...rows.map(row), ...names.map(lift)].join('\n'), box);
  return box;
};
const FIRST = '11111111-1111-4111-8111-111111111111', U19 = '22222222-2222-4222-8222-222222222222';

describe('the first team keeps to its own sessions', () => {
  const base = () => ({
    _trBackendOn: () => true, _trCtx: () => ({}), _thIsHydrated: () => true, _thTeamIdFor: (l: string) => (l === 'First Team' ? FIRST : null),
    _trLoadDB: () => 0, _trSaveDB: () => 0, _trScope: () => ({ club: 'c' }), _TR_MARK_DN: {}, _TR_PULLED: false, showToast: () => 0,
    TR_DB: { sessions: [{ id: 'x', club: 'other' }] }, _trBackendToClient: (r: any) => ({ id: r.id, club: 'c', backendId: r.id }),
  });
  it('lists its sessions and the ones no team was named for, never another team’s', async () => {
    const box = sandbox(['_trFirstTeamId', '_trPullBackend'], [], { ...base(), TrainingAPI: { list: async () => ({ data: [{ id: 'own', teamId: FIRST }, { id: 'old', teamId: null }, { id: 'u19', teamId: U19 }] }), getAttendance: async () => ({ data: { items: [] } }) } });
    await box._trPullBackend();
    expect(box.TR_DB.sessions.map((s: any) => s.id)).toEqual(['x', 'own', 'old']);
  });
  it('files a new session under the first team, and an academy team’s under that team', async () => {
    const sent: any[] = [];
    const given = { ...base(), TR_TYPES: [['technical', 'Technical']], _trIsUuid: () => true, _trSchedIso: () => 'at', _trRefused: () => 0, TrainingAPI: { createSession: async (b: any) => { sent.push(b); return { data: { id: 'n' } }; } } };
    await sandbox(['_trFirstTeamId', '_trCreateRow'], [], given)._trCreateRow({ type: 'technical' });
    await sandbox(['_trFirstTeamId', '_trCreateRow'], [], { ...given, _trCtx: () => ({ serverTeamId: U19 }) })._trCreateRow({ type: 'technical' });
    expect(sent.map((b) => b.teamId)).toEqual([FIRST, U19]);
  });
});

describe('whether a team’s sessions were read', () => {
  const at = APP.lastIndexOf('\n(function (G) {', APP.indexOf("bind('_TRN', _trnUi)"));
  const bind = APP.slice(at + 1, APP.indexOf('\n})(', at) + 1) + '})(G);';
  const box = () => { const b: any = { G: {}, ctx: {}, club: 'club-1', _TR_PULLS: {}, _trnUi: () => ({}), _trDb: () => ({}), _trWsState: () => ({}) }; vm.createContext(b);
    vm.runInContext(`function _trCtx(){ return ctx; } function _famActiveClubId(){ return club; } function _trCtxId(){ return ctx.ctxId || 'first-team'; }\n${bind}`, b); return b; };
  const read = (b: any) => b.G._TR_PULLED;
  it('an academy team is read once the Academy has read it, and again after it was cleared', () => {
    const b = box(); b.ctx = { serverTeamId: U19, ctxId: 'academy:' + U19 };
    expect(read(b)).toBe(false);
    b._TR_PULLS['academy:' + U19] = true;            // what _trPullTeam records
    expect(read(b)).toBe(true);
    b._TR_PULLS['academy:' + U19] = false;           // what opening the team again clears
    expect(read(b)).toBe(false);
  });
  it('the first team of another club is another read', () => {
    const b = box(); b.G._TR_PULLED = true;
    expect(read(b)).toBe(true);
    b.club = 'club-2';
    expect(read(b)).toBe(false);
  });
});

describe('a mark is one somebody made', () => {
  const open = (session: any) => {
    const box = sandbox(['_trnOpenSession'], [], { _TRN: {}, _trSession: () => session, _trSessIds: () => ['a', 'b'], _trnWinOpen: () => 0, _trnRenderModal: () => 0 });
    box._trnOpenSession('s');
    return box._TRN;
  };
  it('opens a new session with nobody marked present, nobody at full participation and no rating', () => {
    const t = open({ attendance: {}, performance: {} });
    expect([t.att, t.perf.a]).toEqual([{ a: '', b: '' }, { participation: null, rating: 0, note: '' }]);
  });
  it('control: what was saved is shown again', () => {
    const t = open({ attendance: { a: 'late' }, performance: { a: { participation: 'partial', rating: 7 } } });
    expect([t.att.a, t.att.b, t.perf.a.participation, t.perf.a.rating]).toEqual(['late', '', 'partial', 7]);
  });
  it('and sends the server no row for a player nobody marked', () => {
    const box = sandbox(['_trPerfMarks'], [], { _trIsUuid: () => true });
    expect(JSON.parse(JSON.stringify(box._trPerfMarks({ performance: { a: { participation: null, rating: 0 }, b: { participation: null, rating: 8 } } })))).toEqual([{ playerId: 'b', rating: 8 }]);
  });
  it('a rating button does not call the participation full', () => {
    expect(APP).not.toContain("{ participation: 'full', rating: 0 }");
  });
});

describe('saved means the server kept it', () => {
  const run = async (write: (box: any) => Promise<unknown>) => {
    const said: string[] = [], pulls: number[] = [];
    const box = sandbox(['_trTrack', '_trRefused', '_trnSaved'], ['var _TR_WRITE = '], {
      Promise, window: { t: (k: string) => k }, showToast: (m: string, kind: string) => said.push(`${kind}: ${m}`), _trnToast: (m: string) => said.push(`ok: ${m}`),
      _trCtx: () => ({}), _trCtxId: () => 'first', _trPullBackend: () => pulls.push(1), _trnRender: () => 0,
    });
    box._trTrack(write(box));
    box._trnSaved();
    expect(said).toEqual([]);                       // nothing is said before the answer
    await new Promise((r) => setTimeout(r, 15));
    return [said, pulls.length];
  };
  it('says so after the answer', async () => {
    expect(await run(() => new Promise((r) => setTimeout(r, 5)))).toEqual([['ok: common.saved'], 0]);
  });
  it('and a refusal is said instead, and the page is read again', async () => {
    expect(await run(async (box) => { box._trRefused(new Error('Not allowed')); })).toEqual([['error: Not allowed'], 1]);
  });
});

describe('the create window', () => {
  const page = (step: number, extra: any = {}) => sandbox(['_trnModalHtml', '_trNote'], ['var TR_LOCS = ', 'var TR_FOCI = ', 'function _dirArrow('], {
    _TRN: { modal: 'create', step, draft: { date: '2026-12-28', startTime: '10:00', duration: 90, type: 'technical', location: 'North <pitch>', intensity: 'High', players: ['p1', 'gone'], drills: [], formation: '4-3-3', tacticalFocus: '', ...extra } },
    _sqEsc: (v: any) => String(v).replace(/</g, '&lt;'), _trTypes: () => [['technical', 'Technical'], ['gym', 'Gym']], _trFormNames: () => [], _trRec: () => false,
    _trRoster: () => [{ id: 'p1', name: 'A B', pos: 'GK' }, { id: 'p2', name: 'C D', pos: 'CB' }], _trAvail: () => 'available', _trOut: (a: string | null) => a != null && a !== 'available', _trnAvatar: () => '', _trnLast: (n: string) => n, _trAvailLabel: (a: string) => a, _trEmpty: (_i: string, t: string) => t,
    DE_DRILLS: [{ id: 'd1', name: 'Rondo', cat: 'Possession' }], DE_CATS: {},
  })._trnModalHtml() as string;
  it('is a named dialog whose fields each have a label', () => {
    for (const step of [1, 3]) {
      const html = page(step);
      expect(html).toContain('role="dialog" aria-modal="true" aria-labelledby="trn-modal-t"');
      for (const id of [...html.matchAll(/<(?:input|select) id="([^"]+)"/g)].map((m) => m[1])) expect(html).toContain(`<label for="${id}">`);
    }
    expect(page(1)).toContain('aria-label="Close"');
  });
  it('gives every choice its own value, so a translated name is never what is stored', () => {
    for (const step of [1, 3]) {
      const options = [...page(step).matchAll(/<option([^>]*)>/g)].map((m) => m[1]);
      expect(options.length).toBeGreaterThan(8);
      expect(options.filter((a) => !/ value="/.test(a))).toEqual([]);
    }
  });
  it('keeps a place that is not on the list, as data and escaped', () => {
    expect(page(1)).toContain('<option value="North &lt;pitch>" selected data-user-content>North &lt;pitch></option>');
  });
  it('counts only players who are in the team, and says who is chosen', () => {
    const html = page(2);
    expect(html).toContain('1 / 2');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });
});

describe('a session is named by its staff or by its type', () => {
  const box = sandbox(['_trObjective'], ['var TR_TYPES = '], {});
  it('leaves out the name it was stored under when nobody wrote one', () => {
    expect([{ title: 'Technical Session', sessionType: 'technical' }, { title: 'Training Session' }].map(box._trObjective)).toEqual(['', '']);
  });
  it('control: what somebody wrote stays', () => {
    expect([{ title: 'Technical Session', sessionType: 'gym' }, { title: 'x', objective: 'Press high' }, { title: 'Derby prep' }].map(box._trObjective)).toEqual(['Technical Session', 'Press high', 'Derby prep']);
  });
});
