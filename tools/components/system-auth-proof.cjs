'use strict';
// P38 — SYSTEM asks who the reader is once, and stops when the answer is no, nothing, or nonsense.
//
// The failure this section was written against (production, 2026-12-16): an anonymous visit to /#system sent
// 112 GET /api/v1/system/whoami in 20 seconds, because load() called itself again whenever whoami failed and the
// identity it was waiting for never arrived. Every case below counts the requests the page actually sent, against
// the application compiled from this tree and a real PostgreSQL, and states the count in the line it prints.
//
// Cases: anonymous (desktop and mobile, 20 s each), an expired session, a club account, a network failure and its
// recovery, two malformed identities, the Owner, repeated navigation between modules, and sign-out followed by a
// different sign-in in the same tab, in both directions. Negative controls: the Owner IS served the protected reads
// that every other case must not send, and the server itself still answers 401 and 403 where the page holds back.
const fs = require('fs');
const path = require('path');

const WHOAMI = '/api/v1/system/whoami';
// Every SYSTEM read other than whoami needs platform authority; none may leave a page that has not been shown it.
const isProtected = (p) => p.indexOf('/api/v1/system/') === 0 && p !== WHOAMI;
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

module.exports = async function proofSystemAuth({ browser, check, OUT, ROOT, BASE, TOKENS, signToken }) {
  const axePath = process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js');
  const axeSrc = fs.existsSync(axePath) ? fs.readFileSync(axePath, 'utf8') : null;
  const AR = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/system/i18n/ar.json'), 'utf8'));
  /** WCAG 2.2 AA violations inside SYSTEM's own host, as P32 counts them for every route. */
  const axeOn = (page) => (axeSrc ? page.evaluate(async ([src, tags]) => {
    if (!window.axe) (0, eval)(src); // eslint-disable-line no-eval -- this proof's own tool, never the page's code
    const r = await window.axe.run(document.getElementById('sy-root'), { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
    return r.violations.map((v) => v.id + ':' + v.nodes.length);
  }, [axeSrc, AXE_TAGS]) : Promise.resolve(null));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function session(viewport, opts) {
    opts = opts || {};
    const mobile = viewport === MOBILE;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    if (opts.token) await ctx.addCookies([{ name: 'access_token', value: opts.token, domain: '127.0.0.1', path: '/', httpOnly: true }]);
    await ctx.addInitScript((l) => { try { localStorage.setItem('familista.locale', l); localStorage.setItem('familista_token', ''); } catch (_) { /* private mode */ } }, opts.locale || 'en-GB');
    if (opts.whoami) await ctx.route('**' + WHOAMI, opts.whoami);
    // app.js's session restore (tryAutoLogin asks /auth/me first): held back to put it after SYSTEM's first paint.
    if (opts.restore) await ctx.route('**/api/v1/auth/me', opts.restore);
    for (const [pattern, handler] of opts.routes || []) await ctx.route(pattern, handler);
    const page = await ctx.newPage();
    const seen = { whoami: 0, whoamiAt: [], protected: [], whoamiStatus: [], errors: [], t0: Date.now() };
    page.on('request', (r) => {
      const p = new URL(r.url()).pathname;
      if (p === WHOAMI) { seen.whoami++; seen.whoamiAt.push(Date.now() - seen.t0); }
      else if (isProtected(p)) seen.protected.push(p);
    });
    page.on('response', (r) => { if (new URL(r.url()).pathname === WHOAMI) seen.whoamiStatus.push(r.status()); });
    page.on('pageerror', (e) => seen.errors.push(e.message.slice(0, 160)));
    await page.goto(BASE + '/#system', { waitUntil: 'load' });
    return { ctx, page, seen };
  }
  const state = (page) => page.evaluate(() => {
    const root = document.querySelector('#sy-root [data-sy-auth]');
    return { auth: root ? root.getAttribute('data-sy-auth') : null, rail: !!document.querySelector('#sy-root .sy-rail'),
      retry: !!document.querySelector('#sy-root [data-sy-retry]'), denied: !!document.querySelector('#sy-root .sy-shell--denied') };
  });
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, 'sy-auth-' + name + '.png') });
  const navTo = (page, where) => page.evaluate((w) => { window.navTo(w); }, where);

  // ── 1 · anonymous, the reported failure: 20 seconds on a desktop and a phone at once ──────────────────────────────
  const anon = await Promise.all([DESKTOP, MOBILE].map(async (vp) => {
    const s = await session(vp);
    await sleep(20000);
    const st = await state(s.page);
    await s.ctx.close();
    return { vp: vp.width, whoami: s.seen.whoami, status: s.seen.whoamiStatus.slice(0, 3), protected: s.seen.protected.length, st, errors: s.seen.errors };
  }));
  for (const a of anon) {
    check(`P38 anonymous /#system at ${a.vp}px asks whoami once in 20 s, not in a loop (was 112 in production)`, a.whoami === 1, { whoamiIn20s: a.whoami, statuses: a.status });
    check(`P38 anonymous at ${a.vp}px: the server refuses whoami (401) and the page sends no protected SYSTEM read`, a.status[0] === 401 && a.protected === 0, { statuses: a.status, protected: a.protected });
    check(`P38 anonymous at ${a.vp}px: SYSTEM settles on the signed-out state, without its shell`, a.st.auth === 'signed-out' && !a.st.rail, a.st);
  }

  // ── 2 · an expired session: a genuine token whose time has run out ───────────────────────────────────────────────
  {
    const expired = signToken('access', { sub: 'u-owner', role: 'SUPER_ADMIN', iat: Math.floor(Date.now() / 1000) - 7200 }, { expiresIn: 60 });
    const s = await session(DESKTOP, { token: expired });
    await sleep(8000);
    const st = await state(s.page);
    check('P38 an expired Owner session asks whoami once in 8 s, is refused (401) and sends no protected read',
      s.seen.whoami === 1 && s.seen.whoamiStatus[0] === 401 && s.seen.protected.length === 0, { whoami: s.seen.whoami, statuses: s.seen.whoamiStatus.slice(0, 3), protected: s.seen.protected.slice(0, 4) });
    check('P38 an expired session settles on signed-out, never on the Owner shell', st.auth === 'signed-out' && !st.rail, st);
    await s.ctx.close();
  }

  // ── 3 · a club account, on both layouts; then repeated navigation, including a deep link to a module ─────────────
  for (const vp of [DESKTOP, MOBILE]) {
    const s = await session(vp, { token: TOKENS.clubAdmin });
    await s.page.waitForSelector('#sy-root [data-sy-auth="denied"]', { timeout: 15000 }).catch(() => {});
    await sleep(1500);
    const st = await state(s.page);
    check(`P38 a club administrator at ${vp.width}px is shown the refusal, not the shell`, st.auth === 'denied' && st.denied && !st.rail, st);
    check(`P38 a club administrator at ${vp.width}px asks whoami once and sends no protected read`, s.seen.whoami === 1 && s.seen.protected.length === 0, { whoami: s.seen.whoami, protected: s.seen.protected.slice(0, 4) });
    if (vp === MOBILE) {
      const axe = await axeOn(s.page);
      check('P38 the refusal at 390px has no WCAG 2.2 AA violation (axe)', Array.isArray(axe) && axe.length === 0, { axe });
    }
    await shot(s.page, 'club-denied-' + vp.width);
    if (vp === DESKTOP) {
      for (let i = 0; i < 3; i++) {
        await navTo(s.page, 'owner-home'); await sleep(250);
        await s.page.evaluate(() => { window.__famSystemModule = 'clubs'; });
        await navTo(s.page, 'system'); await sleep(400);
      }
      await sleep(800);
      const after = await state(s.page);
      check('P38 a cached non-owner identity starts no protected read across three returns to SYSTEM and a deep link to Clubs',
        s.seen.whoami === 1 && s.seen.protected.length === 0 && after.auth === 'denied', { whoami: s.seen.whoami, protected: s.seen.protected.slice(0, 4), after });
      const direct = await s.page.evaluate(async () => (await fetch('/api/v1/system/clubs', { credentials: 'include' })).status);
      check('P38 negative control: the server itself still refuses the club administrator a protected read (403)', direct === 403, { status: direct });
    }
    await s.ctx.close();
  }

  // ── 4 · the network fails: one attempt, a way to try again, and recovery when the network returns ────────────────
  for (const vp of [DESKTOP, MOBILE]) {
    let down = true;
    const s = await session(vp, { token: TOKENS.owner, whoami: (route) => (down ? route.abort('internetdisconnected') : route.continue()) });
    await sleep(6000);
    const st = await state(s.page);
    check(`P38 a network failure at ${vp.width}px is tried once in 6 s and sends no protected read`, s.seen.whoami === 1 && s.seen.protected.length === 0, { whoami: s.seen.whoami, protected: s.seen.protected.slice(0, 4) });
    check(`P38 a network failure at ${vp.width}px is said as such, with a way to try again and without the shell`, st.auth === 'offline' && st.retry && !st.rail, st);
    await shot(s.page, 'offline-' + vp.width);
    const axe = await axeOn(s.page);
    check(`P38 the unreachable card at ${vp.width}px has no WCAG 2.2 AA violation (axe)`, Array.isArray(axe) && axe.length === 0, { axe });
    if (vp === DESKTOP) {
      down = false;
      await s.page.click('#sy-root [data-sy-retry]', { timeout: 3000 }).catch(() => {});
      await s.page.waitForSelector('#sy-root .sy-rail', { timeout: 15000 }).catch(() => {});
      await sleep(800);
      const back = await state(s.page);
      check('P38 "Try again" after the network returns asks once more and opens the Owner shell',
        s.seen.whoami === 2 && back.auth === 'owner' && back.rail && s.seen.protected.length > 0, { whoami: s.seen.whoami, back, protected: s.seen.protected.length });
    }
    await s.ctx.close();
  }

  // ── 4b · the same card in Arabic, right to left, on a phone ───────────────────────────────────────────────────────
  {
    const s = await session(MOBILE, { token: TOKENS.owner, locale: 'ar', whoami: (route) => route.abort('internetdisconnected') });
    await s.page.waitForSelector('#sy-root [data-sy-auth="offline"]', { timeout: 15000 }).catch(() => {});
    await sleep(800);
    const ar = await s.page.evaluate(() => {
      const shell = document.querySelector('#sy-root [data-sy-auth]');
      const h1 = shell && shell.querySelector('h1');
      const btn = shell && shell.querySelector('[data-sy-retry]');
      const ic = shell && shell.querySelector('[data-sy-home] .fam-dir-ic');
      return { dir: shell && shell.getAttribute('dir'), h1: h1 && h1.textContent.trim(), retry: btn && btn.textContent.trim(),
        arrow: ic ? getComputedStyle(ic).transform : null, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
    });
    check('P38 in Arabic the card is right to left and in Arabic, and its way back points back',
      ar.dir === 'rtl' && ar.h1 === AR['SYSTEM could not reach the server'] && ar.retry === AR['Try again'] && /matrix\(-1/.test(String(ar.arrow)) && !ar.overflow, ar);
    await shot(s.page, 'offline-ar-390');
    await s.ctx.close();
  }

  {
    // The same card when the platform's Arabic arrives after SYSTEM has drawn (its bundle held back 3 s): SYSTEM follows
    // the platform's language when it settles, rather than staying on the fallback it was first drawn in.
    const slowArabic = ['**/i18n/locales/ar.json', (route) => sleep(3000).then(() => route.continue()).catch(() => {})];
    const s = await session(MOBILE, { token: TOKENS.owner, locale: 'ar', routes: [slowArabic], whoami: (route) => route.abort('internetdisconnected') });
    await s.page.waitForSelector('#sy-root [data-sy-auth="offline"]', { timeout: 15000 }).catch(() => {});
    await sleep(4500);
    const late = await s.page.evaluate(() => {
      const shell = document.querySelector('#sy-root [data-sy-auth]');
      const h1 = shell && shell.querySelector('h1');
      return { platform: window.I18N && window.I18N.locale(), dir: shell && shell.getAttribute('dir'), lang: shell && shell.getAttribute('lang'), h1: h1 && h1.textContent.trim() };
    });
    check('P38 in Arabic, when the platform\'s language arrives after SYSTEM is drawn, the card follows it: right to left, in Arabic, one whoami',
      late.platform === 'ar' && late.dir === 'rtl' && late.lang === 'ar' && late.h1 === AR['SYSTEM could not reach the server'] && s.seen.whoami === 1, { ...late, whoami: s.seen.whoami });
    await s.ctx.close();
  }

  // ── 4c · the session is restored after SYSTEM's first paint ──────────────────────────────────────────────────────
  // A deep link draws SYSTEM at DOMContentLoaded; app.js restores the session from its cookie afterwards. In CI the
  // order was luck, and three runs lost it (2026-12-16): whoami asked about "nobody yet" failed, the restore asked
  // again, two whoami. Holding /auth/me back makes the order certain. SYSTEM waits for the restore, within a bound.
  const lateRestore = (ms) => (route) => sleep(ms).then(() => route.continue()).catch(() => {});
  const LATE = [
    ['a network failure', (route) => route.abort('internetdisconnected'), 'offline'],
    ['a malformed identity', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { isPlatformOwner: 'true' } }) }), 'invalid'],
    ['the Owner', null, 'owner'],
  ];
  for (const [label, whoami, want] of LATE) {
    const s = await session(DESKTOP, { token: TOKENS.owner, restore: lateRestore(1500), ...(whoami ? { whoami } : {}) });
    await sleep(6000);
    const st = await state(s.page);
    const owner = want === 'owner';
    check(`P38 a session restored 1.5 s after SYSTEM is drawn, then ${label}: one whoami, sent after the restore`,
      s.seen.whoami === 1 && s.seen.whoamiAt[0] >= 1500 && st.auth === want && st.rail === owner && (owner ? s.seen.protected.length > 0 : s.seen.protected.length === 0),
      { whoami: s.seen.whoami, at: s.seen.whoamiAt, st, protected: s.seen.protected.length });
    await s.ctx.close();
  }
  {
    // A restore that never answers: SYSTEM waits no longer than its bound (4 s), then asks once.
    const s = await session(DESKTOP, { restore: () => {} });
    await sleep(8000);
    const st = await state(s.page);
    check('P38 a session restore that never answers holds SYSTEM for at most its bound, then one whoami settles it',
      s.seen.whoami === 1 && s.seen.whoamiAt[0] >= 3800 && s.seen.whoamiAt[0] < 7000 && st.auth === 'signed-out' && !st.rail && s.seen.protected.length === 0,
      { whoami: s.seen.whoami, at: s.seen.whoamiAt, st });
    await s.ctx.close();
  }

  // ── 5 · a malformed identity: no boolean isPlatformOwner, so nothing protected is asked for ─────────────────────
  const MALFORMED = [
    ['a string where the boolean belongs', JSON.stringify({ success: true, data: { level: 'PLATFORM_OWNER', isPlatformOwner: 'true' } })],
    ['no isPlatformOwner at all', JSON.stringify({ success: true, data: { level: 'PLATFORM_OWNER' } })],
    ['a body that is not JSON', '<html>gateway</html>'],
  ];
  for (const [label, body] of MALFORMED) {
    const s = await session(DESKTOP, { token: TOKENS.owner, whoami: (route) => route.fulfill({ status: 200, contentType: 'application/json', body }) });
    await sleep(3500);
    const st = await state(s.page);
    check('P38 a malformed identity (' + label + ') is rejected: one whoami, no protected read, no shell',
      s.seen.whoami === 1 && s.seen.protected.length === 0 && st.auth === 'invalid' && !st.rail && st.retry, { whoami: s.seen.whoami, protected: s.seen.protected.slice(0, 4), st });
    if (label === MALFORMED[0][0]) {
      await shot(s.page, 'invalid-1440');
      const axe = await axeOn(s.page);
      check('P38 the "could not confirm" card has no WCAG 2.2 AA violation (axe)', Array.isArray(axe) && axe.length === 0, { axe });
    }
    await s.ctx.close();
  }

  // ── 6 · the Owner, on both layouts; then repeated navigation between SYSTEM modules ───────────────────────────────
  for (const vp of [DESKTOP, MOBILE]) {
    const s = await session(vp, { token: TOKENS.owner });
    await s.page.waitForSelector('#sy-root .sy-rail', { timeout: 15000 }).catch(() => {});
    await sleep(1200);
    const st = await state(s.page);
    check(`P38 the Owner at ${vp.width}px opens SYSTEM after one whoami, and is served its protected reads (negative control)`,
      st.auth === 'owner' && st.rail && s.seen.whoami === 1 && s.seen.protected.indexOf('/api/v1/system/capabilities') !== -1, { st, whoami: s.seen.whoami, protected: s.seen.protected.slice(0, 6) });
    const twice = ['capabilities', 'overview', 'signals'].filter((p) => s.seen.protected.filter((x) => x === '/api/v1/system/' + p).length !== 1);
    check(`P38 the Owner at ${vp.width}px: each of the first screen's reads is sent once, however many renders waited on whoami`, twice.length === 0, { notOnce: twice, protected: s.seen.protected.slice(0, 8) });
    await shot(s.page, 'owner-' + vp.width);
    if (vp === DESKTOP) {
      for (const mod of ['clubs', 'people', 'events-control', 'audit', 'overview', 'clubs']) {
        await s.page.click('#sy-root [data-sy-go="' + mod + '"]').catch(() => {});
        await sleep(500);
      }
      await navTo(s.page, 'owner-home'); await sleep(300); await navTo(s.page, 'system'); await sleep(800);
      const st2 = await state(s.page);
      check('P38 six module changes and a return to SYSTEM ask whoami no further', s.seen.whoami === 1 && st2.auth === 'owner' && st2.rail, { whoami: s.seen.whoami, st2 });
      check('P38 module data is read once per module, not once per visit', s.seen.protected.filter((p) => p === '/api/v1/system/clubs').length === 1, { clubsReads: s.seen.protected.filter((p) => p === '/api/v1/system/clubs').length });
    }
    await s.ctx.close();
  }

  // ── 7 · sign-out, then a different sign-in, in the same tab, both ways ──────────────────────────────────────────
  {
    const s = await session(DESKTOP, { token: TOKENS.clubAdmin });
    await s.page.waitForSelector('#sy-root [data-sy-auth="denied"]', { timeout: 15000 }).catch(() => {});
    const signOut = async () => {
      // Signing out ends with the page being replaced (FamSession, app.js; proved in P41): the next person starts in the new one.
      await s.page.evaluate(() => { window.__signedOut = true; window.doLogout(); });
      await s.page.waitForFunction(() => !window.__signedOut && document.readyState === 'complete' && typeof window._completeSignIn === 'function', null, { timeout: 15000 });
    };
    const signIn = async (who) => {
      await s.ctx.addCookies([{ name: 'access_token', value: TOKENS[who.token], domain: '127.0.0.1', path: '/', httpOnly: true }]);
      await s.page.evaluate(async (w) => {
        // The application's own sign-in path, from the point the server has answered: State, language, boot.
        await window._completeSignIn({ data: { tokens: { accessToken: w.at }, user: w.user } }, () => {});
      }, { at: TOKENS[who.token], user: who.user });
      await sleep(600);
      await navTo(s.page, 'system');
    };
    await signOut();
    const before = s.seen.whoami;
    await signIn({ token: 'owner', user: { id: 'u-owner', email: 'owner@familista.test', role: 'SUPER_ADMIN' } });
    await s.page.waitForSelector('#sy-root .sy-rail', { timeout: 15000 }).catch(() => {});
    await sleep(1000);
    const owner = await state(s.page);
    check('P38 after a club account signs out, the Owner signing in to the same tab is let in (the refusal is not remembered)',
      owner.auth === 'owner' && owner.rail && s.seen.whoami === before + 1, { owner, whoamiForOwner: s.seen.whoami - before });
    await shot(s.page, 'relogin-owner-1440');
    await signOut();
    const protectedBefore = s.seen.protected.length, whoBefore = s.seen.whoami;
    await signIn({ token: 'clubAdmin', user: { id: 'u-cadmin', email: 'cadmin@familista.test', role: 'CLUB_ADMIN' } });
    await s.page.waitForSelector('#sy-root [data-sy-auth="denied"]', { timeout: 15000 }).catch(() => {});
    await sleep(1000);
    const club = await state(s.page);
    check('P38 after the Owner signs out, a club account signing in to the same tab gets the refusal, not the Owner\'s cached SYSTEM',
      club.auth === 'denied' && !club.rail && s.seen.whoami === whoBefore + 1, { club, whoami: s.seen.whoami - whoBefore });
    check('P38 …and the club account\'s session sends no protected SYSTEM read', s.seen.protected.length === protectedBefore, { sent: s.seen.protected.slice(protectedBefore, protectedBefore + 4) });
    check('P38 no page error across sign-out and sign-in', s.seen.errors.length === 0, s.seen.errors.slice(0, 3));
    await s.ctx.close();
  }
};
