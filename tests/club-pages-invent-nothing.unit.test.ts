import fs from 'node:fs';
import path from 'node:path';

/** What a club sees of itself comes from its records: no assumed foot, position, club name or chemistry. */
const root = path.join(__dirname, '..', 'public');
const APP = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
const body = (name: string) => { const at = APP.indexOf(`\nfunction ${name}(`); expect([name, at > 0]).toEqual([name, true]); return APP.slice(at, APP.indexOf('\n}\n', at)); };

describe('the player form states only what was stated', () => {
  it('starts position and foot empty and asks for both', () => {
    const field = (id: string) => APP.split('\n').find((l) => l.includes(`_sqSelectField('${id}'`)) as string;
    for (const id of ['sqf-pos', 'sqf-foot']) {
      expect(field(id)).toContain("['', '—']");
      expect(field(id)).toMatch(/false, need\)$/);
    }
  });
  it('fills in no position and no foot of its own', () => {
    expect(body('_sqFormRead')).not.toMatch(/\|\| '(CM|Right)'/);
  });
});

describe('a club is called by its own name or by none', () => {
  it('no page falls back to a sample club’s name', () => {
    expect(APP).not.toMatch(/(clubId|club\.name|clubName)\s*(,|\|\|)\s*'FC Familista'/);
    expect(fs.readFileSync(path.join(root, 'index.html'), 'utf8')).toContain('<title>Familista</title>');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8')).name).toBe('Familista');
  });
});

describe('a figure nobody measures is not shown', () => {
  it('no chemistry is worked out from the spread of the condition', () => {
    expect(APP).not.toContain('Average chemistry');
    expect(APP).not.toMatch(/stat\('Chem'/);
  });
  it('the balance of a side is told for a full side only', () => {
    expect(APP).toContain('(C.starterIds || []).filter(Boolean).length >= side');
  });
});
