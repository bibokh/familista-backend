/**
 * UI quality program, phase 5: touch targets are 44 × 44 on touch layouts (CLAUDE.md; WCAG 2.2 SC 2.5.5).
 *
 * P35 (tools/components/ui-touch-proof.cjs) measured it in a browser at 390 × 844 with touch, on a route of every area:
 * 179 kinds of control (520 targets) were smaller than 44 × 44, most of them the shell on every club page. The fixes are
 * min-width / min-height under (pointer: coarse), in the stylesheet that draws each control, so a mouse layout keeps its
 * density. This pins them in source; P35 keeps proving them in the browser against tools/components/ui-touch-baseline.json,
 * which holds one reasoned exception and may only shrink, and fails a route that scrolls sideways.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** The body of each `@media (pointer: coarse)` block in a stylesheet, comments removed. */
function coarse(file: string): string {
  const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
  const out: string[] = [];
  for (let at = css.indexOf('@media (pointer: coarse)'); at !== -1; at = css.indexOf('@media (pointer: coarse)', at + 1)) {
    if (/^@media \(pointer: coarse\) and/.test(css.slice(at, at + 40))) continue; // the phone header's own block, pinned below
    let depth = 0; let i = css.indexOf('{', at);
    const start = i + 1;
    for (; i < css.length; i += 1) { if (css[i] === '{') depth += 1; else if (css[i] === '}') { depth -= 1; if (!depth) break; } }
    out.push(css.slice(start, i));
  }
  return out.join('\n');
}
/** Every selector in a coarse block that is given a 44px minimum, by axis. */
function sized(file: string) {
  const w = new Set<string>(); const h = new Set<string>();
  for (const m of coarse(file).matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const sels = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    if (/min-width:\s*44px/.test(m[2])) sels.forEach((s) => w.add(s));
    if (/min-height:\s*44px/.test(m[2])) sels.forEach((s) => h.add(s));
    expect([file, m[2].replace(/\s/g, '')]).toEqual([file, expect.stringMatching(/^((min-width|min-height):44px;|flex-shrink:0;)+$/)]);
  }
  return { w, h };
}

const ROOMS: Record<string, { both?: string[]; height: string[] }> = {
  'public/app.css': {
    both: ['.hdr-btn', '.mobile-menu-btn', 'body.club-theme .topbar-menu-btn', '.footer-btn', '.brand-collapse', '.owner-nav-btn', '.trn-bell', '.trnw-btn', '.trn-qa', '.sq-back-btn', '.sqcmp-x'],
    height: ['.topbar-back', '.lang-switch-toggle', '.nav-item', '.ctx-select', '.oh-agent', '.fam-back', '.trn-btn', '.mcc-seg', '.mcx-back', '.fl-tab', '.sq-mbtn',
      '.mcc-sel select', '.tf-teamsel select', '.sqlu-search-input', '.sqtc-tab', '.sqtc-opp-toggle', '.sqcmp-ib', '.sqmd-bench-chip'],
  },
  'public/design-system/design-system.css': { height: ['.ds-btn', '.ds-lang-pick', '.ds-rail-item'] },
  'public/agents-room/agents-room.css': { height: ['.ar-back', '.ar-btn', '.ar-dom', '.ar-tab', '.ar-input', '.ar-view', '.ar-row-open'] },
  'public/infrastructure-city/infrastructure-city.css': { height: ['.ic-lang-pick', '.ic-rail-item', '.ic-building'] },
  'public/algorithms/algorithms.css': { height: ['.al-btn', '.al-lang-pick', '.al-mini', '.al-rail-item'] },
  'public/neural-twin/neural-twin.css': { both: ['.nt-lang', '.nt-ownernav-btn', '.nt-tool', '.nt-twist'], height: ['.nt-btn', '.nt-chip', '.nt-input', '.nt-range', '.nt-row'] },
  'public/system/system.css': { both: ['.sy-icon-btn'], height: ['.sy-btn', '.sy-lang-pick', '.sy-nav-item', '.sy-search input'] },
  'public/familista-vision/familista-vision.css': { both: ['.vx-iconbtn'], height: ['.vx-btn'] },
  'public/architecture-view/architecture-view.css': { both: ['.av-lang', '.av-ownernav-btn', '.av-iconbtn', '.av-seg', '.av-camb', '.av-twist'], height: ['.av-btn', '.av-chip', '.av-input', '.av-node', '.av-band', '.av-link'] },
  'public/ui/fam-owner-home.css': { both: ['.fam-oh'], height: [] },
  'public/product-design/product-design.css': { both: ['.pd-icbtn', '.pd-lang', '.pd-ownernav-btn', '.pd-seg-btn', '.pd-tool'], height: ['.pd-docname', '.pd-swatch'] },
};

describe('a finger can hit every control: 44 × 44 under (pointer: coarse), in the stylesheet that draws it', () => {
  for (const [file, want] of Object.entries(ROOMS)) {
    it(`${file}: each control is 44 tall, and an icon button 44 wide too, with nothing but minimums in the block`, () => {
      const { w, h } = sized(file);
      for (const s of [...(want.both || []), ...want.height]) expect([s, h.has(s)]).toEqual([s, true]);
      for (const s of want.both || []) expect([s, w.has(s)]).toEqual([s, true]);
    });
  }

  it('a phone header holds menu, Back, the club and team pill and the bell at 44 without overlap: Back becomes its arrow, still named', () => {
    const css = read('public/app.css');
    expect(css).toContain(`@media (pointer: coarse) and (max-width:600px){
  .ctx-switcher{ padding-block:0; }
  .topbar-back, body.club-theme .topbar-back{ position:relative; min-width:44px; justify-content:center; padding-inline:0; }
  #topbar-back-label{ position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
}`);
    // The label stays in the accessibility tree (clipped, not display:none), so the button is still named "Back" or "Home".
    expect(read('public/index.html')).toContain('<span id="topbar-back-label" data-i18n="navigation.back">Back</span>');
  });

  it('the shell keeps its controls from being squeezed by flex at phone width', () => {
    expect(coarse('public/app.css')).toMatch(/\.brand-collapse\s*\{\s*min-width:44px;\s*min-height:44px;\s*flex-shrink:0;\s*\}/);
  });
});

describe('P35 proves it in a browser', () => {
  it('runs with the design proof at 390 × 844 with touch, over the same routes as P32 and P34', () => {
    expect(read('tools/components/product-design-browser-proof.cjs')).toContain("if (want('P35')) await proofTouch();");
    const proof = read('tools/components/ui-touch-proof.cjs');
    expect(proof).toContain("{ as, hash: '/#' + slug, wait: false, mobile: !FINE }");
    expect(proof).toContain("const FINE = process.env.P35_FINE === '1';");
    expect(proof).toContain('const MIN = 44;');
    expect(proof).toContain("check('P35 no route scrolls sideways on a touch layout");
    const routes = (src: string) => (src.match(/\['(owner|clubAdmin)', '[a-z-]+'\]/g) || []).sort();
    expect(routes(proof)).toEqual(routes(read('tools/components/ui-focus-proof.cjs')));
    expect(routes(proof)).toHaveLength(21);
  });

  it('holds one exception, with its reason: the Agents Room map nodes, whose agents also open from a 44px row button', () => {
    const base = JSON.parse(read('tools/components/ui-touch-baseline.json'));
    expect(Object.keys(base.entries)).toHaveLength(20);
    const accepted = Object.entries(base.entries as Record<string, Record<string, number[]>>).flatMap(([r, v]) => Object.keys(v).map((k) => `${r}: ${k}`));
    expect(accepted).toEqual(['agents-room: g[button].ar-node']);
    expect(Object.keys(base.reasons)).toEqual(accepted);
    const js = read('public/agents-room/agents-room.js');
    expect(js).toContain("'<td class=\"ar-c-agent\"><button class=\"ar-row-open\" type=\"button\" data-ar-agent=\"' + esc(a.id) + '\">'");
  });
});
