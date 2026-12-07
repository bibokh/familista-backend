/**
 * Familista Vision — the 3D surface (docs/experience-upgrade/ROADMAP.md, W7/W6)
 *
 * The Live Analysis stage's 3D mode draws one frame's calibrated positions on the platform's one 3D stage
 * (public/tactical-3d/tactical-3d.js). The module's rule — "this layer may not decide anything the engine declined to
 * decide" — is what these tests hold it to:
 *   - only positions with a metric coordinate are drawn, converted from metres without any other change;
 *   - team A and team B are the module's own team tones; a referee, an unknown role and a track with no team are one
 *     neutral figure outside both shapes (never guessed onto a team);
 *   - the ball is drawn only where it was OBSERVED, as a mark on the grass: the calibration gives no height, and a
 *     propagated position is a second finding the surface does not merge with the first;
 *   - frames are not blended: a step shows the next recorded frame, never a movement between frames nobody saw;
 *   - the mode stands disabled when the session published no metric coordinate, as the 2D surface does.
 * The stage's new `other` side and ground-only ball are pinned here too. The pixels are proved in a browser by the run
 * recorded in the roadmap.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const JS = read('public/familista-vision/familista-vision.js');
const STAGE = read('public/tactical-3d/tactical-3d.js');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const T3D = require('../public/tactical-3d/tactical-3d.js');

/** The module's own mapping, lifted from its source and run as it is written. */
const src = JS.slice(JS.indexOf('function vx3dBoard('), JS.indexOf('function vx3dDispose'));
// eslint-disable-next-line no-new-func
const vx3dBoard = new Function(`${src}; return vx3dBoard;`)() as (s: unknown, frame: number) => { players: any[]; ball: any };

/* eslint-disable @typescript-eslint/no-explicit-any */
const track = (o: Record<string, unknown>) => ({ frameNumber: 7, identity: 1, teamId: 'team_a', role: 'PLAYER', pitchXM: 52.5, pitchYM: 34, ...o });
const session = (tracks: any[], ball: any[] = []) => ({ tracks, ball });

describe('the 3D surface draws what the calibration placed, and only that', () => {
  it('draws only positions with a metric coordinate, in the frame asked for, converted from metres and nothing more', () => {
    const b = vx3dBoard(session([
      track({ identity: 4, pitchXM: 0, pitchYM: 0 }),
      track({ identity: 9, pitchXM: 105, pitchYM: 68 }),
      track({ identity: 11, pitchXM: null, pitchYM: null }),
      track({ identity: 5, frameNumber: 8 }),
    ]), 7);
    expect(b.players.map((p) => p.num)).toEqual(['4', '9']);
    expect(b.players[0]).toMatchObject({ x: 0, y: 0 });
    expect(b.players[1]).toMatchObject({ x: 100, y: 100 });
  });

  it('dresses team A and team B in their own tones; never guesses a team for anyone else', () => {
    const b = vx3dBoard(session([
      track({ identity: 1, teamId: 'team_a' }),
      track({ identity: 2, teamId: 'team_b' }),
      track({ identity: 3, teamId: 'team_a', role: 'GOALKEEPER' }),
      track({ identity: 4, teamId: 'team_a', role: 'REFEREE' }),
      track({ identity: 5, teamId: 'team_b', role: 'UNKNOWN' }),
      track({ identity: 6, teamId: null }),
      track({ identity: 7, teamId: 'UNASSIGNED' }),
    ]), 7);
    const by = Object.fromEntries(b.players.map((p) => [p.num, `${p.side}/${p.role}`]));
    expect(by).toEqual({ 1: 'home/', 2: 'away/', 3: 'home/GK', 4: 'other/REF', 5: 'other/', 6: 'other/', 7: 'other/' });
    // The stage is told which tone each team wears, from the module's own variables, and that neither is "home".
    expect(JS).toContain("colors: { home: tone.getPropertyValue('--v-cyan').trim(), away: tone.getPropertyValue('--v-green').trim() }");
    // …and names them in the reader's language, through the room's own catalogue (the page is data-no-i18n).
    expect(JS).toContain("labels: { home: T('Team A'), away: T('Team B'), other: T('No team or official') }");
  });

  it('draws the ball only where it was observed, on the grass; a propagated or uncalibrated ball is not drawn', () => {
    const at = (state: string, x: number | null) => vx3dBoard(session([track({})], [{ frameNumber: 7, state, pitchXM: x, pitchYM: x === null ? null : 17 }]), 7).ball;
    expect(at('OBSERVED', 21)).toEqual({ x: 20, y: 25, ground: true });
    expect(at('PROPAGATED', 21)).toBeNull();
    expect(at('OBSERVED', null)).toBeNull();
    expect(vx3dBoard(session([track({})], []), 7).ball).toBeNull();
  });

  it('never blends frames: a step redraws the recorded frame without animation', () => {
    expect(JS).toContain('VX3D.api.setBoard(VX3D.board, { animate: false })');
    expect(JS).not.toMatch(/VX3D\.api\.setBoard\([^)]*animate: true/);
  });

  it('stands disabled when the session published no metric coordinate, and says where it is not available', () => {
    expect(JS).toContain("(m.id === 'pitch' || m.id === 'three') && !caps.metricCoordinates");
    expect(JS).not.toContain('a third dimension needs a camera height the calibration does not solve for');
    expect(JS).toContain("'GROUND POSITIONS FROM THE PITCH CALIBRATION · NO HEIGHT IS MEASURED · BALL WHERE OBSERVED'");
    expect(JS).toContain('3D is not available on this device. The 2D surface shows the same positions.');
  });

  it('keeps one stage across repaints, and disposes it when the surface goes or the module is left', () => {
    const body = JS.slice(JS.indexOf('function body(html)'), JS.indexOf('function vx3dBoard('));
    expect(body).toContain("var keep3d = el.querySelector('.vx3d-host');");
    expect(body).toContain('vx3dPlace(el, keep3d);');
    expect(JS).toContain("if (!slot || !VX3D.board) { vx3dDispose(); return; }");
    const teardown = JS.slice(JS.indexOf('window.teardownFamilistaVision = function'), JS.indexOf('window.__FV_STATE'));
    expect(teardown).toContain('vx3dDispose();');
  });
});

describe('the shared stage: a neutral side and a ball with no height', () => {
  const clean = T3D._pure.sanitizeBoard;
  it('keeps a person on no team, and still drops anything that is not a side', () => {
    const b = clean({ players: [{ x: 1, y: 2, side: 'other', num: '7', role: 'REF' }, { x: 1, y: 2, side: 'referee' }, { x: 1, y: 2, side: 'home' }] });
    expect(b.players.map((p: any) => p.side)).toEqual(['other', 'home']);
  });

  it('carries the ground flag on the ball, and nothing else about it', () => {
    expect(clean({ ball: { x: 3, y: 4, ground: 1 } }).ball).toEqual({ x: 3, y: 4, ground: true });
    expect(clean({ ball: { x: 3, y: 4 } }).ball).toEqual({ x: 3, y: 4, ground: false });
  });

  it('draws a ground ball as a mark and never flies it; leaves the neutral side out of both team shapes', () => {
    expect(STAGE).toContain("if (ballGround) { ball.setEnabled(false); ballMark.setEnabled(true);");
    const net = STAGE.slice(STAGE.indexOf('function netLines('), STAGE.indexOf('function updateNet('));
    expect(net).toContain("['home', 'away'].forEach(");
    expect(net).not.toContain('other');
    expect(STAGE).toContain("other: footballer('t3dKitO', OTHER, shade(OTHER, 0.32), OTHER)");
    expect(STAGE).toContain("(labels.other || 'No team')");
  });
});
