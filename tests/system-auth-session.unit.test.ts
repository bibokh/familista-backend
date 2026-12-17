/**
 * SYSTEM asks who the reader is once, and only an explicit yes opens anything (public/system/system.js).
 *
 * The defect this pins (production, 2026-12-16): when GET /system/whoami failed, load() called itself again, so an
 * anonymous visit to /#system sent 112 whoami requests in 20 seconds — thousands locally, where a round trip is
 * short. A cached "no" also went on to ask for the protected reads, a malformed answer was taken as a yes, and a
 * sign-out followed by somebody else's sign-in in the same tab inherited the last person's answer and data.
 *
 * These tests run the real system.js in a sandbox against a scripted server, and count what it sends. The browser
 * proof of the same cases, on the compiled application and a real PostgreSQL, is P38
 * (tools/components/system-auth-proof.cjs). The server's own refusals are pinned by system-authority-gate.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const JS = fs.readFileSync(path.join(__dirname, '..', 'public/system/system.js'), 'utf8');
const WHOAMI = '/api/v1/system/whoami';

type Reply = { status?: number; body?: unknown; text?: string; network?: boolean; hold?: Promise<void> };
type Server = (path: string) => Reply;

const OWNER = { level: 'PLATFORM_OWNER', isPlatformOwner: true, platformAuthority: { accountRole: 'SUPER_ADMIN', accountRoleGrants: true, platformAdminRow: 'NONE' } };
const CLUB = { level: 'CLUB_OWNER', isPlatformOwner: false, platformAuthority: { accountRole: 'CLUB_ADMIN', accountRoleGrants: false, platformAdminRow: 'NONE' } };

/** The real system.js, a host element that records what was drawn, and a fetch that records what was asked. */
function boot(server: Server, user: { id: string } | null = null, extra: Record<string, unknown> = {}) {
  const sent: string[] = [];
  const clicks: Array<(ev: unknown) => void> = [];
  let html = '';
  const stubEl = (): any => ({ focus() {}, setAttribute() {}, getAttribute: () => null, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, style: {}, appendChild() {}, querySelector: () => null, querySelectorAll: () => [] });
  const host: any = {
    get innerHTML() { return html; },
    set innerHTML(v: string) { html = v; },
    addEventListener(type: string, fn: (ev: unknown) => void) { if (type === 'click') clicks.push(fn); },
    removeEventListener() {},
    querySelector(sel: string) {
      const attr = /^\[([a-z-]+)\]$/.exec(sel);
      if (attr && html.indexOf(attr[1]) !== -1) return stubEl();
      return null;
    },
    querySelectorAll: () => [],
    contains: () => false,
  };
  const document: any = {
    getElementById: (id: string) => (id === 'sy-root' ? host : null),
    documentElement: { setAttribute() {}, getAttribute: () => null, lang: 'en' },
    body: stubEl(),
    addEventListener() {},
    removeEventListener() {},
    createElement: stubEl,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fetch = (url: string) => {
    const p = String(url);
    sent.push(p);
    const r = server(p);
    const answer = () => {
      if (r.network) return Promise.reject(new TypeError('Failed to fetch'));
      const status = r.status ?? 200;
      return Promise.resolve({ ok: status >= 200 && status < 300, status,
        json: () => (r.text !== undefined ? Promise.reject(new SyntaxError('not JSON')) : Promise.resolve(r.body)) });
    };
    // Answered on a later turn of the event loop, as a network answers: a page that loops on its own answers then
    // shows the loop as a count, rather than starving the test of a turn.
    const later = () => new Promise<void>((done) => setTimeout(done, 0));
    return (r.hold ? r.hold.then(later) : later()).then(answer);
  };
  const sandbox: any = {
    document, fetch, console, Intl, Date, Math, JSON, Object, Array, String, Number, Promise, Error, TypeError, isFinite, parseFloat, parseInt,
    setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame: (f: () => void) => setTimeout(f, 0),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener() {}, removeEventListener() {},
    navTo() {},
    State: { token: null, user },
    location: { hash: '#system' },
    NodeFilter: { SHOW_TEXT: 4 },
  };
  Object.assign(sandbox, extra);
  sandbox.window = sandbox;
  vm.runInNewContext(JS, sandbox);
  const settle = () => new Promise((r) => setTimeout(r, 0)).then(() => new Promise((r) => setTimeout(r, 0)));
  const render = async () => { sandbox.renderFamilistaSystem(host); for (let i = 0; i < 6; i++) await settle(); };
  const click = async (attr: string) => {
    const ev = { target: { closest: (sel: string) => (sel === '[' + attr + ']' ? stubEl() : null) }, preventDefault() {} };
    clicks.forEach((fn) => fn(ev));
    for (let i = 0; i < 6; i++) await settle();
  };
  const auth = () => (/data-sy-auth="([a-z-]+)"/.exec(html) || [])[1] || null;
  const whoami = () => sent.filter((p) => p === WHOAMI).length;
  const isProtected = () => sent.filter((p) => p.indexOf('/api/v1/system/') === 0 && p !== WHOAMI);
  return { sandbox, host, sent, render, click, auth, whoami, isProtected, html: () => html, settle };
}

// The protected reads answer, but not with an overview: these tests are about what is asked for, and an answer the
// shell cannot draw from is drawn as its empty state, as SYSTEM does when a read fails.
const REST: Reply = { status: 503, body: { success: false, message: 'Not part of this test' } };
const answering = (who: Reply, rest: Reply = REST): Server => (p) => (p === WHOAMI ? who : rest);

describe('a SYSTEM load ends when whoami fails: no recursion, no loop', () => {
  it('anonymous: one whoami, refused with 401, the signed-out card, and nothing protected — however often SYSTEM is drawn', async () => {
    const s = boot(answering({ status: 401, body: { success: false, message: 'No token provided' } }));
    await s.render();
    expect(s.whoami()).toBe(1);
    expect(s.auth()).toBe('signed-out');
    // The deep link re-applies itself up to five times at boot, and the reader may come back: none of it asks again.
    for (let i = 0; i < 10; i++) await s.render();
    expect(s.whoami()).toBe(1);
    expect(s.isProtected()).toEqual([]);
    expect(s.html()).not.toContain('sy-rail');
    expect(s.html()).toContain('data-sy-retry');
  });

  it('an expired session is the same answer: 401 ends the load and holds for the session', async () => {
    const s = boot(answering({ status: 401, body: { success: false, message: 'jwt expired', code: 'TOKEN_EXPIRED' } }), { id: 'u-owner' });
    await s.render();
    await s.render();
    expect([s.whoami(), s.auth(), s.isProtected().length]).toEqual([1, 'signed-out', 0]);
  });

  it('403 is terminal too: the server refused the question itself, and nothing protected follows', async () => {
    const s = boot(answering({ status: 403, body: { success: false, message: 'Forbidden' } }), { id: 'u-x' });
    await s.render(); await s.render();
    expect([s.whoami(), s.auth(), s.isProtected().length]).toEqual([1, 'refused', 0]);
  });

  it('a network failure is tried once, said as such, and retried only when the reader asks', async () => {
    let down = true;
    const s = boot((p) => (p === WHOAMI ? (down ? { network: true } : { body: { success: true, data: OWNER } }) : REST), { id: 'u-owner' });
    await s.render(); await s.render(); await s.render();
    expect([s.whoami(), s.auth(), s.isProtected().length]).toEqual([1, 'offline', 0]);
    down = false;
    await s.click('data-sy-retry');
    expect(s.whoami()).toBe(2);
    expect(s.auth()).toBe('owner');
    expect(s.isProtected()).toContain('/api/v1/system/capabilities');
  });

  it('a server error is "could not confirm", not a refusal and not a loop', async () => {
    const s = boot(answering({ status: 500, body: { success: false, message: 'Internal' } }), { id: 'u-owner' });
    await s.render(); await s.render();
    expect([s.whoami(), s.auth(), s.isProtected().length]).toEqual([1, 'failed', 0]);
  });
});

describe('only an explicit isPlatformOwner === true opens SYSTEM', () => {
  const MALFORMED: Array<[string, Reply]> = [
    ['a string "true"', { body: { success: true, data: { level: 'PLATFORM_OWNER', isPlatformOwner: 'true' } } }],
    ['the number 1', { body: { success: true, data: { isPlatformOwner: 1 } } }],
    ['no isPlatformOwner', { body: { success: true, data: { level: 'PLATFORM_OWNER' } } }],
    ['an empty body', { body: {} }],
    ['null', { body: null }],
    ['a body that is not JSON', { text: '<html>gateway</html>' }],
  ];
  it.each(MALFORMED)('rejects %s: invalid, one request, nothing protected', async (_label, reply) => {
    const s = boot(answering(reply), { id: 'u-owner' });
    await s.render(); await s.render();
    expect([s.whoami(), s.auth(), s.isProtected().length]).toEqual([1, 'invalid', 0]);
    expect(s.html()).not.toContain('sy-rail');
  });

  it('a club account gets the refusal and starts no protected read — not on return, not through a deep link', async () => {
    const s = boot(answering({ body: { success: true, data: CLUB } }), { id: 'u-cadmin' });
    await s.render();
    expect(s.auth()).toBe('denied');
    for (const m of ['clubs', 'overview', 'audit']) { s.sandbox.__famSystemModule = m; await s.render(); }
    expect(s.whoami()).toBe(1);
    expect(s.isProtected()).toEqual([]);
  });

  it('the Owner is asked about once, and is served the protected reads (the negative control)', async () => {
    const s = boot(answering({ body: { success: true, data: OWNER } }), { id: 'u-owner' });
    await s.render();
    expect(s.auth()).toBe('owner');
    expect(s.whoami()).toBe(1);
    expect(s.isProtected()).toEqual(expect.arrayContaining(['/api/v1/system/capabilities', '/api/v1/system/overview', '/api/v1/system/signals']));
  });

  it('callers that arrive while whoami is in flight share the one request', async () => {
    let open: () => void = () => {};
    const hold = new Promise<void>((r) => { open = r; });
    const s = boot((p) => (p === WHOAMI ? { body: { success: true, data: OWNER }, hold } : REST), { id: 'u-owner' });
    for (let i = 0; i < 5; i++) s.sandbox.renderFamilistaSystem(s.host);
    await s.settle();
    expect(s.whoami()).toBe(1);
    open();
    await s.render();
    expect([s.whoami(), s.auth()]).toEqual([1, 'owner']);
  });

  it('a session that ends mid-read (401 on a protected read) turns to signed-out and asks for nothing more', async () => {
    const s = boot((p) => (p === WHOAMI ? { body: { success: true, data: OWNER } } : { status: 401, body: { success: false, message: 'jwt expired' } }), { id: 'u-owner' });
    await s.render();
    expect(s.auth()).toBe('signed-out');
    const before = s.sent.length;
    await s.render();
    expect(s.sent.length).toBe(before);
  });
});

describe('the answer belongs to one session', () => {
  it('after a club account signs out, the Owner signing in to the same tab is asked about afresh and let in', async () => {
    let who: unknown = CLUB;
    const s = boot((p) => (p === WHOAMI ? { body: { success: true, data: who } } : REST), { id: 'u-cadmin' });
    await s.render();
    expect(s.auth()).toBe('denied');
    // app.js: doLogout, then _completeSignIn, each call the hook.
    s.sandbox.resetFamilistaSystem(); s.sandbox.State.user = null;
    expect(s.html()).toBe('');
    who = OWNER; s.sandbox.State.user = { id: 'u-owner' }; s.sandbox.resetFamilistaSystem();
    await s.render();
    expect([s.whoami(), s.auth()]).toEqual([2, 'owner']);
  });

  it('after the Owner signs out, a club account in the same tab is refused and sent nothing the Owner read', async () => {
    let who: unknown = OWNER;
    const s = boot((p) => (p === WHOAMI ? { body: { success: true, data: who } } : REST), { id: 'u-owner' });
    await s.render();
    expect(s.auth()).toBe('owner');
    const ownerReads = s.isProtected().length;
    s.sandbox.resetFamilistaSystem(); s.sandbox.State.user = null;
    who = CLUB; s.sandbox.State.user = { id: 'u-cadmin' }; s.sandbox.resetFamilistaSystem();
    await s.render();
    expect([s.whoami(), s.auth()]).toEqual([2, 'denied']);
    expect(s.isProtected().length).toBe(ownerReads);
    expect(s.html()).not.toContain('sy-rail');
  });

  it('a different person signed in without the hook is still a different session', async () => {
    let who: unknown = OWNER;
    const s = boot((p) => (p === WHOAMI ? { body: { success: true, data: who } } : REST), { id: 'u-owner' });
    await s.render();
    who = CLUB; s.sandbox.State.user = { id: 'u-cadmin' };
    await s.render();
    expect([s.whoami(), s.auth()]).toEqual([2, 'denied']);
  });

  it('an answer that lands after its session ended is dropped, not shown to the next person', async () => {
    let open: () => void = () => {};
    const hold = new Promise<void>((r) => { open = r; });
    let first = true;
    const s = boot((p) => {
      if (p !== WHOAMI) return REST;
      if (first) { first = false; return { body: { success: true, data: OWNER }, hold }; }
      return { body: { success: true, data: CLUB } };
    }, { id: 'u-owner' });
    s.sandbox.renderFamilistaSystem(s.host);
    await s.settle();
    s.sandbox.resetFamilistaSystem(); s.sandbox.State.user = { id: 'u-cadmin' };
    await s.render();
    open();
    await s.render();
    expect(s.auth()).toBe('denied');
    expect(s.isProtected()).toEqual([]);
  });

  it('a session restored from its cookie after SYSTEM asked keeps the answer, and does not ask twice', async () => {
    const s = boot(answering({ body: { success: true, data: OWNER } }), null);
    await s.render();
    expect(s.auth()).toBe('owner');
    s.sandbox.State.user = { id: 'u-owner' };   // tryAutoLogin restores the same cookie's user
    await s.render();
    expect(s.whoami()).toBe(1);
  });
});

describe('one question for the whole page: app.js asks through SYSTEM', () => {
  const APP = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');

  it('SYSTEM and the club shell share one whoami, read strictly', async () => {
    const s = boot(answering({ body: { success: true, data: OWNER } }), { id: 'u-owner' });
    const asked = s.sandbox.famPlatformIdentity();
    await s.render();
    expect((await asked).isPlatformOwner).toBe(true);
    expect(s.whoami()).toBe(1);
    const bad = boot(answering({ body: { success: true, data: { isPlatformOwner: 'true' } } }), { id: 'u-owner' });
    expect(await bad.sandbox.famPlatformIdentity()).toBeNull();
  });

  it('asks again only when told to, and only after a failure — never after a yes, a no or a 401', async () => {
    let reply: Reply = { network: true };
    const s = boot((p) => (p === WHOAMI ? reply : REST), { id: 'u-owner' });
    expect(await s.sandbox.famPlatformIdentity()).toBeNull();
    expect(await s.sandbox.famPlatformIdentity()).toBeNull();
    expect(s.whoami()).toBe(1);
    reply = { body: { success: true, data: CLUB } };
    expect((await s.sandbox.famPlatformIdentity(true)).isPlatformOwner).toBe(false);
    expect(s.whoami()).toBe(2);
    await s.sandbox.famPlatformIdentity(true);
    expect(s.whoami()).toBe(2);
    const out = boot(answering({ status: 401, body: { success: false } }), { id: 'u-owner' });
    await out.sandbox.famPlatformIdentity(); await out.sandbox.famPlatformIdentity(true);
    expect(out.whoami()).toBe(1);
  });

  it('app.js takes its answer from that question, strictly, and forgets it at every sign-in and sign-out', () => {
    const resolver = APP.slice(APP.indexOf('function _isPlatformOwner()'), APP.indexOf('var _platformOwnerKnown = null;'));
    expect(resolver).toContain('window.famPlatformIdentity(again).then(who => !!(who && who.isPlatformOwner === true))');
    // Without SYSTEM on the page, the fallback is just as strict: a string "true" is not a yes.
    expect(resolver).toContain('b.data.isPlatformOwner === true');
    expect(resolver).not.toMatch(/!!\(b && b\.data && b\.data\.isPlatformOwner\)\)/);
    const reset = APP.slice(APP.indexOf('function _famPlatformAuthorityReset()'), APP.indexOf('function _ownerHomeTitle()'));
    expect(reset).toContain('_platformAuthority = null; _platformOwnerKnown = null;');
    expect(reset).toContain('window.resetFamilistaSystem()');
    for (const fn of ['async function _completeSignIn(', 'function famMfaSetupDone()', 'function doLogout()']) {
      const body = APP.slice(APP.indexOf(fn), APP.indexOf('\n}\n', APP.indexOf(fn)));
      expect(`${fn} ${body.includes('_famPlatformAuthorityReset();')}`).toBe(`${fn} true`);
    }
  });
});

describe('the reads behind the shell', () => {
  it('are sent once each, however many renders waited on the same whoami', async () => {
    const s = boot(answering({ body: { success: true, data: OWNER } }), { id: 'u-owner' });
    for (let i = 0; i < 4; i++) s.sandbox.renderFamilistaSystem(s.host);
    await s.render();
    const sent = s.isProtected();
    for (const p of ['capabilities', 'overview', 'signals']) {
      expect(`${p}:${sent.filter((x) => x === '/api/v1/system/' + p).length}`).toBe(`${p}:1`);
    }
  });
});

// The race this pins (CI, 2026-12-16, three times): a deep link draws SYSTEM at DOMContentLoaded, before app.js has
// restored the session from its cookie, so whoami was asked about "nobody yet". A failed answer (unreachable,
// malformed) is not carried to the restored session, so the restore asked a second time: two whoami where there must
// be one. SYSTEM now waits for app.js to say the restore has decided (window.famSessionRestored), within a bound.
describe('a deep link asks whoami once, after the session restore has decided', () => {
  /** app.js still restoring: SYSTEM is drawn first, and the cookie's user arrives when the test says so. */
  function lateRestore(s: ReturnType<typeof boot>) {
    let decide!: () => void;
    s.sandbox.famSessionRestored = new Promise<void>((done) => { decide = done; });
    return async (user: { id: string } | null) => {
      s.sandbox.State.user = user;
      decide();
      for (let i = 0; i < 6; i++) await s.settle();
    };
  }

  it('asks nothing while the restore is undecided, and says it is checking', async () => {
    const s = boot(answering({ body: { success: true, data: OWNER } }), null);
    const restored = lateRestore(s);
    await s.render(); await s.render();
    expect(s.whoami()).toBe(0);
    expect(s.auth()).toBe('checking');
    expect(s.isProtected()).toEqual([]);
    await restored({ id: 'u-owner' });
    await s.render();
    expect(s.whoami()).toBe(1);
    expect(s.auth()).toBe('owner');
  });

  it('a network failure after a late restore is one whoami, the unreachable card, and nothing protected', async () => {
    const s = boot(answering({ network: true }), null);
    const restored = lateRestore(s);
    await s.render();
    await restored({ id: 'u-owner' });
    for (let i = 0; i < 3; i++) await s.render();   // app.js draws the page again once it has booted
    expect(s.whoami()).toBe(1);
    expect(s.auth()).toBe('offline');
    expect(s.isProtected()).toEqual([]);
  });

  it('a malformed identity after a late restore is one whoami, rejected, and nothing protected', async () => {
    for (const data of [{ isPlatformOwner: 'true' }, { level: 'PLATFORM_OWNER' }]) {
      const s = boot(answering({ body: { success: true, data } }), null);
      const restored = lateRestore(s);
      await s.render();
      await restored({ id: 'u-owner' });
      for (let i = 0; i < 3; i++) await s.render();
      expect(s.whoami()).toBe(1);
      expect(s.auth()).toBe('invalid');
      expect(s.isProtected()).toEqual([]);
    }
  });

  it('a restore that finds no session is one whoami, refused (401), the signed-out card', async () => {
    const s = boot(answering({ status: 401, body: { success: false } }), null);
    const restored = lateRestore(s);
    await s.render();
    await restored(null);
    await s.render();
    expect(s.whoami()).toBe(1);
    expect(s.auth()).toBe('signed-out');
  });

  it('a restore that fails (its promise rejects) is a decided restore: one whoami', async () => {
    const s = boot(answering({ network: true }), null);
    s.sandbox.famSessionRestored = Promise.reject(new Error('restore failed'));
    s.sandbox.famSessionRestored.catch(() => undefined);
    await s.render(); await s.render();
    expect(s.whoami()).toBe(1);
    expect(s.auth()).toBe('offline');
  });

  it('a restore that never decides holds SYSTEM for at most the bound, then asks once', async () => {
    const s = boot(answering({ status: 401, body: { success: false } }), null);
    s.sandbox.famSessionRestored = new Promise<void>(() => undefined);   // never settles
    const t0 = Date.now();
    await s.render();
    expect(s.whoami()).toBe(0);
    while (s.whoami() === 0 && Date.now() - t0 < 10_000) await new Promise((r) => setTimeout(r, 50));
    const waited = Date.now() - t0;
    for (let i = 0; i < 6; i++) await s.settle();
    await s.render();
    expect(waited).toBeGreaterThanOrEqual(3_900);
    expect(waited).toBeLessThan(6_000);
    expect(s.whoami()).toBe(1);
    expect(s.auth()).toBe('signed-out');
  }, 15_000);

  it('a sign-in while the restore is undecided ends that question unsent; the new person is asked once', async () => {
    const s = boot(answering({ body: { success: true, data: CLUB } }), null);
    const restored = lateRestore(s);
    await s.render();
    s.sandbox.resetFamilistaSystem(); s.sandbox.State.user = { id: 'u-cadmin' };   // app.js: _completeSignIn
    await restored({ id: 'u-cadmin' });
    await s.render();
    expect(s.whoami()).toBe(1);
    expect(s.auth()).toBe('denied');
    expect(s.isProtected()).toEqual([]);
  });

  it('after a late restore, sign-out and a switch to another account are each asked about once, and nothing carries over', async () => {
    const who: Record<string, Reply> = {
      'u-owner': { body: { success: true, data: OWNER } },
      anon: { status: 401, body: { success: false } },
      'u-cadmin': { body: { success: true, data: CLUB } },
    };
    let current = 'u-owner';
    const s = boot((p) => (p === WHOAMI ? who[current] : REST), null);
    const restored = lateRestore(s);
    await s.render();
    await restored({ id: 'u-owner' });
    await s.render();
    expect([s.whoami(), s.auth()]).toEqual([1, 'owner']);
    const ownerReads = s.isProtected().length;
    expect(ownerReads).toBeGreaterThan(0);

    current = 'anon';   // app.js: doLogout
    s.sandbox.resetFamilistaSystem(); s.sandbox.State.user = null;
    await s.render(); await s.render();
    expect([s.whoami(), s.auth()]).toEqual([2, 'signed-out']);

    current = 'u-cadmin';   // app.js: _completeSignIn, a different account in the same tab
    s.sandbox.resetFamilistaSystem(); s.sandbox.State.user = { id: 'u-cadmin' };
    await s.render(); await s.render();
    expect([s.whoami(), s.auth()]).toEqual([3, 'denied']);
    expect(s.isProtected().length).toBe(ownerReads);   // the club account is sent nothing the Owner read
  });

  it('the card follows the platform language when it settles after SYSTEM was drawn, and asks the server nothing for it', async () => {
    let room = 'en';
    const listeners: Array<(tag: string) => void> = [];
    const I18N = {
      roomLocales: () => [['en', 'English (UK)', 'ltr', 'en-GB'], ['ar', 'العربية', 'rtl', 'ar']],
      roomLocale: () => room,
      onChange: (fn: (tag: string) => void) => { listeners.push(fn); return () => undefined; },
    };
    const s = boot(answering({ network: true }), null, { I18N });
    s.host.isConnected = true;
    const restored = lateRestore(s);
    await s.render();
    await restored({ id: 'u-owner' });
    await s.render();
    expect(s.html()).toContain('dir="ltr"');
    expect(listeners).toHaveLength(1);   // one subscription, however often SYSTEM is drawn
    room = 'ar';                          // the platform's Arabic bundle has loaded
    listeners.forEach((fn) => fn('ar'));
    for (let i = 0; i < 6; i++) await s.settle();
    expect(s.html()).toContain('dir="rtl"');
    expect(s.html()).toContain('lang="ar"');
    expect(s.auth()).toBe('offline');
    expect(s.whoami()).toBe(1);
    expect(s.isProtected()).toEqual([]);
  });

  it('app.js says when its restore has decided: on every way out of tryAutoLogin, and at once when there is none', () => {
    const APP = fs.readFileSync(path.join(__dirname, '..', 'public/app.js'), 'utf8');
    expect(APP).toContain('window.famSessionRestored = new Promise(');
    const restore = APP.slice(APP.indexOf('async function tryAutoLogin()'), APP.indexOf('\n}\n', APP.indexOf('async function tryAutoLogin()')));
    expect(restore).toMatch(/\} finally \{[^}]*_famSessionRestoreSettled\(\);\s*\}\s*$/);
    const boot = APP.slice(APP.indexOf('if (resetToken) {'), APP.indexOf('} else {', APP.indexOf('if (resetToken) {')));
    expect(boot).toContain('_famSessionRestoreSettled();');
  });
});
