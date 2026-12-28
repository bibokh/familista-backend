/**
 * P36-app — the Tactical 3D Stage inside the application: Squad → Formation → Simulation, on the compiled app, a real
 * PostgreSQL and the production Content-Security-Policy. P36 (tactical-3d-proof.cjs) proves the stage itself; this proves
 * the integration a club's coach actually uses:
 *
 *   · the simulation opens on the 3D pitch, under the production CSP without one violation, drawing every player of the
 *     formation model the 2D board plays, and labelled as a model, not tracking data;
 *   · the camera presets in the dock work and say which one is on;
 *   · Pause stops the simulation, and with it stopped, stepping to the next scene moves the 3D board with the 2D one;
 *   · 2D hands back to the 2D board without moving the stage, the choice survives a reload, and 3D comes back;
 *   · Arabic mirrors the dock and translates it, German translates it, a phone has no sideways overflow and 44 px targets;
 *   · with no WebGL the 2D board stays and says why (negative control).
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P36). Screenshots: p36-app-*.png.
 */
'use strict';

const path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function p36app(H) {
  const { open, check, fail, OUT, db } = H;
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, 'p36-app-' + name + '.png') });
  const report = {};

  // The simulation plays the club's own squad, and a club has the players it entered: a first team and its records,
  // for this section only.
  const TEAM = 'p36-first-team';
  const SQUAD = ['GK', 'DR', 'DC', 'DC', 'DL', 'MC', 'MC', 'MC', 'AMR', 'ST', 'AML', 'GK', 'DC', 'MC'];
  await db.team.create({ data: { id: TEAM, clubId: 'club-1', name: 'First Team', kind: 'SENIOR' } });
  await db.player.createMany({ data: SQUAD.map((position, i) => ({ id: 'p36-pl-' + (i + 1), clubId: 'club-1', teamId: TEAM, firstName: 'Proof', lastName: 'Player ' + String.fromCharCode(65 + i),
    number: 31 + i, position, preferredFoot: 'RIGHT', overallRating: 60 + i, nationality: 'X', flag: 'x', dateOfBirth: new Date('2000-04-01'), height: 180, weight: 75 })) });

  /** Squad → Formation → Simulation, as a coach clicks it. Resolves once the simulation's board is on screen. */
  async function toSimulation(page) {
    const sim = page.locator('.sqtc-tab[data-tab="simulation"]:visible');
    await page.waitForSelector('[data-squad-page="formation"]:visible, .sqtc-tab[data-tab="simulation"]:visible', { timeout: 30000 });
    if (!(await sim.count())) await page.locator('[data-squad-page="formation"]:visible').first().click();
    await sim.first().waitFor({ timeout: 30000 });
    await sim.first().click();
    await page.waitForSelector('.sqsim .sqsim-stage', { timeout: 30000 });
  }
  const stage3d = (page) => page.evaluate(() => {
    const st = document.querySelector('.sqsim-stage'), api = window._SQ3D && window._SQ3D.api, M = window._sqSim && window._sqSim.model;
    return { on: st && st.getAttribute('data-t3d'), layer: !!document.querySelector('.sqsim-stage .t3d canvas'), stats: api ? api.stats() : null,
      modelPlayers: M ? M.my.players.length + M.opp.players.length : null, idx: window._sqSim ? window._sqSim.idx : null,
      rect: st ? st.getBoundingClientRect().toJSON() : null, csp: (window.__csp || []).length,
      // a violation is the 3D stage's when its source or blocked resource is Babylon's or the stage's own
      csp3d: (window.__csp || []).filter((v) => /babylon|tactical-3d/i.test(String(v.src) + ' ' + String(v.uri))).length,
      cspKinds: [...new Set((window.__csp || []).map((v) => v.d + ' ← ' + (v.src || v.uri || '?')))].slice(0, 6),
      provenance: (document.querySelector('.sqsim-stage .t3d-model') || {}).textContent || '' };
  });
  const ready = (page) => page.waitForFunction(() => window._SQ3D && window._SQ3D.api && window._SQ3D.api.stats().ready, null, { timeout: 90000 });

  // ── desktop, English ──
  {
    const { ctx, page, log } = await open({ width: 1440, height: 900 }, 'en-GB', { as: 'clubAdmin', hash: '/#squad', wait: false });
    const stacks = [];   // the harness keeps a page error's message; the stack says where it came from
    page.on('pageerror', (e) => stacks.push(String(e && e.stack || e).split('\n').slice(0, 6).join(' | ').slice(0, 600)));
    try {
      await page.evaluate(() => { try { localStorage.removeItem('fam.sim.board'); } catch (_) { /* private mode */ } });
      await toSimulation(page);
      await ready(page);
      let s = await stage3d(page);
      check('P36-app the simulation opens on the 3D pitch by default', s.on === 'on' && s.layer, { on: s.on, layer: s.layer });
      check('P36-app the 3D pitch draws every player of the formation model', s.stats && s.modelPlayers > 0 && s.stats.players === s.modelPlayers, { drawn: s.stats && s.stats.players, model: s.modelPlayers });
      check('P36-app the pitch says its positions are a model, not tracking data', /not tracking data/.test(s.provenance), s.provenance);
      check('P36-app Babylon and the 3D stage cause no CSP violation under the production policy', s.csp3d === 0, { stage: s.csp3d, pageTotal: s.csp, kinds: s.cspKinds });
      report.cspWith3d = s.csp;
      await sleep(2600);   // the boot overlay hands over to scene 1
      await shot(page, 'desktop-3d-broadcast');

      // presets from the dock
      await page.click('.t3d-cams [data-view="top"]');
      await page.waitForFunction(() => window._SQ3D.api.stats().ortho, null, { timeout: 20000 }).catch(() => {});
      s = await stage3d(page);
      const pressed = await page.getAttribute('.t3d-cams [data-view="top"]', 'aria-pressed');
      check('P36-app the Top view preset is an orthographic board and the dock says it is on', s.stats.ortho && pressed === 'true', { ortho: s.stats.ortho, pressed });
      await shot(page, 'desktop-3d-top');
      await page.click('.t3d-cams [data-view="tactical"]'); await sleep(1500);
      await shot(page, 'desktop-3d-tactical');

      // the next scene moves the 3D board too. The simulation plays itself (a scene lasts about 2.5–3.6 s, app.js
      // _sqSimLoop), so a scene could end on its own between reading the index and clicking Next, or while waiting after
      // it, and one click would read as two steps. The coach's own Pause stops that clock first, and the 3D stage, which
      // renders on demand, is let come to rest: the one step and every frame counted after the click are the click's.
      // Each wait is for a condition, and bounded.
      const sim = () => page.evaluate(() => ({ idx: window._sqSim.idx, playing: window._sqSim.playing, frames: window._SQ3D.api.stats().frames }));
      const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 10000, polling: 50 }).then(() => true, () => false);
      await page.click('.sqcc-ctl [data-ctl="pause"][data-role="play"]');
      const paused = await until(() => window._sqSim.playing === false);
      const rest = await until(() => {   // no new 3D frame for 400 ms
        const f = window._SQ3D.api.stats().frames, now = performance.now(), w = window.__p36rest;
        if (!w || w.f !== f) { window.__p36rest = { f, t: now }; return false; }
        return now - w.t >= 400;
      });
      const before = await sim();
      check('P36-app Pause stops the simulation and the 3D board comes to rest, so the step below is the click\'s alone', paused && rest && !before.playing, { paused, rest, before });
      await page.click('.sqcc-ctl [data-ctl="next"]');
      await until((b) => window._sqSim.idx !== b.idx && window._SQ3D.api.stats().frames > b.frames, before);
      const after = await sim();
      check('P36-app the next scene redraws the 3D board', after.idx === before.idx + 1 && after.frames > before.frames && !after.playing, { before, after });
      await page.click('.sqcc-ctl [data-ctl="pause"][data-role="play"]');
      check('P36-app Play resumes the simulation', await until(() => window._sqSim.playing === true));

      // 2D hands back without moving the stage, and the choice is remembered
      const r3 = (await stage3d(page)).rect;
      await page.click('.t3d-dock [data-action="sqSim3d"][data-mode="2d"]');
      await page.waitForFunction(() => !document.querySelector('.sqsim-stage .t3d'), null, { timeout: 20000 }).catch(() => {});
      s = await stage3d(page);
      const dots = await page.evaluate(() => { const c = document.querySelector('.sqsim-cam'); return c ? getComputedStyle(c).visibility : null; });
      check('P36-app 2D removes the 3D layer and shows the 2D board again', !s.layer && s.on === 'off' && dots === 'visible', { layer: s.layer, on: s.on, dots });
      check('P36-app switching 2D / 3D does not move or resize the stage', ['x', 'y', 'width', 'height'].every((k) => Math.abs(r3[k] - s.rect[k]) < 0.5), { r3, r2: s.rect });
      await shot(page, 'desktop-2d');
      await page.reload({ waitUntil: 'load' });
      await toSimulation(page); await sleep(3200);
      s = await stage3d(page);
      check('P36-app the 2D choice survives a reload', s.on === 'off' && !s.layer, { on: s.on, layer: s.layer });
      await page.click('.t3d-dock [data-action="sqSim3d"][data-mode="3d"]');
      await ready(page);
      s = await stage3d(page);
      check('P36-app 3D comes back on request', s.on === 'on' && s.layer);
      check('P36-app no page error on the desktop path', log.errors.length === 0, { errors: log.errors.slice(0, 3), stacks: stacks.slice(0, 2) });
    } catch (e) { fail('P36-app desktop path', String(e && e.stack || e).slice(0, 800)); }
    await ctx.close();
  }

  // ── Arabic and German: the dock is translated; Arabic mirrors it ──
  for (const [lang, word] of [['ar', 'Broadcast'], ['de-DE', 'Broadcast']]) {
    const { ctx, page } = await open({ width: 1440, height: 900 }, lang, { as: 'clubAdmin', hash: '/#squad', wait: false });
    try {
      await toSimulation(page); await ready(page); await sleep(2600);
      const d = await page.evaluate(() => {
        const st = document.querySelector('.sqsim-stage').getBoundingClientRect(), dock = document.querySelector('.t3d-dock').getBoundingClientRect();
        return { dir: document.documentElement.getAttribute('dir'), label: document.querySelector('.t3d-cams [data-view="broadcast"]').textContent.trim(),
          provenance: (document.querySelector('.t3d-model') || {}).textContent || '', dockLeftGap: dock.left - st.left, dockRightGap: st.right - dock.right,
          stageDir: getComputedStyle(document.querySelector('.sqsim-stage')).direction, labelBidi: getComputedStyle(document.querySelector('.t3d-cams .t3d-btn')).unicodeBidi };
      });
      check('P36-app ' + lang + ': the camera presets are translated', d.label && d.label !== word, d);
      check('P36-app ' + lang + ': the provenance caption is translated', d.provenance && !/not tracking data/.test(d.provenance), d.provenance);
      // The pitch is data and is never mirrored; the dock belongs to the pitch and sits at the pitch's inline end, as in the
      // approved (Arabic) reference, while its words still run right to left.
      if (lang === 'ar') {
        const atEnd = d.stageDir === 'rtl' ? d.dockLeftGap < 40 : d.dockRightGap < 40;
        check('P36-app ar: the dock sits at the inline end of the pitch it belongs to', d.dir === 'rtl' && atEnd, d);
        check('P36-app ar: dock labels take their direction from their own words', d.labelBidi === 'plaintext', d.labelBidi);
      }
      await shot(page, 'desktop-3d-' + lang);
    } catch (e) { fail('P36-app ' + lang, String(e && e.stack || e).slice(0, 800)); }
    await ctx.close();
  }

  // ── phone ──
  {
    const { ctx, page } = await open({ width: 390, height: 844 }, 'en-GB', { as: 'clubAdmin', hash: '/#squad', wait: false, mobile: true });
    try {
      await toSimulation(page); await ready(page); await sleep(2600);
      const m = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        small: [...document.querySelectorAll('.t3d-dock button')].filter((b) => b.getClientRects().length && (b.getBoundingClientRect().width < 44 || b.getBoundingClientRect().height < 44)).length }));
      check('P36-app phone: no sideways overflow with the 3D pitch on', m.overflow <= 0, m);
      check('P36-app phone: every dock control is at least 44 × 44', m.small === 0, m);
      await page.locator('.sqsim-stage').scrollIntoViewIfNeeded();
      await shot(page, 'phone-3d');
    } catch (e) { fail('P36-app phone', String(e && e.stack || e).slice(0, 800)); }
    await ctx.close();
  }

  // ── negative control: no WebGL, the 2D board stays and says why ──
  {
    const { ctx, page, log } = await open({ width: 1440, height: 900 }, 'en-GB', { as: 'clubAdmin', hash: '/#squad', wait: false });
    try {
      await page.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o) { return /webgl/i.test(String(t)) ? null : g.call(this, t, o); }; });
      await page.reload({ waitUntil: 'load' });
      await toSimulation(page);
      await page.waitForFunction(() => { const n = document.querySelector('[data-role="t3d-note"]'); return n && !n.hidden && /not available/.test(n.textContent); }, null, { timeout: 60000 }).catch(() => {});
      const s = await stage3d(page);
      const note = await page.evaluate(() => (document.querySelector('[data-role="t3d-note"]') || {}).textContent || '');
      check('P36-app without WebGL the 2D board stays and the stage says why', s.on === 'off' && !s.layer && /not available/.test(note), { on: s.on, layer: s.layer, note });
      check('P36-app without WebGL nothing throws', log.errors.length === 0, log.errors.slice(0, 3));
      // W11: the page's own inline styles travel as data-fs, so the whole page, not only the stage, reports nothing
      check('P36-app the Squad simulation page loads under the production CSP without a single violation', report.cspWith3d === 0 && s.csp === 0,
        { with3d: report.cspWith3d, withoutWebGL: s.csp, kinds: s.cspKinds });
    } catch (e) { fail('P36-app no-WebGL', String(e && e.stack || e).slice(0, 800)); }
    await ctx.close();
  }

  await db.player.deleteMany({ where: { teamId: TEAM } });
  await db.team.delete({ where: { id: TEAM } });
};
