/* eslint-env node, browser */
// tools/components/session-isolation-proof.cjs
//
// P41 of the design proof: when the person at the browser changes, nothing the last one loaded is left.
//
// Everybody here signs in through the application's own form, with a password, against the real server and a real
// PostgreSQL, so the cookies, the refresh token and what each role may read are the product's own. Each change of person
// is proved twice: with the first session settled, and with its reads still on the wire when it ends, held here and
// answered only afterwards, so the order is certain and not a matter of luck.
//
// "Nothing is left" is asked of five places: the application's State, the document (hidden parts and form values too),
// localStorage, sessionStorage, and a V8 heap snapshot, which also holds what the page modules keep to themselves and no
// list of variables would name. Every absence has its positive control: the same question, asked before the sign-out,
// finds the player, his salary and his injury, and the salary and the injury are read off the screen.
'use strict';
const path = require('path');

const PASSWORD = 'Proof-Session-2026!';
const CLUB = { a: '41a00000-0000-4000-8000-00000000000a', b: '41b00000-0000-4000-8000-00000000000b' };
const TEAM = { a: '41a00000-0000-4000-8000-0000000000aa', b: '41b00000-0000-4000-8000-0000000000bb' };
const PLAYER = { a: '41a00000-0000-4000-8000-0000000000a1', b: '41b00000-0000-4000-8000-0000000000b1' };
const NOTE = 'Proofnote for the staff alone';
// What the first person, club A's administrator, is entitled to see. `club`, `player`: a member of the club may know them.
// `figure`: the salary as the player's panel prints it.
const SECRET = { club: 'Zebravale Rovers', player: 'Okaforxen', wage: '98765', figure: '€99K', injury: 'Proofrupture', person: 'zebra.admin' };
const PEOPLE = {
  coachA: { id: '41a00000-0000-4000-8000-0000000000c2', email: 'coach.a@familista.test', club: 'a', account: 'COACH', role: 'YOUTH_COACH', team: true },
  playerA: { id: '41a00000-0000-4000-8000-0000000000c3', email: 'player.a@familista.test', club: 'a', account: 'PLAYER', role: 'PLAYER', team: true },
  parentA: { id: '41a00000-0000-4000-8000-0000000000c4', email: 'parent.a@familista.test', club: 'a', account: 'PARENT', role: 'PARENT', team: true },
  // The first person is a different administrator of club A each time: the server counts sign-ins by account.
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => ['adminA' + n, { id: `41a00000-0000-4000-8000-0000000000d${n}`, email: `${SECRET.person}${n}@familista.test`, club: 'a', account: 'CLUB_ADMIN', role: 'CLUB_ADMIN' }])),
  adminB: { id: '41b00000-0000-4000-8000-0000000000c5', email: 'admin.b@familista.test', club: 'b', account: 'CLUB_ADMIN', role: 'CLUB_ADMIN' },
};

module.exports = async function proofSessionIsolation({ browser, check, OUT, ROOT, BASE, db }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const { hashPassword } = require(path.join(ROOT, 'dist/utils/password'));

  // ── two clubs, five people, a player with a salary and an injury in each ────────────────────────────────────────
  const passwordHash = await hashPassword(PASSWORD);
  for (const [k, name] of [['a', SECRET.club], ['b', 'Quillfeather Town']]) {
    await db.club.create({ data: { id: CLUB[k], name, city: 'X' } });
    await db.team.create({ data: { id: TEAM[k], clubId: CLUB[k], name: 'First Team' } });
    await db.player.create({ data: { id: PLAYER[k], clubId: CLUB[k], teamId: TEAM[k], firstName: 'Proof', lastName: k === 'a' ? SECRET.player : 'Quillen', number: 9, isActive: true, isInjured: true,
      position: 'ST', nationality: 'X', flag: 'x', dateOfBirth: new Date('2004-04-01'), height: 180, weight: 75, weeklyWage: k === 'a' ? Number(SECRET.wage) : 11111 } });
    await db.playerInjury.create({ data: { playerId: PLAYER[k], injuryType: k === 'a' ? SECRET.injury : 'Strain', bodyPart: 'Knee', severity: 'MODERATE' } });
  }
  for (const p of Object.values(PEOPLE)) {
    await db.user.create({ data: { id: p.id, clubId: CLUB[p.club], email: p.email, passwordHash, firstName: 'Proof', lastName: 'Person', role: p.account } });
    await db.membership.create({ data: { userId: p.id, clubId: CLUB[p.club], role: p.role, teamId: p.team ? TEAM[p.club] : null } });
  }
  // The platform's owner is the proof's own (product-design-browser-proof.cjs); here he signs in with a password too.
  const owner = await db.user.findFirst({ where: { email: 'owner@familista.test' }, select: { id: true, passwordHash: true } });
  await db.user.update({ where: { id: owner.id }, data: { passwordHash } });
  const WHO = { ...PEOPLE, owner: { id: owner.id, email: 'owner@familista.test' } };

  // ── the browser ─────────────────────────────────────────────────────────────────────────────────────────────────
  async function open() {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await ctx.addInitScript(() => { try { localStorage.setItem('familista.locale', 'en-GB'); } catch (_) { /* private mode */ } });
    const tab = async () => {
      const page = await ctx.newPage();
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message.slice(0, 160)));
      await page.goto(BASE + '/', { waitUntil: 'load' });
      return page;
    };
    return { ctx, tab, page: await tab() };
  }
  /** In the application's own form. */
  async function signIn(page, who) {
    await page.waitForFunction(() => { const l = document.getElementById('login-screen'); return l && getComputedStyle(l).display !== 'none' && !l.inert; }, null, { timeout: 15000 });
    await page.fill('#login-email', WHO[who].email);
    await page.fill('#login-password', PASSWORD);
    await page.click('#login-btn');
    await page.waitForFunction((id) => window.State && State.user && State.user.id === id && State.context && getComputedStyle(document.getElementById('main-app')).display !== 'none', WHO[who].id, { timeout: 20000 });
  }
  /** The first person at work: in the club, the squad loaded, the player's salary and then his injury on the screen. */
  async function work(page) {
    await page.evaluate((id) => { window.openClub(id); }, CLUB.a);
    await page.waitForFunction((name) => JSON.stringify(State.players || []).includes(name), SECRET.player, { timeout: 20000 });
    await page.evaluate((id) => window.openPlayerModal(id), PLAYER.a);
    const read = (tab, want) => page.waitForFunction(([t, w]) => {
      window.playerModalTab(t); const m = document.getElementById('player-modal-content');
      return !!m && m.getClientRects().length > 0 && m.innerText.includes(w);
    }, [tab, want], { timeout: 6000 }).then(() => true, () => false);
    return { injury: await read('injuries', SECRET.injury), wage: await read('overview', SECRET.figure) };
  }
  const signOut = async (page) => {
    await page.evaluate(() => { window.doLogout(); });
    await replaced(page);
  };
  /** The page that held the session is gone: a new document, at the sign-in screen. */
  const replaced = (page) => page.waitForFunction(() => window.State && !window.__firstSession && document.readyState === 'complete'
    && getComputedStyle(document.getElementById('login-screen')).display !== 'none', null, { timeout: 15000 }).then(() => true, () => false);
  const markDocument = (page) => page.evaluate(() => { window.__firstSession = true; });

  /** Which of `secrets` the page still holds, and where. */
  async function holds(page, secrets, withHeap) {
    const found = await page.evaluate((all) => {
      const places = {
        state: (() => { try { return JSON.stringify(window.State); } catch (_) { return Object.keys(State).map((k) => { try { return JSON.stringify(State[k]); } catch (__) { return ''; } }).join(); } })(),
        document: document.documentElement.outerHTML + [...document.querySelectorAll('input,textarea,select')].map((e) => e.value).join('\n'),
        address: location.href, localStorage: JSON.stringify({ ...localStorage }), sessionStorage: JSON.stringify({ ...sessionStorage }),
      };
      const out = [];
      for (const [name, value] of Object.entries(all)) for (const [place, text] of Object.entries(places)) if (String(text).includes(value)) out.push(name + ' in ' + place);
      return out;
    }, secrets);
    if (withHeap) {
      const cdp = await page.context().newCDPSession(page);
      const chunks = [];
      cdp.on('HeapProfiler.addHeapSnapshotChunk', (e) => chunks.push(e.chunk));
      await cdp.send('HeapProfiler.collectGarbage');
      await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
      await cdp.detach();
      // The snapshot's own strings: every string alive in the page. Its numbers are sizes and offsets, not the page's, so
      // the salary is asked after as the text it was printed as.
      const heap = JSON.parse(chunks.join('')).strings.join('\n');
      for (const [name, value] of Object.entries(secrets)) if (name !== 'wage' && heap.includes(value)) out(name + ' in the heap');
      // A snapshot that could not be read would find nothing: it must hold a word the page certainly does.
      if (!heap.includes('familista.session.account')) out('the heap snapshot is unreadable');
    }
    return found;
    function out(x) { found.push(x); }
  }
  /** Reads held back until release(): what the first session asked for and never saw answered. */
  async function hold(ctx, pattern) {
    const waiting = []; let open = false, held = 0;
    await ctx.route(pattern, async (route) => {
      if (open || route.request().method() !== 'GET') return route.continue().catch(() => {});
      held++;
      const answer = await route.fetch().catch(() => null);          // the server answers now, as the first person…
      await new Promise((ok) => waiting.push(ok));                   // …and the browser hears it later
      return answer ? route.fulfill({ response: answer }).catch(() => {}) : route.abort().catch(() => {});
    });
    return { count: () => held, release: async () => { open = true; waiting.splice(0).forEach((ok) => ok()); await sleep(400); await ctx.unroute(pattern); } };
  }

  // ── 1 · every change of person, settled and with the first one's reads in flight ────────────────────────────────
  // `keeps`: what the second person is entitled to know himself. A member of the club knows the club and the player's
  // name; the Owner sees every club. Nobody here may know the salary or the injury, except through his own role.
  const CHANGES = [
    ['another club\'s administrator', 'adminB', []],
    ['a coach of the same club', 'coachA', ['club', 'player']],
    ['a player of the same club', 'playerA', ['club', 'player']],
    ['a parent of the same club', 'parentA', ['club', 'player']],
    ['the Platform Owner', 'owner', ['club']],
  ];
  const without = (keys) => Object.fromEntries(Object.entries(SECRET).filter(([k]) => !keys.includes(k)));
  for (const [i, [label, second, keeps]] of CHANGES.entries()) {
    const first = 'adminA' + (i + 1);
    for (const inFlight of [false, true]) {
      const how = inFlight ? 'with the first one\'s reads in flight' : 'settled';
      const s = await open();
      await signIn(s.page, first);
      const shown = await work(s.page);
      const before = await holds(s.page, SECRET, !inFlight);
      const wanted = ['state', 'document'].concat(inFlight ? [] : ['the heap']);
      const had = Object.keys(SECRET).filter((k) => before.some((b) => b.startsWith(k + ' in ')));
      check(`P41 control, before ${label} (${how}): the administrator's club, player, salary and injury are loaded, and the salary and the injury are on the screen`,
        shown.wage && shown.injury && had.length === Object.keys(SECRET).length && wanted.every((w) => before.some((b) => b.endsWith(w))), { shown, before });
      await markDocument(s.page);
      let held = null;
      if (inFlight) {
        held = await hold(s.ctx, /\/api\/v1\/(me\/context|players|teams|analytics|matches)(\?|\/|$)/);
        await s.page.evaluate(() => { for (const u of ['/me/context', '/players?limit=200', '/teams?isActive=true&limit=200']) FamilistaAPI.get(u, { fresh: true }).then((r) => { window.__late = r; }).catch(() => {}); });
        for (let i = 0; i < 40 && held.count() < 3; i++) await sleep(50);
      }
      await signOut(s.page);
      const at = await holds(s.page, SECRET, !inFlight);
      check(`P41 after the administrator signs out (${how}, next: ${label}): a new page, and none of it in State, the document, the address, storage${inFlight ? '' : ' or the heap'}`,
        at.length === 0 && (!held || held.count() >= 3), { at, ...(held ? { heldBack: held.count() } : {}) });
      if (held) await held.release();
      await signIn(s.page, second);
      await sleep(1200);
      const me = await s.page.evaluate(() => ({ user: State.user.id, role: State.user.role, club: State.context && State.context.clubId, clubs: ((State.context && State.context.availableClubs) || []).map((c) => c.id) }));
      const left = await holds(s.page, without(keeps), false);
      const mine = me.user === WHO[second].id && (second === 'owner' ? me.role === 'SUPER_ADMIN'
        : me.club === CLUB[PEOPLE[second].club] && me.clubs.join() === CLUB[PEOPLE[second].club] && (second === 'adminB' || me.role !== 'CLUB_ADMIN'));
      check(`P41 ${label} signs in to the same tab (${how}): his own account, club and role, and nothing of the administrator's he may not know`, mine && left.length === 0, { me, left });
      check(`P41 no page error through the change to ${label} (${how})`, s.page.errors.length === 0, s.page.errors.slice(0, 3));
      await s.ctx.close();
    }
  }

  // ── 2 · answers that arrive between the sign-out and the new page ───────────────────────────────────────────────
  // The sign-out itself is held back, so the old document is still alive when its last answers come.
  {
    const s = await open();
    await signIn(s.page, 'adminA6');
    await work(s.page);
    await markDocument(s.page);
    const data = await hold(s.ctx, /\/api\/v1\/(me\/context|players|teams)(\?|\/|$)/);
    let letGo = null; const gate = new Promise((ok) => { letGo = ok; });
    await s.ctx.route('**/api/v1/auth/logout', async (r) => { await gate; await r.continue().catch(() => {}); });
    await s.page.evaluate(() => {
      window.__answers = [];
      const ask = (u) => FamilistaAPI.get(u, { fresh: true }).then(() => window.__answers.push('answered'), (e) => window.__answers.push(e.code));
      ask('/players?limit=200'); ask('/teams?isActive=true&limit=200'); AppContext.load();
    });
    for (let i = 0; i < 40 && data.count() < 3; i++) await sleep(50);
    await s.page.evaluate(() => { window.doLogout(); });
    await data.release();
    const late = await s.page.evaluate(async () => {
      const refused = await FamilistaAPI.get('/players?limit=200').then(() => 'answered', (e) => e.code);
      return { old: window.__firstSession === true, answers: window.__answers, refused, user: State.user, token: State.token, players: State.players.length, context: State.context || null,
        visible: [...document.body.children].filter((e) => e.getClientRects().length).map((e) => e.id || e.tagName), usable: !document.getElementById('login-screen').inert };
    });
    check('P41 while the old page waits for the server, its late answers reach nobody, it sends nothing more, and only the sign-in screen is drawn',
      late.old && late.answers.length === 2 && late.answers.every((a) => a === 'ABORTED') && late.refused === 'ABORTED' && late.user === null && late.token === null && late.players === 0 && late.context === null
        && late.visible.join() === 'login-screen' && late.usable === false, late);
    letGo();
    check('P41 …and then it is replaced', await replaced(s.page));
    await s.page.goBack({ timeout: 4000 }).catch(() => null);
    await sleep(500);
    const back = await holds(s.page, SECRET, false).catch(() => ['the page could not be read']);
    check('P41 the browser\'s Back button brings nothing of the session back', back.length === 0 || s.page.url() === 'about:blank', { back, url: s.page.url() });
    await s.ctx.close();
  }

  // ── 3 · the server cannot be reached at sign-out: the session is not restored behind the person who left ────────
  {
    const s = await open();
    await signIn(s.page, 'adminA6');
    await work(s.page);
    await markDocument(s.page);
    await s.ctx.route('**/api/v1/auth/logout', (r) => r.abort('internetdisconnected'));
    await signOut(s.page);
    await sleep(1500);
    const cookies = (await s.ctx.cookies()).filter((c) => /_token$/.test(c.name)).length;
    const now = await s.page.evaluate(async () => ({ user: State.user, stillServed: (await fetch('/api/v1/auth/me', { credentials: 'include' })).status }));
    const at = await holds(s.page, SECRET, false);
    check('P41 a sign-out the server never heard: the cookies still work (control), and the page restores nobody', cookies === 2 && now.stillServed === 200 && now.user === null && at.length === 0, { cookies, now, at });
    await s.ctx.unroute('**/api/v1/auth/logout');
    await s.page.reload({ waitUntil: 'load' });
    await sleep(1500);
    const after = await s.page.evaluate(async () => ({ user: State.user, served: (await fetch('/api/v1/auth/me', { credentials: 'include' })).status }));
    check('P41 …and once the server answers, the next load finishes the sign-out', after.user === null && after.served === 401, after);
    await s.ctx.close();
  }

  // ── 4 · two tabs: the account belongs to the browser ────────────────────────────────────────────────────────────
  {
    const s = await open();
    await signIn(s.page, 'adminA6');
    await work(s.page);
    await markDocument(s.page);
    const other = await s.tab();
    await other.waitForFunction(() => window.State && State.user && State.user.id, null, { timeout: 15000 });
    const same = await s.page.evaluate(() => window.__firstSession === true && !!State.user);
    check('P41 control: a second tab of the same person ends nothing in the first', same === true);
    await other.evaluate(() => { window.doLogout(); });
    const gone = await replaced(s.page);
    const at = await holds(s.page, SECRET, true);
    check('P41 signing out in one tab empties the other', gone && at.length === 0, { gone, at });
    await signIn(other, 'playerA');
    await s.page.reload({ waitUntil: 'load' });
    await s.page.waitForFunction((id) => State.user && State.user.id === id, PEOPLE.playerA.id, { timeout: 15000 });
    await markDocument(s.page);
    // The account changes where this page is not told: the next request notices, before it is sent.
    await s.page.evaluate((id) => { localStorage.setItem('familista.session.account', id); }, PEOPLE.coachA.id);
    const sent = []; s.page.on('request', (r) => { if (/\/api\/v1\/players/.test(r.url())) sent.push(r.url()); });
    const code = await s.page.evaluate(() => FamilistaAPI.post('/players', {}).then(() => 'sent', (e) => e.code)).catch(() => 'page replaced');
    check('P41 a tab whose account was changed elsewhere sends nothing in the new person\'s name', code !== 'sent' && sent.length === 0, { code, sent });
    await s.ctx.close();
  }

  // ── 5 · notes that live only in this browser belong to whoever wrote them ───────────────────────────────────────
  {
    const s = await open();
    const notes = () => s.page.evaluate(() => _trMedNLoad().map((n) => n.text));
    await signIn(s.page, 'adminA6');
    await work(s.page);
    await s.page.evaluate(([pid, text]) => { _trMedNSave([{ pid, text, ts: 1 }]); }, [PLAYER.a, NOTE]);
    const wrote = await notes();
    await markDocument(s.page);
    await signOut(s.page);
    await signIn(s.page, 'coachA');
    const coach = await notes();
    await markDocument(s.page);
    await signOut(s.page);
    await signIn(s.page, 'adminA6');
    const again = await notes();
    check('P41 a medical note kept in this browser is shown to its writer (control), not to the next person, and is still there for the writer',
      wrote.join() === NOTE && coach.length === 0 && again.join() === NOTE, { wrote, coach, again });
    // Everything the version before this one kept here, as it filed it: nothing names its writer, so nobody can say whose it is.
    const M = 'Legacymark';
    const board = { teams: { [TEAM.a]: { id: TEAM.a, formation: { name: M } } } };
    const own = { 'familista.training.mednotes.v1': [{ pid: PLAYER.a, text: M, ts: 1 }], 'familista.training.matchnotes.v1': [{ text: M, ts: 1 }], 'familista.training.templates.v1': [{ name: M }],
      'familista.squad.tactics.v1': { clubId: CLUB.a, mentality: M }, 'familista.squad.tactics.opp.v1': { mentality: M }, 'familista.squad.tacpresets.v1': { [M]: { mentality: M } }, 'familista.squad.setups.v1': [{ name: M }], 'familista.academy.teams.v1': board };
    const old = { ...own, 'familista.training.data.v2': { [M]: 1 }, 'familista.squad.lineup.v1': [{ name: M }], 'familista.transfers.listings.v1': [{ name: M }], 'familista.transfers.rivalclub.v1': [{ name: M }],
      'familista.academy.v1': { [M]: 1 }, 'familista.academy.playerhistory.v1': { [M]: 1 },
      ...Object.fromEntries(['mednotes.v1', 'matchnotes.v1', 'templates.v1', 'data.v2', 'workspace.v1'].flatMap((k) => ['elite', 'discovery'].map((band) => ['familista.training.' + k + '::academy:' + band, [{ text: M }]]))) };
    const put = (all, owner) => s.page.evaluate(([x, o]) => { for (const [k, v] of Object.entries(x)) localStorage.setItem(o ? k + '@' + o : k, JSON.stringify(v)); }, [all, owner || null]);
    const restored = async () => { await s.page.reload({ waitUntil: 'load' }); await s.page.waitForFunction(() => State.user && State.user.id && State.context, null, { timeout: 15000 }); await sleep(500); };
    // What the application itself reads back, by the functions its pages use, and what it draws or holds.
    const reads = async () => {
      const by = await s.page.evaluate((m) => Object.entries({ mednotes: _trMedNLoad(), matchnotes: _trMnLoad(), templates: _trTplLoad(), tactics: SQ_TACTICS, opponent: SQ_TACTICS_OPP, presets: SQ_TAC_PRESETS, setups: SQ_SETUPS, boards: _atLoad(),
        listings: _tfListings(), rival: _tfRivalStore(), sessions: TR_DB }).filter(([, v]) => JSON.stringify(v || null).includes(m)).map(([k]) => k), M);
      return by.concat((await holds(s.page, { legacy: M }, false)).filter((x) => !x.endsWith('localStorage')));
    };
    const untouched = () => s.page.evaluate((x) => Object.entries(x).filter(([k, v]) => localStorage.getItem(k) !== JSON.stringify(v)).map(([k]) => k), old);
    await put(own, PEOPLE.adminA6.id);
    await restored();
    const mine = await reads();
    await s.page.evaluate((keys) => keys.forEach((k) => localStorage.removeItem(k)), Object.keys(own).map((k) => k + '@' + PEOPLE.adminA6.id));
    await put(old);
    await restored();                                  // signed in when this version first opens over the old entries
    const first = await reads();
    await work(s.page);
    await markDocument(s.page);
    await signOut(s.page);
    await signIn(s.page, 'coachA');                    // …and somebody who signs in afterwards
    const next = await reads();
    await restored();
    const again2 = await reads();
    const changed = await untouched();
    check('P41 control: the same records, filed under his account, are read back by every page that keeps one', ['mednotes', 'matchnotes', 'templates', 'tactics', 'opponent', 'presets', 'setups', 'boards'].every((k) => mine.includes(k)), { mine });
    check('P41 records without an owner are given to nobody: not to the account signed in when this version first opens, not to the next one', first.length === 0 && next.length === 0 && again2.length === 0, { first, next, again: again2 });
    check('P41 …and all of them stay in this browser exactly as they were', Object.keys(old).length === 24 && changed.length === 0, { records: Object.keys(old).length, changed });
    await s.page.screenshot({ path: path.join(OUT, 'session-isolation-last.png') });
    await s.ctx.close();
  }

  await db.user.update({ where: { id: owner.id }, data: { passwordHash: owner.passwordHash } });
};
