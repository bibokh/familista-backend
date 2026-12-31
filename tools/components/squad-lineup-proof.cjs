/* eslint-env node, browser */
// tools/components/squad-lineup-proof.cjs
//
// P42 of the design proof: the first team's lineup, saved from the Squad board and opened again.
//
// Everybody signs in through the application's own form against the real server and a real PostgreSQL. What the board
// shows is read off the drawn pitch (which player stands where) and the formation select, never out of the page's
// variables; what is stored is read out of the database. Each promise has its negative case: a save the server refuses, a
// save that never arrives, a save somebody else overtook, a reader who may not save, a match that is not there.
//
// Where a proof cannot order an answer from the real server at the moment it needs it, `gate` stands in front of the
// save and gives it: a slow server, a refusal, a line that is down, an answer that is lost, and the contract's version
// check (409 when what is stored is not `expectedUpdatedAt`), which it decides from the row in the real database.
//
//   PROOF_ONLY=P42 node tools/components/product-design-browser-proof.cjs <output-dir>
'use strict';
const fs = require('fs');
const path = require('path');

const PASSWORD = 'Proof-Lineup-2026!';
const id = (tail) => '42a00000-0000-4000-8000-' + String(tail).padStart(12, '0');
const CLUB = id('a0'), TEAM = id('aa'), YOUTH = id('ab'), OTHER_CLUB = id('b0'), OTHER_TEAM = id('ba');
const DAY = 86400000;
const NEXT = { id: id('e1'), name: 'Rivalstone United' }, LATER = { id: id('e2'), name: 'Laterford Athletic' }, PAST = { id: id('e3'), name: 'Pastbury Rovers' };
const PEOPLE = {
  coach: { id: id('c1'), account: 'HEAD_COACH', role: 'HEAD_COACH', team: TEAM },
  colleague: { id: id('c2'), account: 'ASSISTANT_COACH', role: 'ASSISTANT_COACH', team: TEAM },
  reader: { id: id('c3'), account: 'ANALYST', role: 'ANALYST', team: TEAM },
  outsider: { id: id('c4'), account: 'CLUB_ADMIN', role: 'CLUB_ADMIN', club: OTHER_CLUB },
};
// Eighteen players: the best eleven for a 4-3-3 is clear, and there is somebody for every place on the bench.
const SQUAD = [['GK', 80], ['GK', 70], ['DL', 78], ['DC', 80], ['DC', 79], ['DC', 71], ['DR', 78], ['DMC', 74], ['MC', 82], ['MC', 81], ['MC', 80], ['MC', 70], ['AML', 83], ['AMR', 82], ['ST', 85], ['ST', 74], ['ML', 69], ['MR', 68]]
  .map(([position, overallRating], i) => ({ id: id('f' + String(i + 1).padStart(2, '0')), number: i + 1, position, overallRating, lastName: 'Kestrel' + String.fromCharCode(65 + i).toLowerCase() }));

module.exports = async function proofSquadLineup({ browser, check, OUT, ROOT, BASE, db }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const { hashPassword } = require(path.join(ROOT, 'dist/utils/password'));
  const passwordHash = await hashPassword(PASSWORD);

  // ── one club with a first team, an age group, eighteen players and three matches; and another club ──────────────
  for (const [cid, tid, name] of [[CLUB, TEAM, 'Kestrel Park'], [OTHER_CLUB, OTHER_TEAM, 'Quillfeather Town']]) {
    await db.club.create({ data: { id: cid, name, city: 'X' } });
    await db.team.create({ data: { id: tid, clubId: cid, name: 'First Team' } });
  }
  await db.team.create({ data: { id: YOUTH, clubId: CLUB, name: 'U17', kind: 'ACADEMY_U17' } });
  for (const p of SQUAD) await db.player.create({ data: { ...p, clubId: CLUB, teamId: TEAM, firstName: 'Proof', isActive: true, isCaptain: p.number === 9, nationality: 'X', flag: 'x', dateOfBirth: new Date('2000-04-01'), height: 180, weight: 75 } });
  const fixture = (m, days, extra) => db.match.create({ data: { id: m.id, clubId: CLUB, teamId: TEAM, homeTeam: 'Kestrel Park', awayTeam: m.name, isHome: true, scheduledAt: new Date(Date.now() + days * DAY), ...extra } });
  await fixture(NEXT, 3); await fixture(LATER, 10); await fixture(PAST, -7, { status: 'FT', homeScore: 1, awayScore: 0 });
  for (const [k, p] of Object.entries(PEOPLE)) {
    p.email = `lineup.${k}@familista.test`;
    await db.user.create({ data: { id: p.id, clubId: p.club || CLUB, email: p.email, passwordHash, firstName: 'Proof', lastName: k, role: p.account } });
    await db.membership.create({ data: { userId: p.id, clubId: p.club || CLUB, role: p.role, teamId: p.team || null } });
  }
  const stored = (m) => db.matchLineup.findUnique({ where: { matchId_side: { matchId: m.id, side: 'HOME' } } });

  // ── the browser ─────────────────────────────────────────────────────────────────────────────────────────────────
  async function open(who, opts) {
    opts = opts || {};
    const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: !!opts.mobile, hasTouch: !!opts.mobile });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await ctx.addInitScript((l) => {
      try { localStorage.setItem('familista.locale', l); } catch (_) { /* private mode */ }
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(String(e.sourceFile || '').slice(-40) + ':' + e.lineNumber + ' ' + e.violatedDirective));
    }, opts.locale || 'en-GB');
    const page = await ctx.newPage();
    page.errors = []; page.puts = [];
    page.on('pageerror', (e) => page.errors.push(e.message.slice(0, 200)));
    page.on('request', (r) => { if (r.method() === 'PUT' && /\/lineups$/.test(r.url())) page.puts.push({ match: r.url().split('/').slice(-2)[0], body: r.postDataJSON() }); });
    await page.goto(BASE + '/', { waitUntil: 'load' });
    await signIn(page, who);
    return { ctx, page };
  }
  async function signIn(page, who) {
    await page.waitForFunction(() => { const l = document.getElementById('login-screen'); return l && getComputedStyle(l).display !== 'none' && !l.inert; }, null, { timeout: 15000 });
    await page.fill('#login-email', PEOPLE[who].email);
    await page.fill('#login-password', PASSWORD);
    await page.click('#login-btn');
    await signedIn(page, who);
  }
  const signedIn = (page, who) => page.waitForFunction((u) => window.State && State.user && State.user.id === u && State.context && getComputedStyle(document.getElementById('main-app')).display !== 'none', PEOPLE[who].id, { timeout: 20000 });
  /** To the board, as a person gets there: the Squad page, then its Formation card. */
  async function toBoard(page) {
    await page.evaluate(() => { navTo('squad'); });
    await page.waitForSelector('#pg-squad.active .sqf-card--formation', { timeout: 15000 });
    await page.click('#pg-squad .sqf-card--formation');
    await page.waitForFunction(() => document.querySelectorAll('#sq-sub-formation .sqmd-slot[data-cmdmove]').length > 0, null, { timeout: 15000 });
    await sleep(700);
  }
  async function reload(page, who) { await page.reload({ waitUntil: 'load' }); await signedIn(page, who); await toBoard(page); }
  /** The board as drawn: who stands where, and in which formation. */
  const board = (page) => page.evaluate(() => {
    const root = document.querySelector('#sq-sub-formation');
    const at = {};
    root.querySelectorAll('.sqmd-slot[data-cmdmove]').forEach((s) => { at[s.dataset.id] = [Math.round(parseFloat(s.style.left) * 10) / 10, Math.round(parseFloat(s.style.top) * 10) / 10]; });
    return { formation: root.querySelector('.sqtc-form-sel[data-side="my"]').value, at };
  });
  const same = (a, b) => a.formation === b.formation && Object.keys(a.at).sort().join() === Object.keys(b.at).sort().join() && Object.keys(a.at).every((k) => Math.abs(a.at[k][0] - b.at[k][0]) <= 0.2 && Math.abs(a.at[k][1] - b.at[k][1]) <= 0.2);
  const formation = (page, name) => page.selectOption('#sq-sub-formation .sqtc-form-sel[data-side="my"]', name);
  /** With the pointer: somebody from the bench onto a starter, or a starter to another place. */
  async function drag(page, from, to) {
    const a = await page.locator(from).first(), b = typeof to === 'string' ? page.locator(to).first() : null;
    await a.scrollIntoViewIfNeeded();
    const p = await a.boundingBox(), q = b ? await b.boundingBox() : { x: p.x + to.x, y: p.y + to.y, width: p.width, height: p.height };
    await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
    await page.mouse.down();
    await page.mouse.move(p.x + p.width / 2 + 9, p.y + p.height / 2 + 9, { steps: 2 });
    await page.mouse.move(q.x + q.width / 2, q.y + q.height / 2, { steps: 4 });
    await page.mouse.up();
  }
  const nameOf = (pid) => SQUAD.find((p) => p.id === pid);
  const chip = (pid) => `#sq-sub-formation .sqmd-bench-chip[data-sub="${pid}"]`, card = (pid) => `#sq-sub-formation .sqmd-card[data-id="${pid}"]`;
  const BOX = '#sq-sub-formation .sqtc-save', act = (a) => `${BOX} [data-action="${a}"]`, SAVE = act('sqLineupSave');
  /** What the control says: its state, the match, the line, and the buttons with whether each can be pressed. */
  const says = (page) => page.evaluate((q) => {
    const e = document.querySelector(q); if (!e) return null;
    const t = (x) => e.querySelector(x).innerText.replace(/\s+/g, ' ').trim();
    return { state: e.dataset.lineup, match: t('.sqtc-save-m'), line: t('.sqtc-save-s'), buttons: [...e.querySelectorAll('button')].map((b) => b.innerText.trim() + (b.getAttribute('aria-disabled') === 'true' ? ' (off)' : '')) };
  }, BOX);
  // The translation comes in the animation frame after the words, so what is read is read two frames later: what a person sees.
  const until = async (page, state) => {
    const there = await page.waitForFunction(([q, st]) => { const e = document.querySelector(q); return e && st.includes(e.dataset.lineup); }, [BOX, [].concat(state)], { timeout: 15000 }).then(() => true, () => false);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    return there ? says(page) : { waited: state, ...(await says(page)) };
  };
  const press = (page, sel) => page.locator(sel).click({ force: true });                  // aria-disabled is ours to test, not to wait for
  /** Stands in front of the save: `rule(body, row)` answers with a status, 'lost' (kept, but nobody hears it), 'down', or nothing: the real server. */
  async function gate(page, rule) {
    await page.unroute('**/lineups').catch(() => {});
    await page.route('**/lineups', async (r) => {
      if (r.request().method() !== 'PUT') return r.continue();
      const row = await stored({ id: r.request().url().split('/').slice(-2)[0] }), what = await rule(r.request().postDataJSON(), row);
      if (what === 'down') return r.abort('internetdisconnected');
      if (what === 'lost') { await r.fetch(); return r.abort('connectionreset'); }
      if (what) return r.fulfill({ status: what, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'X', message: 'proof' } }) });
      return r.continue();
    });
  }
  /** The contract's version check, decided from the stored row. */
  const versions = (body, row) => ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== (row ? row.updatedAt.toISOString() : null) ? 409 : null);
  /** Where everything on the Squad page is, apart from the words inside the control. */
  const places = (page) => page.evaluate((q) => [...document.querySelectorAll('#pg-squad *')].filter((e) => !e.parentElement.closest(q) && !e.closest('#sq-lu-live')).map((e) => { const r = e.getBoundingClientRect(); return [String(e.className.baseVal === undefined ? e.className || e.tagName : e.tagName).slice(0, 40), [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 2) / 2).join()]; }), BOX);
  /** What is somewhere else than it was; nothing, when only the control's words changed. */
  const moved = (a, b) => (a.length !== b.length ? [`${a.length} elements, then ${b.length}`] : a.flatMap((v, i) => (v[1] === b[i][1] ? [] : [v.join(' ') + ' -> ' + b[i][1]]))).slice(0, 6);
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, 'p42-' + name + '.png') });

  // ── 1 · a coach arranges the team, saves it, and it is still arranged after a reload ─────────────────────────────
  const A = await open('coach');
  await toBoard(A.page);
  const suggested = await board(A.page);
  await shot(A.page, 'coach-first');
  const first = await A.page.locator(BOX).count() ? await until(A.page, 'none') : null;
  await formation(A.page, '4-4-2');
  const bench = SQUAD.find((p) => p.number === 12).id;                         // the weakest midfielder: no rating would pick him
  const out = Object.keys((await board(A.page)).at).find((pid) => nameOf(pid).position === 'MC');
  await drag(A.page, chip(bench), card(out));
  await drag(A.page, card(bench), { x: 40, y: 30 });
  const arranged = await board(A.page);
  check('P42 control: the coach has changed the board (4-4-2, a player from the bench, and he stands elsewhere)',
    suggested.formation === '4-3-3' && arranged.formation === '4-4-2' && !!arranged.at[bench] && !arranged.at[out] && !suggested.at[bench], { suggested: suggested.formation, arranged });
  const control = !!first;
  if (control) {
    // The server takes its time, and the coach presses twice.
    let answered = 0;
    await gate(A.page, async () => { await sleep(1200); answered = Date.now(); return null; });
    await A.page.hover(SAVE); await sleep(400);                                // the player the pointer was on sinks back first
    const dirty = await says(A.page), before = await places(A.page);
    await shot(A.page, 'coach-unsaved');
    await A.page.locator(SAVE).dblclick();
    await sleep(500);
    const meanwhile = await says(A.page), during = await places(A.page), early = answered;
    await shot(A.page, 'coach-saving');
    await press(A.page, SAVE);                                                 // and once more while it is on its way
    const done = await until(A.page, 'saved'), after = await places(A.page);
    await shot(A.page, 'coach-saved');
    const row = await stored(NEXT), sent = A.page.puts[0];
    check('P42 the control names the match it saves to, and says that nothing is saved yet, then that there are changes',
      first.state === 'none' && /Rivalstone United/.test(first.match) && /Not saved yet/.test(first.line) && dirty.state === 'dirty' && /Unsaved changes/.test(dirty.line) && dirty.buttons.join() === 'Save lineup', { first, dirty });
    check('P42 "Saved" is said only after the server answered; until then it says "Saving…"',
      early === 0 && meanwhile.state === 'saving' && /Saving/.test(meanwhile.line) && !/Saved/.test(meanwhile.line) && done.state === 'saved' && /^✓ Saved \d/.test(done.line), { meanwhile, done });
    check('P42 three presses are one request', A.page.puts.length === 1, A.page.puts.length);
    check('P42 saving moves nothing else on the page', !moved(before, during).length && !moved(before, after).length, { elements: before.length, during: moved(before, during), after: moved(before, after) });
    const allowed = ['playerId', 'position', 'x', 'y', 'isStarter', 'captainBand', 'jerseyNumber'];
    check('P42 the eleven is sent to that match and nothing else about anybody', sent.match === NEXT.id && sent.body.side === 'HOME' && sent.body.expectedUpdatedAt === null && sent.body.positions.length === 11
      && Object.keys(sent.body).sort().join() === 'expectedUpdatedAt,formation,positions,side' && sent.body.positions.every((p) => p.isStarter && p.position.length <= 8 && Object.keys(p).every((k) => allowed.includes(k))), sent.body.positions[0]);
    check('P42 and is what the database holds, on our side alone', !!row && row.formation === '4-4-2' && row.positions.length === 11 && await db.matchLineup.count({ where: { matchId: NEXT.id } }) === 1, row && row.formation);
    await A.page.unroute('**/lineups');
  }
  await reload(A.page, 'coach');
  if (control) await until(A.page, 'saved');
  const again = await board(A.page);
  await shot(A.page, 'coach-reloaded');
  check('P42 after a full reload the board shows the same players, places and formation', same(arranged, again), { arranged, again });
  if (!control) { check('P42 the board has a control that saves the lineup', false, 'no such control'); return; }

  // ── 2 · a colleague at another computer sees the same, and what nobody chose does not change it ─────────────────
  const B = await open('colleague');
  await toBoard(B.page);
  const theirs = await until(B.page, 'saved');
  check('P42 a colleague in a second browser sees the same players, places and formation', same(arranged, await board(B.page)) && theirs.buttons.join() === 'Save lineup (off)', theirs);
  await B.page.evaluate(() => { sqFormMentality(); });
  const mental = await board(B.page);
  await B.page.evaluate(() => { _sqFirstCtx().refreshRoster(); navTo('training'); });
  await B.page.waitForSelector('#pg-training.active', { timeout: 15000 });
  await sleep(900);
  await toBoard(B.page);
  check('P42 the mentality, a roster read again and the Training page leave a saved lineup as it is', same(arranged, mental) && same(arranged, await board(B.page)) && (await says(B.page)).state === 'saved', { mental: same(arranged, mental) });

  // ── 3 · the server says no, or nothing ──────────────────────────────────────────────────────────────────────────
  await formation(A.page, '4-2-3-1');
  const mine = await board(A.page), kept = await stored(NEXT);
  check('P42 a new shape keeps the eleven the coach chose', mine.formation === '4-2-3-1' && Object.keys(mine.at).sort().join() === Object.keys(arranged.at).sort().join(), Object.keys(mine.at).length);
  await gate(A.page, () => 403);
  await press(A.page, SAVE);
  const refused = await until(A.page, 'failed');
  await shot(A.page, 'coach-refused');
  check('P42 a refused save says so, keeps the board as it was and can be pressed again', refused.state === 'failed' && refused.line === '! Not saved: not allowed' && refused.buttons.join() === 'Save lineup' && same(mine, await board(A.page)), refused);
  await gate(A.page, () => 'down');
  await press(A.page, SAVE);
  const lost = await until(A.page, 'failed');
  check('P42 a save that never arrived says there is no connection, and keeps the board', lost.line === '! Not saved: no connection' && same(mine, await board(A.page)), lost);
  const untouched = await stored(NEXT);
  check('P42 …and neither of them changed what is stored', untouched.updatedAt.getTime() === kept.updatedAt.getTime() && untouched.formation === '4-4-2', untouched.formation);

  // ── 4 · somebody else saved meanwhile ───────────────────────────────────────────────────────────────────────────
  await formation(B.page, '3-5-2');
  await press(B.page, SAVE);
  await until(B.page, 'saved');
  const colleagues = await board(B.page), second = await stored(NEXT);
  await gate(A.page, versions);
  await press(A.page, SAVE);
  const clash = await until(A.page, 'clash');
  await shot(A.page, 'coach-conflict');
  check('P42 a save that somebody overtook says so, keeps the coach’s board, and leaves theirs stored', clash.state === 'clash' && /Changed on another screen/.test(clash.line) && clash.buttons.join() === 'Open saved,Keep mine'
    && same(mine, await board(A.page)) && (await stored(NEXT)).updatedAt.getTime() === second.updatedAt.getTime() && A.page.puts.at(-1).body.expectedUpdatedAt === kept.updatedAt.toISOString(), { clash, stored: second.formation });
  await press(A.page, act('sqLineupOpen'));
  const opened = await until(A.page, 'saved');
  check('P42 "Open saved" opens theirs', opened.state === 'saved' && same(colleagues, await board(A.page)), opened);
  await formation(A.page, '4-1-4-1');
  await formation(B.page, '5-3-2'); await press(B.page, SAVE); await until(B.page, 'saving'); await until(B.page, 'saved');
  const third = await stored(NEXT), insisted = await board(A.page);
  await press(A.page, SAVE); await until(A.page, 'clash');
  await press(A.page, act('sqLineupKeep'));
  const keep = await until(A.page, 'saved');
  check('P42 "Keep mine" saves the coach’s over the version he was told about', keep.state === 'saved' && (await stored(NEXT)).formation === '4-1-4-1' && A.page.puts.at(-1).body.expectedUpdatedAt === third.updatedAt.toISOString() && same(insisted, await board(A.page)), keep);
  // The server kept it and the answer was lost: the page sends it again by itself, is told 409, and finds its own lineup there.
  let heard = 0;
  await gate(A.page, (body, row) => (heard++ ? versions(body, row) : 'lost'));
  await formation(A.page, '4-4-2'); await press(A.page, SAVE);
  const own = await until(A.page, ['saved', 'clash', 'failed']);
  check('P42 a save whose answer was lost is saved, not a conflict with itself', own.state === 'saved' && heard === 2 && (await stored(NEXT)).formation === '4-4-2', { own, heard });
  await A.page.unroute('**/lineups');

  // ── 5 · a saved player leaves the squad; the keyboard fills his place ───────────────────────────────────────────
  const full = await board(A.page), leaver = Object.keys(full.at).find((pid) => nameOf(pid).position === 'DC');
  await db.player.update({ where: { id: leaver }, data: { isActive: false } });
  await reload(A.page, 'coach'); await until(A.page, 'saved');
  const ten = await board(A.page), openAt = await A.page.evaluate(() => [...document.querySelectorAll('#sq-sub-formation .sqmd-slot--open')].map((s) => [Math.round(parseFloat(s.style.left) * 10) / 10, Math.round(parseFloat(s.style.top) * 10) / 10, s.innerText.replace(/\s+/g, ' ').trim()]));
  await shot(A.page, 'coach-open-place');
  const rest = { ...full, at: Object.fromEntries(Object.entries(full.at).filter(([k]) => k !== leaver)) };
  check('P42 a saved player who left is not drawn, his place is open, and the other ten stand as saved', same(rest, ten) && openAt.length === 1 && Math.abs(openAt[0][0] - full.at[leaver][0]) < 0.2 && Math.abs(openAt[0][1] - full.at[leaver][1]) < 0.2 && /Open place/.test(openAt[0][2]), openAt);
  const sub = await A.page.evaluate(() => document.querySelector('#sq-sub-formation .sqmd-bench-chip').dataset.sub);
  await A.page.focus(chip(sub));
  await A.page.keyboard.press('Enter');
  const picked = await A.page.getAttribute(chip(sub), 'aria-pressed'), told = await A.page.evaluate(() => document.getElementById('sq-lu-live').textContent);
  await A.page.focus('#sq-sub-formation .sqmd-card--open');
  await A.page.keyboard.press('Enter');
  const eleven = await board(A.page);
  check('P42 by keyboard, a player from the bench takes the open place', picked === 'true' && /choose a place/.test(told) && Object.keys(eleven.at).length === 11 && !!eleven.at[sub] && Math.abs(eleven.at[sub][0] - full.at[leaver][0]) < 0.2, { picked, told });
  // Tab to the button from the formation, press it, and still be on it when the answer is there.
  await A.page.focus('#sq-sub-formation .sqtc-form-sel[data-side="my"]');
  await A.page.keyboard.press('Tab');
  const reached = await A.page.evaluate(() => document.activeElement.dataset.action);
  const focus = await A.page.evaluate(() => { const c = getComputedStyle(document.activeElement); return c.outlineStyle + ' ' + c.outlineWidth + ' ' + c.boxShadow; });
  await A.page.keyboard.press('Enter');
  const typed = await until(A.page, 'saved');
  const still = await A.page.evaluate(() => [document.activeElement.dataset.action, document.getElementById('sq-lu-live').textContent, document.getElementById('sq-lu-live').getAttribute('aria-live')]);
  check('P42 by keyboard, the lineup is saved; the focus stays on the button and the state is announced politely', reached === 'sqLineupSave' && !/^none/.test(focus) && typed.state === 'saved' && still[0] === 'sqLineupSave' && /Saved/.test(still[1]) && still[2] === 'polite', { reached, focus, still });

  // ── 6 · a reader who may not manage the team, and who comes after him in the same tab ────────────────────────────
  const final = await board(A.page);
  const R = await open('reader');
  await toBoard(R.page);
  const seen = await until(R.page, 'saved');
  await shot(R.page, 'reader');
  check('P42 a reader sees the stored lineup and no control to save it', same(final, await board(R.page)) && seen.state === 'saved' && !seen.buttons.length, seen);
  await formation(R.page, '4-3-3');
  const loose = await says(R.page), was = await stored(NEXT);
  const direct = await R.page.evaluate((m) => MatchAPI.setLineup(m, { side: 'HOME', formation: '4-3-3', positions: [] }).then(() => 200, (e) => e.status), NEXT.id);
  check('P42 what he moves is on his screen only, and the server refuses him as well', loose.state === 'loose' && loose.buttons.join() === 'Open saved' && direct === 403 && (await stored(NEXT)).updatedAt.getTime() === was.updatedAt.getTime(), { loose, direct });
  const traces = (page) => page.evaluate((words) => {
    const pages = document.documentElement.innerHTML, stores = JSON.stringify([{ ...localStorage }, { ...sessionStorage }]), vars = JSON.stringify([_SQ_HUB, SQ_LU, SQ_MY_IDS, SQ_POS_MY, SQ_MY_OPEN, SQ_BENCH_IDS]);
    return words.filter((w) => pages.includes(w) || stores.includes(w) || vars.includes(w));
  }, ['Kestrel', 'Rivalstone', '42a00000-0000-4000-8000-000000000f', NEXT.id]);
  const there = await traces(R.page);
  await R.page.evaluate(() => { window.__before = true; window.doLogout(); });
  await R.page.waitForFunction(() => !window.__before && document.readyState === 'complete', null, { timeout: 15000 });   // a new document
  await signIn(R.page, 'outsider');
  await R.page.evaluate(() => { navTo('squad'); });
  await R.page.waitForSelector('#pg-squad.active .sqf-card--formation', { timeout: 15000 });
  await R.page.click('#pg-squad .sqf-card--formation');
  await sleep(1500);
  await shot(R.page, 'next-account');
  const left = await traces(R.page);
  check('P42 after signing out, nothing of the lineup reaches the next account in that tab', there.length === 4 && left.length === 0, { control: there.length, left });
  await R.ctx.close();

  // ── 7 · which match: the last saved one is opened and named; with none ahead there is no save ───────────────────
  await db.match.update({ where: { id: NEXT.id }, data: { status: 'FT', scheduledAt: new Date(Date.now() - DAY), homeScore: 0, awayScore: 0 } });
  await reload(B.page, 'colleague');
  const last = await until(B.page, 'last');
  await shot(B.page, 'last-saved');
  check('P42 a match without a lineup opens with the last saved one and says whose match that was', /Laterford Athletic/.test(last.match) && /Last saved lineup: ?Rivalstone United/.test(last.line) && last.buttons.join() === 'Save lineup' && same(final, await board(B.page)), last);
  await press(B.page, SAVE); await until(B.page, 'saved');
  const later = await stored(LATER);
  check('P42 …and saving keeps it for the match the control names', !!later && later.formation === final.formation && (await stored(NEXT)).updatedAt.getTime() === was.updatedAt.getTime(), !!later);
  await db.match.update({ where: { id: LATER.id }, data: { status: 'POSTPONED' } });
  await reload(B.page, 'colleague');
  const none = await until(B.page, ['last', 'saved', 'none']);
  await shot(B.page, 'no-match');
  check('P42 with no match ahead it says so and offers no save', none.match === 'No match ahead' && !none.buttons.length && same(final, await board(B.page)), none);
  await db.match.update({ where: { id: LATER.id }, data: { status: 'SCHEDULED' } });
  await B.ctx.close();

  // ── 8 · on a phone, by touch, in Arabic; and every sentence fits in every language ──────────────────────────────
  const P = await open('coach', { viewport: { width: 390, height: 844 }, mobile: true, locale: 'ar' });
  await toBoard(P.page); await until(P.page, 'saved');
  const phone = await P.page.evaluate((q) => { const b = (s) => { const r = document.querySelector('#sq-sub-formation ' + s).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }; const e = document.querySelector(q); return { pitch: b('.sqmd-pitch'), save: b('[data-action="sqLineupSave"]'), chip: b('.sqmd-bench-chip'), dir: getComputedStyle(e).direction, wide: document.documentElement.scrollWidth - innerWidth, text: e.innerText.replace(/Laterford Athletic/g, '') }; }, BOX);
  check('P42 on a phone the pitch is there, nothing runs sideways, and what is pressed is 44 pixels high', phone.pitch[1] > 280 && phone.wide <= 0 && phone.save[1] >= 44 && phone.chip[1] >= 44, phone);
  check('P42 in Arabic it reads right to left and nothing is left in English', phone.dir === 'rtl' && !/[A-Za-z]{3,}/.test(phone.text), phone.text);
  const small = await board(P.page), on = Object.keys(small.at).find((pid) => nameOf(pid).position !== 'GK'), off = await P.page.evaluate(() => document.querySelector('#sq-sub-formation .sqmd-bench-chip').dataset.sub);
  await P.page.locator(chip(off)).scrollIntoViewIfNeeded(); await P.page.tap(chip(off));
  await P.page.locator(card(on)).scrollIntoViewIfNeeded(); await P.page.tap(card(on));
  const tapped = await board(P.page);
  await P.page.locator(SAVE).scrollIntoViewIfNeeded();
  await shot(P.page, 'phone-ar-unsaved');
  const p0 = await places(P.page);
  await P.page.tap(SAVE); await until(P.page, 'saved');
  const p1 = await places(P.page), kept2 = await stored(LATER);
  await shot(P.page, 'phone-ar-saved');
  await P.page.locator('#sq-sub-formation .sqmd-pitch').scrollIntoViewIfNeeded(); await shot(P.page, 'phone-ar-pitch');
  check('P42 by touch, a player from the bench takes a place and the lineup is saved; nothing else moves', !!tapped.at[off] && !tapped.at[on] && kept2.positions.some((p) => p.playerId === off) && !moved(p0, p1).length, { moved: moved(p0, p1), in: nameOf(off).lastName, out: nameOf(on).lastName });

  const G = await open('coach', { locale: 'de-DE' });
  await toBoard(G.page); await until(G.page, 'saved');
  await shot(G.page, 'de');
  const cut = await G.page.evaluate(() => [...document.querySelectorAll('#sq-sub-formation .sqtc-head-nm, #sq-sub-formation .sqtc-save-n')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.innerText));
  check('P42 in German, where the words are longest, both clubs’ names are read whole', !cut.length && /^Aufstellung gegen Laterford Athletic/.test((await says(G.page)).match), { cut, ...(await says(G.page)) });
  const words = Object.fromEntries(fs.readdirSync(path.join(ROOT, 'public/i18n/catalogue')).filter((f) => /^[a-z]/.test(f)).map((f) => [f.slice(0, -5), JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/catalogue', f), 'utf8'))]));
  const fits = (page, opp) => page.evaluate(async ([q, all, withOpp]) => {
    if (withOpp) { sqCmdToggleOpp(); await new Promise((r) => setTimeout(r, 300)); }
    const e = document.querySelector(q), bad = [], h = e.getBoundingClientRect().height, row = _SQ_HUB.lineup;
    e.setAttribute('data-no-i18n', '');
    for (const tag of Object.keys(all)) {
      const w = (k) => all[tag][k] || k;
      const swap = (root) => root.querySelectorAll('span,button').forEach((x) => { if (!x.closest('[data-no-i18n]:not(.sqtc-save),[data-user-content]') && !x.children.length) x.textContent = w(x.textContent); });
      for (const st of [...Object.keys(_SQ_LU_SAYS), ...Object.keys(_SQ_LU_WHY)]) {
        const why = _SQ_LU_WHY[st] ? st : ''; SQ_LU.why = why; SQ_LU.row = row;
        e.dataset.lineup = why ? 'failed' : st;
        e.querySelector('.sqtc-save-s').innerHTML = _sqLineupLine(why ? 'failed' : st); e.querySelector('.sqtc-save-b').innerHTML = _sqLineupButtons(why ? 'failed' : st); swap(e);
        const line = e.querySelector('.sqtc-save-s > span'), btns = e.querySelector('.sqtc-save-b');
        if (line.scrollWidth > line.clientWidth || btns.scrollWidth > btns.clientWidth + 1 || Math.abs(e.getBoundingClientRect().height - h) > 0.5) bad.push([tag, st, line.scrollWidth - line.clientWidth, btns.scrollWidth - btns.clientWidth]);
      }
    }
    return { box: [Math.round(e.getBoundingClientRect().width), h], languages: Object.keys(all).length, bad };
  }, [BOX, words, opp]);
  const w1 = await fits(G.page), w2 = await fits(G.page, true);
  await shot(G.page, 'de-opponent');
  const w3 = await fits(P.page);
  check('P42 every sentence and button fits its place in every language, at 1440 alone, at 1440 beside the opponent and at 390', !w1.bad.length && !w2.bad.length && !w3.bad.length, { alone: { box: w1.box, bad: w1.bad.slice(0, 12), n: w1.bad.length }, beside: { box: w2.box, bad: w2.bad.slice(0, 12), n: w2.bad.length }, phone: { box: w3.box, bad: w3.bad.slice(0, 12), n: w3.bad.length }, languages: w1.languages });

  // ── 9 · nothing broke on the way ────────────────────────────────────────────────────────────────────────────────
  const errors = [], csp = [];
  for (const s of [A, P, G]) { errors.push(...s.page.errors); csp.push(...await s.page.evaluate(() => window.__csp)); }
  check('P42 no page error and nothing the security policy blocked', !errors.length && !csp.length, { errors, csp });

  // What axe says about what is new here: the control, the open place and the bench that can be pressed.
  const axePath = process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js');
  if (fs.existsSync(axePath)) {
    await db.player.update({ where: { id: off }, data: { isActive: false } });
    await reload(A.page, 'coach'); await until(A.page, ['last', 'saved']);
    await A.page.click(chip(await A.page.evaluate(() => document.querySelector('#sq-sub-formation .sqmd-bench-chip').dataset.sub)));
    const wrong = await A.page.evaluate(async (src) => {
      (0, eval)(src); // eslint-disable-line no-eval -- this script's own tool, never the page's code
      const r = await window.axe.run({ include: [['.sqtc-save'], ['.sqmd-slot--open'], ['.sqmd-bench-row']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
      return { violations: r.violations.map((v) => v.id + ': ' + v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')), open: document.querySelectorAll('.sqmd-slot--open [role="button"]').length };
    }, fs.readFileSync(axePath, 'utf8'));
    await shot(A.page, 'picked');
    check('P42 axe finds nothing wrong (WCAG 2.2 AA) with the control, the open place and the bench', !wrong.violations.length && wrong.open === 1, wrong);
  }
  for (const s of [A, P, G]) await s.ctx.close();
};
