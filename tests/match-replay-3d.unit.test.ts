// W6 — the match replay drawn on the Tactical 3D Stage (docs/experience-upgrade/ROADMAP.md).
// The board is built from what was recorded (GET /matches/:id/replay) and nothing else.

import fs from 'fs';
import path from 'path';
import vm from 'vm';

const APP = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fnSource = (name: string) => { const i = APP.indexOf('function ' + name + '('); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const ctx = vm.createContext({ _replayState: { moves: null } });
vm.runInContext('var _MR3D_WINDOW = 5;' + fnSource('_mr3dMinute') + fnSource('_mr3dWindow') + fnSource('_mr3dBoard'), ctx);
const board = (events: unknown[], cur: number) => vm.runInContext('(function (e, c) { return _mr3dBoard(e, c); })', ctx)(events, cur);

const snap = (min: number, positions: unknown[]) => ({ kind: 'SNAPSHOT', matchMin: min, payload: { positions } });
const shot = (x: number | null, y: number | null) => ({ kind: 'TIMELINE', payload: { pitchX: x, pitchY: y } });

describe('the replay board is what was recorded', () => {
  it('has no board before the first snapshot (the tab then says so)', () => {
    expect(board([shot(80, 40)], 1)).toBeNull();
  });
  it('draws the last snapshot at or before the cursor, never a later one', () => {
    const ev = [snap(10, [{ side: 'HOME', x: 10, y: 50, jerseyNumber: 1 }]), snap(30, [{ side: 'HOME', x: 40, y: 50, jerseyNumber: 1 }])];
    expect(board(ev, 1).players[0].x).toBe(10);
    expect(board(ev, 2).players[0].x).toBe(40);
  });
  it('leaves out a position with no recorded side or no coordinates, rather than guessing', () => {
    const b = board([snap(5, [{ side: 'AWAY', x: 60, y: 30, jerseyNumber: 9, role: 'ST' }, { x: 50, y: 50 }, { side: 'HOME', x: null, y: 4 }])], 1);
    expect(b.players).toEqual([{ x: 60, y: 30, side: 'away', num: 9, role: 'ST' }]);
  });
  it('puts the ball at the last recorded event with pitch coordinates, and nowhere if none has them', () => {
    expect(board([snap(5, [{ side: 'HOME', x: 1, y: 1 }]), shot(84, 44), shot(null, null)], 3).ball).toEqual({ x: 84, y: 44 });
    expect(board([snap(5, [{ side: 'HOME', x: 1, y: 1 }]), shot(null, null)], 2).ball).toBeNull();
  });
});

describe('the replay tab keeps the stage and cleans up', () => {
  it('re-attaches the same 3D host across re-renders and disposes it on close and reset', () => {
    expect(APP).toMatch(/var keep = c\.querySelector\('\.mr3d-host'\); if \(keep && keep\.parentNode\) keep\.parentNode\.removeChild\(keep\);/);
    expect(APP).toMatch(/function closeMatchModal\(\) \{\s*document\.getElementById\('match-modal'\)\.classList\.remove\('open'\);\s*_mr3dDispose\(\);/);
    expect(APP).toMatch(/function replayReset\(\) \{\s*_mr3dDispose\(\);/);
  });
  it('labels the positions as entered, not tracking data, and its controls are delegated calls', () => {
    expect(APP).toMatch(/provenance: 'Recorded tactical snapshot — positions as entered, not tracking data'/);
    expect(APP).toMatch(/data-call="replayScrub" data-call-args="-1"/);
  });
});

describe('passes and shots are drawn only where both ends and the side are recorded', () => {
  const mctx = vm.createContext({ _replayState: { moves: null }, isFinite, Math, String });
  vm.runInContext('var _MR3D_WINDOW = 5;' + fnSource('_mr3dMoves') + fnSource('_mr3dMinute') + fnSource('_mr3dWindow'), mctx);
  const moves = (items: unknown[], m: unknown) => vm.runInContext('(function (i, m) { return _mr3dMoves(i, m); })', mctx)(items, m);
  const ev = (o: Record<string, unknown>) => ({ type: 'PASS', x: 60, y: 40, endX: 90, endY: 20, minute: 10, second: 30, teamSide: 'HOME', ...o });

  it('maps the 120 × 80 event pitch to the board, the home side as recorded', () => {
    expect(moves([ev({})], { teamId: 't1', isHome: true })).toEqual([{ kind: 'pass', min: 10.5, a: { x: 50, y: 50 }, b: { x: 75, y: 25 } }]);
  });
  it('turns the away side half a turn, since every team is recorded attacking toward x = 120', () => {
    const [v] = moves([ev({ teamSide: 'AWAY' })], { teamId: 't1', isHome: true });
    expect(v.a).toEqual({ x: 50, y: 50 });
    expect(v.b).toEqual({ x: 25, y: 75 });
  });
  it('reads the side from the team when the event has none, and from neither leaves it out', () => {
    const items = [ev({ teamSide: 'UNKNOWN', teamId: 't1' }), ev({ teamSide: 'UNKNOWN', teamId: 't2' }), ev({ teamSide: 'UNKNOWN', teamId: null })];
    expect(moves(items, { teamId: 't1', isHome: false }).map((v: { b: unknown }) => v.b)).toEqual([{ x: 25, y: 75 }, { x: 75, y: 25 }]);
  });
  it('leaves out an event with no recorded end, and every type that is not a pass, cross, shot or goal', () => {
    const items = [ev({ endX: null }), ev({ endY: undefined }), ev({ type: 'CARRY' }), ev({ type: 'CROSS' }), ev({ type: 'GOAL' })];
    expect(moves(items, null).map((v: { kind: string }) => v.kind)).toEqual(['pass', 'shot']);
  });
  it('shows the five minutes up to the cursor and nothing after it', () => {
    mctx._replayState.moves = [3, 5.5, 9, 10.4, 11.2].map((min) => ({ kind: 'pass', min }));
    const w = vm.runInContext('_mr3dWindow', mctx)([{ matchMin: 4 }, { matchMin: 10 }], 2);
    expect(w.list.map((v: { min: number }) => v.min)).toEqual([5.5, 9, 10.4]);
    expect(vm.runInContext('_mr3dWindow', mctx)([{ kind: 'SNAPSHOT' }], 1).list).toEqual([]);
  });
  it('the board draws the window’s passes in the pass colour and shots in the white of a switch', () => {
    ctx._replayState.moves = [{ kind: 'pass', min: 9, a: { x: 1, y: 2 }, b: { x: 3, y: 4 } }, { kind: 'shot', min: 9.5, a: { x: 80, y: 50 }, b: { x: 100, y: 50 } }, { kind: 'pass', min: 30, a: { x: 0, y: 0 }, b: { x: 9, y: 9 } }];
    const b = board([snap(10, [{ side: 'HOME', x: 1, y: 1 }])], 1);
    ctx._replayState.moves = null;
    expect(b.arrows).toEqual([{ x1: 1, y1: 2, x2: 3, y2: 4, t: 'pass' }, { x1: 80, y1: 50, x2: 100, y2: 50, t: 'switch' }]);
  });
  it('the key says when nothing is recorded there, and is not a live region', () => {
    expect(APP).toContain('No pass or shot with a recorded start and end in the five minutes to this point');
    expect(fnSource('_mr3dKey')).not.toMatch(/aria-live|role="status"/);
  });
});
