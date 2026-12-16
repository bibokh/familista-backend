/**
 * P39 — the agents' emergency stop in the browser (FLEAO L1): SYSTEM → AI Agent Control, where the Platform Owner engages
 * and releases it, and the AI Agents Operations Room, which shows it and changes nothing. On the compiled app, a real
 * PostgreSQL and the production Content-Security-Policy, with the stop started as every server process starts it: read
 * from the database, never from memory.
 *
 *   · stops are engaged through the API the screen uses; the screen draws what every process obeys;
 *   · SYSTEM at 1440 and 390 in English, and at 1440 in German and Arabic: the stop's state, one row per stop with its
 *     scope, strength and the Owner's reason (as written), and the controls; nothing overflows sideways; Arabic runs
 *     right to left; German and Arabic are translated; axe (WCAG 2.2 AA) finds nothing in the panel; no CSP violation;
 *   · releasing asks for a reason in the platform's dialog: an empty reason sends nothing, a reason releases, the row
 *     goes and the release is recorded with the Owner's name and words; opening the dialog moves nothing underneath;
 *   · the Operations Room shows the same stops in its rail and its own panel, in English and Arabic, and still offers
 *     no control (negative control: no button that writes);
 *   · a club administrator cannot release a stop, and the attempt is recorded (negative control).
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P39). Screenshots: p39-*.png, at device scale 2.
 */
'use strict';

const fs = require('fs');
const path = require('path');

module.exports = async function p39(H) {
  const { open, check, fail, OUT, ROOT, db, BASE, TOKENS } = H;
  // The harness starts the authoritative stop at setup, as server.ts does in every process.
  const call = (who, method, url, body) => fetch(BASE + '/api/v1' + url, { method, headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const axeSrc = fs.readFileSync(process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js'), 'utf8');
  const runAxe = (pg, scope) => pg.evaluate(async ([src, sel]) => {
    if (!window.axe) (0, eval)(src); // eslint-disable-line no-eval -- this script's own tool, never the page's code
    const el = document.querySelector(sel);
    if (!el) return [{ id: 'scope-missing', n: 1, at: [sel] }];
    const r = await window.axe.run(el, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.map((v) => ({ id: v.id, n: v.nodes.length, at: v.nodes.slice(0, 2).map((x) => x.target.join(' ')) }));
  }, [axeSrc, scope]);
  const csp = (pg) => pg.evaluate(() => (window.__csp || []).filter((c) => /system\/|agents-room/.test(c.src + ' ' + c.uri)).slice(0, 5));
  const shot = (pg, name) => pg.screenshot({ path: path.join(OUT, 'p39-' + name + '.png') });
  const settle = async (pg) => { await pg.waitForFunction(() => !document.querySelector('#toast-container .toast:not([data-gone])'), null, { timeout: 12000 }).catch(() => undefined); await pg.waitForTimeout(400); };

  // ── the stops, engaged as the screen engages them ──────────────────────────────────────────────────────────────────
  const engageAgent = await call('owner', 'POST', '/system/agents/stop', { action: 'ENGAGE', scope: 'agent:club.tactical', strength: 'HALT', reason: 'Tactical agent under review after a match-day incident' });
  const engageGlobal = await call('owner', 'POST', '/system/agents/kill-switch', { engage: true, reason: 'Actions paused while the L1 release is verified' });
  check('P39 the Owner engages a per-agent halt and the global "stop actions" through the API', engageAgent.status === 200 && engageGlobal.status === 200, { agent: engageAgent.status, global: engageGlobal.status });
  const view = await call('owner', 'GET', '/system/agents/stop');
  check('P39 the stop is read from the database (authoritative), with both stops in force', view.status === 200 && view.body.data.mode === 'AUTHORITATIVE' && view.body.data.active.length === 2,
    { mode: view.body.data && view.body.data.mode, active: view.body.data && view.body.data.active.map((a) => a.scope + '/' + a.strength) });

  // ── a context at device scale 2, with the harness's own locale seed and CSP recorder ─────────────────────────────────
  let BROWSER = null;
  async function openAt(viewport, locale, hash, mobile) {
    if (!BROWSER) { const t = await open({ width: 800, height: 600 }, 'en-GB', { as: 'owner', hash: '/#system', wait: false }); BROWSER = t.ctx.browser(); await t.ctx.close(); }
    const ctx = await BROWSER.newContext({ viewport, deviceScaleFactor: 2, isMobile: !!mobile, hasTouch: !!mobile });
    await ctx.addInitScript((l) => {
      try { if (l && !sessionStorage.getItem('__seeded')) { localStorage.setItem('familista.locale', l); sessionStorage.setItem('__seeded', '1'); } localStorage.setItem('familista_token', ''); } catch (_) { /* private mode */ }
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push({ d: e.violatedDirective, uri: String(e.blockedURI).slice(0, 80), src: String(e.sourceFile || '').slice(-60), line: e.lineNumber }));
    }, locale);
    return open(viewport, locale, { ctx, as: 'owner', hash, wait: false });
  }
  async function openSystemAgents(viewport, locale, mobile) {
    const t = await openAt(viewport, locale, '/#system', mobile);
    await t.page.waitForSelector('[data-sy-go="agents"]', { timeout: 30000 });
    await t.page.evaluate(() => { const b = document.querySelector('[data-sy-go="agents"]'); if (b) b.click(); });
    await t.page.waitForSelector('.sy-stop-table tbody tr', { timeout: 30000 });
    // A deep link to SYSTEM makes the app shell load the club's data, draw every page again, navigate back to this
    // one and only then greet the Owner (app.js boot): the greeting is the boot's last step. Wait for it, for its
    // toasts to go and for the panel to be back, so every check and screenshot reads the page a person sees, not the
    // moment between two drawings.
    await t.page.waitForSelector('#toast-container .toast-success [data-user-content]', { state: 'attached', timeout: 30000 }).catch(() => undefined);
    await settle(t.page);
    await t.page.waitForSelector('.sy-stop-table tbody tr', { state: 'visible', timeout: 30000 });
    await settle(t.page);
    // Clear of the fixed top bar, so the panel's own heading is in the shot (scroll-margin changes no layout).
    await t.page.evaluate(() => { const p = document.querySelector('.sy-stop'); if (p) { p.style.scrollMarginTop = '128px'; p.scrollIntoView({ block: 'start' }); } });
    await t.page.waitForTimeout(200);
    return t;
  }
  const panel$ = (pg) => pg.evaluate(() => {
    const q = (s) => Array.from(document.querySelectorAll('.sy-stop ' + s));
    const coarse = matchMedia('(pointer: coarse)').matches;
    const small = coarse ? q('button').filter((b) => b.getClientRects().length).map((b) => b.getBoundingClientRect()).filter((r) => r.width < 44 || r.height < 44).length : 0;
    return {
      rows: q('.sy-stop-table tbody tr').length,
      state: ((document.querySelector('.sy-stop-state b') || {}).textContent || '').trim(),
      reasons: q('td[data-user-content]').map((td) => td.textContent.trim()),
      release: q('[data-sy-stop-release]').length, halt: q('[data-sy-stop-halt]').length, scoped: q('[data-sy-stop-scoped]').length,
      dir: (document.querySelector('.sy-shell') || document.documentElement).getAttribute('dir') || 'ltr',
      sideways: document.documentElement.scrollWidth - innerWidth, small,
      mains: Array.from(document.querySelectorAll('main, [role="main"]')).filter((m) => m.getClientRects().length > 0).length,
    };
  });

  // ── SYSTEM → AI Agent Control: English at 1440 and 390, German and Arabic at 1440 ────────────────────────────────────
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/system/i18n/en.json'), 'utf8'));
  for (const [name, viewport, locale, mobile] of [
    ['system-1440-en', { width: 1440, height: 900 }, 'en-GB', false],
    ['system-390-en', { width: 390, height: 844 }, 'en-GB', true],
    ['system-1440-de', { width: 1440, height: 900 }, 'de-DE', false],
    ['system-1440-ar', { width: 1440, height: 900 }, 'ar', false],
  ]) {
    const { ctx, page, log } = await openSystemAgents(viewport, locale, mobile);
    try {
      const p = await panel$(page);
      check(`P39 ${name}: one row per stop, each with the Owner's reason as written`, p.rows === 2 && p.reasons.includes('Tactical agent under review after a match-day incident') && p.reasons.includes('Actions paused while the L1 release is verified'), p);
      check(`P39 ${name}: a release control per stop; halting every agent and a scoped stop are offered`, p.release === 2 && p.halt === 1 && p.scoped === 1, p);
      check(`P39 ${name}: nothing overflows sideways, one main landmark`, p.sideways <= 0 && p.mains === 1, { sideways: p.sideways, mains: p.mains });
      if (mobile) check(`P39 ${name}: every control in the panel is at least 44 × 44 on touch`, p.small === 0, { small: p.small });
      if (locale === 'ar') check(`P39 ${name}: right to left`, p.dir === 'rtl', { dir: p.dir });
      if (locale !== 'en-GB') {
        const headEn = 'Autonomous actions are stopped on every agent.';
        check(`P39 ${name}: the state is translated`, p.state && p.state !== headEn && en[headEn] === headEn, { state: p.state });
      }
      const ax = await runAxe(page, '.sy-stop');
      check(`P39 ${name}: axe (WCAG 2.2 AA) finds nothing in the emergency-stop panel`, ax.length === 0, ax);
      const c = await csp(page);
      check(`P39 ${name}: no CSP violation from SYSTEM`, c.length === 0, c);
      check(`P39 ${name}: no page error`, log.errors.filter((e) => /pageerror/.test(e)).length === 0, log.errors.slice(0, 3));
      await page.waitForSelector('.sy-stop-table tbody tr', { state: 'visible', timeout: 15000 });
      await shot(page, name);
    } finally { await ctx.close(); }
  }

  // ── releasing: a reason, in the platform's dialog; nothing moves; nothing is sent without one ────────────────────────
  {
    const { ctx, page, log } = await openSystemAgents({ width: 1440, height: 900 }, 'en-GB', false);
    try {
      const box = () => page.evaluate(() => { const r = document.querySelector('.sy-stop').getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; });
      const before = await box();
      await page.click('[data-sy-stop-release="agent:club.tactical"]');
      await page.waitForSelector('.fam-dlg textarea', { timeout: 10000 });
      await page.waitForTimeout(250);
      const during = await box();
      check('P39 opening the release dialog moves nothing underneath', JSON.stringify(before) === JSON.stringify(during), { before, during });
      const dlg = await page.evaluate(() => ({ title: (document.querySelector('.fam-dlg-title') || {}).textContent, subject: (document.querySelector('.fam-dlg-subject') || {}).textContent, role: (document.querySelector('.fam-dlg') || {}).getAttribute && document.querySelector('.fam-dlg').getAttribute('role') }));
      check('P39 the release dialog names the stop it releases', dlg.title === 'Release this stop' && dlg.subject === 'agent:club.tactical' && dlg.role === 'dialog', dlg);
      const axd = await runAxe(page, '.fam-dlg');
      check('P39 axe (WCAG 2.2 AA) finds nothing in the release dialog', axd.length === 0, axd);
      await shot(page, 'release-dialog');
      // An empty reason: the dialog refuses it inline, and nothing is sent.
      let posted = 0;
      page.on('request', (r) => { if (r.method() === 'POST' && /\/system\/agents\/stop$/.test(r.url())) posted += 1; });
      await page.click('.fam-dlg [type="submit"]');
      await page.waitForTimeout(300);
      const invalid = await page.evaluate(() => !!document.querySelector('.fam-dlg textarea[aria-invalid="true"]'));
      check('P39 an empty reason is refused in the dialog, and nothing is sent', invalid && posted === 0, { invalid, posted });
      // The page is drawn again while the dialog is open, as app.js does on a re-render: SYSTEM is mounted into a new
      // #sy-root. The answer to the release must reach the panel in the document, not the detached one it began from.
      await page.evaluate(() => { const old = document.getElementById('sy-root'); const fresh = document.createElement('div'); fresh.id = 'sy-root'; old.replaceWith(fresh); window.renderFamilistaSystem(fresh); });
      await page.waitForSelector('#sy-root .sy-stop-table tbody tr', { timeout: 15000 });
      await page.fill('.fam-dlg textarea', 'Review complete: the tactical agent may run again');
      const released = page.waitForResponse((r) => r.request().method() === 'POST' && /\/system\/agents\/stop$/.test(r.url()), { timeout: 15000 });
      await page.click('.fam-dlg [type="submit"]');
      const res = await released;
      const resData = ((await res.json().catch(() => null)) || {}).data || {};
      check('P39 the release is accepted by the server and changes the recorded state', res.status() === 200 && resData.changed === true, { status: res.status(), changed: resData.changed, version: resData.stop && resData.stop.version, active: resData.stop && (resData.stop.active || []).map((a) => a.scope) });
      const redrawn = await page.waitForFunction(() => document.querySelectorAll('.sy-stop-table tbody tr').length === 1, null, { timeout: 15000 }).then(() => true, () => false);
      await settle(page);
      const after = await panel$(page);
      check('P39 a reason releases the stop: its row goes, the global stop stays', redrawn && after.rows === 1 && after.reasons.length === 1 && after.reasons[0] === 'Actions paused while the L1 release is verified',
        Object.assign({}, after, { redrawn, errors: log.errors.slice(0, 5) }));
      const rec = await db.platformAuditLog.findFirst({ where: { action: 'agents.stop.released', resourceId: 'agent:club.tactical' }, orderBy: { createdAt: 'desc' } });
      check('P39 the release is recorded with the Owner\'s name and words', !!rec && rec.userId === 'u-owner' && rec.message === 'Review complete: the tactical agent may run again' && rec.result === 'SUCCESS',
        rec && { userId: rec.userId, message: rec.message, result: rec.result });
      // Halting every agent asks first; Escape asks nothing more and sends nothing.
      posted = 0;
      await page.click('[data-sy-stop-halt]');
      await page.waitForSelector('.fam-dlg textarea', { timeout: 10000 });
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
      const gone = await page.evaluate(() => !document.querySelector('.fam-dlg'));
      check('P39 Escape closes the halt dialog and sends nothing', gone && posted === 0, { gone, posted });
      await shot(page, 'system-1440-en-after-release');
    } finally { await ctx.close(); }
  }

  // ── the Operations Room: the same stops, shown, never changed ──────────────────────────────────────────────────────────
  for (const [name, viewport, locale, mobile] of [
    ['room-1440-en', { width: 1440, height: 900 }, 'en-GB', false],
    ['room-390-en', { width: 390, height: 844 }, 'en-GB', true],
    ['room-1440-ar', { width: 1440, height: 900 }, 'ar', false],
  ]) {
    const { ctx, page, log } = await openAt(viewport, locale, '/#agents-room', mobile);
    try {
      await page.waitForSelector('.ar-stop .ar-stop-state', { timeout: 30000 });
      await settle(page);
      const r = await page.evaluate(() => {
        const stop = document.querySelector('.ar-stop');
        return {
          state: ((stop.querySelector('.ar-stop-state b') || {}).textContent || '').trim(),
          items: stop.querySelectorAll('.ar-stop-i').length,
          why: Array.from(stop.querySelectorAll('.ar-stop-why')).map((e) => e.textContent.trim()),
          writes: stop.querySelectorAll('button, [data-sy-stop-release], form').length,
          railChip: ((document.querySelector('#ar-rail') || {}).textContent || ''),
          dir: (document.querySelector('#ar-root') || document.documentElement).closest('[dir]') ? (document.querySelector('#ar-root').closest('[dir]').getAttribute('dir')) : 'ltr',
          sideways: document.documentElement.scrollWidth - innerWidth,
          // A chip in the rail stays inside its own cell: the stop's chip once ran into the next cell at 1440.
          spills: Array.from(document.querySelectorAll('#ar-rail .ar-cell')).flatMap((cell) => {
            const box = cell.getBoundingClientRect();
            return Array.from(cell.querySelectorAll('.ar-chip')).filter((ch) => { const b = ch.getBoundingClientRect(); return b.right > box.right + 0.5 || b.left < box.left - 0.5; })
              .map((ch) => ch.textContent.trim());
          }),
        };
      });
      check(`P39 ${name}: every chip in the rail stays inside its cell, the emergency stop's included`, r.spills.length === 0, { spills: r.spills });
      check(`P39 ${name}: the room shows the stop in force, with the Owner's reason`, r.items === 1 && r.why[0] === 'Actions paused while the L1 release is verified', r);
      check(`P39 ${name}: the room offers no control over it (read-only)`, r.writes === 0, { writes: r.writes });
      check(`P39 ${name}: nothing overflows sideways`, r.sideways <= 0, { sideways: r.sideways });
      if (locale === 'ar') check(`P39 ${name}: right to left, and the state is translated`, r.dir === 'rtl' && r.state !== 'Autonomous actions are stopped on every agent.', { dir: r.dir, state: r.state });
      const ax = await runAxe(page, '.ar-stop');
      check(`P39 ${name}: axe (WCAG 2.2 AA) finds nothing in the room's stop panel`, ax.length === 0, ax);
      const c = await csp(page);
      check(`P39 ${name}: no CSP violation from the room`, c.length === 0, c);
      check(`P39 ${name}: no page error`, log.errors.filter((e) => /pageerror/.test(e)).length === 0, log.errors.slice(0, 3));
      await page.evaluate(() => { const s = document.querySelector('.ar-stop'); if (s) s.scrollIntoView({ block: 'start' }); });
      await page.waitForTimeout(200);
      await shot(page, name);
    } finally { await ctx.close(); }
  }

  // ── negative control: only the Platform Owner releases, and a refusal leaves evidence ─────────────────────────────────
  const refusedBefore = await db.platformAuditLog.count({ where: { action: 'agents.stop.refused' } });
  const byAdmin = await call('clubAdmin', 'POST', '/system/agents/stop', { action: 'RELEASE', scope: 'global', reason: 'a club administrator tries' });
  const refusedAfter = await db.platformAuditLog.count({ where: { action: 'agents.stop.refused' } });
  check('P39 a club administrator cannot release a stop (403), and the attempt is recorded', byAdmin.status === 403 && refusedAfter === refusedBefore + 1, { status: byAdmin.status, refused: refusedAfter - refusedBefore });
  const still = await call('owner', 'GET', '/system/agents/stop');
  check('P39 the global stop is still in force after the refused release', still.body.data && still.body.data.global.engaged === true, still.body.data && still.body.data.global);

  // Leave nothing engaged for whatever runs next in this process.
  const cleared = await call('owner', 'POST', '/system/agents/stop', { action: 'RELEASE', scope: 'global', reason: 'P39 finished' });
  if (cleared.status !== 200) fail('P39 the proof could not release its own stop', { status: cleared.status, body: cleared.body });
};
