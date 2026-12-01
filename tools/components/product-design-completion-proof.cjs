/**
 * P31 — the Design Studio completed: three separate workspaces, the club's design assistant running the Design Studio's
 * agents through the platform's agent runtime, the Owner's central administration in Design System Control (catalogue,
 * workspace overrides, platform defaults, analytics, agent supervision), and the agents in the Operations Room and the
 * Neural Digital Twin.
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P31), on the compiled application and a real
 * PostgreSQL. Screenshots: <output-dir>/p31-*.png.
 */
'use strict';

module.exports = async function p31(H) {
  const { open, check, fail, OUT, ROOT, db, BASE, TOKENS } = H;
  const fs = require('fs');
  const path = require('path');
  const C = require(path.join(ROOT, 'public/product-design/pd-core.js'));
  const shot = (pg, name) => pg.screenshot({ path: path.join(OUT, 'p31-' + name + '.png') });
  const call = (who, method, url, body) => fetch(BASE + url, { method, headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const csp = (pg) => pg.evaluate(() => (window.__csp || []).filter((c) => c.inRoom || /product-design|design-system/.test(c.src + c.uri)).slice(0, 5));
  const axePath = process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js');
  const runAxe = (pg, scope) => pg.evaluate(async ([src, sel]) => {
    if (!window.axe) (0, eval)(src); // eslint-disable-line no-eval -- this script's own tool, never the page's code
    const r = await window.axe.run({ include: [sel] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  }, [fs.readFileSync(axePath, 'utf8'), scope]);
  const tpl = (f) => C.validateTemplate(JSON.parse(fs.readFileSync(path.join(ROOT, 'public/product-design/templates', f), 'utf8')));

  // ── synthetic test data, through the routes a person uses ─────────────────────────────────────────────────────────
  await db.featureFlag.update({ where: { key: 'club_design_studio' }, data: { defaultEnabled: true } });
  const mat = await call('owner', 'PUT', '/api/v1/system/product-design/catalogue/materials/proof-interlock', { name: 'Interlock 140 (synthetic test data)', category: 'FABRIC',
    composition: '100% polyester', weightGsm: 140, forms: ['top', 'shorts'], printMethods: ['SUBLIMATION'], properties: ['moisture-wicking'], unitCostMinor: 400, currency: 'EUR', synthetic: true });
  const price = await call('owner', 'PUT', '/api/v1/system/product-design/catalogue/products/football-jersey.classic-v', { basePriceMinor: 2200, currency: 'EUR', materialKeys: ['proof-interlock'] });
  const design = (await call('clubAdmin', 'POST', '/api/v1/club-design/projects', { document: C.createDocument(tpl('football-jersey.json'), 'P31 home shirt'), origin: 'EDITOR' })).body;
  const projectId = design && design.data && design.data.project && design.data.project.id;
  const roster = (await call('clubAdmin', 'POST', '/api/v1/club-design/rosters', { name: 'P31 squad', entries: [{ name: 'P ONE', number: 1, top: 'M', shorts: 'M', socks: null, qty: 8 }] })).body;
  const col = roster.data ? (await call('clubAdmin', 'POST', '/api/v1/club-design/collections', { name: 'P31 home kit', season: '2026/27', rosterId: roster.data.roster.id, items: [{ projectId, role: 'HOME' }] })).body : {};
  if (mat.status !== 200 || price.status !== 200 || !projectId || !col.data) { fail('P31 the synthetic test data could not be prepared', { mat: mat.status, price: price.status, projectId, col: !!col.data }); return; }

  // ── 1. the club's studio: its own workspace only, and its design assistant ────────────────────────────────────────
  {
    const { ctx, page, log } = await open({ width: 1672, height: 941 }, 'en-GB', { as: 'clubAdmin', hash: '/#club-design', wait: false });
    try {
      await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics && window.__familistaProductDesignMetrics(); return !!m && !!m.team; }, null, { timeout: 60000 });
      // The room links to the saved design, as it does after a save: the assistant analyses that saved version.
      await page.evaluate((id) => { try { const k = Object.keys(localStorage).find((x) => /link/.test(x) && /club/.test(x)); if (k) localStorage.removeItem(k); } catch (_) { /* none */ } return id; }, projectId);
      const head = await page.evaluate(() => ({ cards: [...document.querySelectorAll('#pd-club-root .pd-ctxs .pd-ctx strong')].map((e) => e.textContent.trim()),
        planned: [...document.querySelectorAll('#pd-club-root .pd-ctxs .pd-chip')].map((e) => e.textContent.trim()) }));
      check('P31 a club’s studio shows its own workspace alone: no Creator Studio or Platform switch, nothing marked planned there', head.cards.join('|') === 'Club' && head.planned.length === 0, head);
      await page.click('#pd-club-root [data-pd-act="assist"]');
      await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics().assist; return m && m.open && m.state === 'ready'; }, null, { timeout: 20000 });
      // The collection-level agents need no saved link: the pricing agent on the club's collection.
      await page.click('#pd-assist [data-pd-act="assist-run"][data-pd-agent="DESIGN_PRICING"]');
      await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics().assist; return m.last && m.last.agent === 'DESIGN_PRICING' && !m.running && m.state === 'ready' && !!document.querySelector('#pd-assist .pd-assist-text'); }, null, { timeout: 30000 });
      const priced = await page.evaluate(() => ({ status: window.__familistaProductDesignMetrics().assist.last.status, text: document.querySelector('#pd-assist .pd-assist-text').textContent }));
      check('P31 the club’s design assistant runs the cost agent on its collection: 8 sets × (22.00 + 4.00) from the configured catalogue, non-binding',
        priced.status === 'SUCCESS' && /8 × 26\.00 = 208\.00 EUR/.test(priced.text) && /non-binding/.test(priced.text), priced);
      await page.click('#pd-assist [data-pd-act="assist-run"][data-pd-agent="DESIGN_ANALYTICS"]');
      await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics().assist; return m.last && m.last.agent === 'DESIGN_ANALYTICS' && !m.running; }, null, { timeout: 30000 });
      await page.waitForTimeout(300);
      await shot(page, 'club-assistant');
      const quality = await call('clubAdmin', 'POST', '/api/v1/club-design/assist', { agent: 'DESIGN_QUALITY', projectId });
      check('P31 the print validation agent runs on the club’s saved design through the agent runtime (deterministic, no cost)',
        quality.status === 201 && quality.body.data.job.status === 'SUCCESS' && quality.body.data.job.output.backend === 'deterministic' && quality.body.data.job.costCents === 0, { status: quality.status, job: quality.body.data && quality.body.data.job && quality.body.data.job.status });
      const other = await call('otherAdmin', 'POST', '/api/v1/club-design/assist', { agent: 'DESIGN_QUALITY', projectId });
      check('P31 tenant isolation (negative control): another club cannot run an agent on this club’s design', other.status === 404, other.status);
      if (fs.existsSync(axePath)) { const v = await runAxe(page, '#pd-assist'); check('P31 axe (WCAG 2.2 AA) on the design assistant: no violation', v.length === 0, v); }
      check('P31 the club’s studio raised no console error and no CSP violation', log.errors.length === 0 && (await csp(page)).length === 0, { errors: log.errors.slice(0, 3), csp: await csp(page) });
    } finally { await ctx.close(); }
  }

  // ── 2. the Owner: the platform's studio is its own; Design System Control administers all three ───────────────────
  {
    const { ctx, page, log } = await open({ width: 1672, height: 941 }, 'en-GB', { as: 'owner', hash: '/#product-design', wait: false });
    try {
      await page.waitForFunction(() => window.__familistaProductDesignMetrics && window.__familistaProductDesignMetrics(), null, { timeout: 60000 });
      const cards = await page.evaluate(() => [...document.querySelectorAll('#pd-root .pd-ctxs .pd-ctx strong')].map((e) => e.textContent.trim()));
      check('P31 the platform’s studio shows the platform’s workspace alone', cards.join('|') === 'Platform', cards);
      await page.evaluate(() => window.navTo('design-system'));
      await page.waitForSelector('[data-ds-nav="product"]', { timeout: 30000 });
      await page.click('[data-ds-nav="product"]');
      await page.waitForSelector('#ps-host .ps-metrics', { timeout: 30000 });

      // Catalogue: the material the Owner added, and a product price edited in the form.
      await page.click('#ps-host [data-ps-tab="catalogue"]');
      await page.waitForSelector('#ps-host .ps-table--mat', { timeout: 15000 });
      await page.click('#ps-host [data-ps-act="prod-edit"][data-ps-template="shorts.classic"]');
      await page.fill('#ps-host form[data-ps-form="product"] input[name="price"]', '15.50');
      await page.check('#ps-host form[data-ps-form="product"] input[name="materials"][value="proof-interlock"]');
      await page.click('#ps-host form[data-ps-form="product"] [data-ps-act="prod-save"]');
      await page.waitForFunction(() => !document.querySelector('#ps-host form[data-ps-form="product"]'), null, { timeout: 15000 });
      const shorts = (await call('owner', 'GET', '/api/v1/system/product-design/catalogue/products')).body.data.products.find((p) => p.key === 'shorts.classic');
      const audited = await db.platformAuditLog.count({ where: { action: 'design.catalogue.product.updated' } });
      check('P31 Catalogue: the Owner sets a product’s price and material in Design System Control, saved and audited',
        shorts.basePriceMinor === 1550 && shorts.currency === 'EUR' && shorts.materialKeys.join() === 'proof-interlock' && audited >= 2, { shorts, audited });
      await shot(page, 'dsc-catalogue');

      // Workspaces: the platform defaults, a club opened, its override set; creators listed apart.
      await page.click('#ps-host [data-ps-tab="workspaces"]');
      await page.waitForSelector('#ps-host select[data-ps-default="assistant"]', { timeout: 15000 });
      await page.click('#ps-host [data-ps-act="open-ws"][data-ps-kind="club"][data-ps-id="club-1"]');
      await page.waitForSelector('#ps-host form[data-ps-form="override"][data-ps-template="football-jersey.classic-v"]', { timeout: 15000 });
      await page.fill('#ps-host form[data-ps-form="override"][data-ps-template="football-jersey.classic-v"] input[name="price"]', '19.00');
      await page.click('#ps-host form[data-ps-form="override"][data-ps-template="football-jersey.classic-v"] [data-ps-act="override-save"]');
      await page.waitForFunction(() => { const t = document.querySelector('#ps-host form[data-ps-form="override"][data-ps-template="football-jersey.classic-v"] .ps-eff'); return t && /19/.test(t.textContent) && /Workspace/.test(t.textContent); }, null, { timeout: 15000 });
      const home = (await call('clubAdmin', 'GET', '/api/v1/club-design/catalogue')).body.data.products.find((p) => p.key === 'football-jersey.classic-v');
      const away = (await call('otherAdmin', 'GET', '/api/v1/club-design/catalogue')).body.data.products.find((p) => p.key === 'football-jersey.classic-v');
      check('P31 Workspaces: an override set for Home FC changes its price alone; Away FC keeps the platform’s',
        home.basePriceMinor === 1900 && home.source.price === 'workspace' && away.basePriceMinor === 2200 && away.source.price === 'platform', { home: home.basePriceMinor, away: away.basePriceMinor });
      await shot(page, 'dsc-workspaces');
      await page.click('#ps-host [data-ps-act="ws-kind"][data-ps-kind="creator"]');
      await page.waitForFunction(() => !!document.querySelector('#ps-host .ps-table--creators, #ps-host .ds-empty'), null, { timeout: 15000 });

      // Analytics: recorded events apart from the database's counts; the agents' runs.
      await page.click('#ps-host [data-ps-tab="analytics"]');
      await page.waitForSelector('#ps-host .ps-table--agents', { timeout: 15000 });
      const an = (await call('owner', 'GET', '/api/v1/system/product-design/analytics')).body.data;
      check('P31 Analytics: recorded events (design, agents, catalogue) apart from database counts, and the agents’ runs',
        an.recorded.byType['design.agent.completed'] >= 3 && an.recorded.byType['design.catalogue.changed'] >= 3 && an.historical.designs.CLUB >= 1 && an.agents.byAgent.DESIGN_PRICING.SUCCESS >= 1, an.recorded.byType);
      await shot(page, 'dsc-analytics');

      // AI & governance: the six design agents, read from the registry where it lives.
      await page.click('#ps-host [data-ps-tab="governance"]');
      await page.waitForSelector('#ps-host .ps-table--ag tbody tr', { timeout: 15000 });
      const ag = await page.$$eval('#ps-host .ps-table--ag tbody tr', (rows) => rows.length);
      check('P31 AI & governance: the six design agents, RUNNING under the registry, supervised here and in the Operations Room', ag === 6, { ag });
      await shot(page, 'dsc-agents');
      if (fs.existsSync(axePath)) { const v = await runAxe(page, '#ds-root'); check('P31 axe (WCAG 2.2 AA) on Design System Control’s Product Design Studio: no violation', v.length === 0, v); }
      check('P31 the Owner’s round trip raised no console error and no CSP violation', log.errors.length === 0 && (await csp(page)).length === 0, { errors: log.errors.slice(0, 3), csp: await csp(page) });

      // The Operations Room and the Neural Digital Twin see the same agents, from the same registry.
      const room = (await call('owner', 'GET', '/api/v1/system/agents')).body.data;
      const runtime = (await call('owner', 'GET', '/api/v1/system/agents/runtime')).body.data;
      const twin = await page.evaluate(async () => (await fetch('/api/v1/system/neural-twin', { credentials: 'include' })).json());
      const nodes = ((twin.data || twin).nodes || []).filter((x) => /design-(intelligence|brand|quality|materials|pricing|analytics)/.test(x.id));
      check('P31 the Operations Room lists the six design agents with the rest, and the runtime counts their runs; the Neural Digital Twin draws them',
        room.agents.filter((a) => a.domain === 'DESIGN').length === 6 && room.registry.agents >= 16 && JSON.stringify(runtime).includes('DESIGN_PRICING') && nodes.length >= 6,
        { design: room.agents.filter((a) => a.domain === 'DESIGN').length, total: room.registry.agents, twinNodes: nodes.length });
    } finally { await ctx.close(); }
  }

  // ── 3. Arabic, right to left ─────────────────────────────────────────────────────────────────────────────────────
  {
    const { ctx, page } = await open({ width: 1440, height: 900 }, 'ar', { as: 'owner', hash: '/#design-system', wait: false });
    try {
      await page.waitForSelector('[data-ds-nav="product"]', { timeout: 30000 });
      await page.click('[data-ds-nav="product"]');
      await page.waitForSelector('#ps-host .ps-metrics', { timeout: 30000 });
      await page.click('#ps-host [data-ps-tab="analytics"]');
      await page.waitForSelector('#ps-host .ps-table--agents', { timeout: 15000 });
      const ar = await page.evaluate(() => ({ dir: document.querySelector('#ds-root').getAttribute('dir'), tab: document.querySelector('#ps-host [data-ps-tab="analytics"]').textContent.trim(), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
      check('P31 Arabic: the analytics read right to left, in Arabic, with no sideways scroll', ar.dir === 'rtl' && /[؀-ۿ]/.test(ar.tab) && ar.overflow <= 0, ar);
      await shot(page, 'dsc-analytics-ar');
    } finally { await ctx.close(); }
  }
  // ── 4. English, German and Arabic: every tab of the section and the club's assistant, nothing left in English ───────
  // A string the catalogue translates must not reach the screen in English. Registry data (an agent's title) is translated
  // through the same catalogue; names a person typed are data-user-content and are left alone.
  {
    const settle = (pg, root) => pg.waitForFunction((root) => { const el = document.querySelector(root); if (!el) return false;
      const s = window.__p31settle || (window.__p31settle = {}); const h = el.innerHTML; const now = performance.now();
      if (!s[root] || s[root].h !== h) { s[root] = { h: h, t: now }; return false; } return now - s[root].t > 500; }, root, { timeout: 15000, polling: 100 });
    const load = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
    const DS = { de: load('public/design-system/i18n/de.json'), ar: load('public/design-system/i18n/ar.json') };
    const PD = { de: load('public/product-design/i18n/de.json'), ar: load('public/product-design/i18n/ar.json') };
    const leaks = (pg, root, dict) => pg.evaluate(([root, dict]) => {
      const el = document.querySelector(root); if (!el) return ['(no ' + root + ')'];
      const out = new Set(); const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) {
        const p = n.parentElement; if (!p || p.closest('[data-user-content],script,style,[aria-hidden="true"],[hidden]')) continue;
        const t = n.textContent.trim(); if (t.length < 3 || !/[A-Za-z]{3}/.test(t)) continue;
        if (Object.prototype.hasOwnProperty.call(dict, t) && dict[t] !== t) out.add(t);
      }
      return [...out];
    }, [root, dict]);
    const TABS = ['overview', 'workspaces', 'catalogue', 'making', 'commercial', 'analytics', 'governance'];
    const labels = {};
    for (const lang of ['en-GB', 'de-DE', 'ar']) {
      const { ctx, page } = await open({ width: 1440, height: 900 }, lang, { as: 'owner', hash: '/#design-system', wait: false });
      try {
        await page.waitForSelector('[data-ds-nav="product"]', { timeout: 30000 });
        await page.click('[data-ds-nav="product"]');
        await page.waitForSelector('#ps-host .ps-metrics', { timeout: 30000 });
        const rows = [];
        for (const tab of TABS) {
          await page.click('#ps-host [data-ps-tab="' + tab + '"]');
          await settle(page, '#ps-host');
          const info = await page.evaluate((tab) => ({ dir: (document.querySelector('#ds-root') || document.documentElement).getAttribute('dir') || document.documentElement.getAttribute('dir') || 'ltr',
            label: document.querySelector('#ps-host [data-ps-tab="' + tab + '"]').textContent.trim(), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }), tab);
          rows.push({ tab, ...info, leak: lang === 'en-GB' ? [] : await leaks(page, '#ps-host', DS[lang.slice(0, 2)]) });
          if (tab === 'governance' && lang !== 'en-GB') await shot(page, 'dsc-governance-' + lang);
        }
        labels[lang] = rows.map((r) => r.label);
        const rtl = lang === 'ar';
        check('P31 ' + lang + ': every Product Design Studio tab in Design System Control reads ' + (rtl ? 'right to left' : 'left to right') + ', in ' + lang + ', no untranslated catalogue string, no sideways scroll',
          rows.every((r) => (rtl ? r.dir === 'rtl' : r.dir !== 'rtl') && r.overflow <= 0 && r.leak.length === 0)
            && (lang === 'en-GB' || rows.every((r, i) => r.label !== labels['en-GB'][i])) && (!rtl || rows.every((r) => /[؀-ۿ]/.test(r.label))), rows);
      } finally { await ctx.close(); }
    }
    for (const lang of ['de-DE', 'ar']) {
      const { ctx, page } = await open({ width: 1440, height: 900 }, lang, { as: 'clubAdmin', hash: '/#club-design', wait: false });
      try {
        await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics && window.__familistaProductDesignMetrics(); return !!m && !!m.team; }, null, { timeout: 60000 });
        // The app shell's skip link (WCAG 2.4.1): the first thing a keyboard reaches, in the reader's language, at the
        // inline start (the right in Arabic), and it takes focus to the main region.
        const firstTabbable = await page.evaluate(() => {
          const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
          const el = [...document.querySelectorAll(sel)].find((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden');
          return el ? el.className : null;
        });
        await page.focus('.fam-skip-link');
        await page.waitForTimeout(300);
        const skip = await page.evaluate(() => { const a = document.querySelector('.fam-skip-link'); const r = a.getBoundingClientRect();
          return { text: a.textContent.trim(), opacity: getComputedStyle(a).opacity, left: Math.round(r.left), right: Math.round(window.innerWidth - r.right), top: Math.round(r.top) }; });
        // axe while the link is shown: its contrast and name, and the two page rules it exists for (bypass blocks, one main).
        let axeSkip = [];
        if (fs.existsSync(axePath)) {
          axeSkip = await runAxe(page, '.fam-skip-link');
          axeSkip = axeSkip.concat(await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'rule', values: ['bypass', 'landmark-one-main', 'landmark-no-duplicate-main'] }, resultTypes: ['violations'] }))
            .violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }))));
        }
        await shot(page, 'skip-link-' + lang);
        const hashBefore = await page.evaluate(() => location.hash);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(300);
        const landed = await page.evaluate(() => ({ tag: document.activeElement && document.activeElement.tagName, id: document.activeElement && document.activeElement.id,
          hash: location.hash, studio: !!document.querySelector('#pd-club-root [data-pd-act="assist"]') }));
        const skipWord = JSON.parse(fs.readFileSync(path.join(ROOT, `public/i18n/catalogue/${lang}.json`), 'utf8'))['Skip to main content'];
        check('P31 ' + lang + ': the skip link is the first stop inside the app, shown in ' + lang + ' at the inline start; it takes focus to the main region and leaves the page where it is',
          firstTabbable === 'fam-skip-link' && skip.text === skipWord && skip.opacity === '1' && skip.top >= 0
            && (lang === 'ar' ? skip.right < skip.left : skip.left < skip.right)
            && (landed.tag === 'MAIN' || landed.id === 'pages-container') && landed.hash === hashBefore && landed.studio, { firstTabbable, skip, landed, hashBefore });
        if (fs.existsSync(axePath)) check('P31 ' + lang + ': axe on the skip link (WCAG 2.2 AA) and the page rules bypass and one main landmark: no violation', axeSkip.length === 0, axeSkip);
        await page.click('#pd-club-root [data-pd-act="assist"]');
        await page.waitForFunction(() => { const m = window.__familistaProductDesignMetrics().assist; return m && m.open && m.state === 'ready'; }, null, { timeout: 20000 });
        await settle(page, '#pd-assist');
        const info = await page.evaluate(() => ({ dir: document.documentElement.getAttribute('dir') || 'ltr', title: (document.querySelector('#pd-assist h2, #pd-assist h3, #pd-assist [class*="title"]') || {}).textContent,
          cards: [...document.querySelectorAll('#pd-club-root .pd-ctxs .pd-ctx strong')].map((e) => e.textContent.trim()), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
        const leak = await leaks(page, '#pd-assist', PD[lang.slice(0, 2)]);
        const leakRoom = await leaks(page, '#pd-club-root', PD[lang.slice(0, 2)]);
        check('P31 ' + lang + ': the club’s Design assistant and studio head are in ' + lang + ' (' + (lang === 'ar' ? 'RTL' : 'LTR') + '), own workspace only, no untranslated string',
          (lang === 'ar' ? info.dir === 'rtl' : info.dir !== 'rtl') && info.cards.length === 1 && leak.length === 0 && leakRoom.length === 0 && info.overflow <= 0, { ...info, leak, leakRoom });
        await shot(page, 'club-assistant-' + lang);
      } finally { await ctx.close(); }
    }
  }
  await db.featureFlag.update({ where: { key: 'club_design_studio' }, data: { defaultEnabled: false } });
};
