/**
 * P35 — touch targets on a touch layout (CLAUDE.md: "Touch targets are 44 × 44 on touch layouts"; WCAG 2.2 SC 2.5.5,
 * with 2.5.8's 24 × 24 as the floor axe already checks in P32), measured in a real browser on the compiled application.
 *
 * For a route of every area it opens the page at 390 × 844 with a touch screen, as a phone does, and measures every
 * control a finger can reach: what it is (tag, role and classes, so one kind is one finding however often it repeats),
 * and the size of the box a tap lands on. A control is a target when it is on screen or can be scrolled to, is not
 * hidden or disabled, and is not a link inside a sentence (2.5.5's inline exception: a sentence cannot grow to 44px).
 *
 * The accepted state is tools/components/ui-touch-baseline.json: per route, the kinds below 44 × 44. A kind may leave
 * that list and never join it, and no kind already on it may shrink below the size recorded there.
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P35). Report: <output-dir>/p35-touch-report.json.
 * P35_ROUTES=a,b limits the routes; P35_WRITE_BASELINE=1 records the accepted state; P35_SHOTS=1 saves each route's screen.
 */
'use strict';

const ROUTES = [
  ['owner', 'owner-home'], ['owner', 'clubs'], ['owner', 'design-system'], ['owner', 'agents-room'], ['owner', 'infrastructure-city'],
  ['owner', 'algorithms'], ['owner', 'neural-twin'], ['owner', 'architecture'], ['owner', 'system'], ['owner', 'familista-vision'], ['owner', 'product-design'],
  ['clubAdmin', 'club-home'], ['clubAdmin', 'squad'], ['clubAdmin', 'training'], ['clubAdmin', 'academy'],
  ['clubAdmin', 'video-intelligence'], ['clubAdmin', 'match-center'], ['clubAdmin', 'familista-league'], ['clubAdmin', 'transfers'],
  ['clubAdmin', 'club-design'], ['clubAdmin', 'people-access'],
];
const MIN = 44;
// P35_FINE=1 opens the same pages with a mouse (pointer: fine), for a before/after picture of a coarse-only change. No checks.
const FINE = process.env.P35_FINE === '1';

/** In the page: every touch target's kind and box. Kept self-contained: it is serialised into the browser. */
function measureTargets() {
  const SEL = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"],'
    + ' [role="checkbox"], [role="radio"], [role="switch"], [role="menuitem"], [role="option"], [tabindex]:not([tabindex="-1"]), [data-key-activate]';
  const out = new Map();
  for (const el of document.querySelectorAll(SEL)) {
    if (el.closest('[aria-hidden="true"], [inert], [hidden]') || el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.pointerEvents === 'none' || Number(cs.opacity) === 0) continue;
    // A region that takes a tab stop to be scrolled or read (phase 1: a scroller holding nothing focusable; a status
    // strip) is not a tap target: focusable by tabindex alone, with no control's role and no pointer hook.
    const CONTROL_ROLE = /^(button|link|tab|checkbox|radio|switch|menuitem|option)$/;
    if (el.matches('[tabindex]') && !el.matches('a[href], button, input, select, textarea, summary, [data-key-activate], [data-action], [data-page], [onclick]')
      && !CONTROL_ROLE.test(el.getAttribute('role') || '')) continue;
    // A link inside a sentence: an inline anchor whose block says more than the link.
    if (el.tagName === 'A' && cs.display === 'inline') {
      const block = el.parentElement && el.parentElement.closest('p, li, td, dd, span, div');
      if (block && (block.textContent || '').trim().length > (el.textContent || '').trim().length + 8) continue;
    }
    // A native control drawn inside its own label: the label is the target (a checkbox in a .switch, a radio in a chip).
    let box = r;
    const lab = (el.matches('input[type="checkbox"], input[type="radio"]') && el.closest('label')) || null;
    if (lab) box = lab.getBoundingClientRect();
    const cls = (typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '')).split(/\s+/)
      .filter((c) => c && !c.includes('--') && !/^(is-|active|on|open|sel|selected|current)/.test(c)).sort().slice(0, 4).join('.'); // a modifier (state, size, lifecycle) is the same kind
    const kind = el.tagName.toLowerCase() + (el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : '')
      + (el.type && el.tagName === 'INPUT' ? '[type=' + el.type + ']' : '') + (cls ? '.' + cls : '');
    const w = Math.round(box.width), h = Math.round(box.height);
    const prev = out.get(kind);
    if (!prev) {
      const path = [];
      for (let n = el; n && n.nodeType === 1 && path.length < 3; n = n.parentElement) path.unshift(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (n.classList && n.classList[0] ? '.' + n.classList[0] : ''));
      out.set(kind, { kind, count: 1, w, h, where: path.join(' > '), name: (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 30) });
    } else {
      prev.count += 1;
      if (Math.min(w, h) < Math.min(prev.w, prev.h)) Object.assign(prev, { w, h });
    }
  }
  return [...out.values()];
}

module.exports = async function p35(H) {
  const { open, check, OUT, ROOT } = H;
  const fs = require('fs');
  const path = require('path');
  const only = process.env.P35_ROUTES ? new Set(process.env.P35_ROUTES.split(',')) : null;
  const report = { generatedAt: new Date().toISOString(), viewport: [390, 844], min: MIN, entries: [] };

  for (const [as, slug] of ROUTES) {
    if (only && !only.has(slug)) continue;
    const { ctx, page } = await open({ width: 390, height: 844 }, 'en-GB', { as, hash: '/#' + slug, wait: false, mobile: !FINE });
    const entry = { key: slug, as, slug, targets: 0, kinds: 0, small: [] };
    try {
      await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
      await page.waitForTimeout(900);
      const kinds = await page.evaluate(measureTargets);
      entry.overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - innerWidth));
      if (process.env.P35_SHOTS === '1') await page.screenshot({ path: path.join(OUT, `p35-${slug}.png`), animations: 'disabled' });
      entry.kinds = kinds.length;
      entry.targets = kinds.reduce((n, k) => n + k.count, 0);
      entry.small = kinds.filter((k) => k.w < MIN || k.h < MIN).sort((a, b) => a.kind.localeCompare(b.kind));
    } catch (e) {
      entry.failed = String(e && e.message || e).slice(0, 200);
    } finally { await ctx.close(); }
    report.entries.push(entry);
  }
  report.totals = {
    routes: report.entries.length,
    targets: report.entries.reduce((n, e) => n + e.targets, 0),
    kinds: report.entries.reduce((n, e) => n + e.kinds, 0),
    smallKinds: report.entries.reduce((n, e) => n + e.small.length, 0),
    smallTargets: report.entries.reduce((n, e) => n + e.small.reduce((m, k) => m + k.count, 0), 0),
    failed: report.entries.filter((e) => e.failed).length,
  };
  fs.writeFileSync(path.join(OUT, 'p35-touch-report.json'), JSON.stringify(report, null, 2));

  if (FINE) { check('P35 pictures taken with a mouse (no checks in this mode)', true, report.totals); return; }
  const basePath = path.join(ROOT, 'tools/components/ui-touch-baseline.json');
  if (process.env.P35_WRITE_BASELINE === '1') {
    const prev = fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')) : {};
    const base = { note: 'P35 accepted state at 390 × 844 with touch, per route: each kind of control smaller than 44 × 44, with its smallest measured box [width, height]. A kind may leave a list and never join one, and may not shrink below the box recorded.', reasons: prev.reasons || {}, entries: {} };
    for (const e of report.entries) if (!e.failed) base.entries[e.key] = Object.fromEntries(e.small.map((k) => [k.kind, [k.w, k.h]]));
    fs.writeFileSync(basePath, JSON.stringify(base, null, 2) + '\n');
    check('P35 baseline written', true, report.totals);
    return;
  }
  check('P35 every audited route opened at 390 with touch, and its targets were measured',
    report.totals.failed === 0 && report.entries.every((e) => e.targets > 0), report.entries.filter((e) => e.failed || !e.targets).map((e) => e.key));
  const base = fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')).entries : {};
  const fresh = [];
  const shrunk = [];
  for (const e of report.entries) {
    const b = base[e.key] || {};
    for (const k of e.small) {
      if (!(k.kind in b)) fresh.push(`${e.key}: ${k.kind} ${k.w}×${k.h} (${k.where}) "${k.name}"`);
      else if (Math.min(k.w, k.h) < Math.min(b[k.kind][0], b[k.kind][1])) shrunk.push(`${e.key}: ${k.kind} ${k.w}×${k.h}, was ${b[k.kind].join('×')}`);
    }
  }
  check('P35 no kind of control joins the under-44 list: every new target on a touch layout is 44 × 44', fresh.length === 0, fresh.slice(0, 30));
  check('P35 no accepted small target got smaller', shrunk.length === 0, shrunk.slice(0, 30));
  check('P35 no route scrolls sideways on a touch layout (a bigger target may not push the page wider)',
    report.entries.every((e) => !e.overflow), report.entries.filter((e) => e.overflow).map((e) => [e.key, e.overflow]));
};
