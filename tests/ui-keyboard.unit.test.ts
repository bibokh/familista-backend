/**
 * UI quality program, phase 3: what a keyboard can reach, and seeing where it is.
 *
 * P34 (tools/components/ui-focus-proof.cjs) measured it in a browser, on a route of every area: the club workspace
 * sidebar could not be reached at all (WCAG 2.1.1, Level A: a <div> with a click handler), five kinds of control could
 * be reached but not seen (2.4.7), the Vision pitch view was a 19px sliver, and the app's destructive button read under
 * 4.5:1 (1.4.3). This pins the fixes in source; P34 keeps proving them in the browser against
 * tools/components/ui-focus-baseline.json, which is empty and may only stay so.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const APP = read('public/app.js');
const CSS = read('public/app.css');
const INDEX = read('public/index.html');

/** WCAG relative luminance and contrast, to check the colours themselves rather than trust a comment. */
function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function contrast(a: string, b: string): number { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }
function over(fg: string, alpha: number, bg: string): string {
  const f = [1, 3, 5].map((i) => parseInt(fg.slice(i, i + 2), 16));
  const b = [1, 3, 5].map((i) => parseInt(bg.slice(i, i + 2), 16));
  return '#' + f.map((v, i) => Math.round(alpha * v + (1 - alpha) * b[i]).toString(16).padStart(2, '0')).join('');
}

describe('a keyboard reaches the workspace: sidebar, brand and cards are links and buttons', () => {
  it('draws every sidebar item as a focusable link, in the builder and in the page', () => {
    expect(APP).toContain("'<div class=\"nav-item nav-item--workspace\" role=\"link\" tabindex=\"0\" data-key-activate data-nav=\"' + n.slug");
    const items = INDEX.match(/<div class="nav-item [^"]*"[^>]*>/g) || [];
    expect(items.length).toBeGreaterThan(0);
    for (const tag of items) expect([tag, /role="link" tabindex="0" data-key-activate/.test(tag)]).toEqual([tag, true]);
  });

  it('activates an opted-in control on Enter or Space by clicking it, so every pointer listener runs the same', () => {
    expect(APP).toMatch(/document\.addEventListener\('keydown', function \(e\) \{\n {2}if \(\(e\.key !== 'Enter' && e\.key !== ' '\) \|\| e\.defaultPrevented \|\| e\.altKey \|\| e\.ctrlKey \|\| e\.metaKey\) return;\n {2}var t = e\.target;\n {2}if \(!t \|\| !t\.hasAttribute \|\| !t\.hasAttribute\('data-key-activate'\)\) return;\n {2}e\.preventDefault\(\);\n {2}t\.click\(\);\n\}\);/);
  });

  it('marks the open page with aria-current whenever navigation sets the active item', () => {
    expect(APP).toMatch(/if \(ni\) ni\.classList\.add\('active'\);\n {2}\}\n {2}_navCurrentSync\(\);/);
    expect(APP).toContain("if (n.classList.contains('active')) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');");
  });

  it('keeps a collapsed item named: the label is hidden visually, not removed', () => {
    expect(CSS).toContain('.sidebar.collapsed .nav-label{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}');
    expect(CSS).not.toMatch(/\.sidebar\.collapsed \.nav-label,[^{]*\{display:none;\}/);
  });

  it('names the collapse button through the bundle and says whether the navigation is open', () => {
    expect(INDEX).toContain('<button class="brand-collapse" type="button" aria-label="Toggle navigation" data-i18n-aria="common.toggleNavigation" aria-controls="sidebar" aria-expanded="true">');
    expect(APP).toContain("document.querySelector('.brand-collapse').setAttribute('aria-expanded', State.sidebarCollapsed ? 'false' : 'true');");
    for (const f of fs.readdirSync(path.join(ROOT, 'public/i18n/locales')).filter((x) => x.endsWith('.json'))) {
      const b = JSON.parse(read('public/i18n/locales/' + f));
      expect([f, typeof (b.common && b.common.toggleNavigation)]).toEqual([f, 'string']);
    }
  });

  it('makes the top-bar brand a link named by what it shows, and steps it out at phone width over the club theme too', () => {
    expect(INDEX).toContain('<a class="topbar-brand" role="link" tabindex="0" data-key-activate data-page="owner-home" data-action="navTo">');
    expect(INDEX).not.toContain('aria-label="Go to Owner Home"');
    expect(CSS).toContain('@media (max-width:600px){ .header-left .topbar-brand, body.club-theme .header-left .topbar-brand{display:none;} }');
  });

  it('makes the Squad hub cards buttons', () => {
    expect(APP).toContain("'<div class=\"sqf-card sqf-card--' + c.id + '\" role=\"button\" tabindex=\"0\" data-key-activate ' + open");
  });
});

describe('a keyboard sees where it is: each fixed ring, with each surface’s own colour', () => {
  it('rings the shell controls in the shell’s green, and in gold under the club theme', () => {
    for (const sel of ['.nav-item:focus-visible{outline:2px solid var(--green);outline-offset:-2px;}', 'body.club-theme .nav-item:focus-visible{outline-color:var(--gold-400);}',
      '.ctx-select:focus-visible{outline:2px solid var(--green);outline-offset:1px;}', 'body.club-theme .ctx-select:focus-visible{outline-color:var(--gold-400);}',
      '.topbar-brand:focus-visible{outline:2px solid var(--green);outline-offset:2px;border-radius:8px;}', '.sqf-card:focus-visible{outline:2px solid var(--gold-400);outline-offset:2px;}']) {
      expect([sel, CSS.includes(sel)]).toEqual([sel, true]);
    }
  });

  it('rings the System search bar that holds the field', () => {
    expect(read('public/system/system.css')).toContain('.sy-search:focus-within { outline: 2px solid var(--sy-accent); outline-offset: 1px; }');
  });

  it('draws the ring inside a control a scroller would clip, with a selector strong enough to win', () => {
    // The Neural Twin list carries `.nt-seg button` (0,2,1); Vision's ring is set under #pg-familista-vision (1,1,0).
    expect(read('public/neural-twin/neural-twin.css')).toContain('.nt-work > .nt-inspector:focus-visible { outline-offset: -3px; }');
    expect(read('public/familista-vision/familista-vision.css')).toContain('#pg-familista-vision .vx-layer:focus-visible, .vx-drawer .vx-layer:focus-visible { outline-offset: -2px; }');
  });

  it('gives the Vision pitch view room in its rail, and lets the rail scroll instead of crushing it', () => {
    const vx = read('public/familista-vision/familista-vision.css');
    expect(vx).toMatch(/\.vx-ga-rail {2}\{ grid-area: rail; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: var\(--v-2\);\n {2}overflow-y: auto; scrollbar-gutter: stable; \}/);
    expect(vx).toContain('.vx-ga-rail > :last-child { flex: 1 0 auto; min-height: 240px; }');
  });
});

describe('the destructive button reads at 4.5:1 or better on its own tint, in both themes', () => {
  it('mixes the theme red toward the theme text colour, with no new raw colour (the old red stays as the fallback)', () => {
    expect(CSS).toContain('.btn-danger{background:var(--red-bg);color:var(--red);color:color-mix(in srgb,var(--red) 60%,var(--tx));border:1px solid rgba(220,38,38,.2);}');
  });

  it('measures: every dark surface and the light card, under the 9% red tint', () => {
    const red = '#DC2626';
    for (const bg of ['#09090B', '#0F0F12', '#111115', '#141418', '#18181B']) {
      expect([bg, contrast(over(red, 0.6, '#FAFAFA'), over(red, 0.09, bg)) >= 4.5]).toEqual([bg, true]);
    }
    expect(contrast(over(red, 0.6, '#09090B'), over(red, 0.09, '#FFFFFF'))).toBeGreaterThanOrEqual(4.5);
    // and the old colour did not:
    expect(contrast('#DC2626', over('#DC2626', 0.09, '#111115'))).toBeLessThan(4.5);
  });
});

describe('P34 proves it in a browser', () => {
  it('runs with the design proof, over a route of every area, against a baseline that is empty', () => {
    expect(read('tools/components/product-design-browser-proof.cjs')).toContain("if (want('P34')) await proofFocus();");
    const proof = read('tools/components/ui-focus-proof.cjs');
    expect(proof).toContain('on = await page.screenshot({ clip, animations: \'disabled\' });');
    expect(proof).toContain('off = await page.screenshot({ clip, animations: \'disabled\' });');
    expect(proof).toContain('if (on.equals(off)) {');
    // A pair counts only if the control was focused and showing it, unmoved, through the first picture, and nothing held
    // focus through the second; a spoiled pair is photographed again, and a kind spoiled every time fails the proof.
    expect(proof).toContain("if (!now.connected || !now.focused || !now.visible || !sameBox(now.box, state.box)) spoiled = 'during the focused picture';");
    expect(proof).toContain("if (!now.connected || now.focused || now.elsewhere) spoiled = 'during the unfocused picture';");
    expect(proof).toMatch(/check\(`P34 every kind of control a keyboard reaches was photographed[^`]*`,\s*unmeasured\.length === 0/);
    const base = JSON.parse(read('tools/components/ui-focus-baseline.json')).entries;
    expect(Object.keys(base).length).toBeGreaterThanOrEqual(19);
    for (const [k, v] of Object.entries(base) as [string, { invisible: string[]; pointerOnly: string[] }][]) {
      expect([k, v.invisible, v.pointerOnly]).toEqual([k, [], []]);
    }
  });
});
