/* eslint-env node, browser */
// tools/components/squad-lineup-phone-proof.cjs
//
// P43 of the design proof: the lineup board on a phone, read and worked with a finger.
//
// P42 proves that a lineup is saved and opened again. This one proves what a coach meets who holds the phone in one hand
// beside the pitch: every shape can be read, a finger that scrolls moves nobody, one that rests on a player takes him,
// and what is saved is the same lineup on every screen. The touches are Chromium's own touch input, sent through its
// protocol, so that scrolling, tapping and the end of a touch are decided by the browser and not by this file. It is an
// emulated phone all the same: a real one has a thumb, a screen in the rain and Safari.
//
// Where a player stands is read off the drawn pitch and turned back into the board's own coordinates (x across, y from
// the opponent's goal to ours), and what is stored is read out of the database.
//
//   PROOF_ONLY=P43 node tools/components/product-design-browser-proof.cjs <output-dir>
'use strict';
const path = require('path');

const PASSWORD = 'Proof-Lineup-2026!';
const id = (tail) => '43a00000-0000-4000-8000-' + String(tail).padStart(12, '0');
const CLUB = id('a0'), TEAM = id('aa'), YOUTH = id('ab'), MATCH = id('e1'), COACH = id('c1'), EMAIL = 'lineup.phone@familista.test';
// Names as long as football has them, and somebody for every place.
const NAMES = ['Alisson', 'Vandenberg', 'Robertson', 'Schlotterbeck', 'Konaté', 'Oyarzabal', 'Alexander', 'Fabinho', 'Szoboszlai', 'Gravenberch', 'Wijnaldum', 'Jones', 'Díaz', 'Salah', 'Lewandowski', 'Jota', 'Kvaratskhelia', 'Mkhitaryan'];
const SQUAD = [['GK', 80], ['GK', 70], ['DL', 78], ['DC', 80], ['DC', 79], ['DC', 71], ['DR', 78], ['DMC', 74], ['MC', 82], ['MC', 81], ['MC', 80], ['MC', 70], ['AML', 83], ['AMR', 82], ['ST', 85], ['ST', 74], ['ML', 69], ['MR', 68]];
const PHONES = [[360, 740], [390, 844], [844, 390]];

module.exports = async function proofSquadLineupPhone({ browser, check, OUT, ROOT, BASE, db }) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const { hashPassword } = require(path.join(ROOT, 'dist/utils/password'));

  await db.club.create({ data: { id: CLUB, name: 'Kestrel Park', city: 'X' } });
  await db.team.create({ data: { id: TEAM, clubId: CLUB, name: 'First Team' } });
  await db.team.create({ data: { id: YOUTH, clubId: CLUB, name: 'U17', kind: 'ACADEMY_U17' } });
  for (const [team, k, born] of [[TEAM, 'f', '2000-04-01'], [YOUTH, 'e', '2010-04-01']]) {
    await db.player.createMany({ data: SQUAD.map(([position, overallRating], i) => ({ id: id(k + String(i + 1).padStart(2, '0')), clubId: CLUB, teamId: team, number: i + 1, position, overallRating, firstName: 'Proof', lastName: NAMES[i], isActive: true, isCaptain: i === 0, nationality: 'X', flag: 'x', dateOfBirth: new Date(born), height: 180, weight: 75 })) });
  }
  await db.match.create({ data: { id: MATCH, clubId: CLUB, teamId: TEAM, homeTeam: 'Kestrel Park', awayTeam: 'Rivalstone United', isHome: true, scheduledAt: new Date(Date.now() + 3 * 86400000) } });
  await db.user.create({ data: { id: COACH, clubId: CLUB, email: EMAIL, passwordHash: await hashPassword(PASSWORD), firstName: 'Proof', lastName: 'coach', role: 'HEAD_COACH' } });
  await db.membership.create({ data: { userId: COACH, clubId: CLUB, role: 'HEAD_COACH' } });

  // ── the browser ─────────────────────────────────────────────────────────────────────────────────────────────────
  let state = null;                                                             // one sign-in; every later page has its session
  async function open([width, height], opts) {
    opts = opts || {};
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: !opts.desk, hasTouch: !opts.desk, ...(state ? { storageState: state } : {}) });
    await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await ctx.addInitScript((l) => {
      try { localStorage.setItem('familista.locale', l); } catch (_) { /* private mode */ }
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(String(e.sourceFile || '').slice(-40) + ':' + e.lineNumber + ' ' + e.violatedDirective));
    }, opts.locale || 'en-GB');
    const page = await ctx.newPage();
    page.errors = [];
    page.on('pageerror', (e) => page.errors.push(e.message.slice(0, 200)));
    await page.goto(BASE + '/', { waitUntil: 'load' });
    if (!state) {
      await page.waitForFunction(() => { const l = document.getElementById('login-screen'); return l && getComputedStyle(l).display !== 'none' && !l.inert; }, null, { timeout: 15000 });
      await page.fill('#login-email', EMAIL); await page.fill('#login-password', PASSWORD); await page.click('#login-btn');
    }
    await page.waitForFunction((u) => window.State && State.user && State.user.id === u && State.context && getComputedStyle(document.getElementById('main-app')).display !== 'none', COACH, { timeout: 20000 });
    if (!state) state = await ctx.storageState();
    page.cdp = await ctx.newCDPSession(page);
    return { ctx, page };
  }
  const BOARD = '#sq-sub-formation';
  const drawn = (page) => page.waitForFunction((q) => document.querySelectorAll(q + ' .sqmd-slot[data-cmdmove]').length > 0, BOARD, { timeout: 15000 });
  async function toBoard(page) {
    await page.evaluate(() => { navTo('squad'); });
    await page.waitForSelector('#pg-squad.active .sqf-card--formation', { timeout: 15000 });
    await page.click('#pg-squad .sqf-card--formation');
    await drawn(page); await sleep(700);
  }
  const shapes = (page) => page.evaluate((q) => [...document.querySelector(q + ' .sqtc-form-sel[data-side="my"]').options].map((o) => o.value), BOARD);
  const shape = (page, name) => page.selectOption(`${BOARD} .sqtc-form-sel[data-side="my"]`, name);
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, 'p43-' + name + '.png') });
  /** What lies on what: every drawn part of a player (marker, badges, name, position) against every part of the others, and against the edge of the pitch. */
  const crowded = (page) => page.evaluate((q) => {
    const pitch = document.querySelector(q + ' .sqtc-shared-wrap .sqmd-pitch'), edge = pitch.getBoundingClientRect(), bad = [];
    const parts = [...pitch.querySelectorAll('.sqmd-slot')].map((s) => ({ who: s.querySelector('.sqmd-label > span').textContent, at: [...s.querySelectorAll('.sqmd-portrait,.sqmd-num,.sqmd-ovr,.sqmd-rb,.sqmd-cond,.sqmd-instr,.sqmd-open-ring,.sqmd-card-nm,.sqmd-open-nm,.sqmd-card-pos')]
      .map((e) => [e.className.split(' ')[0].slice(5), e.getBoundingClientRect()]).filter((p) => p[1].width > 0) }));
    parts.forEach((a, i) => {
      a.at.forEach(([what, r]) => { if (r.left < edge.left - 0.5 || r.right > edge.right + 0.5 || r.top < edge.top - 0.5 || r.bottom > edge.bottom + 0.5) bad.push(`${a.who} (${what}) is cut`); });
      parts.slice(i + 1).forEach((b) => {
        const on = a.at.flatMap(([w, r]) => b.at.filter(([, s]) => Math.min(r.right, s.right) - Math.max(r.left, s.left) > 0.5 && Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top) > 0.5).map(([v]) => w + '/' + v));
        if (on.length) bad.push(`${a.who} on ${b.who} (${on[0]})`);
      });
    });
    const warn = pitch.querySelector('.sqmd-oop'), w = warn && warn.getBoundingClientRect();
    if (w) parts.forEach((a) => { if (a.at.some(([, r]) => Math.min(r.right, w.right) - Math.max(r.left, w.left) > 0.5 && Math.min(r.bottom, w.bottom) - Math.max(r.top, w.top) > 0.5)) bad.push(`the warning on ${a.who}`); });
    return { players: parts.length, pitch: [Math.round(edge.width), Math.round(edge.height)], warned: !!warn, places: [...pitch.querySelectorAll('.sqmd-slot')].map((s) => s.style.left + s.style.top).join(), bad };
  }, BOARD);

  // ── 1 · every shape can be read, at three sizes and after the phone was turned ──────────────────────────────────
  const P = await open(PHONES[0]);
  await toBoard(P.page);
  const names = await shapes(P.page);
  for (const [w, h] of PHONES) {
    await P.page.setViewportSize({ width: w, height: h });                      // the third one is the phone turned on its side
    await sleep(400);
    // A mentality moves the lines 7 up or down when a shape is chosen: a defence that sits deep comes close to its keeper.
    const seen = {}, places = {}; let pitch = null, players = 0, warned = 0;
    for (const m of ['Defensive', 'Attacking', 'Balanced']) {
      await P.page.evaluate((v) => { SQ_TACTICS.mentality = v; _sqTacSyncMentality(); }, m);
      for (const f of names) { await shape(P.page, f); const c = await crowded(P.page); pitch = c.pitch; players += c.players; warned += c.warned; places[m] = (places[m] || '') + c.places; if (c.bad.length) seen[m + ' ' + f] = c.bad; }
    }
    await shape(P.page, '3-6-1');
    await P.page.locator(`${BOARD} .sqmd-pitch`).first().scrollIntoViewIfNeeded(); await shot(P.page, `${w}x${h}`);
    check(`P43 at ${w}×${h}, in every one of the ${names.length} formations and under each of the three mentalities, no marker and no name covers another player's, none is cut by the pitch or lies under the warning`, names.length > 10 && players === names.length * 33 && warned > 0 && new Set(Object.values(places)).size === 3 && !Object.keys(seen).length,
      { pitch, crowded: Object.keys(seen).length, of: names.length * 3, warned, first: Object.entries(seen).slice(0, 2) });
  }
  const turned = [];
  for (const [w, h] of [PHONES[1], PHONES[2], PHONES[1]]) { await P.page.setViewportSize({ width: w, height: h }); await sleep(300); turned.push(await P.page.evaluate((q) => { const p = document.querySelector(q + ' .sqmd-pitch').getBoundingClientRect(); return p.height > p.width; }, BOARD)); }
  check('P43 the pitch stands while the phone is upright, lies when it is turned, and stands again', turned.join() === 'true,false,true', turned);
  await P.ctx.close();

  // ── the finger, and what the board says ─────────────────────────────────────────────────────────────────────────
  const touch = (page, type, x, y) => page.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] });
  /** One finger: down at (x, y), still for `rest` ms, then along (dx, dy), and up, or taken away by the system. */
  async function finger(page, [x, y], [dx, dy], o) {
    o = { rest: 0, end: 'touchEnd', ...o };
    await touch(page, 'touchStart', x, y); if (o.rest) await sleep(o.rest);
    for (let i = 1; i <= 10; i++) { await touch(page, 'touchMove', x + dx * i / 10, y + dy * i / 10); await sleep(16); }
    if (o.held) o.held(await page.evaluate((q) => ({ top: document.querySelector('#pg-squad').scrollTop, moving: document.querySelectorAll(q + ' .is-moving').length, zones: document.querySelectorAll(q + ' .sqmd-zone').length }), BOARD));
    await touch(page, o.end); await sleep(350);
  }
  const mid = async (page, sel) => { const b = await page.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const card = (pid) => `${BOARD} .sqmd-slot[data-id="${pid}"] .sqmd-portrait`, chip = (pid) => `${BOARD} .sqmd-bench-chip[data-sub="${pid}"]`;
  const SAVE = `${BOARD} .sqtc-save [data-action="sqLineupSave"]`, first = (n) => id('f' + String(n).padStart(2, '0'));
  /** The board in its own coordinates, whichever way the pitch lies. On a small screen the strip before our goal is drawn deeper; the figures
   *  are written down here once more, so that a drawing and a reading that are wrong in the same way do not agree with the database. */
  const board = (page, q) => page.evaluate((root) => {
    const at = {}, pitch = document.querySelector(root + ' .sqtc-shared-wrap .sqmd-pitch'), p = pitch.getBoundingClientRect(), up = p.height > p.width, r = (v) => Math.round(v * 100) / 100;
    const near = innerWidth <= 1024, deep = (d) => (!near || d >= 30 ? d : d >= 17.2 ? 16 + (d - 17.2) * 14 / 12.8 : d >= 6 ? 12 + (d - 6) * 4 / 11.2 : d * 2);
    pitch.querySelectorAll('.sqmd-slot[data-cmdmove]').forEach((s) => { const l = parseFloat(s.style.left), t = parseFloat(s.style.top); at[s.dataset.id] = up ? [r(l), r(100 - deep(100 - t))] : [r(t), r(100 - deep(l))]; });
    return { up, shape: document.querySelector(root + ' .sqtc-form-sel[data-side="my"]').value, at };
  }, q || BOARD);
  const off = (a, b) => (a.shape !== b.shape || Object.keys(a.at).sort().join() !== Object.keys(b.at).sort().join() ? 99 : Math.max(...Object.keys(a.at).map((k) => Math.max(Math.abs(a.at[k][0] - b.at[k][0]), Math.abs(a.at[k][1] - b.at[k][1])))));
  const stored = async () => { const row = await db.matchLineup.findUnique({ where: { matchId_side: { matchId: MATCH, side: 'HOME' } } }); return row && { shape: row.formation, at: Object.fromEntries(row.positions.map((p) => [p.playerId, [p.x, p.y]])) }; };
  const state43 = (page) => page.evaluate((q) => { const e = document.querySelector(q + ' .sqtc-save'); return e && e.dataset.lineup; }, BOARD);
  const until = (page, st) => page.waitForFunction(([q, w]) => { const e = document.querySelector(q + ' .sqtc-save'); return e && w.includes(e.dataset.lineup); }, [BOARD, [].concat(st)], { timeout: 15000 }).then(() => sleep(120));
  /** Everything a finger can press on this screen that is smaller than 44 by 44. */
  const small = (page) => page.evaluate(() => [...document.querySelectorAll('#pg-squad.active :is(button,select,[role="button"],.sqmd-card,.sqmd-bench-chip), .mobile-menu-btn')]
    .filter((e) => e.offsetParent && getComputedStyle(e).visibility !== 'hidden').map((e) => [e, e.getBoundingClientRect()]).filter(([, r]) => r.width > 0 && (r.width < 44 || r.height < 44)).map(([e, r]) => `${e.className} ${Math.round(r.width)}x${Math.round(r.height)}`).filter((v, i, a) => a.indexOf(v) === i));

  // ── 2 · with touch alone ────────────────────────────────────────────────────────────────────────────────────────
  const T = await open(PHONES[1]), t = T.page;
  await t.locator('.page.active :text("Open club")').first().waitFor({ timeout: 15000 }); await sleep(450);
  await t.tap('.page.active :text("Open club")'); await sleep(700);
  await t.tap('.mobile-menu-btn'); await sleep(450);
  await t.locator('#sidebar [data-page="squad"]').scrollIntoViewIfNeeded(); await t.tap('#sidebar [data-page="squad"]');
  await t.waitForSelector('#pg-squad.active .sqf-card--formation', { timeout: 15000 }); await sleep(450);
  await t.locator('#pg-squad .sqf-card--formation').scrollIntoViewIfNeeded(); await t.tap('#pg-squad .sqf-card--formation');
  await drawn(t); await until(t, 'none'); await sleep(400);
  await shot(t, 'opened');
  const tiny = { board: await small(t) };
  await shape(t, '4-4-2');                                                      // the phone's own list opens for a select; what is chosen in it arrives like this
  const chosen = await board(t);
  // A finger that starts on a player and scrolls: the page goes, he stays.
  await t.locator(card(first(9))).scrollIntoViewIfNeeded();
  const scroller = () => t.evaluate(() => document.querySelector('#pg-squad').scrollTop);
  const was = await scroller();
  await finger(t, await mid(t, card(first(9))), [0, -160]);
  const went = (await scroller()) - was, stayed = await board(t), left = await t.evaluate((q) => document.querySelectorAll(q + ' .is-moving, .sqsub-ghost, ' + q + ' .sqmd-zone, ' + q + ' .sqcmp').length, BOARD);
  await finger(t, await mid(t, card(first(9))), [0, 120]);
  check('P43 a finger that starts on a player and scrolls moves the page and nobody on the pitch', went > 80 && off(chosen, stayed) === 0 && off(chosen, await board(t)) === 0 && left === 0, { scrolled: went, moved: off(chosen, stayed), left });
  // The bench is longer than the screen: it goes along under the finger, and nobody is picked or put on.
  await t.locator(`${BOARD} .sqmd-bench-row`).scrollIntoViewIfNeeded();
  const row = () => t.evaluate((q) => document.querySelector(q + ' .sqmd-bench-row').scrollLeft, BOARD);
  await finger(t, await mid(t, `${BOARD} .sqmd-bench-chip:nth-child(2)`), [-150, 0]);
  const along = await row(), picked = await t.locator(`${BOARD} .sqmd-bench-chip[aria-pressed="true"]`).count();
  check('P43 …and one that goes along the bench scrolls the bench', along > 60 && picked === 0 && off(chosen, await board(t)) === 0, { along, picked });
  // A finger that rests on a player takes him: he follows it, the page does not, and he stands where he was put.
  await t.locator(`${BOARD} .sqmd-pitch`).scrollIntoViewIfNeeded(); await sleep(200);
  const box = await t.locator(`${BOARD} .sqmd-pitch`).boundingBox(), top0 = await scroller();
  let held = null;
  await finger(t, await mid(t, card(first(9))), [40, 70], { rest: 500, held: (h) => { held = h; } });
  const moved = await board(t), from = chosen.at[first(9)], to = moved.at[first(9)], want = [from[0] + 40 / box.width * 100, from[1] + 70 / box.height * 100];
  const others = { ...chosen, at: { ...chosen.at, [first(9)]: to } };
  check('P43 a finger that rests on a player takes him: he goes exactly as far as the finger, the page stands still, and nobody else moves',
    held && held.moving === 1 && held.zones > 0 && held.top === top0 && Math.abs(to[0] - want[0]) < 0.6 && Math.abs(to[1] - want[1]) < 0.6 && off(others, moved) === 0, { from, want, to, held, top0 });
  // The system takes the touch away (a call, a notification): he is back where he stood.
  await finger(t, await mid(t, card(first(5))), [-30, -60], { rest: 500, end: 'touchCancel' });
  check('P43 a touch the system takes away puts him back', off(moved, await board(t)) === 0 && await t.locator(`${BOARD} .is-moving`).count() === 0, off(moved, await board(t)));
  // A tap on a player opens what is known of him; every button of it is touch-sized, and it can be read to its end.
  await t.tap(card(first(9))); await sleep(200);
  tiny.player = await small(t);
  const panel = await t.evaluate((q) => { const c = document.querySelector(q + ' .sqcmp'), a = c.getBoundingClientRect(), b = c.closest('.sqmd-pitch').getBoundingClientRect(); return { inside: a.top >= b.top && a.bottom <= b.bottom && a.left >= b.left && a.right <= b.right, w: Math.round(a.width), h: Math.round(a.height) }; }, BOARD);
  await shot(t, 'player');
  await t.tap(`${BOARD} .sqcmp-x`); await sleep(200);
  check('P43 a tap opens the player’s panel whole, and its button closes it', panel.inside && await t.locator(`${BOARD} .sqcmp`).count() === 0 && off(moved, await board(t)) === 0, panel);
  // Bench and starter, two taps; then save.
  const inId = first(12), outId = first(10);
  await t.locator(chip(inId)).scrollIntoViewIfNeeded(); await t.tap(chip(inId)); await sleep(150);
  tiny.picking = await small(t);
  await t.locator(card(outId)).scrollIntoViewIfNeeded(); await t.tap(card(outId)); await sleep(250);
  const swapped = await board(t);
  check('P43 two taps bring a player from the bench on, in the place of the one who goes', !!swapped.at[inId] && !swapped.at[outId] && swapped.at[inId].join() === moved.at[outId].join() && Object.keys(swapped.at).length === 11, { in: swapped.at[inId], out: moved.at[outId] });
  const dirty = await state43(t);
  await t.evaluate((q) => { const s = document.querySelector(q + ' .sqtc-save'), pg = document.querySelector('#pg-squad'); pg.scrollTop += s.getBoundingClientRect().top - pg.getBoundingClientRect().top - 4; }, BOARD);
  const view = await t.evaluate((q) => { const a = document.querySelector(q + ' .sqtc-save').getBoundingClientRect(), p = document.querySelector(q + ' .sqmd-pitch').getBoundingClientRect(), v = document.querySelector('#pg-squad').getBoundingClientRect(); return { save: [Math.round(a.top - v.top), Math.round(a.bottom - v.top)], pitch: [Math.round(p.top - v.top), Math.round(p.bottom - v.top)], room: Math.round(Math.min(v.bottom, innerHeight) - v.top) }; }, BOARD);
  await shot(t, 'unsaved');
  check('P43 where the lineup stands and the whole pitch are on one screen', view.save[0] >= 0 && view.pitch[0] > view.save[1] && view.pitch[1] <= view.room, view);
  await t.tap(SAVE); await until(t, 'saved'); await shot(t, 'saved');
  const kept = await stored();
  check('P43 saved with one tap, and what the database holds is what stands on the pitch', dirty === 'dirty' && !!kept && off(swapped, kept) <= 0.01, { dirty, off: kept && off(swapped, kept) });
  check('P43 every control on the way is at least 44 by 44: the board, a player’s panel, and while a player is picked', !tiny.board.length && !tiny.player.length && !tiny.picking.length, tiny);

  // ── 3 · the same lineup on another screen ───────────────────────────────────────────────────────────────────────
  const D = await open([1440, 900], { desk: true }), d = D.page;
  await toBoard(d); await until(d, 'saved');
  const wide = await board(d);
  await shot(d, 'desktop');
  check('P43 saved upright on the phone, it opens on the lying pitch at 1440 with every player in the same place', wide.up === false && off(swapped, wide) <= 0.05 && await state43(d) === 'saved', { off: off(swapped, wide) });
  await shape(d, '3-5-2');
  const p0 = await mid(d, card(first(9))), pitchD = await d.locator(`${BOARD} .sqmd-pitch`).boundingBox();
  await d.mouse.move(...p0); await d.mouse.down(); await d.mouse.move(p0[0] + 20, p0[1] + 10, { steps: 3 });
  await d.mouse.move(pitchD.x + pitchD.width * 0.55, pitchD.y + pitchD.height - 3, { steps: 5 }); await d.mouse.up();      // against the touchline
  await d.click(SAVE); await until(d, 'saved');
  const theirs = await board(d), line = theirs.at[first(9)], row2 = await stored();
  await t.reload({ waitUntil: 'load' }); await t.waitForFunction(() => window.State && State.user && State.context, null, { timeout: 20000 });
  await toBoard(t); await until(t, 'saved');
  const back = await board(t), rest = { ...back, at: { ...back.at, [first(9)]: line } }, seen9 = back.at[first(9)];
  await t.locator(`${BOARD} .sqmd-pitch`).scrollIntoViewIfNeeded(); await shot(t, 'from-desktop');
  const whole = (await crowded(t)).bad.filter((b) => /is cut/.test(b));
  check('P43 …and the other way round; one put against the touchline is drawn whole on the phone, and stays stored where he was put',
    off(theirs, row2) <= 0.01 && line[0] > 92 && off(theirs, rest) <= 0.05 && Math.abs(seen9[0] - line[0]) <= 2.01 && Math.abs(seen9[1] - line[1]) <= 0.05 && !whole.length && await state43(t) === 'saved' && off(row2, await stored()) === 0, { line, phone: seen9, whole });

  // ── 4 · English, German and Arabic; nothing over the control that saves ─────────────────────────────────────────
  await db.player.update({ where: { id: first(5) }, data: { isActive: false } });              // so that a place is open
  const free = (page) => page.evaluate((q) => {                                  // who is hit over the whole of the control, at nine points
    const e = document.querySelector(q + ' .sqtc-save'), out = [];
    for (const box of [e, ...e.querySelectorAll('button')]) { const r = box.getBoundingClientRect(); for (const fx of [0.03, 0.5, 0.97]) for (const fy of [0.08, 0.5, 0.92]) { const x = r.left + r.width * fx, y = r.top + r.height * fy; if (y < 0 || y > innerHeight) { out.push('off screen'); continue; } const h = document.elementFromPoint(x, y); if (!e.contains(h)) out.push(h ? h.className || h.id || h.tagName : 'nothing'); } }
    return [...new Set(out)];
  }, BOARD);
  const said = {};
  for (const locale of ['en-GB', 'de-DE', 'ar']) {
    const L = await open(PHONES[1], { locale }), l = L.page;
    await toBoard(l); await until(l, 'saved');
    await l.locator(`${BOARD} .sqmd-pitch`).scrollIntoViewIfNeeded(); await sleep(200);
    await finger(l, await mid(l, card(first(15))), [-20, 190], { rest: 500 });    // a striker among the defenders: the warning is on the pitch
    await l.locator(`${BOARD} .sqtc-save`).evaluate((e) => e.scrollIntoView({ block: 'start' })); await sleep(250);
    const over = await free(l);
    await shot(l, 'words-' + locale);
    const r = await l.evaluate((q) => {
      const root = document.querySelector(q), t2 = (s) => { const e = root.querySelector(s); return e ? e.innerText.trim() : null; };
      const latin = []; const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) { const n = walk.currentNode, e = n.parentElement; if (!e.offsetParent || e.closest('[data-user-content],.sqmd-card-nm,.sqmd-bc-nm,select,.fam-sr-only,.sqtc-side-lbl--my,.sqtc-badge')) continue; const w = n.textContent.trim(); if (/[A-Za-z]{2,}/.test(w) && !/^(?:[A-Z]{2,4}|XI)(?: · \d+)?$/.test(w)) latin.push(w); }
      const lb = root.querySelector('.sqmd-slot[data-id$="f03"]').getBoundingClientRect(), pitch = root.querySelector('.sqmd-pitch').getBoundingClientRect(), nav = root.querySelectorAll('.sqtc-nav button');
      return { hint: t2('.sqmd-hold-hint'), warn: t2('.sqmd-oop'), open: t2('.sqmd-open-nm'), dir: getComputedStyle(root).direction, wide: document.documentElement.scrollWidth - innerWidth, leftBackLeft: lb.x < pitch.x + pitch.width / 2, tabsRtl: nav[0].getBoundingClientRect().x > nav[1].getBoundingClientRect().x, latin };
    }, BOARD);
    said[locale] = { ...r, over };
    check(`P43 in ${locale} nothing lies over the control that saves, nothing runs sideways, and the left back is on the left`, !over.length && r.wide <= 0 && r.leftBackLeft && r.dir === (locale === 'ar' ? 'rtl' : 'ltr') && r.tabsRtl === (locale === 'ar'), { over, ...r, latin: undefined });
    if (locale === 'ar') {
      await l.setViewportSize({ width: 844, height: 390 }); await sleep(300);
      await l.locator(`${BOARD} .sqtc-save`).evaluate((e) => e.scrollIntoView({ block: 'center' })); await sleep(200);
      const side = await free(l);
      check('P43 …nor when the phone lies on its side', !side.length, side);
    }
    await L.ctx.close();
  }
  const en = said['en-GB'];
  check('P43 the hint, the warning and the open place are said in German and in Arabic', ['hint', 'warn', 'open'].every((k) => en[k] && said['de-DE'][k] && said.ar[k] && said['de-DE'][k] !== en[k] && /[\u0600-\u06ff]/.test(said.ar[k])), ['en-GB', 'de-DE', 'ar'].map((k) => [said[k].hint, said[k].warn, said[k].open]));
  check('P43 in Arabic no sentence on the board is left in English', !said.ar.latin.length, said.ar.latin.slice(0, 12));

  // ── 5 · the Academy's board, drawn and worked by the same functions ─────────────────────────────────────────────
  const U17 = '.page.active .at-formation-cmd', kid = (n) => id('e' + String(n).padStart(2, '0'));
  const toYouth = async (page) => {
    await page.evaluate(() => navTo('academy')); await page.waitForSelector(`[data-ac-open="${YOUTH}"]`, { timeout: 15000 }); await page.click(`[data-ac-open="${YOUTH}"]`);
    await page.waitForSelector('[data-at-go="squad"]', { timeout: 15000 }); await page.click('[data-at-go="squad"]'); await page.click('[data-at-lumod="formation"]');
    await page.waitForSelector(U17 + ' .sqmd-slot[data-cmdmove]', { timeout: 15000 }); await sleep(500);
  };
  await toYouth(t);
  await t.locator(U17 + ' .sqmd-pitch').scrollIntoViewIfNeeded(); await sleep(200);
  const y0 = await board(t, U17), yCard = `${U17} .sqmd-slot[data-id="${kid(9)}"] .sqmd-portrait`;
  await finger(t, await mid(t, yCard), [0, -60]);
  const y1 = await board(t, U17);
  await t.locator(U17 + ' .sqmd-pitch').scrollIntoViewIfNeeded(); await sleep(200);
  await finger(t, await mid(t, yCard), [30, 60], { rest: 500 });
  const y2 = await board(t, U17); await shot(t, 'academy');
  check('P43 the Academy’s board stands on the phone too: a scroll moves nobody, a finger that rests takes a player, and he stays with his age group',
    y0.up && Object.keys(y0.at).length === 11 && off(y0, y1) === 0 && y2.at[kid(9)][0] > y0.at[kid(9)][0] + 5 && y2.at[kid(9)][1] > y0.at[kid(9)][1] + 5 && off(row2, await stored()) === 0, { from: y0.at[kid(9)], to: y2.at[kid(9)] });
  await toYouth(d);
  const w0 = await board(d, U17), m = await mid(d, yCard);
  await d.mouse.move(...m); await d.mouse.down(); await d.mouse.move(m[0] + 80, m[1] + 40, { steps: 5 }); await d.mouse.up(); await sleep(250);
  const w1 = await board(d, U17); await shot(d, 'academy-desktop');
  check('P43 at 1440 it lies as before, and the mouse takes a player at once', !w0.up && Object.keys(w0.at).length === 11 && w1.at[kid(9)][1] < w0.at[kid(9)][1] - 4 && w1.at[kid(9)][0] > w0.at[kid(9)][0] + 4, { from: w0.at[kid(9)], to: w1.at[kid(9)] });

  const errors = [...t.errors, ...d.errors], csp = [...await t.evaluate(() => window.__csp), ...await d.evaluate(() => window.__csp)];
  check('P43 no page error and nothing the security policy blocked', !errors.length && !csp.length, { errors, csp });
  await T.ctx.close(); await D.ctx.close();
};
