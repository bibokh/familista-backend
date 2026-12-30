/**
 * tests/session-lifecycle.unit.test.ts
 *
 * What one session asked for never reaches the next.
 *
 * The client's own code from public/app.js, unchanged, in a VM. The server here answers only when a test tells it to, so
 * "the answer came after the sign-out" is an order of events and not a delay somebody hopes is long enough. Each rule
 * has its control: the same steps without the change of session, where the answer does arrive.
 *
 * The whole page, with the real server, is proved in tools/components/session-isolation-proof.cjs (P41).
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const cut = (from: string, to: string) => {
  const a = APP.indexOf(from), b = APP.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`not found: ${a < 0 ? from : to}`);
  return APP.slice(a, b);
};
const CLIENT = cut('class ApiError extends Error', 'const BackendHealth = (function') + cut('const FamSession = (function', '// ── Legacy helpers');
const RESTORE = cut('async function tryAutoLogin()', '\n}\n') + '\n}\n';

const ALICE = { id: 'alice', role: 'CLUB_ADMIN' }, BOB = { id: 'bob', role: 'PLAYER' };
const ACCOUNT = 'familista.session.account';
const tokenOf = (sub: string) => ['h', Buffer.from(JSON.stringify({ sub })).toString('base64url'), 's'].join('.');
const settle = () => new Promise((r) => setTimeout(r, 12));

interface Call { method: string; url: string; auth: string | null; answer: (body: unknown, status?: number) => void; fail: () => void }
interface Api {
  get: (p: string, o?: object) => Promise<unknown>; post: (p: string, b?: object) => Promise<unknown>; refreshTokens: () => Promise<boolean>;
  beginSession: () => void; endSession: () => unknown; inflightCount: () => number;
}
interface Session { begin: (u: unknown) => boolean; end: (o?: object) => void; check: () => boolean; ended: () => boolean }

function storage(seed: Record<string, string> = {}) {
  const m = new Map(Object.entries(seed));
  return { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); }, clear: () => m.clear() };
}

function page(o: { user?: { id: string } | null; stored?: Record<string, string> } = {}) {
  const calls: Call[] = [], replaced: string[] = [], toasts: string[] = [], booted: unknown[] = [], alarms: unknown[] = [];
  const listeners: Record<string, (e: object) => void> = {};
  const login = { style: {} as Record<string, string>, inert: false };
  const State: Record<string, unknown> = { token: null, user: null, players: [], analytics: null, backendHealthy: true, transfer: { targets: [] } };
  const win: Record<string, unknown> = {
    localStorage: storage(o.stored), sessionStorage: storage({ 'familista.vision.v1.alice': '{}' }), addEventListener: (t: string, f: (e: object) => void) => { listeners[t] = f; },
    location: { pathname: '/', replace: (u: string) => { replaced.push(u); } },
  };
  const fetch = (url: string, init: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {}) => new Promise((resolve, reject) => {
    init.signal?.addEventListener('abort', () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e); });
    calls.push({ method: init.method || 'GET', url: url.replace('/api/v1', ''), auth: init.headers?.Authorization || null,
      answer: (body, status = 200) => resolve({ ok: status < 400, status, text: async () => JSON.stringify(body), json: async () => body }),
      fail: () => reject(new TypeError('Failed to fetch')) });
  });
  const sandbox: Record<string, unknown> = {
    window: win, State, fetch, navigator: { onLine: true }, localStorage: win.localStorage, API_BASE: '/api/v1',
    document: { documentElement: { classList: { add: () => undefined } }, getElementById: () => login },
    FAM_CONFIG: { API_BASE: '/api/v1', REQUEST_TIMEOUT_MS: 5000, COLD_START_TIMEOUT_MS: 5000, RETRY_COUNT: 2, RETRY_BACKOFF_MS: 1, RETRYABLE_STATUSES: [0, 408, 425, 429, 502, 503, 504] },
    BackendHealth: { notifyOffline: () => { alarms.push(1); } }, showToast: (m: string) => toasts.push(m), bootApp: () => booted.push(State.user), _famShowMfaSetup: () => undefined,
    _famSessionRestoreSettled: () => undefined, atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
    AbortController, FormData, TypeError, setTimeout, clearTimeout, console: { log: () => undefined, warn: () => undefined, error: () => undefined },
  };
  win.State = State;
  vm.createContext(sandbox);
  vm.runInContext(`${CLIENT}\n${RESTORE}\n;this.__o = { api: FamilistaAPI, session: FamSession, own: _famOwn, restore: tryAutoLogin };`, sandbox);
  const out = sandbox.__o as { api: Api; session: Session; own: (k: string) => string; restore: () => Promise<void> };
  const L = win.localStorage as ReturnType<typeof storage>;
  if (o.user) { out.session.begin(o.user); State.user = o.user; State.token = 'token-of-' + o.user.id; }
  const to = (url: string) => calls.filter((c) => c.url === url);
  return { ...out, State, calls, to, replaced, toasts, booted, alarms, login, L, S: win.sessionStorage as ReturnType<typeof storage>,
    otherTab: (v: string) => { L.setItem(ACCOUNT, v); listeners.storage({ key: ACCOUNT }); }, broughtBack: () => listeners.pageshow({ persisted: true }) };
}
/** What became of a promise: its value, or the code it was refused with; `pending` while neither. */
const track = (p: Promise<unknown>) => { const t: { got: unknown } = { got: 'pending' }; p.then((v) => { t.got = v; }, (e) => { t.got = e.code; }); return t; };

describe('an answer belongs to the session that asked', () => {
  it('control: with the same person still there, the answer arrives and is held for the next reader', async () => {
    const p = page({ user: ALICE });
    const read = track(p.api.get('/players'));
    p.to('/players')[0].answer({ data: ['alice sees'] });
    await settle();
    expect(read.got).toEqual({ data: ['alice sees'] });
    expect(await p.api.get('/players')).toEqual({ data: ['alice sees'] });
    expect(p.to('/players')).toHaveLength(1);
  });

  it('a read and a write answered after the session ended are both refused, and neither is sent again', async () => {
    const p = page({ user: ALICE });
    const read = track(p.api.get('/players')), kept = track(p.api.get('/me/context', { cancelOnNav: false })), write = track(p.api.post('/notes', {}));
    p.api.endSession();
    for (const c of p.calls) c.answer({ data: ['alice sees'] });
    await settle();
    expect([read.got, kept.got, write.got]).toEqual(['ABORTED', 'ABORTED', 'ABORTED']);
    expect(p.calls).toHaveLength(3);
  });

  it('a refusal that comes after the session ended starts no token refresh', async () => {
    const p = page({ user: ALICE });
    const write = track(p.api.post('/notes', {}));
    p.api.endSession();
    p.to('/notes')[0].answer({ message: 'expired' }, 401);
    await settle();
    expect([write.got, p.to('/auth/refresh').length]).toEqual(['ABORTED', 0]);
  });

  it('a connection that fails after the session changed raises no alarm for the next person; control: his own does', async () => {
    const p = page();
    const before = track(p.api.get('/players'));
    p.session.begin(BOB); p.State.user = BOB;
    p.to('/players')[0].fail();
    await settle();
    expect([before.got, p.State.backendHealthy, p.alarms.length, p.to('/players').length]).toEqual(['ABORTED', true, 0, 1]);
    const his = track(p.api.get('/players'));
    p.to('/players')[1].fail();
    await settle();
    expect([his.got, p.State.backendHealthy, p.alarms.length, p.to('/players').length]).toEqual(['pending', false, 1, 3]);
  });

  it('the reads a session shared are let go of when it ends', () => {
    const p = page({ user: ALICE });
    void p.api.get('/players').catch(() => undefined);
    expect(p.api.inflightCount()).toBe(1);
    p.api.endSession();
    expect(p.api.inflightCount()).toBe(0);
  });

  it('the next person neither joins the last one\'s read nor is answered from it', async () => {
    const p = page();
    const before = track(p.api.get('/me/context'));
    p.session.begin(BOB); p.State.user = BOB; p.State.token = 'token-of-bob';
    const bob = track(p.api.get('/me/context'));
    expect(p.to('/me/context').map((c) => c.auth)).toEqual([null, 'Bearer token-of-bob']);
    p.to('/me/context')[0].answer({ data: 'somebody else' });
    await settle();
    expect([before.got, bob.got]).toEqual(['ABORTED', 'pending']);
    // the last one's read finishing does not take this one's shared read away
    const again = track(p.api.get('/me/context'));
    expect(p.to('/me/context')).toHaveLength(2);
    p.to('/me/context')[1].answer({ data: 'bob' });
    await settle();
    expect([bob.got, again.got]).toEqual([{ data: 'bob' }, { data: 'bob' }]);
    expect(await p.api.get('/me/context')).toEqual({ data: 'bob' });
  });

  it('once it has ended the page sends nothing in anybody\'s name; what carries no session still goes', async () => {
    const p = page({ user: ALICE });
    p.api.endSession();
    const sent = p.calls.length;
    await expect(p.api.get('/players')).rejects.toMatchObject({ code: 'ABORTED' });
    await expect(p.api.post('/players', {})).rejects.toMatchObject({ code: 'ABORTED' });
    expect(p.calls).toHaveLength(sent);
    void p.api.get('/health', { auth: false }).catch(() => undefined);
    expect(p.calls).toHaveLength(sent + 1);
  });
});

describe('a read belongs to the club it was asked for', () => {
  const twice = async (changeClub: boolean) => {
    const p = page({ user: ALICE });
    const first = track(p.api.get('/teams'));
    if (changeClub) { const w = p.api.post('/me/context', { clubId: 'b' }); p.to('/me/context')[0].answer({ data: {} }); await w; }
    const second = track(p.api.get('/teams'));
    p.to('/teams').forEach((c, i) => c.answer({ data: i === 0 ? 'club A' : 'club B' }));
    await settle();
    return { sent: p.to('/teams').length, first: first.got, second: second.got, held: await p.api.get('/teams') };
  };
  it('control: in one club two readers share one request', async () => {
    expect(await twice(false)).toEqual({ sent: 1, first: { data: 'club A' }, second: { data: 'club A' }, held: { data: 'club A' } });
  });
  it('after a change of club the read under way is neither joined nor kept for the new club', async () => {
    expect(await twice(true)).toEqual({ sent: 2, first: { data: 'club A' }, second: { data: 'club B' }, held: { data: 'club B' } });
  });
});

describe('a refreshed token is taken only for the person on the page', () => {
  const refresh = async (sub: string, meanwhile?: (p: ReturnType<typeof page>) => void) => {
    const p = page({ user: ALICE });
    const done = p.api.refreshTokens();
    if (meanwhile) meanwhile(p);
    p.to('/auth/refresh')[0].answer({ data: { accessToken: tokenOf(sub) } });
    return { ok: await done, token: p.State.token, replaced: p.replaced.length, loggedOut: p.to('/auth/logout').length };
  };
  it('control: the same person\'s token is taken', async () => {
    expect(await refresh('alice')).toEqual({ ok: true, token: tokenOf('alice'), replaced: 0, loggedOut: 0 });
  });
  it('somebody else\'s ends this page, and does not sign that person out', async () => {
    expect(await refresh('bob')).toEqual({ ok: false, token: null, replaced: 1, loggedOut: 0 });
  });
  it('one that arrives after the session ended is not taken', async () => {
    expect(await refresh('alice', (p) => { p.api.endSession(); p.State.token = null; })).toMatchObject({ ok: false, token: null });
  });
});

describe('signing out', () => {
  it('empties what is shared at once, has the server revoke the session, and then replaces the page, once', async () => {
    const p = page({ user: ALICE });
    Object.assign(p.State, { players: [{ weeklyWage: 98765 }], analytics: { a: 1 }, context: { clubId: 'a' }, transfer: { targets: [1] } });
    p.session.end(); p.session.end();
    expect(p.State).toEqual({ token: null, user: null, players: [], analytics: null, backendHealthy: true, transfer: { targets: [] } });
    expect([p.login.inert, p.S.getItem('familista.vision.v1.alice'), p.L.getItem(ACCOUNT)]).toEqual([true, null, 'ending']);
    await settle();
    expect([p.to('/auth/logout').length, p.replaced.length]).toEqual([1, 0]);
    p.to('/auth/logout')[0].answer({});
    await settle();
    expect([p.replaced, p.L.getItem(ACCOUNT)]).toEqual([['/'], 'out']);
  });

  it('waits for a token refresh under way, whose cookies would otherwise outlive the sign-out', async () => {
    const p = page({ user: ALICE });
    void p.api.refreshTokens();
    p.session.end();
    await settle();
    expect(p.to('/auth/logout')).toHaveLength(0);
    p.to('/auth/refresh')[0].answer({ data: { accessToken: tokenOf('alice') } });
    await settle();
    expect(p.to('/auth/logout')).toHaveLength(1);
  });

  it('a sign-out the server refused still replaces the page, and the next load finishes it before restoring anybody', async () => {
    const p = page({ user: ALICE });
    p.session.end();
    await settle();
    p.to('/auth/logout')[0].answer({}, 500);
    await settle();
    expect([p.replaced.length, p.L.getItem(ACCOUNT)]).toEqual([1, 'ending']);
    const next = page({ stored: { [ACCOUNT]: 'ending' } });
    const restoring = next.restore();
    await settle();
    expect(next.calls.map((c) => c.url)).toEqual(['/auth/logout']);
    next.to('/auth/logout')[0].answer({});
    await restoring;
    expect([next.State.user, next.booted.length, next.L.getItem(ACCOUNT)]).toEqual([null, 0, 'out']);
  });

  it('a late confirmation does not undo a sign-in made meanwhile', async () => {
    const p = page({ stored: { [ACCOUNT]: 'ending' } });
    const restoring = p.restore();
    p.session.begin(BOB); p.State.user = BOB;
    await settle();
    p.to('/auth/logout')[0].answer({});
    await restoring;
    expect([p.L.getItem(ACCOUNT), p.session.check()]).toEqual(['bob', false]);
  });
});

describe('the account belongs to the browser, not to one tab', () => {
  it('control: another tab of the same person changes nothing', () => {
    const p = page({ user: ALICE });
    p.otherTab('alice');
    expect([p.session.ended(), p.replaced.length]).toEqual([false, 0]);
  });
  it.each([['signs out', 'ending'], ['signs somebody else in', 'bob']])('another tab %s: this one empties and is replaced, and revokes nothing', (_n, value) => {
    const p = page({ user: ALICE });
    p.State.players = [1];
    p.otherTab(value);
    expect([p.State.players, p.State.user, p.replaced.length, p.to('/auth/logout').length, p.L.getItem(ACCOUNT)]).toEqual([[], null, 1, 0, value]);
  });
  it('a tab that was not told notices on its next request, before anything is sent', async () => {
    const p = page({ user: ALICE });
    p.L.setItem(ACCOUNT, 'bob');
    await expect(p.api.post('/players', {})).rejects.toMatchObject({ code: 'ABORTED' });
    expect([p.to('/players').length, p.replaced.length]).toEqual([0, 1]);
  });
  it('a page the browser brings back whole is asked whose it is', () => {
    const p = page({ user: ALICE });
    p.broughtBack();
    expect(p.replaced).toHaveLength(0);
    p.L.setItem(ACCOUNT, 'bob');
    p.broughtBack();
    expect(p.replaced.length).toBeGreaterThan(0);
  });
  it('signing in as somebody else on a page that still holds a person starts a new page', () => {
    const p = page({ user: ALICE });
    expect([p.session.begin(BOB), p.State.user, p.replaced.length, p.L.getItem(ACCOUNT)]).toEqual([false, null, 1, 'bob']);
  });
});

describe('a session being restored does not replace somebody who signed in meanwhile', () => {
  it('control: with nobody signing in, the restored person is let in', async () => {
    const p = page();
    const restoring = p.restore();
    await settle();
    p.to('/auth/me')[0].answer({ data: ALICE });
    await settle();
    p.to('/auth/refresh')[0].answer({ data: { accessToken: 'a-token' } });
    await restoring;
    expect([p.State.user, p.State.token, p.booted.length, p.L.getItem(ACCOUNT)]).toEqual([ALICE, 'a-token', 1, 'alice']);
  });
  it('the restore\'s answer comes after another person signed in: he stays', async () => {
    const p = page();
    const restoring = p.restore();
    await settle();
    p.session.begin(BOB); p.State.user = BOB; p.State.token = 'token-of-bob';
    p.to('/auth/me')[0].answer({ data: ALICE });
    await restoring;
    expect([p.State.user, p.State.token, p.booted.length, p.L.getItem(ACCOUNT)]).toEqual([BOB, 'token-of-bob', 0, 'bob']);
  });
});

describe('what a page keeps in the browser is filed under its writer', () => {
  const NOTES = 'familista.training.mednotes.v1';
  it('each account has its own, and nobody and an ended session have neither', () => {
    const p = page({ user: ALICE });
    expect(p.own(NOTES)).toBe(NOTES + '@alice');
    p.State.user = BOB;
    expect(p.own(NOTES)).toBe(NOTES + '@bob');
    p.session.end();
    expect(p.own(NOTES)).toBe(NOTES + '@nobody');
  });
  it('an entry without an owner is given to nobody: not to the person restored, not to one who signs in, and it is not touched', async () => {
    const old = { [NOTES]: 'note', [NOTES + '::academy:elite']: 'note', 'familista.academy.v1': '{}', 'familista.squad.tactics.v1': '{}' };
    const kept = (p: ReturnType<typeof page>) => Object.fromEntries(Array.from({ length: p.L.length }, (_, i) => p.L.key(i)!).filter((k) => k !== ACCOUNT).map((k) => [k, p.L.getItem(k)]));
    const here = page({ stored: { ...old } });
    const restoring = here.restore();
    await settle();
    here.to('/auth/me')[0].answer({ data: ALICE });
    await settle();
    here.to('/auth/refresh')[0].answer({ data: { accessToken: 'a-token' } });
    await restoring;
    expect([here.State.user, here.L.getItem(here.own(NOTES))]).toEqual([ALICE, null]);
    expect(kept(here)).toEqual(old);
    const later = page({ stored: { ...old } });
    later.session.begin(BOB); later.State.user = BOB;
    expect(later.L.getItem(later.own(NOTES))).toBeNull();
    later.session.end();
    expect(kept(later)).toEqual(old);
  });
  it('and nothing in the application renames or deletes one', () => {
    const removals = APP.split('\n').filter((l) => /\bL\.removeItem\(|localStorage\.(removeItem|clear)\(/.test(l)).map((l) => (/(?:removeItem|clear)\(([^)]*)\)/.exec(l) || [])[1]);
    expect(removals).toEqual(["'familista.locale'", "'fam_token'", "'fam_refresh'", "'fam_user'"]);
  });
  it('every note, template, tactic, board and listing is read and written through that rule', () => {
    const direct = APP.split('\n').filter((l) => /(localStorage|\bL)\.(getItem|setItem)\((SQ_|TR_|_TR_|MN_|MEDN_|AT_|TF_)/.test(l));
    expect(direct).toEqual([]);
    expect(APP).toContain("return _famOwn(id === 'first-team' ? base : base + '::' + id);");
  });
  it('and a signed-in club\'s players are not written to the browser at all', () => {
    expect(cut('function _sqSave() {', '\n}\n')).toContain('if (_sqSignedIn() ||');
  });
});

describe('every way in and out goes through it', () => {
  const body = (from: string) => cut(from, '\n}\n');
  it('signing out and finishing two-step setup end the session', () => {
    for (const fn of ['function doLogout()', 'function famMfaSetupDone()']) expect(`${fn} ${body(fn).includes('FamSession.end();')}`).toBe(`${fn} true`);
  });
  it('a sign-in begins one before anybody is written to State, and stops when the page is being replaced', () => {
    const b = body('async function _completeSignIn(');
    expect(b).toContain('if (!FamSession.begin(user)) return;');
    expect(b.indexOf('FamSession.begin(user)')).toBeLessThan(b.indexOf('State.user  = user'));
  });
  it('nothing but the sign-in screen is drawn while the page is being replaced', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.css'), 'utf8');
    expect(css).toContain('html.fam-session-over body > :not(#login-screen){ display:none !important; }');
  });
});
