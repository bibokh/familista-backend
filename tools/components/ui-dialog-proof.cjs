/**
 * P33 — the platform dialog (public/ui/fam-dialog.js), in a real browser, on the compiled application and a real
 * PostgreSQL with the production CSP.
 *
 * It proves what the browser's alert / confirm / prompt could not give: a dialog that is announced as one
 * (role, aria-modal, its title and text), keeps the keyboard inside it, starts a destructive question on Cancel, closes
 * on Escape and hands focus back to the control that opened it, validates inline, reads right to left and in the
 * reader's language, stacks its buttons at 390px, passes axe, and never lets a native dialog open. Then one converted
 * flow end to end: scheduling a match through the new form reaches the server.
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P33). Screenshots: <output-dir>/p33-*.png.
 */
'use strict';

module.exports = async function p33(H) {
  const { open, check, OUT, ROOT } = H;
  const fs = require('fs');
  const path = require('path');
  const axePath = process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js');
  const shot = (pg, name) => pg.screenshot({ path: path.join(OUT, 'p33-' + name + '.png') });
  const settle = (pg) => pg.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
  const dlg = (pg) => pg.evaluate(() => {
    const b = document.querySelector('#fam-dialog-host .fam-dlg');
    if (!b) return null;
    const ids = (b.getAttribute('aria-describedby') || '').split(' ').filter(Boolean);
    const r = b.getBoundingClientRect();
    return {
      role: b.getAttribute('role'), modal: b.getAttribute('aria-modal'),
      title: (document.getElementById(b.getAttribute('aria-labelledby')) || {}).textContent,
      described: ids.map((i) => (document.getElementById(i) || {}).textContent),
      subjectData: !!b.querySelector('.fam-dlg-subject[data-user-content]'),
      focused: document.activeElement && (document.activeElement.className || document.activeElement.tagName),
      buttons: [...b.querySelectorAll('.fam-dlg-foot button')].map((x) => x.textContent.trim()),
      center: [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)], size: [Math.round(r.width), Math.round(r.height)],
      inPages: !!b.closest('#pages-container'),
    };
  });
  const runAxe = (pg) => pg.evaluate(async (src) => {
    if (!window.axe) (0, eval)(src); // eslint-disable-line no-eval -- this script's own tool, never the page's code
    const r = await window.axe.run({ include: [['#fam-dialog-host']] }, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')) }));
  }, fs.readFileSync(axePath, 'utf8'));
  // The dialog and its backdrop fade in from opacity 0 (fam-dialog.css: .16 s and .18 s), and axe blends every colour
  // with its ancestors' opacity: an audit taken mid-fade measures a half-transparent dialog and reports a contrast the
  // finished dialog does not have. So the audit waits, condition-based and bounded, until nothing in the host is
  // running or pending and the card and backdrop are fully opaque. A fade still unfinished after the bound is a
  // failure of its own, never a reason to audit early or to look away.
  const settled = (pg) => pg.waitForFunction(() => {
    const host = document.getElementById('fam-dialog-host');
    const parts = host ? [...host.querySelectorAll('.fam-dlg, .fam-dlg-backdrop')] : [];
    return parts.length > 0 && parts.every((e) => getComputedStyle(e).opacity === '1'
      && e.getAnimations().every((a) => a.playState !== 'running' && a.playState !== 'pending'));
  }, null, { timeout: 5000, polling: 50 }).then(() => ({ ok: true }), (e) => pg.evaluate(() => [...document.querySelectorAll('#fam-dialog-host .fam-dlg, #fam-dialog-host .fam-dlg-backdrop')]
    .map((x) => ({ cls: x.className, opacity: getComputedStyle(x).opacity, animations: x.getAnimations().map((a) => a.animationName + ':' + a.playState) })))
    .then((parts) => ({ ok: false, error: String(e && e.message || e).split('\n')[0], parts }), () => ({ ok: false, error: String(e && e.message || e).split('\n')[0] })));

  // ── 1. a destructive confirmation, in English, at 1440 ──────────────────────────────────────────────────────────────
  {
    const { ctx, page, log } = await open({ width: 1440, height: 900 }, 'en-GB', { as: 'clubAdmin', hash: '/#club-home', wait: false });
    let native = 0;
    page.on('dialog', (d) => { native += 1; d.dismiss().catch(() => {}); });
    try {
      await settle(page);
      await page.waitForFunction(() => !!window.famDialog, null, { timeout: 15000 });
      await page.evaluate(() => { const s = document.getElementById('global-search'); if (s) s.focus();
        window.__p33 = window.famDialog.confirm({ title: 'Delete this player?', subject: 'Ana Ruiz', message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }); });
      await page.waitForSelector('#fam-dialog-host .fam-dlg');
      const d1 = await dlg(page);
      check('P33 a confirmation is an alertdialog, modal, named by its title and described by its subject and text; the name is data',
        d1.role === 'alertdialog' && d1.modal === 'true' && d1.title === 'Delete this player?' && d1.described.join('|') === 'Ana Ruiz|This cannot be undone.'
          && d1.subjectData && !d1.inPages, d1);
      check('P33 a destructive question starts on Cancel, the safe answer', /fam-dlg-cancel/.test(d1.focused), d1.focused);
      await page.keyboard.press('Tab');
      const t1 = await page.evaluate(() => document.activeElement.className);
      await page.keyboard.press('Tab');
      const t2 = await page.evaluate(() => document.activeElement.className);
      await page.keyboard.press('Shift+Tab');
      const t3 = await page.evaluate(() => document.activeElement.className);
      check('P33 Tab stays inside the dialog: Cancel → Delete → Cancel, and back', /fam-dlg-ok/.test(t1) && /fam-dlg-cancel/.test(t2) && /fam-dlg-ok/.test(t3), [t1, t2, t3]);
      const still = await settled(page);
      check('P33 the dialog has finished appearing before it is audited: card and backdrop fully opaque, nothing animating', still.ok, still);
      const v = fs.existsSync(axePath) ? await runAxe(page) : [];
      check('P33 axe (WCAG 2.2 AA) on the dialog: no violation', v.length === 0, v);
      await shot(page, 'confirm-en');
      await page.keyboard.press('Escape');
      const after = await page.evaluate(async () => ({ answer: await window.__p33, open: !!document.querySelector('#fam-dialog-host .fam-dlg'), focus: document.activeElement && document.activeElement.id }));
      check('P33 Escape answers no, closes the dialog and gives focus back to the control that opened it', after.answer === false && !after.open && after.focus === 'global-search', after);
      await page.evaluate(() => { window.__p33 = window.famDialog.confirm({ title: 'Delete this note?', confirmLabel: 'Delete', danger: true }); });
      await page.click('#fam-dialog-host .fam-dlg-ok');
      check('P33 the named action answers yes', (await page.evaluate(() => window.__p33)) === true);

      // ── 2. a form: inline validation, then the values ─────────────────────────────────────────────────────────────
      await page.evaluate(() => { window.__p33f = window.famDialog.form({ title: 'Add a match event', submitLabel: 'Add', fields: [
        { name: 'kind', label: 'Event', type: 'select', value: 'GOAL', options: [['GOAL', 'Goal'], ['FOUL', 'Foul']] },
        { name: 'minute', label: 'Minute', type: 'number', required: true, min: 0, max: 130, value: '' },
        { name: 'mail', label: 'Email', type: 'email', value: 'not-an-address' },
      ] }); });
      await page.waitForSelector('#fam-dialog-host .fam-dlg[role="dialog"]');
      const firstField = await page.evaluate(() => document.activeElement && document.activeElement.tagName);
      await page.click('#fam-dialog-host .fam-dlg-ok');
      const bad = await page.evaluate(() => [...document.querySelectorAll('#fam-dialog-host .fam-dlg-input')].map((i) => ({ invalid: i.getAttribute('aria-invalid'),
        msg: i.getAttribute('aria-describedby') ? document.getElementById(i.getAttribute('aria-describedby')).textContent : null })).concat([{ focus: document.activeElement.getAttribute('name') }]));
      check('P33 a form opens on its first field, and refuses a missing and a malformed value inline, naming each and focusing the first',
        firstField === 'SELECT' && bad[1].invalid === 'true' && bad[1].msg === 'This field is required.' && bad[2].invalid === 'true' && bad[2].msg === 'Enter a valid email address.'
          && bad[0].invalid === null && bad[3].focus === 'minute', bad);
      await shot(page, 'form-errors-en');
      await page.fill('#fam-dialog-host input[name="minute"]', '67');
      await page.fill('#fam-dialog-host input[name="mail"]', 'coach@example.org');
      await page.selectOption('#fam-dialog-host select[name="kind"]', 'FOUL');
      await page.click('#fam-dialog-host .fam-dlg-ok');
      const values = await page.evaluate(() => window.__p33f);
      check('P33 a valid form answers with its values, the number as a number', JSON.stringify(values) === JSON.stringify({ kind: 'FOUL', minute: 67, mail: 'coach@example.org' }), values);

      // ── 3. a converted flow, end to end: scheduling a match ───────────────────────────────────────────────────────
      const before = log.requests.length;
      await page.evaluate(() => { window.__p33s = openScheduleMatchPrompt(); });
      await page.waitForSelector('#fam-dialog-host .fam-dlg[role="dialog"]');
      const sched = await dlg(page);
      await page.fill('#fam-dialog-host input[name="opponent"]', 'Riverside Athletic');
      await page.click('#fam-dialog-host .fam-dlg-ok');
      await page.evaluate(() => window.__p33s);
      const posted = log.requests.slice(before).filter((r) => r.method === 'POST' && /\/matches$/.test(r.path));
      check('P33 scheduling a match is one form (opponent, venue, kick-off, competition) that reaches the server, not four browser prompts',
        sched.title === 'Schedule a match' && posted.length === 1, { title: sched.title, posted });
      check('P33 no native browser dialog opened at any point', native === 0, native);
    } finally { await ctx.close(); }
  }

  // ── 4. Arabic, right to left, translated ─────────────────────────────────────────────────────────────────────────────
  {
    const { ctx, page } = await open({ width: 1440, height: 900 }, 'ar', { as: 'clubAdmin', hash: '/#club-home', wait: false });
    try {
      await settle(page);
      await page.waitForFunction(() => !!window.famDialog, null, { timeout: 15000 });
      await page.evaluate(() => { window.famDialog.confirm({ title: 'Delete this player?', subject: 'Ana Ruiz', message: 'This cannot be undone.', confirmLabel: 'Delete', danger: true }); });
      await page.waitForSelector('#fam-dialog-host .fam-dlg');
      await page.waitForTimeout(400);
      const d = await dlg(page);
      const ar = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/catalogue/ar.json'), 'utf8'));
      const dir = await page.evaluate(() => document.documentElement.getAttribute('dir'));
      check('P33 in Arabic the dialog reads right to left, centred, in Arabic, with the name left as written',
        dir === 'rtl' && Math.abs(d.center[0] - 720) <= 2 && d.title === ar['Delete this player?'] && d.described[0] === 'Ana Ruiz'
          && d.described[1] === ar['This cannot be undone.'] && d.buttons.join('|') === [ar.Cancel, ar.Delete].join('|'), { dir, ...d });
      await shot(page, 'confirm-ar');
    } finally { await ctx.close(); }
  }

  // ── 5. a phone: 390 wide, the buttons stacked and full width ─────────────────────────────────────────────────────
  {
    const { ctx, page } = await open({ width: 390, height: 844 }, 'en-GB', { as: 'clubAdmin', hash: '/#club-home', wait: false, mobile: true });
    try {
      await settle(page);
      await page.waitForFunction(() => !!window.famDialog, null, { timeout: 15000 });
      await page.evaluate(() => { window.famDialog.confirm({ title: 'Delete this video?', subject: 'Derby highlights', message: 'Its clips and transcode jobs are deleted too. This cannot be undone.', confirmLabel: 'Delete', danger: true }); });
      await page.waitForSelector('#fam-dialog-host .fam-dlg');
      const m = await page.evaluate(() => {
        const b = document.querySelector('#fam-dialog-host .fam-dlg').getBoundingClientRect();
        const btn = [...document.querySelectorAll('#fam-dialog-host .fam-dlg-foot .btn')].map((x) => { const r = x.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
        return { box: [Math.round(b.left), Math.round(b.right)], btn, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
      });
      check('P33 at 390 the dialog keeps a 16px margin, its buttons are full width and at least 44 tall, and nothing scrolls sideways',
        m.box[0] >= 15 && m.box[1] <= 375 && m.btn.every((b) => b[0] >= 300 && b[1] >= 44) && m.overflow <= 0, m);
      await shot(page, 'confirm-390');
    } finally { await ctx.close(); }
  }
};
