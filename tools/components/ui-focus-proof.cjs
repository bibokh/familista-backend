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

/**
 * Photograph the focused control, then the same control not focused, and say whether the two differ.
 *
 * `unsteady` means the page replaced or moved the control while it was being photographed, so the two pictures are not
 * of one control in two states and prove nothing either way. `hooks.beforeOn` runs between the focus check and the
 * first picture; the deterministic city case below uses it to land a live frame in exactly that gap.
 */
async function measure(page, handle, clip, hooks) {
  const state = await page.evaluate(({ el, mark }) => {
    const cs = getComputedStyle(el);
    return { still: el.isConnected && document.activeElement === el && (!mark || el.__p34 !== undefined), fv: el.matches(':focus-visible'),
      outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineOffset, shadow: cs.boxShadow };
  }, { el: handle, mark: !!(hooks && hooks.marked) });
  if (!state.still || !state.fv) return { result: 'unsteady', state };
  if (hooks && hooks.beforeOn) await hooks.beforeOn();
  const on = await page.screenshot({ clip, animations: 'disabled' });
  await page.evaluate((el) => el.blur(), handle);
  await page.waitForTimeout(220);
  const off = await page.screenshot({ clip, animations: 'disabled' });
  // The two pictures are of one control only if the page did not replace it in between. A redraw that swapped it for
  // a copy (which a page may rightly give focus back to) makes them two controls, so they prove nothing either way.
  const kept = await page.evaluate((el) => el.isConnected, handle);
  await page.evaluate((el) => el.focus(), handle); // back where the keyboard was, for the next Tab
  if (!kept) return { result: 'unsteady', state, on };
  return { result: on.equals(off) ? 'invisible' : 'visible', state, on };
}

/**
 * The Infrastructure City redraws itself on every health frame its live stream delivers (every 15 s in production).
 * Here the test holds the stream, so a frame arrives exactly when the test releases one, and asks what a keyboard
 * reader is left with: the same control, still showing its focus, with nothing scrolled. It covers every kind of
 * control the redraw replaces (the plan, its panels and the component inspector), the inspector opening and closing
 * from the keyboard, and the race P34 itself met on CI: a frame landing while a control is being photographed.
 */
async function cityFrames(H) {
  const { browser, open, check, OUT } = H;
  const fs = require('fs');
  const path = require('path');
  const VP = { width: 1440, height: 900 };
  const ctx = await browser.newContext({ viewport: VP, deviceScaleFactor: 1 });
  const held = [];
  await ctx.route('**/api/v1/system/infrastructure/stream', (route) => { held.push(route); });
  // Choosing a language in the city saves it on the account (PATCH /me/settings), which every later proof signs in as.
  // This case answers that write itself, so nothing it does outlives its own browser context.
  const settingsWrites = [];
  await ctx.route('**/api/v1/me/settings', (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    let locale = null;
    try { locale = JSON.parse(route.request().postData() || '{}').locale; } catch (_) { /* not JSON */ }
    settingsWrites.push(locale);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { locale } }) });
  });
  const { page } = await open(VP, 'en-GB', { as: 'owner', hash: '/#infrastructure-city', wait: false, ctx });
  try {
    await page.waitForSelector('#ic-body button.ic-building', { timeout: 30000 });
    // The app draws the page once for the deep link and again when it has booted (after the session restore), so the
    // case starts on the root that stays: the same element, with its city drawn, for a second and a half.
    // The app may rebuild every page once more when the club context has loaded (bootApp), at a time of its own; a
    // step that such a rebuild lands in is not evidence either way, and runs again on the settled root.
    const settle = () => page.waitForFunction(() => {
      const r = document.getElementById('ic-root');
      if (r !== window.__icRoot) { window.__icRoot = r; window.__icRootAt = Date.now(); }
      return !!(r && r.querySelector('#ic-body button.ic-building')) && Date.now() - window.__icRootAt > 1500;
    }, null, { timeout: 30000, polling: 100 });
    await page.evaluate(() => window.famSessionRestored);
    await settle();
    await page.evaluate(() => {
      // Counts redraws of the city: a redraw replaces the body's children, or the body itself.
      window.__icPaints = 0;
      new MutationObserver((records) => {
        if (records.some((r) => r.removedNodes.length && (r.target.id === 'ic-body' || r.target.id === 'ic-root'))) window.__icPaints += 1;
      }).observe(document.body, { childList: true, subtree: true }); // the whole page, so a re-created root is still seen
    });
    const origin = new URL(page.url()).origin;
    const healthRes = await ctx.request.get(origin + '/api/v1/system/infrastructure/health');
    const healthBody = await healthRes.json();
    const health = healthBody && healthBody.data != null ? healthBody.data : healthBody;
    const storedLocale = async () => { const r = await ctx.request.get(origin + '/api/v1/me/settings'); const b = await r.json(); return (b && b.data ? b.data : b).locale; };
    const localeBefore = await storedLocale();
    let frames = 0;
    /** Release one health frame and wait until the city has redrawn the control the keyboard was on. */
    const frame = async () => {
      const paints0 = await page.evaluate(() => { window.__icOld = document.activeElement; return window.__icPaints; });
      const deadline = Date.now() + 30000;
      for (;;) {
        while (!held.length) {
          if (Date.now() > deadline) throw new Error('the city did not reconnect its stream');
          await page.waitForTimeout(50);
        }
        // Every request held so far gets the frame. One the page has already abandoned (a reconnect replaced it)
        // delivers nothing, so if no redraw follows, the frame is released again on the next request the page makes.
        for (const route of held.splice(0)) {
          await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
            body: 'event: health\ndata: ' + JSON.stringify(health) + '\n\n' }).catch(() => {});
        }
        frames += 1;
        const drawn = await page.waitForFunction((n) => window.__icPaints > n, paints0, { timeout: 3000 }).then(() => true, () => false);
        if (drawn) break;
        if (Date.now() > deadline) {
          const where = await page.evaluate(() => ({ hash: location.hash, body: !!document.querySelector('#ic-body'), active: (document.activeElement || {}).tagName,
            stream: ((document.querySelector('.ic-stream, .ic-foot') || {}).textContent || '').trim().slice(0, 80), paints: window.__icPaints }));
          throw new Error('no redraw followed a released health frame: ' + JSON.stringify(where));
        }
      }
      // The redraw is over when nothing has replaced the body again for a while (a frame can reach the page twice),
      // so no redraw spills into the next step.
      for (let last = -1, now = await page.evaluate(() => window.__icPaints); now !== last;) {
        last = now; await page.waitForTimeout(400); now = await page.evaluate(() => window.__icPaints);
      }
    };
    const describe = () => page.evaluate(() => {
      const el = document.activeElement;
      const sc = [document.scrollingElement, document.querySelector('.ic-main'), document.querySelector('#ic-body')]
        .map((n) => (n ? Math.round(n.scrollTop) : -1));
      const sameRoot = document.getElementById('ic-root') === window.__icRoot;
      if (!el || el === document.body) return { tag: 'body', cls: '', ic: '', fv: false, sc, replaced: true, sameRoot };
      const ic = [...el.attributes].filter((a) => a.name.startsWith('data-ic-')).map((a) => a.name + '=' + a.value).join(' ');
      return { tag: el.tagName.toLowerCase(), cls: String(el.className || ''), ic, fv: el.matches(':focus-visible'), sc,
        replaced: !!window.__icOld && window.__icOld !== el, sameRoot: document.getElementById('ic-root') === window.__icRoot };
    });
    /** Focus the nth control a selector names, the way a keyboard would (Tab first, so the page is in keyboard mode). */
    const focusBy = async (sel, i) => {
      await page.keyboard.press('Tab');
      return page.evaluate(({ s, n }) => { const el = document.querySelectorAll(s)[n || 0]; if (!el) return false; el.focus(); return el.matches(':focus-visible'); },
        { s: sel, n: i });
    };

    // 1. Every kind of control the redraw replaces keeps the keyboard where it was.
    const kinds = await page.evaluate(() => {
      const TAB = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
      const out = []; const seen = new Set();
      const all = [...document.querySelectorAll('#ic-body ' + TAB.split(', ').join(', #ic-body '))];
      all.forEach((el, i) => {
        if (!el.getClientRects().length || el.disabled) return;
        const kind = el.tagName.toLowerCase() + '.' + String(el.className || '').split(/\s+/).filter((c) => c && !/^is-/.test(c)).sort().join('.');
        if (seen.has(kind)) return;
        seen.add(kind); out.push({ kind, n: all.indexOf(el), name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30) });
      });
      return out;
    });
    const SEL = '#ic-body a[href], #ic-body button, #ic-body input, #ic-body select, #ic-body textarea, #ic-body summary, #ic-body [tabindex]:not([tabindex="-1"])';
    const kept = [];
    for (const k of kinds) {
      let before; let after; let attempts = 0;
      do {
        if (attempts) await settle();
        attempts += 1;
        if (!(await focusBy(SEL, k.n))) { before = null; break; }
        before = await describe();
        await frame();
        after = await describe();
      } while (!after.sameRoot && attempts < 3);
      if (!before) { kept.push({ kind: k.kind, problem: 'not focus-visible before the frame' }); continue; }
      const ok = after.sameRoot && after.replaced && after.tag === before.tag && after.cls === before.cls && after.ic === before.ic && after.fv
        && after.sc.join() === before.sc.join();
      kept.push({ kind: k.kind, name: k.name, ok, attempts, sameRoot: after.sameRoot, before: before.ic || before.cls, after: after.tag === 'body' ? 'body' : (after.ic || after.cls), fv: after.fv,
        scroll: [before.sc.join(), after.sc.join()] });
    }
    check('P34 a live health frame leaves the keyboard on the same control, still showing its focus, with nothing scrolled, for every kind of control the Infrastructure City redraws',
      kinds.length >= 2 && kept.every((x) => x.ok), kept);

    // 2. The race P34 met on CI: a frame lands after the focus check and before the photograph. Measured twice, on the
    //    first building whose state is unverified (the CI case) or else the first building.
    const target = await page.evaluate(() => {
      const all = [...document.querySelectorAll('#ic-body button.ic-building')];
      const i = all.findIndex((b) => b.classList.contains('ic-building--unver'));
      return Math.max(0, i);
    });
    const race = [];
    for (const landFrame of [false, true]) {
      await focusBy('#ic-body button.ic-building', target);
      const box = await page.evaluate(() => { const r = document.activeElement.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
      const clip = { x: Math.max(0, box[0] - 14), y: Math.max(0, box[1] - 14), width: box[2] + 28, height: box[3] + 28 };
      const handle = await page.evaluateHandle(() => document.activeElement);
      const m = await measure(page, handle, clip, landFrame ? { beforeOn: frame } : null);
      await handle.dispose();
      if (m.on && m.result === 'invisible') fs.writeFileSync(path.join(OUT, `p34-city-race-${landFrame ? 'frame' : 'still'}.png`), m.on);
      race.push({ landFrame, result: m.result });
    }
    check('P34 a building measured without a frame shows its focus, and a frame landing mid-measurement is never reported as a missing focus ring',
      race[0].result === 'visible' && race[1].result !== 'invisible', race);

    // 3. The inspector: Enter on a building opens it with focus inside; a frame keeps focus there; closing it returns
    //    the keyboard to the building that opened it.
    await focusBy('#ic-body button.ic-building', target);
    const opener = (await describe()).ic;
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ic-insp', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    const opened = await describe();
    await frame();
    const inFrame = await describe();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.ic-insp'), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    const closed = await describe();
    const insp = { opener, opened: opened.cls + ' ' + opened.ic, inFrame: inFrame.cls + ' ' + inFrame.ic, inFrameFv: inFrame.fv, closed: closed.ic, closedFv: closed.fv,
      sameRoot: closed.sameRoot };
    check('P34 the component inspector opens from the keyboard with focus inside it, keeps it through a live frame, and gives it back to the building that opened it',
      closed.sameRoot && /ic-insp-x/.test(opened.cls) && /ic-insp-x/.test(inFrame.cls) && inFrame.replaced && inFrame.fv && closed.ic === opener && closed.fv, insp);
    // 4. The language menu: opening it keeps the keyboard on its button, and choosing a language (which redraws the
    //    whole city in it) gives the keyboard back to that button.
    await focusBy('[data-ic-langs]', 0);
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-ic-lang="de"]', { timeout: 5000 }).catch(() => {});
    const menu = await describe();
    await focusBy('[data-ic-lang="de"]', 0);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('ic-root').getAttribute('lang').startsWith('de'), null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(200);
    const chosen = await describe();
    const lang = { menu: menu.ic, menuFv: menu.fv, chosen: chosen.ic, chosenFv: chosen.fv, sameRoot: chosen.sameRoot,
      lang: await page.evaluate(() => document.getElementById('ic-root').getAttribute('lang')) };
    check('P34 the city language menu keeps the keyboard on its button when it opens, and gives it back there once a language is chosen and the city redrawn',
      lang.sameRoot && /data-ic-langs/.test(lang.menu) && lang.menuFv && /^de/.test(lang.lang) && /data-ic-langs/.test(lang.chosen) && lang.chosenFv, lang);
    const localeAfter = await storedLocale();
    check('P34 the city case changed nothing outside its own browser: the account language is what it was, and the city\'s language write was answered in the test',
      localeAfter === localeBefore && settingsWrites.length >= 1, { localeBefore, localeAfter, settingsWrites });
    check('P34 the city case ran on held frames only (none from the live stream)', frames >= kinds.length + 2, { frames, kinds: kinds.length });
  } finally { await ctx.close(); }
}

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
    try {
      await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
      await page.waitForTimeout(900);
      await page.mouse.move(0, 0);
      const seen = new Set();
      let first = null;
      for (let i = 0; i < MAX_TABS; i += 1) {
        await page.keyboard.press('Tab');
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
        if (first === info.id) break; // came round again
        if (!first) first = info.id;
        entry.reached += 1;
        if (/\.nav-item(\.|$)/.test(info.kind)) entry.navStops += 1;
        if (seen.has(info.kind)) continue;
        seen.add(info.kind);
        const [x, y, w, h] = info.box;
        if (w < 1 || h < 1 || x + w < 0 || y + h < 0 || x > info.vw || y > info.vh) continue; // not on screen: nothing to see
        const pad = 14; // a ring may be drawn on the control's own bar or field, a few pixels out
        const clip = { x: Math.max(0, x - pad), y: Math.max(0, y - pad) };
        clip.width = Math.min(info.vw, x + w + pad) - clip.x;
        clip.height = Math.min(info.vh, y + h + pad) - clip.y;
        if (clip.width < 1 || clip.height < 1) continue;
        await page.waitForTimeout(220);
        const handle = await page.evaluateHandle(() => document.activeElement);
        const m = await measure(page, handle, clip, { marked: true }); // the control `info` described, not one drawn since
        await handle.dispose();
        if (m.result === 'unsteady') { entry.unsteady = (entry.unsteady || 0) + 1; seen.delete(info.kind); continue; } // repainted under us: measure the next of its kind
        entry.kinds += 1;
        if (m.result === 'invisible') {
          entry.invisible.push({ kind: info.kind, where: info.where, name: info.name, outline: m.state.outline, shadow: m.state.shadow });
          fs.writeFileSync(path.join(OUT, `p34-${slug}-${entry.invisible.length}.png`), m.on);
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
  if (!only || only.has('infrastructure-city')) await cityFrames(H);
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
  check('P34 no new pointer-only control: everything wired for a click is reachable by keyboard, or already in the baseline', unreachable.length === 0, unreachable.slice(0, 30));
  const withNav = report.entries.filter((e) => e.navVisible > 0);
  check('P34 a keyboard reaches every sidebar item it can see, on every route that shows the sidebar',
    withNav.every((e) => e.navStops >= e.navVisible), withNav.map((e) => [e.key, e.navStops, e.navVisible]));
};
