/**
 * P30 — the Design Studio in every Club Workspace, administered from Design System Control.
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P30), against the compiled application on a real
 * PostgreSQL, as the rest of the studio's proofs. What it proves in a browser:
 *   - with the studio open by default (the decision 20261201100000 records), two clubs each find Design Studio in their
 *     own sidebar, right after Match Center and before People & Access, and each opens its own studio;
 *   - the other club's design is not reachable from a club's session (the negative control);
 *   - Owner Control's top bar no longer holds a Design Studio button, and #product-design still opens the Owner's room;
 *   - Design System Control's Product Design Studio section reads real counts, closes one club's studio and opens it
 *     again (audited, and the club's own session follows), opens the manufacturing console on the suppliers tab, reads
 *     in Arabic right to left, passes axe, and raises no CSP violation or console error;
 *   - the Neural Digital Twin carries the studio as a SYSTEM module node.
 * Screenshots: <output-dir>/p30-*.png.
 */
'use strict';

module.exports = async function p30(H) {
  const { open, check, fail, OUT, ROOT, db, BASE, TOKENS } = H;
  const fs = require('fs');
  const path = require('path');
  const C = require(path.join(ROOT, 'public/product-design/pd-core.js'));
  const shot = (pg, name) => pg.screenshot({ path: path.join(OUT, 'p30-' + name + '.png') });
  const call = (who, method, url, body) => fetch(BASE + url, { method, headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  // Violations raised by this change's surfaces: the studio rooms and Design System Control (the shell's own are other proofs').
  const csp = (pg) => pg.evaluate(() => (window.__csp || []).filter((c) => c.inRoom || /product-design|design-system/.test(c.src + c.uri)).slice(0, 5));
  const axePath = process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js');
  const runAxe = (pg, scope) => pg.evaluate(async ([src, sel]) => {
    if (!window.axe) (0, eval)(src); // eslint-disable-line no-eval -- this script's own tool, never the page's code
    const r = await window.axe.run({ include: [sel] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  }, [fs.readFileSync(axePath, 'utf8'), scope]);
  const box = (pg, sel) => pg.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }, sel);

  // As production holds it after 20261201100000: the flag on by default. This proof's database seeded it off, so Away FC
  // had no studio; Home FC keeps its explicit release.
  await db.featureFlag.update({ where: { key: 'club_design_studio' }, data: { defaultEnabled: true } });
  const homeDesign = (await call('clubAdmin', 'POST', '/api/v1/club-design/projects', { document: C.createDocument(C.validateTemplate(JSON.parse(fs.readFileSync(path.join(ROOT, 'public/product-design/templates/football-jersey.json'), 'utf8'))), 'P30 home shirt'), origin: 'EDITOR' })).body;
  const homeId = homeDesign && homeDesign.data && homeDesign.data.project && homeDesign.data.project.id;
  if (!homeId) { fail('P30 Home FC’s design could not be saved', homeDesign); return; }

  // ── 1. two clubs, each its own studio, in its own sidebar ──────────────────────────────────────────────────────────
  for (const [who, slug, name] of [['clubAdmin', 'home', 'Home FC'], ['otherAdmin', 'away', 'Away FC']]) {
    const { ctx, page, log } = await open({ width: 1440, height: 900 }, 'en-GB', { as: who, hash: '/#club-home', wait: false });
    try {
      await page.waitForSelector('#workspace-nav-items .nav-item[data-nav="club-design"]', { timeout: 30000 });
      const nav = await page.$$eval('#workspace-nav-items .nav-item[data-nav]', (els) => els.map((e) => ({ slug: e.getAttribute('data-nav'), label: e.textContent.trim(), icon: !!e.querySelector('svg path') })));
      const order = nav.map((n) => n.slug), i = order.indexOf('club-design'), pa = order.indexOf('people-access');
      // People & Access is drawn only for a session that may manage people; where it is, it comes straight after.
      check('P30 ' + name + ': Design Studio, with its garment icon, sits right after Match Center and Events (and before People & Access)',
        i > 1 && order[i - 2] === 'match-center' && order[i - 1] === 'events' && (pa === -1 || pa === i + 1) && nav[i].label === 'Design Studio' && nav[i].icon, { order });
      await shot(page, 'sidebar-' + slug);
      await page.click('#workspace-nav-items .nav-item[data-nav="club-design"]');
      await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics && window.__familistaProductDesignMetrics(); return !!m && !!m.team; }, null, { timeout: 60000 });
      await page.waitForTimeout(600);
      const room = await page.evaluate(() => ({ hash: location.hash, club: (document.querySelector('#pd-club-root .pd-owner-club') || {}).textContent || null, platform: !!document.querySelector('#pd-root .pd-shell') }));
      check('P30 ' + name + ': it opens the club’s own studio, named for the club, never the Owner’s room', room.hash === '#club-design' && room.club === name && !room.platform, room);
      await shot(page, 'studio-' + slug);
      check('P30 ' + name + ': no console error and no CSP violation', log.errors.length === 0 && (await csp(page)).length === 0, { errors: log.errors.slice(0, 3), csp: await csp(page) });
    } finally { await ctx.close(); }
  }
  const crossRead = await call('otherAdmin', 'GET', '/api/v1/club-design/projects/' + homeId);
  const ownList = await call('otherAdmin', 'GET', '/api/v1/club-design/projects');
  check('P30 tenant isolation (negative control): Away FC’s session cannot open or list Home FC’s design',
    [403, 404].includes(crossRead.status) && ownList.status === 200 && !JSON.stringify(ownList.body).includes(homeId), { cross: crossRead.status, list: ownList.status });

  // ── 2. Owner Control, Design System Control and the studio room ─────────────────────────────────────────────────────
  const { ctx, page, log } = await open({ width: 1672, height: 941 }, 'en-GB', { as: 'owner', hash: '/#owner-home', wait: false });
  try {
    await page.waitForFunction(() => { const n = document.getElementById('owner-nav'); return n && !n.hidden && n.querySelectorAll('[data-owner-nav]').length > 0; }, null, { timeout: 30000 });
    const dests = await page.$$eval('#owner-nav [data-owner-nav]', (b) => b.map((x) => x.getAttribute('data-owner-nav')));
    // what the bar holds is OWNER_NAV in public/app.js; the point here is only that the studio is not one of them
    check('P30 Owner Control’s top bar no longer holds a Design Studio button', !dests.includes('product-design') && dests.join() === 'neural-twin,architecture,system-updates', dests);
    await shot(page, 'owner-topbar');

    await page.evaluate(() => window.navTo('design-system'));
    await page.waitForSelector('[data-ds-nav="product"]', { timeout: 30000 });
    await page.click('[data-ds-nav="product"]');
    await page.waitForSelector('#ps-host .ps-metrics', { timeout: 30000 });
    await page.waitForTimeout(300);
    const api = (await call('owner', 'GET', '/api/v1/system/product-design/overview')).body.data;
    const first = await page.$eval('#ps-host .ps-metric .ds-metric-value', (e) => e.textContent.trim());
    check('P30 Design System Control → Product Design Studio: the overview shows what the server counted (2 of 2 clubs open)',
      api.workspaces.clubs === 2 && api.workspaces.clubsWithStudio === 2 && first === '2 / 2', { first, w: api.workspaces });
    await shot(page, 'dsc-overview');

    const tabsAt = await box(page, '#ps-host .ps-tabs');
    await page.click('#ps-host [data-ps-tab="workspaces"]');
    await page.waitForSelector('#ps-host select[data-ps-club="club-2"][data-ps-key="studio"]', { timeout: 15000 });
    check('P30 switching a tab moves nothing above the panel', JSON.stringify(tabsAt) === JSON.stringify(await box(page, '#ps-host .ps-tabs')), { tabsAt });
    await shot(page, 'dsc-clubs');
    // close Away FC's studio from here; its own session follows, the change is audited, Home FC does not move
    const sel = '#ps-host select[data-ps-club="club-2"][data-ps-key="studio"]';
    await page.selectOption(sel, 'off');
    await page.waitForFunction((s) => { const e = document.querySelector(s); return e && !e.disabled && e.value === 'off'; }, sel, { timeout: 15000 });
    const shut = await call('otherAdmin', 'GET', '/api/v1/club-design/projects');
    const ctxAway = (await call('otherAdmin', 'GET', '/api/v1/me/context')).body.data.effectiveAccess.canDesignClubKits;
    const home = (await call('clubAdmin', 'GET', '/api/v1/club-design/projects')).status;
    const audited = await db.platformAuditLog.count({ where: { action: 'design.rollout.changed', resourceId: 'club-2' } });
    const rowChip = await page.$eval('#ps-host tr[data-ps-row="club-2"] td.ps-cell .ps-eff', (e) => e.textContent.trim());
    check('P30 closing Away FC’s studio from Design System Control: its routes refuse, its sidebar loses it, Home FC keeps its own, and it is audited',
      shut.status === 403 && shut.body.code === 'DESIGN_STUDIO_NOT_ENABLED' && ctxAway === false && home === 200 && audited >= 1 && rowChip === 'Closed', { shut: shut.status, ctxAway, home, audited, rowChip });
    await shot(page, 'dsc-club-closed');
    await page.selectOption(sel, 'default');
    await page.waitForFunction((s) => { const e = document.querySelector(s); return e && !e.disabled && e.value === 'default'; }, sel, { timeout: 15000 });
    check('P30 and back to the platform default, open again', (await call('otherAdmin', 'GET', '/api/v1/club-design/projects')).status === 200);

    for (const t of ['catalogue', 'making', 'commercial', 'governance']) {
      await page.click('#ps-host [data-ps-tab="' + t + '"]');
      await page.waitForTimeout(250);
      await shot(page, 'dsc-' + t);
    }
    const gov = await page.evaluate(() => ({ rows: document.querySelectorAll('#ps-host .ps-table--rls tbody tr').length, ok: document.querySelectorAll('#ps-host .ps-table--rls .ds-chip--ok').length,
      agents: document.querySelectorAll('#ps-host .ps-table--ag tbody tr').length }));
    check('P30 AI & governance: every design table under row-level security, and the design agents read from the registry',
      gov.rows >= 18 && gov.ok === gov.rows && gov.agents === 6, gov);
    const v = fs.existsSync(axePath) ? await runAxe(page, '#ds-root') : null;
    check('P30 axe (WCAG 2.2 AA) on Design System Control’s Product Design Studio section: no violation', Array.isArray(v) && v.length === 0, v);

    // the manufacturing console, opened on the suppliers tab, in the Owner's studio room
    await page.click('#ps-host [data-ps-tab="making"]');
    await page.click('#ps-host [data-ps-go="mfg"][data-ps-tab-go="suppliers"]');
    await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics && window.__familistaProductDesignMetrics(); return !!m && !!m.mfg && m.mfg.open && m.mfg.tab === 'suppliers'; }, null, { timeout: 60000 });
    await page.waitForTimeout(400);
    check('P30 “Open factories & suppliers” opens the studio room’s manufacturing console on its suppliers tab', (await page.evaluate(() => location.hash)) === '#product-design');
    await shot(page, 'room-suppliers');
    check('P30 the Owner’s round trip raised no console error and no CSP violation', log.errors.length === 0 && (await csp(page)).length === 0, { errors: log.errors.slice(0, 3), csp: await csp(page) });

    // the Neural Digital Twin carries the studio as a SYSTEM module
    const twin = await page.evaluate(async () => (await fetch('/api/v1/system/neural-twin', { credentials: 'include' })).json());
    const nodes = (twin.data || twin).nodes || [];
    const node = nodes.find((n) => n.id === 'sysmodule:product-design');
    check('P30 the Neural Digital Twin has the Product Design Studio as a SYSTEM module node, with its readiness', !!node && node.label === 'Product Design Studio' && node.facts && node.facts.readiness === 'PARTIAL', node || { count: nodes.length });
  } finally { await ctx.close(); }

  // ── 3. a bookmark to the room still opens it, and the section reads right to left in Arabic ────────────────────────
  {
    const { ctx: c2, page: p2 } = await open({ width: 1672, height: 941 }, 'en-GB', { as: 'owner', hash: '/#product-design', wait: false });
    await p2.waitForFunction(() => window.__familistaProductDesignMetrics && window.__familistaProductDesignMetrics(), null, { timeout: 60000 });
    check('P30 the #product-design bookmark still opens the Owner’s studio room', !!(await p2.$('#pd-root .pd-shell')));
    await c2.close();
    const { ctx: c3, page: p3, log: l3 } = await open({ width: 1440, height: 900 }, 'ar', { as: 'owner', hash: '/#design-system', wait: false });
    await p3.waitForSelector('[data-ds-nav="product"]', { timeout: 30000 });
    await p3.click('[data-ds-nav="product"]');
    await p3.waitForSelector('#ps-host .ps-metrics', { timeout: 30000 });
    await p3.waitForTimeout(400);
    const ar = await p3.evaluate(() => ({ dir: document.querySelector('#ds-root').getAttribute('dir'), tab: document.querySelector('#ps-host [data-ps-tab="workspaces"]').textContent.trim(), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
    check('P30 Arabic: the section reads right to left, in Arabic, with no sideways scroll', ar.dir === 'rtl' && /[؀-ۿ]/.test(ar.tab) && ar.overflow <= 0 && l3.errors.length === 0, ar);
    await shot(p3, 'dsc-ar');
    await c3.close();
  }
  await db.featureFlag.update({ where: { key: 'club_design_studio' }, data: { defaultEnabled: false } });
};
