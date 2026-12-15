/**
 * The Events module's name — the owner's decision for PR #204: Events / Veranstaltungen / الأحداث.
 *
 * The name has its own bundle key (navigation.events) and every place that names the module reads it: the sidebar
 * tab, the top bar, the page heading and landmark, and the Owner's total. The catalogues' bare "Events" is another
 * word — Vision's match-events tab, the audit trail and the security lanes use it for a happening — so the module
 * never borrows it, and if a catalogue ever translates it, that translation can never be the module's name.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const json = (p: string) => JSON.parse(read(p));
const entries = (c: any) => c.entries || c.strings || c;
const OFFICIAL: Record<string, string> = { 'en-GB': 'Events', 'de-DE': 'Veranstaltungen', ar: 'الأحداث' };

describe('the Events module is named by its own key', () => {
  it('says Events, Veranstaltungen and الأحداث in English, German and Arabic', () => {
    for (const [tag, name] of Object.entries(OFFICIAL)) expect(json(`public/i18n/locales/${tag}.json`).navigation.events).toBe(name);
  });

  it('is named from that key on the tab, in the top bar, in the heading and landmark, and in the Owner’s total', () => {
    const app = read('public/app.js');
    expect(app).toMatch(/slug:\s*'events',\s*\n\s*i18nKey:\s*'navigation\.events'/);
    expect(app).toMatch(/page === 'events'[^\n]*\n[^\n]*I18N\.t\('navigation\.events'\)[^\n]*data-no-i18n/);
    const club = read('public/events/events.js');
    expect(club).toContain('<h1 data-i18n="navigation.events" data-no-i18n>');
    expect(club).toContain('data-i18n-aria="navigation.events"');
    expect(club).not.toMatch(/<h1>Events<\/h1>|aria-label="Events"/);
    const owner = read('public/events/events-control.js');
    expect(owner).toContain('data-i18n="navigation.events" data-no-i18n');
    expect(owner).not.toMatch(/metric\('Events'/);
  });

  it('never lends its name to the catalogues’ bare "Events", the word for a happening elsewhere', () => {
    const dirs = ['public/i18n/catalogue', 'public/system/i18n'];
    for (const dir of dirs) {
      for (const f of fs.readdirSync(path.join(ROOT, dir)).filter((n) => n.endsWith('.json') && !n.startsWith('_'))) {
        const bare = entries(json(`${dir}/${f}`)).Events;
        if (bare == null) continue;
        const tag = f.replace(/\.json$/, '');
        const bundle = fs.existsSync(path.join(ROOT, `public/i18n/locales/${tag}.json`)) ? json(`public/i18n/locales/${tag}.json`).navigation?.events : undefined;
        expect({ file: `${dir}/${f}`, bare }).not.toEqual({ file: `${dir}/${f}`, bare: bundle });
        expect(Object.values(OFFICIAL).filter((n) => n !== 'Events')).not.toContain(bare);
      }
    }
  });

  it('carries the name into the Owner’s and Design System Control’s titles for it', () => {
    const sys = { de: entries(json('public/system/i18n/de.json')), ar: entries(json('public/system/i18n/ar.json')) };
    const ds = { de: entries(json('public/design-system/i18n/de.json')), ar: entries(json('public/design-system/i18n/ar.json')) };
    expect(sys.de['Events Control Center']).toContain('Veranstaltungen');
    expect(sys.ar['Events Control Center']).toContain('الأحداث');
    expect(ds.de['Events design']).toContain('Veranstaltung');
    expect(ds.ar['Events design']).toContain('الأحداث');
    expect(ds.ar['Events Center']).toContain('الأحداث');
  });

  it('names the Events design section the same in the Control Center as in Design System Control', () => {
    expect(read('public/events/events-control.js')).toContain('data-evc-design>Events design</button>');
    for (const tag of ['de', 'ar', 'fr', 'es']) {
      const sys = entries(json(`public/system/i18n/${tag}.json`)), ds = entries(json(`public/design-system/i18n/${tag}.json`));
      expect(sys['Event design']).toBeUndefined();
      expect(sys['Events design']).toBe(ds['Events design']);
    }
  });
});
