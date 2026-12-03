// W6 — the match replay drawn on the Tactical 3D Stage (docs/experience-upgrade/ROADMAP.md).
// The board is built from what was recorded (GET /matches/:id/replay) and nothing else.

import fs from 'fs';
import path from 'path';
import vm from 'vm';

const APP = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
const fnSource = (name: string) => { const i = APP.indexOf('function ' + name + '('); return APP.slice(i, APP.indexOf('\n}\n', i) + 2); };
const ctx = vm.createContext({});
vm.runInContext(fnSource('_mr3dBoard'), ctx);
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
