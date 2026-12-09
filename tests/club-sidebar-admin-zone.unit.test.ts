/**
 * The club sidebar's administrative block.
 *
 * People & Access is administration, not club work. It is drawn in the block
 * anchored at the bottom of the sidebar, in the permanent order
 *
 *     People & Access → Settings → the account
 *
 * and stays there however many modules the Club Workspace list grows to,
 * because that list scrolls on its own above the block. Nothing about the
 * route, the capability that gates it or the Club Home module grid changes.
 *
 * These run the real buildWorkspaceSidebar from public/app.js, as
 * navigation-effective-access does, against both slots.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'public', 'app.css'), 'utf8');

type Access = Record<string, boolean>;
const ALL: Access = new Proxy({}, { get: () => true }) as Access;

interface Drawn { main: string[]; admin: string[] | null }

/** Runs buildWorkspaceSidebar with the given capabilities, with or without the admin slot, and an optional extra module. */
function draw(access: Access, opts: { adminSlot?: boolean; extra?: Record<string, unknown> } = {}): Drawn {
  const config = APP.slice(APP.indexOf('var CLUB_NAV_ITEMS = ['), APP.indexOf('(function () {\n  function _boot()'));
  const accessFn = APP.slice(APP.indexOf('function _access(capability)'), APP.indexOf('function buildWorkspaceSidebar'));
  const slot = (): { html: string; innerHTML: string } => {
    const s = { html: '', set innerHTML(v: string) { s.html = v; }, get innerHTML() { return s.html; } };
    return s;
  };
  const main = slot();
  const admin = opts.adminSlot === false ? null : slot();
  const doc = {
    getElementById: (id: string) => (id === 'workspace-nav-items' ? main : id === 'workspace-admin-items' ? admin : null),
    querySelectorAll: () => [] as unknown[],
    addEventListener: () => {},
    readyState: 'complete',
    body: null,
  };
  const St = { context: { effectiveAccess: access } };
  // eslint-disable-next-line no-new-func
  const fn = new Function('document', 'window', 'State', 't', 'EXTRA',
    `${accessFn}\n${config}\nif (EXTRA) CLUB_NAV_ITEMS.push(EXTRA);\nreturn buildWorkspaceSidebar;`);
  fn(doc, { State: St }, St, (k: string) => k, opts.extra || null)();
  const slugs = (h: string) => [...h.matchAll(/data-nav="([^"]+)"/g)].map((m) => m[1]);
  return { main: slugs(main.html), admin: admin ? slugs(admin.html) : null };
}

describe('the club sidebar draws People & Access in its administrative block', () => {
  it('is in the anchored block, and not in the Club Workspace list', () => {
    const d = draw(ALL);
    expect(d.admin).toEqual(['people-access']);
    expect(d.main).not.toContain('people-access');
    expect(d.main[0]).toBe('club-home');
  });

  it('is gated by the same capability: a member who may not manage people gets an empty block', () => {
    const d = draw({ canAccessTeamWorkspace: true, canManagePeople: false });
    expect(d.admin).toEqual([]);
    expect(d.main).not.toContain('people-access');
  });

  it('stays in the block when a module is added to the workspace later, whatever its order', () => {
    const d = draw(ALL, { extra: { slug: 'future-module', label: 'Future', svgPath: 'M0 0', enabled: true, order: 99 } });
    expect(d.admin).toEqual(['people-access']);
    expect(d.main[d.main.length - 1]).toBe('future-module');
  });

  it('is still drawn, last in the list, on a page that has no administrative block', () => {
    const d = draw(ALL, { adminSlot: false });
    expect(d.main[d.main.length - 1]).toBe('people-access');
  });

  it('keeps its route and its capability', () => {
    const entry = APP.slice(APP.indexOf("slug:    'people-access',"), APP.indexOf("requires: 'canManagePeople',") + 40);
    expect(entry).toContain("zone:    'admin',");
    expect(entry).toContain("requires: 'canManagePeople',");
    // The route is the slug; the router and the redirect guard still name it.
    expect(APP).toContain("'people-access':               renderPeopleAccessHTML,");
  });

  it('leaves the Club Home module grid as it was: it reads every module, whatever its zone', () => {
    const widget = APP.slice(APP.indexOf('function renderWidget_clubModules'), APP.indexOf('function renderWidget_clubModules') + 600);
    expect(widget).not.toContain('zone');
  });
});

describe('the block itself', () => {
  // The sidebar's own nav closes after the Club Workspace slot; the block follows it, inside the aside.
  const listAt = HTML.indexOf('id="workspace-nav-items"');
  const navEnd = HTML.indexOf('</nav>', listAt);
  const aside = HTML.slice(navEnd, HTML.indexOf('</aside>', navEnd));

  it('sits outside the scrolling nav, in the order People & Access, Settings, the account', () => {
    const admin = aside.indexOf('id="workspace-admin-items"');
    const settings = aside.indexOf('id="nav-settings"');
    const footer = aside.indexOf('class="sidebar-footer"');
    expect(admin).toBeGreaterThan(aside.indexOf('class="sidebar-settings"'));
    expect(settings).toBeGreaterThan(admin);
    expect(footer).toBeGreaterThan(settings);
    // and the Club Workspace list is inside that nav, above the block, with nothing else between them
    expect(listAt).toBeGreaterThan(0);
    expect(HTML.slice(listAt, navEnd)).not.toContain('sidebar-settings');
    expect(aside).not.toContain('<nav');
  });

  it('is anchored while the list above scrolls on its own', () => {
    expect(CSS).toMatch(/\.sidebar-nav\{flex:1;overflow-y:auto;/);
    expect(CSS).toMatch(/\.sidebar-settings\{\s*flex-shrink:0;/);
  });

  it('reaches the bottom of the screen in the phone drawer', () => {
    // top and bottom size the drawer; the base rule's 100vh would push the account below the screen.
    expect(CSS).toMatch(/position: fixed; top: var\(--topbar-h\); bottom: 0; left: 0; z-index: 70; height: auto;/);
  });

  it('marks the active item on the reading side in both directions', () => {
    expect(CSS).toMatch(/\.nav-item\.active::before\{\s*content:'';position:absolute;inset-inline-start:-1px;/);
  });
});
