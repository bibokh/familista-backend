// Who faces whom — the Preparation tab's one pitch and its duel table.
//
// The functions are run, not only read: a right back paired with the other right
// back, a spare man silently dropped or a figure invented for a player who has
// none would each look perfectly tidy on the screen.

import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.join(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const APP = read('public/app.js');
const CSS = read('public/app.css');

const between = (from: string, to: string) => APP.slice(APP.indexOf(from), APP.indexOf(to));
type P = { playerId: string; name: string; number: number | null; position: string; overallRating?: number | null; form?: number | null; condition?: number | null; medicalStatus?: string };
type Spot = { p: P; k: string; l: number; w: number };
type Duel = { a: Spot | null; b: Spot | null; zone: string };
const ctx: any = { _mcPosColor: () => '#fff' };
vm.runInNewContext([
  APP.slice(APP.indexOf('function _esc('), APP.indexOf('\n}\n', APP.indexOf('function _esc(')) + 3),
  between('function _lgInitials(', 'function _lgCrest('),
  between('function _lgEmpty(', '// A floating panel, Training-style'),
  between('function _mcEmptyPanel(', '// A two-sided bar.'),
  between('var _MC_POS_LINE = {', '// The strongest available player in each line'),
  between('function _mcPosKey(', '// The opponent this player is up against'),
  APP.slice(APP.indexOf('function _mcPitchPro('), APP.indexOf('\n}\n', APP.indexOf('function _mcPitchPro(')) + 3),
  between('// ── WHO FACES WHOM', '// ── PREPARATION ─'),
].join('\n'), ctx);

const xi = (side: string, positions: string): P[] => positions.split(' ').map((position, i) => ({
  playerId: `${side}${i}`, name: `First ${side}-${position}-${i}`, number: i + 1, position, overallRating: 70 + i, form: 7, condition: 90,
}));
const OURS = 'GK DC DC DL DR AMC MC DMC MC AMR ST';
const THEIRS = 'GK DC DR DC DL AMC DMC MC MC AML ST';
const duels = (a: P[], b: P[]): Duel[] => ctx._mcDuels(ctx._mcSpots(a, false), ctx._mcSpots(b, true));
const html = (a: P[], b: P[]): string => ctx._mcFaceHtml(
  { name: 'SV Blau-Weiß', xi: a, shape: '4-4-2', bench: 7 }, { name: '1. FC <b>Königsbrück', xi: b, shape: '4-4-2', bench: 5 }, true);

describe('both elevens stand on one pitch', () => {
  it('every position the platform can record has a place on it', () => {
    const block = read('prisma/schema.prisma').match(/enum PlayerPosition \{([\s\S]*?)\}/)![1];
    const positions = (block.match(/^\s{2}([A-Z]+)$/gm) || []).map((s) => s.trim());
    expect(positions.length).toBeGreaterThan(8);
    expect(Object.keys(ctx._MC_SPOT).sort()).toEqual(positions.sort());
  });

  it('a full back stands on his own flank, and the other side is turned round, not mirrored', () => {
    const at = (s: Spot[], k: string) => s.find((x) => x.k === k)!;
    const ours: Spot[] = ctx._mcSpots(xi('a', OURS), false);
    const theirs: Spot[] = ctx._mcSpots(xi('b', THEIRS), true);
    expect(at(ours, 'DL').w).toBeLessThan(20);
    expect(at(ours, 'DR').w).toBeGreaterThan(80);
    // Their left is our right: the left winger meets our right back.
    expect(at(theirs, 'AML').w).toBeGreaterThan(80);
    expect(at(theirs, 'DL').w).toBeGreaterThan(80);
    expect(at(theirs, 'GK').l).toBeGreaterThan(90);
  });

  it('nobody stands on anybody, whatever the two shapes are, and a flank stays a flank', () => {
    const shapes = [OURS, THEIRS, 'GK DC DC DC DC MC MC ML MR ST ST', 'GK DC DC DC DL DMC DMC AMC AMC AML AMR', 'GK DC DC DL DR DMC DMC AMC AMC ST ST'];
    for (const a of shapes) for (const b of shapes) {
      const all: Spot[] = ctx._mcSpots(xi('a', a), false).concat(ctx._mcSpots(xi('b', b), true));
      const before = all.map((s) => ({ ...s }));
      ctx._mcSpread(all);
      all.forEach((s, i) => {
        expect(s.l).toBe(before[i].l);
        expect(s.w).toBeGreaterThanOrEqual(6);
        expect(s.w).toBeLessThanOrEqual(94);
        if (Math.abs(before[i].w - 50) > 30) expect(Math.sign(s.w - 50)).toBe(Math.sign(before[i].w - 50));
        // A disc is 26px on a pitch 305px wide and 471px long (a phone).
        for (const o of all.slice(i + 1)) expect(Math.hypot((s.w - o.w) * 3.05, (s.l - o.l) * 4.71)).toBeGreaterThan(26);
      });
    }
  });

  it('the Opponent tab agrees: its full backs stand outside its centre backs', () => {
    const svg: string = ctx._mcPitchPro(xi('b', THEIRS), { shape: '4-4-2' });
    const back = (svg.match(/class="mcp-pos" y="62">(\w+)</g) || []).map((m) => m.replace(/.*>(\w+)</, '$1')).slice(1, 5);
    expect(back).toEqual(['DR', 'DC', 'DC', 'DL']);
  });
});

describe('a duel is the man he meets, not the man who shares his position', () => {
  it('pairs the flanks, the striker and the midfield the way they meet', () => {
    const met = duels(xi('a', OURS), xi('b', THEIRS)).filter((d) => d.a && d.b).map((d) => `${d.a!.k}-${d.b!.k}`);
    expect(met.sort()).toEqual(['AMC-DMC', 'AMR-DL', 'DC-ST', 'DL-DR', 'DMC-AMC', 'DR-AML', 'MC-MC', 'MC-MC', 'ST-DC'].sort());
  });

  it('names every outfield player exactly once, whatever the two shapes are', () => {
    const shapes = [OURS, THEIRS, 'GK DC DC DC DC MC MC ML MR ST ST', 'GK DC DC DC DL DMC DMC AMC AMC AML AMR', 'GK DL DL DR DR MC MC MC MC ST ST', 'GK DC DC ST', 'DC'];
    for (const a of shapes) for (const b of shapes) {
      const out = duels(xi('a', a), xi('b', b));
      const ids = out.flatMap((d) => [d.a, d.b]).filter(Boolean).map((s) => s!.p.playerId);
      const field = xi('a', a).concat(xi('b', b)).filter((p) => p.position !== 'GK').map((p) => p.playerId);
      expect(ids.sort()).toEqual(field.sort());
      for (const d of out) expect(['DEF', 'MID', 'ATT']).toContain(d.zone);
    }
  });

  it('reads the table in the order of the pitch: when they attack, the midfield, when we attack', () => {
    const zones = duels(xi('a', OURS), xi('b', THEIRS)).map((d) => d.zone);
    expect(zones).toEqual(['DEF', 'DEF', 'DEF', 'DEF', 'MID', 'MID', 'MID', 'MID', 'ATT', 'ATT', 'ATT']);
  });

  it('opens the comparison with that man, and does not call him the closest match', () => {
    const out = html(xi('a', OURS), xi('b', THEIRS));
    const back = out.slice(out.indexOf('data-player-id="a4"'), out.indexOf('data-player-id="a4"') + 60);
    expect(back).toContain('data-against="b9"');
    expect(APP).toContain('_MC.cmp = { playerId: cid, againstId: foe, direct: !!foe }');
    expect(APP).toContain('exact = c.direct || _mcPosKey(found) === _mcPosKey(a)');
  });
});

describe('the table shows what is recorded', () => {
  it('a missing figure is a dash, a zero is a zero, a spare man is named as one', () => {
    const a = xi('a', OURS), b = xi('b', THEIRS);
    a[4].form = 0; b[9].form = null; b[9].overallRating = null; b[9].condition = undefined;
    const out: string = ctx._mcFaceLedger(duels(a, b));
    const row = out.split('role="row"').find((r) => r.includes('a-DR-4'))!;
    expect(row).toContain('<span class="mcf-v">0</span>');
    expect((row.match(/>—</g) || []).length).toBe(3);
    expect(row).not.toContain('is-lead');
    expect((out.match(/No direct opponent/g) || []).length).toBe(2);
    expect(out).not.toMatch(/undefined|NaN|null/);
  });

  it('the bright figure is the higher one, and the bar leans to the side that has it', () => {
    const a = xi('a', 'DR'), b = xi('b', 'AML');
    a[0].overallRating = 74; b[0].overallRating = 84;
    const out: string = ctx._mcFaceLedger(duels(a, b));
    expect(out).toContain('<span class="mcf-v">74</span>');
    expect(out).toContain('<span class="mcf-v is-lead">84</span>');
    expect(out).toContain('<i class="is-b" data-mc-width="50%">');
  });

  it('names are whole surnames, escaped, and marked as data', () => {
    expect(ctx._mcSurname({ name: 'Tom van der Heijden' })).toBe('van der Heijden');
    expect(ctx._mcSurname({ name: 'عمر السعيد' })).toBe('السعيد');
    expect(ctx._mcSurname({ name: 'Rodri' })).toBe('Rodri');
    const a = xi('a', OURS); a[1].name = 'Bad <img src=x>';
    const out = html(a, xi('b', THEIRS));
    expect(out).not.toContain('<img');
    expect(out).not.toContain('FC <b>K');
    for (const cls of ['mcf-nm', 'mcf-end-t']) expect(out).toContain(`class="${cls}" data-user-content`);
  });

  it('says so when there is no opponent, or no eleven, instead of drawing one', () => {
    expect(html(xi('a', OURS), [])).toContain('No opponent squad recorded');
    expect(html(xi('a', OURS), [])).not.toContain('mcf-led');
    expect(html([], xi('b', THEIRS))).toContain('No lineup available');
  });
});

describe('the board answers a mouse, a finger, a keyboard and a right-to-left reader', () => {
  it('the pitch is one tab stop, and nothing is a click target only', () => {
    const out = html(xi('a', OURS), xi('b', THEIRS));
    const pitch = out.slice(out.indexOf('mcf-pitch'), out.indexOf('mcf-key'));
    expect((pitch.match(/tabindex="0"/g) || []).length).toBe(1);
    expect((pitch.match(/<button type="button" class="mcf-p/g) || []).length).toBe(22);
    expect(out).not.toMatch(/<(div|span|g|tr)[^>]*data-action/);
    expect(APP).toContain('{ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key]');
  });

  it('right to left turns the pitch round and never mirrors it', () => {
    expect(CSS).toContain('[dir="rtl"] .mcf-field{ transform:rotate(180deg); }');
    const block = CSS.slice(CSS.indexOf('.mcf{'), CSS.indexOf('.mcx-mu{ display:flex'));
    expect(block).not.toMatch(/scaleX\(-1\)/);
  });

  it('a finger gets 44px and no line of the board is green or red', () => {
    expect(CSS).toMatch(/@media \(pointer: coarse\)\{\s*\.mcf-r:not\(\.mcf-r--h\)\{ min-height:44px; \}\s*\.mcf-p, \.mcx-x\{ min-width:44px; min-height:44px;/);
    // Amber is our side, slate is theirs, as everywhere in the competition.
    expect(CSS).toContain('.mcf-ln.is-a{ stroke:var(--lg-accent); }');
    expect(CSS).toMatch(/\.mcf-ln\.is-b\{ stroke:var\(--lg-them\); stroke-dasharray/);
  });
});
