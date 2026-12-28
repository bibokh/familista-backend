import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * Squad and Training state what is recorded. A figure nobody recorded stays
 * absent and is drawn as a dash; it never becomes 100, 85, "Good" or €0.
 */
const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const line = (start: string) => {
  const at = APP.indexOf('\n' + start);
  expect([start, at > 0]).toEqual([start, true]);
  return APP.slice(at + 1, APP.indexOf('\n', at + 1));
};
const block = (name: string) => {
  const at = APP.indexOf(`\nfunction ${name}(`);
  expect([name, at > 0]).toEqual([name, true]);
  return APP.slice(at + 1, APP.indexOf('\n}\n', at) + 2);
};

const box: any = {
  SQ_POSREV: { ST: 'ST', GK: 'GK' }, SQ_CATOF: { ST: 'fw', GK: 'gk' }, _sqFlagOf: () => '',
  SQ_MORALE: { Excellent: 95, Good: 80, Content: 60, Poor: 35 }, _sqRoleFit: () => 100,
};
vm.createContext(box);
vm.runInContext([
  ...['function _sqHas(', 'function _sqOr(', 'function _sqAvg(', 'function _sqFoot(', 'function _sqMoralePct(', 'function _sqMoraleKnown(',
    'function _sqMoralePctSafe(', 'function _sqMeanQual(', 'function _sqFmtValue(', 'function _sqAgeFromDob('].map(line),
  block('_sqAdaptBackendPlayer'), block('_sqReady'),
].join('\n'), box);

const bare = { id: 'p1', firstName: 'A', lastName: 'B', position: 'ST', number: 9, overallRating: 70, condition: null, form: null, morale: null, marketValue: 0, weeklyWage: 0, height: null, weight: null };

describe('a player row keeps what is not recorded absent', () => {
  it('leaves condition, form, morale, height and wage out, and draws the value as a dash', () => {
    const p = box._sqAdaptBackendPlayer(bare);
    expect([p.cond, p.form, p.morale, p.height, p.weight, p.wageWeekly, p.valueEur, p.contractUntil]).toEqual([undefined, undefined, undefined, undefined, undefined, null, null, null]);
    expect(p.value).toBe('—');
    expect(box._sqOr(p.cond, '%')).toBe('—');
  });
  it('control: a recorded figure is told, and a measured zero stays 0', () => {
    const p = box._sqAdaptBackendPlayer({ ...bare, condition: 0, form: 7, morale: 'Good', marketValue: 2_400_000, weeklyWage: 900, height: 184, preferredFoot: 'LEFT' });
    expect([p.cond, p.form, p.morale, p.value, p.wageWeekly, p.height, box._sqFoot(p)]).toEqual([0, 7, 'Good', '€2.4M', 900, '1.84m', 'Left foot']);
    expect(box._sqOr(p.cond, '%')).toBe('0%');
  });
});

describe('an average counts only the players who have the figure', () => {
  it('is null for nobody and never the figure of the others filled in', () => {
    expect(box._sqAvg([])).toBeNull();
    expect(box._sqAvg([60, undefined, 80].filter(box._sqHas))).toBe(70);
    expect(box._sqMeanQual([{ qual: 60 }, {}, { qual: 80 }])).toBe(70);
  });
  it('readiness gives a missing condition and morale no weight, and says it is not known', () => {
    const none = box._sqReady({ pos: 'ST', qual: 70 }, 'ST');
    expect([none.cond, none.morale, none.known]).toEqual([undefined, undefined, false]);
    expect(none.success).toBe(Math.round((70 * 0.55 + 100 * 0.13) / 0.68));
    const low = box._sqReady({ pos: 'ST', qual: 70, cond: 10, morale: 'Poor' }, 'ST');
    expect(low.known).toBe(true);
    expect(low.success).toBeLessThan(none.success);
  });
});

describe('the club pages hold no stand-in for a missing figure', () => {
  const squad = APP.slice(APP.indexOf('\nfunction _sqHas('), APP.indexOf('\nfunction _trnOpenSection('));
  const standIn = /\.(cond|morale|form)\s*\|\|\s*(\d{2,3}|'(Good|Content|Excellent)')/;
  it('nowhere from the Squad helpers to the end of Training', () => {
    expect(squad.length).toBeGreaterThan(100_000);
    expect(squad.split('\n').filter((l) => standIn.test(l))).toEqual([]);
  });
  it.each(["var c = p.cond || 85;", "m = p.morale || 'Good'"])('control: %s would be found', (s) => expect(standIn.test(s)).toBe(true));
  it('and Training draws no figure from a random number', () => {
    const t = APP.slice(APP.indexOf('\nfunction _trnProfiles('), APP.indexOf('\nfunction _trnOpenSection('));
    const hits = t.split('\n').filter((l) => /Math\.random\(|_sqVar\(|_sqStat\(/.test(l));
    // the one use left names an unsaved session, it is not shown as a figure
    expect(hits.map((l) => l.slice(0, 18))).toEqual(['function _trUid() ']);
  });
});
