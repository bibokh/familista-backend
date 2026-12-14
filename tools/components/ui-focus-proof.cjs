/**
 * P34 — visible keyboard focus (WCAG 2.2 SC 2.4.7), measured in a real browser on the compiled application.
 *
 * For a route of every area it walks the page with the Tab key, as a keyboard reader does, and for each control it
 * reaches it photographs the control focused and then not focused. If the two pictures are the same pixels, the reader
 * cannot see where they are: that control has no visible focus indicator. Pixels, not styles, so a ring drawn by a
 * descendant, a pseudo-element or an SVG stroke counts, and a style that changes nothing visible does not.
 *
 * Controls of one kind (tag, role and classes) share their styles, so each kind is photographed once per route. Only
 * what Tab reaches is measured: a heading or a page region that takes focus from a script (tabindex="-1") is not a
 * control and is not asked for a ring.
 *
 * A pair of pictures counts only if both are of the same control in the same place, focused and showing focus in the
 * first and with nothing focused in the second, each taken after a rendering update. A live screen can replace or move
 * the control while it is photographed (Infrastructure City repaints its plan on every health frame); such a pair is
 * spoiled, not evidence either way, and the control is photographed again at once. A kind spoiled TRIES times running is
 * reported as never measured, and fails the proof. On Infrastructure City a health frame is also landed on purpose
 * while a building holds focus: the same building must hold it afterwards, still showing it.
 *
 * It also counts what a keyboard can never reach: a visible element wired for a pointer (data-page, data-action or an
 * onclick attribute) that is not itself focusable and sits inside nothing focusable (WCAG 2.1.1). On a club route the
 * workspace sidebar must be among the stops.
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P34). Report: <output-dir>/p34-focus-report.json.
 * P34_ROUTES=a,b limits the routes; P34_WRITE_BASELINE=1 records the accepted state in tools/components/ui-focus-baseline.json.
 */
'use strict';

const ROUTES = [
  ['owner', 'owner-home'], ['owner', 'clubs'], ['owner', 'design-system'], ['owner', 'agents-room'], ['owner', 'infrastructure-city'],
  ['owner', 'algorithms'], ['owner', 'neural-twin'], ['owner', 'architecture'], ['owner', 'system'], ['owner', 'familista-vision'], ['owner', 'product-design'],
  ['clubAdmin', 'club-home'], ['clubAdmin', 'squad'], ['clubAdmin', 'training'], ['clubAdmin', 'academy'],
  ['clubAdmin', 'video-intelligence'], ['clubAdmin', 'match-center'], ['clubAdmin', 'familista-league'], ['clubAdmin', 'transfers'],
  ['clubAdmin', 'club-design'], ['clubAdmin', 'people-access'],
];
const MAX_TABS = Number(process.env.P34_MAX_TABS || 120);
const TRIES = 3; // pictures of one kind of control spoiled by a repaint before it is reported as never measured

/** One control as the proof needs it: where it is, and whether it holds focus and shows it. Runs in the page. */
function look(el) {
  const r = el.getBoundingClientRect();
  const a = document.activeElement;
  const cs = getComputedStyle(el);
  return { box: [r.left, r.top, r.width, r.height], connected: el.isConnected, focused: a === el, visible: el.matches(':focus-visible'),
    elsewhere: !!a && a !== el && a !== document.body && a !== document.documentElement,
    outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineOffset, shadow: cs.boxShadow };
}
const sameBox = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 0.5);

module.exports = async function p34(H) {
  const { open, check, OUT, ROOT } = H;
  const fs = require('fs');
  const path = require('path');
  const only = process.env.P34_ROUTES ? new Set(process.env.P34_ROUTES.split(',')) : null;
  const report = { generatedAt: new Date().toISOString(), entries: [] };

  for (const [as, slug] of ROUTES) {
    if (only && !only.has(slug)) continue;
    const { ctx, page } = await open({ width: 1440, height: 900 }, 'en-GB', { as, hash: '/#' + slug, wait: false });
    const entry = { key: slug, as, slug, reached: 0, kinds: 0, invisible: [], navStops: 0, pointerOnly: [] };
    const painted = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    try {
      await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
      await page.waitForTimeout(900);
      await page.mouse.move(0, 0);
      const seen = new Set();
      const tries = new Map();
      let first = null;
      let again = false; // re-read the control that holds focus now, without pressing Tab: a measurement was spoiled under it
      for (let tabs = 0; tabs < MAX_TABS;) {
        if (!again) { await page.keyboard.press('Tab'); tabs += 1; }
        const retry = again;
        again = false;
        const info = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body || el === document.documentElement) return null;
          const r = el.getBoundingClientRect();
          const cls = (typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '')).split(/\s+/)
            .filter((c) => c && !/^(is-|active|on|open|sel|selected|current)/.test(c)).sort().join('.');
          const kind = el.tagName.toLowerCase() + (el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : '') + (cls ? '.' + cls : '');
          const path = [];
          for (let n = el; n && n.nodeType === 1 && path.length < 4; n = n.parentElement) {
            path.unshift(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (n.classList && n.classList[0] ? '.' + n.classList[0] : ''));
          }
          if (!el.__p34) el.__p34 = Math.random().toString(36).slice(2);
          return { id: el.__p34, kind, where: path.join(' > '), name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40),
            box: [r.left, r.top, r.width, r.height], vw: innerWidth, vh: innerHeight, inFrame: el.ownerDocument !== document };
        });
        if (!info) continue;
        if (!retry) {
          if (first === info.id) break; // came round again
          if (!first) first = info.id;
          entry.reached += 1;
          if (/\.nav-item(\.|$)/.test(info.kind)) entry.navStops += 1;
        }
        if (seen.has(info.kind)) continue;
        seen.add(info.kind);
        const handle = await page.evaluateHandle(() => document.activeElement);
        // Two pictures prove something only if they are of the same control, in the same place, focused in the first and
        // with nothing focused in the second. A live screen can replace or move the control while it is photographed
        // (Infrastructure City repaints its plan on every health frame): that pair is spoiled, it is not evidence of a
        // missing ring, and the control is photographed again.
        await page.waitForTimeout(220);
        await painted(); // the focus style has been through a rendering update
        const state = await handle.evaluate(look);
        const [x, y, w, h] = state.box;
        if (state.connected && state.focused && (w < 1 || h < 1 || x + w < 0 || y + h < 0 || x > info.vw || y > info.vh)) { await handle.dispose(); continue; } // not on screen: nothing to see
        const pad = 14; // a ring may be drawn on the control's own bar or field, a few pixels out
        const clip = { x: Math.max(0, x - pad), y: Math.max(0, y - pad) };
        clip.width = Math.min(info.vw, x + w + pad) - clip.x;
        clip.height = Math.min(info.vh, y + h + pad) - clip.y;
        let spoiled = !state.connected || !state.focused || !state.visible ? 'before the focused picture' : '';
        if (!spoiled && (clip.width < 1 || clip.height < 1)) { await handle.dispose(); continue; }
        let on = null;
        let off = null;
        if (!spoiled) {
          on = await page.screenshot({ clip, animations: 'disabled' });
          const now = await handle.evaluate(look);
          if (!now.connected || !now.focused || !now.visible || !sameBox(now.box, state.box)) spoiled = 'during the focused picture';
        }
        if (!spoiled) {
          await handle.evaluate((el) => el.blur());
          await page.waitForTimeout(220);
          await painted();
          off = await page.screenshot({ clip, animations: 'disabled' });
          const now = await handle.evaluate(look);
          if (!now.connected || now.focused || now.elsewhere) spoiled = 'during the unfocused picture';
        }
        await handle.evaluate((el) => { if (el.isConnected) el.focus(); }); // back where the keyboard was, for the next Tab
        await handle.dispose();
        if (spoiled) {
          entry.unsteady = (entry.unsteady || 0) + 1;
          (entry.spoiled = entry.spoiled || []).push(info.kind + ', ' + spoiled);
          const n = (tries.get(info.kind) || 0) + 1;
          tries.set(info.kind, n);
          if (n < TRIES) { seen.delete(info.kind); again = true; } // the same control, or what replaced it, at once
          else (entry.unmeasured = entry.unmeasured || []).push({ kind: info.kind, where: info.where, name: info.name, spoiled });
          continue;
        }
        entry.kinds += 1;
        if (on.equals(off)) {
          entry.invisible.push({ kind: info.kind, where: info.where, name: info.name, outline: state.outline, shadow: state.shadow });
          fs.writeFileSync(path.join(OUT, `p34-${slug}-${entry.invisible.length}.png`), on);
        }
      }
      entry.navVisible = await page.evaluate(() => [...document.querySelectorAll('.nav-item')].filter((n) => n.getClientRects().length > 0).length);
      entry.pointerOnly = await page.evaluate(() => {
        const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
        const kinds = new Set();
        for (const e of document.querySelectorAll('[data-page], [data-action], [onclick]')) {
          if (!e.getClientRects().length || e.closest(FOCUSABLE) || e.closest('[aria-hidden="true"], [inert]')) continue;
          if (e.querySelector(FOCUSABLE)) continue; // reachable through the control it holds (a click there reaches the hook)
          const cs = getComputedStyle(e);
          if (cs.visibility === 'hidden' || cs.pointerEvents === 'none') continue;
          const cls = (typeof e.className === 'string' ? e.className : '').split(/\s+/).filter((c) => c && !/^(is-|active|on|open|sel)/.test(c)).sort().join('.');
          kinds.add(e.tagName.toLowerCase() + (cls ? '.' + cls : '') + (e.dataset.action ? '[data-action=' + e.dataset.action + ']' : e.dataset.page ? '[data-page]' : '[onclick]'));
        }
        return [...kinds].sort();
      });
      // Infrastructure City repaints its plan on every health frame (INFRA_STREAM_MS, 15 s). A reader on a building must
      // still be on it afterwards, with the ring showing: when the repaint dropped focus, a keyboard user was sent back to
      // the start of the page every fifteen seconds. The frame is landed on purpose rather than waited for, and the old
      // building must be gone after it, or the check would prove nothing.
      if (slug === 'infrastructure-city') {
        entry.liveFrame = await page.evaluate(() => {
          const b = document.querySelector('#ic-body button.ic-building[data-ic-component]');
          const T = window.__IC_TEST__;
          if (!b || !T || typeof T.healthFrame !== 'function') return { ready: false };
          b.focus();
          const id = b.getAttribute('data-ic-component');
          const before = document.activeElement === b && b.matches(':focus-visible');
          T.healthFrame();
          const a = document.activeElement;
          return { ready: true, id, before, replaced: !b.isConnected,
            same: !!a && a !== b && a.matches('button.ic-building') && a.getAttribute('data-ic-component') === id,
            visible: !!a && a.matches(':focus-visible') };
        });
      }
    } catch (e) {
      entry.failed = String(e && e.message || e).slice(0, 200);
    } finally { await ctx.close(); }
    report.entries.push(entry);
  }
  report.totals = {
    routes: report.entries.length,
    reached: report.entries.reduce((n, e) => n + e.reached, 0),
    kinds: report.entries.reduce((n, e) => n + e.kinds, 0),
    invisible: report.entries.reduce((n, e) => n + e.invisible.length, 0),
    pointerOnly: report.entries.reduce((n, e) => n + e.pointerOnly.length, 0),
    spoiled: report.entries.reduce((n, e) => n + (e.unsteady || 0), 0),
    unmeasured: report.entries.reduce((n, e) => n + (e.unmeasured || []).length, 0),
    failed: report.entries.filter((e) => e.failed).length,
  };
  fs.writeFileSync(path.join(OUT, 'p34-focus-report.json'), JSON.stringify(report, null, 2));

  const basePath = path.join(ROOT, 'tools/components/ui-focus-baseline.json');
  if (process.env.P34_WRITE_BASELINE === '1') {
    const base = { note: 'P34 accepted state, per route: the kinds of control a keyboard reaches with no visible focus, and the kinds a keyboard cannot reach. Each list may only shrink.', entries: {} };
    for (const e of report.entries) if (!e.failed) base.entries[e.key] = { invisible: e.invisible.map((x) => x.kind).sort(), pointerOnly: e.pointerOnly };
    fs.writeFileSync(basePath, JSON.stringify(base, null, 2) + '\n');
    check('P34 baseline written', true, report.totals);
    return;
  }
  check('P34 every audited route opened and a keyboard reached its controls',
    report.totals.failed === 0 && report.entries.every((e) => e.reached > 0), report.entries.filter((e) => e.failed || !e.reached).map((e) => e.key));
  const base = fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')).entries : {};
  const worse = [];
  const unreachable = [];
  for (const e of report.entries) {
    const b = base[e.key] || { invisible: [], pointerOnly: [] };
    const allowed = new Set(b.invisible);
    for (const x of e.invisible) if (!allowed.has(x.kind)) worse.push(`${e.key}: ${x.kind} (${x.where}) "${x.name}"`);
    const known = new Set(b.pointerOnly);
    for (const k of e.pointerOnly) if (!known.has(k)) unreachable.push(`${e.key}: ${k}`);
  }
  check('P34 every control a keyboard reaches shows where focus is (no kind outside the accepted baseline)', worse.length === 0, worse.slice(0, 30));
  const unmeasured = report.entries.flatMap((e) => (e.unmeasured || []).map((x) => `${e.key}: ${x.kind} (${x.where}) "${x.name}", spoiled ${x.spoiled}`));
  check(`P34 every kind of control a keyboard reaches was photographed: none was repainted under the keyboard ${TRIES} times running`,
    unmeasured.length === 0, unmeasured.slice(0, 30));
  const city = report.entries.find((e) => e.key === 'infrastructure-city' && !e.failed);
  if (city) {
    const f = city.liveFrame || {};
    check('P34 a health frame repaints Infrastructure City under the keyboard, and focus stays on the same building, still showing',
      !!(f.ready && f.before && f.replaced && f.same && f.visible), f);
  }
  check('P34 no new pointer-only control: everything wired for a click is reachable by keyboard, or already in the baseline', unreachable.length === 0, unreachable.slice(0, 30));
  const withNav = report.entries.filter((e) => e.navVisible > 0);
  check('P34 a keyboard reaches every sidebar item it can see, on every route that shows the sidebar',
    withNav.every((e) => e.navStops >= e.navVisible), withNav.map((e) => [e.key, e.navStops, e.navVisible]));
};
