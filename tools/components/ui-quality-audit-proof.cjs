/**
 * P32 — the UI quality audit (the browser half of the familista-ui-quality standard; the static half is
 * scripts/ui-quality-audit.js).
 *
 * It opens a representative route of every area of the platform, as the Platform Owner and as a club's
 * administrator, at 1440 × 900 and at 390 × 844 (touch) in English, and at 1440 × 900 in Arabic (right to left), and
 * records for each: axe (WCAG 2.2 AA) violations by rule and node count, sideways overflow, how many <main> landmarks
 * it has, console errors, CSP violations, and any native dialog the page opened. A screenshot of each view is saved.
 *
 * The report is written to <output-dir>/p32-ui-quality-report.json. tools/components/ui-quality-baseline.json holds
 * the accepted state: a route may lose violations, never gain them (a ratchet, like the i18n baseline). Write it with
 * P32_WRITE_BASELINE=1 — only a reviewed commit changes it.
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P32), on the compiled application and a real
 * PostgreSQL, with the production CSP.
 */
'use strict';

/** Owner surfaces, then a club's: one route per area the standard covers. */
const ROUTES = [
  ['owner', 'owner-home'], ['owner', 'clubs'], ['owner', 'design-system'], ['owner', 'agents-room'], ['owner', 'infrastructure-city'],
  ['owner', 'algorithms'], ['owner', 'neural-twin'], ['owner', 'architecture'], ['owner', 'system'], ['owner', 'familista-vision'], ['owner', 'product-design'],
  ['clubAdmin', 'club-home'], ['clubAdmin', 'squad'], ['clubAdmin', 'training'], ['clubAdmin', 'academy'],
  ['clubAdmin', 'video-intelligence'], ['clubAdmin', 'match-center'], ['clubAdmin', 'familista-league'], ['clubAdmin', 'transfers'],
  ['clubAdmin', 'club-design'], ['clubAdmin', 'people-access'], ['clubAdmin', 'events'],
];
const VIEWS = [
  ['desktop', { width: 1440, height: 900 }, 'en-GB', false],
  ['mobile', { width: 390, height: 844 }, 'en-GB', true],
  ['desktop-ar', { width: 1440, height: 900 }, 'ar', false],
];
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

module.exports = async function p32(H) {
  const { open, check, OUT, ROOT } = H;
  const fs = require('fs');
  const path = require('path');
  const axePath = process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js');
  const axeSrc = fs.existsSync(axePath) ? fs.readFileSync(axePath, 'utf8') : null;
  const only = process.env.P32_ROUTES ? new Set(process.env.P32_ROUTES.split(',')) : null;
  const report = { generatedAt: new Date().toISOString(), views: VIEWS.map((v) => v[0]), entries: [] };

  for (const [as, slug] of ROUTES) {
    if (only && !only.has(slug)) continue;
    for (const [view, viewport, lang, mobile] of VIEWS) {
      const { ctx, page, log } = await open(viewport, lang, { as, hash: '/#' + slug, wait: false, mobile });
      let dialogs = 0;
      page.on('dialog', (d) => { dialogs += 1; d.dismiss().catch(() => {}); });
      try {
        await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
        await page.waitForTimeout(900);
        const m = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          mains: [...document.querySelectorAll('main, [role="main"]')].filter((e) => e.getClientRects().length > 0).length,
          dir: document.documentElement.getAttribute('dir') || 'ltr',
          hash: location.hash,
          csp: (window.__csp || []).length,
        }));
        let axe = [];
        if (axeSrc) {
          axe = await page.evaluate(async ([src, tags]) => {
            if (!window.axe) (0, eval)(src); // eslint-disable-line no-eval -- this script's own tool, never the page's code
            const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
            return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, targets: v.nodes.slice(0, 6).map((n) => n.target.join(' ')), why: (v.nodes[0] && v.nodes[0].failureSummary || '').split('\n').slice(0, 3).join(' ') }));
          }, [axeSrc, AXE_TAGS]);
        }
        await page.screenshot({ path: path.join(OUT, `p32-${slug}-${view}.png`) });
        report.entries.push({ key: `${slug}|${view}`, as, slug, view, lang, ...m, errors: log.errors.length, dialogs,
          axe: Object.fromEntries(axe.map((v) => [v.id, v.nodes])), axeNodes: axe.reduce((n, v) => n + v.nodes, 0),
          where: Object.fromEntries(axe.map((v) => [v.id, v.targets])), why: Object.fromEntries(axe.map((v) => [v.id, v.why])) });
      } catch (e) {
        report.entries.push({ key: `${slug}|${view}`, as, slug, view, lang, failed: String(e && e.message || e).slice(0, 200) });
      } finally { await ctx.close(); }
    }
  }
  const sum = (f) => report.entries.reduce((n, e) => n + (f(e) || 0), 0);
  report.totals = {
    views: report.entries.length,
    axeNodes: sum((e) => e.axeNodes),
    overflowing: report.entries.filter((e) => e.overflow > 0).length,
    noMain: report.entries.filter((e) => e.mains === 0).length,
    multipleMain: report.entries.filter((e) => e.mains > 1).length,
    nativeDialogs: sum((e) => e.dialogs),
    failed: report.entries.filter((e) => e.failed).length,
  };
  fs.writeFileSync(path.join(OUT, 'p32-ui-quality-report.json'), JSON.stringify(report, null, 2));

  const basePath = path.join(ROOT, 'tools/components/ui-quality-baseline.json');
  if (process.env.P32_WRITE_BASELINE === '1') {
    const base = { note: 'P32 accepted state: per route and view, axe nodes per rule and sideways overflow may only fall.', entries: {} };
    for (const e of report.entries) if (!e.failed) base.entries[e.key] = { axe: e.axe, overflow: Math.max(0, e.overflow) };
    fs.writeFileSync(basePath, JSON.stringify(base, null, 2) + '\n');
    check('P32 baseline written', true, report.totals);
    return;
  }
  check('P32 every audited route and view opened', report.totals.failed === 0, report.entries.filter((e) => e.failed));
  if (!fs.existsSync(basePath)) { check('P32 audit recorded (no baseline yet)', true, report.totals); return; }
  const base = JSON.parse(fs.readFileSync(basePath, 'utf8')).entries;
  const worse = [];
  for (const e of report.entries) {
    const b = base[e.key];
    if (!b || e.failed) continue;
    for (const [rule, n] of Object.entries(e.axe)) if (n > (b.axe[rule] || 0)) worse.push(`${e.key} ${rule} ${b.axe[rule] || 0}→${n}`);
    if (e.overflow > b.overflow) worse.push(`${e.key} overflow ${b.overflow}→${e.overflow}`);
  }
  check('P32 no route gained an axe violation or sideways overflow against the accepted baseline', worse.length === 0, worse.slice(0, 20));
  check('P32 no audited view opened a native browser dialog', report.totals.nativeDialogs === 0, report.totals);
};
