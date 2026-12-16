/**
 * P37 — the Events Center in the browser: the club's Events page, the Owner's Events Control Center and the Events design
 * section of Design System Control, on the compiled app, a real PostgreSQL and the production Content-Security-Policy.
 *
 *   · events are created, published, scheduled and sent for approval through the API the screens use, never written as
 *     rows the screens read: the page shows what the platform would show;
 *   · the club page at 1440 and 390 in English, German and Arabic: banners, categories, the calendar, countdowns and the
 *     upcoming list are drawn; nothing overflows sideways; the desktop workspace does not scroll the page; Arabic runs
 *     right to left; German and Arabic are translated; axe (WCAG 2.2 AA) finds nothing; no CSP violation is the page's;
 *   · opening an event floats its panel over the page without moving one pixel of the page, Escape closes it and focus
 *     returns to the control that opened it;
 *   · a club registers a team through the panel, and the entry is recorded;
 *   · the Owner sees every event, approves a club's event for other clubs through the panel, and the decision is recorded;
 *   · the Owner changes a category's accent in Events design and the club's card draws it;
 *   · a club administrator cannot change the platform's design, and another club cannot read this club's own event
 *     (negative controls).
 *
 * Run by tools/components/product-design-browser-proof.cjs (PROOF_ONLY=P37). Screenshots: p37-*.png, at device scale 2.
 */
'use strict';

const fs = require('fs');
const path = require('path');

module.exports = async function p37(H) {
  const { open, check, fail, OUT, ROOT, db, BASE, TOKENS } = H;
  const EV = '/api/v1/events';
  const call = (who, method, url, body) => fetch(BASE + url, { method, headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => ({})) }));
  const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
  const axeSrc = fs.readFileSync(process.env.AXE_CORE || path.join(ROOT, 'tools/components/node_modules/axe-core/axe.min.js'), 'utf8');
  const runAxe = (pg, scope) => pg.evaluate(async ([src, sel]) => {
    if (!window.axe) (0, eval)(src); // eslint-disable-line no-eval -- this script's own tool, never the page's code
    const r = await window.axe.run(document.querySelector(sel) || document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations.map((v) => ({ id: v.id, n: v.nodes.length, at: v.nodes.slice(0, 2).map((x) => x.target.join(' ')), why: v.nodes[0] && v.nodes[0].any && v.nodes[0].any[0] ? v.nodes[0].any[0].data : null }));
  }, [axeSrc, scope]);
  // Violations raised by this change's surfaces (the shell's own are other proofs').
  const csp = (pg) => pg.evaluate(() => (window.__csp || []).filter((c) => /events|design-system|system\//.test(c.src + ' ' + c.uri)).slice(0, 5));
  const shot = (pg, name) => pg.screenshot({ path: path.join(OUT, 'p37-' + name + '.png') });

  // ── the data: a team, two memberships, and events made the way the screens make them ─────────────────────────────────
  const have = async (where) => !!(await db.membership.findFirst({ where }));
  if (!(await db.team.findFirst({ where: { id: 'ev-u13' } }))) await db.team.create({ data: { id: 'ev-u13', clubId: 'club-1', name: 'U13', kind: 'ACADEMY_U13' } });
  if (!(await have({ userId: 'u-cadmin', clubId: 'club-1' }))) await db.membership.create({ data: { userId: 'u-cadmin', clubId: 'club-1', role: 'CLUB_ADMIN' } });
  if (!(await have({ userId: 'u-admin2', clubId: 'club-2' }))) await db.membership.create({ data: { userId: 'u-admin2', clubId: 'club-2', role: 'CLUB_ADMIN' } });

  async function made(who, body, publish) {
    const c = await call(who, 'POST', EV + '/manage', body);
    if (c.status !== 201) { fail('P37 the event "' + body.title + '" could not be created', { status: c.status, body: c.body }); return null; }
    if (publish) {
      const p = await call(who, 'POST', EV + '/manage/' + c.body.data.id + '/publish', publish === true ? {} : publish);
      if (p.status !== 200) { fail('P37 the event "' + body.title + '" could not be published', { status: p.status, body: p.body }); return null; }
      return p.body.data;
    }
    return c.body.data;
  }
  const platform = (over) => Object.assign({ scope: 'PLATFORM', visibility: 'PUBLIC', participation: 'TEAM' }, over);
  const cup = await made('owner', platform({ category: 'TOURNAMENT', title: 'Familista Champions Cup', subtitle: 'The platform tournament for academy sides',
    description: 'Group stage and knockout rounds over three days.', location: 'Lisbon', startsAt: at(5 * 24), endsAt: at(7 * 24), registrationClosesAt: at(4 * 24),
    capacity: 32, maxPerClub: 2, rewards: [{ label: 'Winners trophy', detail: 'And a feature on the Familista Media Network' }] }), true);
  // Match Center: the U13 team has a league match while the cup runs, so the entry list must name it before entering.
  if (cup && !(await db.fixture.findFirst({ where: { id: 'ev-p37-fx' } }))) {
    if (!(await db.team.findFirst({ where: { id: 'ev-c2-u13' } }))) await db.team.create({ data: { id: 'ev-c2-u13', clubId: 'club-2', name: 'Sub-13', kind: 'ACADEMY_U13' } });
    if (!(await db.competition.findFirst({ where: { id: 'ev-p37-league' } }))) await db.competition.create({ data: { id: 'ev-p37-league', name: 'Berlin Youth League', code: 'P37-BYL', season: '2026' } });
    await db.fixture.create({ data: { id: 'ev-p37-fx', competitionId: 'ev-p37-league', homeTeamId: 'ev-u13', awayTeamId: 'ev-c2-u13', scheduledAt: new Date(new Date(cup.startsAt).getTime() + 2 * 3600e3) } });
  }
  const sprint = await made('owner', platform({ category: 'TRAINING_CHALLENGE', participation: 'INDIVIDUAL', title: 'Elite Speed Challenge', subtitle: '30 m sprint, recorded by wearables',
    online: true, startsAt: at(2), endsAt: at(30), ageMin: 10, ageMax: 18 }), true);
  await made('owner', platform({ category: 'AI_TACTICAL_CHALLENGE', title: 'AI Tactical Challenge', subtitle: 'Read the game, beat the model', online: true, startsAt: at(10 * 24), endsAt: at(10 * 24 + 3) }), true);
  await made('owner', platform({ category: 'TALENT_DISCOVERY', participation: 'INDIVIDUAL', title: 'Talent Discovery Day', location: 'Porto', startsAt: at(12 * 24), endsAt: at(12 * 24 + 8), ageMin: 12, ageMax: 16 }), true);
  await made('owner', platform({ category: 'TRAINING_CAMP', title: 'Winter Training Camp', location: 'Algarve', startsAt: at(20 * 24), endsAt: at(24 * 24) }), { publishAt: at(1) });
  const friendly = await made('clubAdmin', { category: 'FRIENDLY_MATCH', participation: 'TEAM', visibility: 'CLUB_INTERNAL', title: 'U13 friendly', location: 'Home ground', startsAt: at(3 * 24), endsAt: at(3 * 24 + 2) }, true);
  // A club's event for every club is published by the club and waits for Familista: until approved, it is the club's alone.
  const camp = await made('clubAdmin', { category: 'REWARDS_CERTIFICATES', participation: 'CLUB', visibility: 'PUBLIC', title: 'Home FC coaching certificates', startsAt: at(15 * 24), endsAt: at(15 * 24 + 4) }, true);
  // Each club's own unpublished event: its organisers see it under "Club events"; nobody else sees it anywhere.
  const homeDraft = await made('clubAdmin', { category: 'ADMINISTRATIVE_SOCIAL', participation: 'INDIVIDUAL', title: 'Home FC open evening', startsAt: at(9 * 24), endsAt: at(9 * 24 + 3) }, false);
  const awayDraft = await made('otherAdmin', { category: 'ADMINISTRATIVE_SOCIAL', participation: 'INDIVIDUAL', title: 'Away FC members night', startsAt: at(9 * 24), endsAt: at(9 * 24 + 3) }, false);
  if (awayDraft) {
    const peek = await call('clubAdmin', 'GET', EV + '/' + awayDraft.id);
    check('P37 another club\'s draft does not exist for this club (404)', peek.status === 404, { status: peek.status });
  }
  if (camp) {
    check('P37 a club\'s event for every club waits for Familista\'s approval', camp.publication === 'PENDING', { publication: camp.publication });
    const hidden = await call('otherAdmin', 'GET', EV + '/' + camp.id);
    check('P37 before approval, another club cannot see it (404)', hidden.status === 404, { status: hidden.status });
  }
  // The live state is the clock's: the sprint challenge started an hour ago (a published event's dates, moved on the record).
  if (sprint) await db.famEvent.update({ where: { id: sprint.id }, data: { startsAt: new Date(Date.now() - 3600e3) } });

  // ── negative controls, through the API ──────────────────────────────────────────────────────────────────────────────
  {
    const put = await call('clubAdmin', 'PUT', EV + '/control/design', { version: 1, styles: {} });
    check('P37 a club administrator cannot change the platform\'s event design (403)', put.status === 403, { status: put.status });
    const other = friendly ? await call('otherAdmin', 'GET', EV + '/' + friendly.id) : { status: 0 };
    check('P37 another club cannot read this club\'s own event (404, not 403: it is not there for them)', other.status === 404, { status: other.status });
    const coach = await call('coach', 'POST', EV + '/manage', platform({ category: 'CUSTOM', title: 'Coach platform event', startsAt: at(5), endsAt: at(6) }));
    check('P37 a coach cannot create a platform event (403)', coach.status === 403, { status: coach.status });
  }

  // ── a context at device scale 2, with the harness's own locale seed and CSP recorder ─────────────────────────────────
  let BROWSER = null;
  async function openAt(viewport, locale, as, hash, mobile) {
    if (!BROWSER) { const t = await open({ width: 800, height: 600 }, 'en-GB', { as: 'clubAdmin', hash: '/#events', wait: false }); BROWSER = t.ctx.browser(); await t.ctx.close(); }
    const ctx = await BROWSER.newContext({ viewport, deviceScaleFactor: 2, isMobile: !!mobile, hasTouch: !!mobile });
    await ctx.addInitScript((l) => {
      try { if (l && !sessionStorage.getItem('__seeded')) { localStorage.setItem('familista.locale', l); sessionStorage.setItem('__seeded', '1'); } localStorage.setItem('familista_token', ''); } catch (_) { /* private mode */ }
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push({ d: e.violatedDirective, uri: String(e.blockedURI).slice(0, 80), src: String(e.sourceFile || '').slice(-60), line: e.lineNumber, sample: String(e.sample || '').slice(0, 60) }));
    }, locale);
    return open(viewport, locale, { ctx, as, hash, wait: false });
  }

  // The shell's own welcome toast leaves after a few seconds; the screenshots wait for it rather than hide it.
  const settle = async (pg) => { await pg.waitForFunction(() => !document.querySelector('#toast-container .toast:not([data-gone])'), null, { timeout: 12000 }).catch(() => undefined); await pg.waitForTimeout(500); };
  const page$ = (pg) => pg.evaluate(() => {
    const q = (s) => document.querySelectorAll('#ev-root ' + s);
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const txt = (s) => ((document.querySelector('#ev-root ' + s) || {}).textContent || '').trim();
    const coarse = matchMedia('(pointer: coarse)').matches;
    const small = coarse ? Array.from(q('button, [role="tab"], input, select')).filter(vis).filter((b) => !b.closest('.ev-cal-g') && !b.classList.contains('ev-link'))
      // a field inside its label is reached through the label, which is its target
      .map((b) => { const t = b.matches('input, select') && b.closest('label') ? b.closest('label') : b; const r = t.getBoundingClientRect(); return { c: (t.className || t.tagName).toString().split(' ')[0], w: Math.round(r.width), h: Math.round(r.height) }; })
      .filter((x) => x.w < 44 || x.h < 44) : [];
    return {
      cards: q('[data-ev-slot="list"] [data-ev-open]').length, banners: q('.ev-art svg, .ev-art-svg').length, countdowns: Array.from(q('.ev-cd')).filter(vis).length,
      cdText: txt('.ev-cd'), calDays: q('[data-ev-slot="cal"] button, [data-ev-slot="cal"] [role="gridcell"]').length, upcoming: q('.ev-up-i').length,
      rail: q('.ev-rail-i').length, month: txt('[data-ev-slot="month"]'), chip: txt('.ev-chip span'), search: (document.querySelector('#ev-root [data-ev-q]') || {}).placeholder || '',
      rose: q('.ev-acc--rose').length, dir: document.documentElement.dir || 'ltr', lang: document.documentElement.lang,
      sideways: document.documentElement.scrollWidth - innerWidth, pageScroll: document.scrollingElement.scrollHeight - innerHeight, small: small.slice(0, 6), smallN: small.length,
      mains: Array.from(document.querySelectorAll('main, [role="main"]')).filter((m) => m.getClientRects().length > 0).length,
      // stable layout: the header sits above the tabs, the shell's Back control above the title, and no two tabs overlap
      layout: (() => {
        const r = (sel) => { const e = document.querySelector(sel); return e ? e.getBoundingClientRect() : null; };
        const bar = r('#ev-root .ev-bar'), chips = r('#ev-root .ev-chips'), title = r('#ev-root .ev-title'), back = r('#pg-events .fam-back');
        const tabs = Array.from(q('.ev-chip')).map((t) => t.getBoundingClientRect());
        const overlap = tabs.some((t, i) => i > 0 && (document.documentElement.dir === 'rtl' ? t.right > tabs[i - 1].left + 0.5 : t.left < tabs[i - 1].right - 0.5));
        const barItems = Array.from(q('.ev-bar > *')).filter(vis).map((e) => e.getBoundingClientRect());
        const clipped = Array.from(q('.ev-chip')).filter((t) => t.scrollWidth > t.clientWidth + 1).length;
        return { tabsClipped: clipped, headerAboveTabs: !!(bar && chips && barItems.every((e) => e.bottom <= chips.top + 0.5)), backClear: !back || !title || back.width === 0 || back.bottom <= title.top + 0.5 || back.right <= title.left || back.left >= title.right,
          tabsOverlap: overlap, barH: bar && Math.round(bar.height) };
      })(),
      // the module's name where a reader meets it: the sidebar tab, the top bar and the page heading, and the landmark
      names: { tab: ((document.querySelector('.nav-item[data-page="events"] .nav-label') || {}).textContent || '').trim(),
        top: ((document.getElementById('page-title') || {}).textContent || '').trim(),
        h1: ((document.querySelector('#ev-root .ev-title h1') || {}).textContent || '').trim(),
        main: ((document.querySelector('#ev-root main') || { getAttribute: () => '' }).getAttribute('aria-label') || '').trim() },
      venue: Array.from(q('.ev-meta')).map((e) => e.textContent.trim()).filter((t) => /online|line|网|線|オンライン|온라인|ออนไลน์|daring|talian|verkossa|nett|onlajn|онлайн|διαδικτυακά|çevrim|מקוון|trực tuyến|الإنترنت/i.test(t))[0] || '',
    };
  });
  const waitPage = (pg) => pg.waitForFunction(() => document.querySelectorAll('#ev-root [data-ev-slot="list"] [data-ev-open]').length > 0 && document.querySelectorAll('#ev-root .ev-up-i').length > 0, null, { timeout: 30000 });

  // ── the club's Events page: 1440 and 390, in three languages ─────────────────────────────────────────────────────────
  const EN = { chip: '', search: 'Search events' };
  for (const locale of ['en-GB', 'de-DE', 'ar']) {
    for (const [vp, mobile, tag] of [[{ width: 1440, height: 900 }, false, 'desktop'], [{ width: 390, height: 844 }, true, 'mobile']]) {
      const { ctx, page, log } = await openAt(vp, locale, 'clubAdmin', '/#events', mobile);
      const name = 'club-' + tag + '-' + locale;
      try {
        await waitPage(page);
        await settle(page);
        const s = await page$(page);
        if (locale === 'en-GB' && tag === 'desktop') EN.chip = s.chip;
        await shot(page, name);
        check('P37 ' + name + ': the events are drawn with their banners, countdowns, calendar and upcoming list',
          s.cards >= 5 && s.banners >= 1 && s.countdowns >= 1 && s.cdText.length > 2 && s.calDays >= 28 && s.upcoming >= 1 && s.rail >= 5,
          { cards: s.cards, banners: s.banners, countdowns: s.countdowns, cd: s.cdText, cal: s.calDays, upcoming: s.upcoming, rail: s.rail });
        check('P37 ' + name + ': nothing overflows sideways', s.sideways <= 1, { sideways: s.sideways });
        check('P37 ' + name + ': the header, the Back control and the tabs never draw over one another', s.layout.headerAboveTabs && s.layout.backClear && !s.layout.tabsOverlap && s.layout.tabsClipped === 0, s.layout);
        if (locale === 'en-GB') check('P37 ' + name + ': an online event says where it is held', s.venue === 'Held online', { venue: s.venue });
        else check('P37 ' + name + ': the venue is translated as a place, not a connection status', s.venue && s.venue !== 'Held online' && !/Erreichbar|متصل/.test(s.venue), { venue: s.venue });
        if (tag === 'desktop') check('P37 ' + name + ': the workspace scrolls inside itself, not the page', s.pageScroll <= 1, { pageScroll: s.pageScroll });
        check('P37 ' + name + ': exactly one main landmark', s.mains === 1, { mains: s.mains });
        // The owner's decision: Events / Veranstaltungen / الأحداث, read from its own key wherever the module is named.
        const OFFICIAL = { 'en-GB': 'Events', 'de-DE': 'Veranstaltungen', ar: 'الأحداث' }[locale];
        check('P37 ' + name + ': the module is named ' + OFFICIAL + ' on its tab, in the top bar, in its heading and its landmark',
          s.names.top === OFFICIAL && s.names.h1 === OFFICIAL && s.names.main === OFFICIAL && (mobile || s.names.tab === OFFICIAL), s.names);
        if (mobile) check('P37 ' + name + ': every control is at least 44 × 44 on a touch screen', s.smallN === 0, s.small);
        check('P37 ' + name + ': the document runs ' + (locale === 'ar' ? 'right to left' : 'left to right'), locale === 'ar' ? s.dir === 'rtl' : s.dir !== 'rtl', { dir: s.dir, lang: s.lang });
        if (locale !== 'en-GB') check('P37 ' + name + ': the page is translated (search, tabs, month)', s.search && s.search !== EN.search && s.chip && s.chip !== EN.chip, { search: s.search, chip: s.chip, month: s.month });
        const ax = await runAxe(page, '#ev-root');
        check('P37 ' + name + ': axe finds no WCAG 2.2 AA violation', ax.length === 0, ax);
        const cv = await csp(page);
        check('P37 ' + name + ': no CSP violation from the Events Center', cv.length === 0, cv);
        check('P37 ' + name + ': no page error', log.errors.length === 0, log.errors.slice(0, 3));

        if (tag === 'desktop') {
          // The panel floats: nothing under it moves, Escape closes it, focus comes back.
          const before = await page.evaluate(() => ['.ev-main', '.ev-cal', '.ev-up', '.ev-chips'].map((s) => { const e = document.querySelector('#ev-root ' + s); return e ? e.getBoundingClientRect().toJSON() : null; }));
          const opener = page.locator('#ev-root [data-ev-slot="list"] [data-ev-open]').first();
          await opener.focus();
          await page.keyboard.press('Enter');
          await page.waitForSelector('.ev-float[role="dialog"] [data-ev-detail] .ev-acts, .ev-float[role="dialog"] [data-ev-detail] .ev-tabs', { timeout: 20000 });
          await page.waitForTimeout(450);
          const after = await page.evaluate(() => ['.ev-main', '.ev-cal', '.ev-up', '.ev-chips'].map((s) => { const e = document.querySelector('#ev-root ' + s); return e ? e.getBoundingClientRect().toJSON() : null; }));
          const moved = before.map((b, i) => (b && after[i] ? Math.max(Math.abs(b.x - after[i].x), Math.abs(b.y - after[i].y), Math.abs(b.width - after[i].width), Math.abs(b.height - after[i].height)) : 0));
          const inside = await page.evaluate(() => !!(document.activeElement && document.activeElement.closest('.ev-float')));
          check('P37 ' + name + ': the event panel floats over the page and moves nothing under it', moved.every((m) => m < 0.5), { moved });
          check('P37 ' + name + ': focus moves into the event panel', inside);
          // The panel's title is its own string: the catalogue's "Event" is a match event elsewhere (German "Ereignis").
          const want = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/catalogue', locale + '.json'), 'utf8'))['Event details'];
          const ft = await page.evaluate(() => ((document.getElementById('ev-float-t') || {}).textContent || '').trim());
          check('P37 ' + name + ': the event panel is titled as event details, in its language', !!want && ft === want, { title: ft, want });
          await shot(page, name + '-detail');
          const axd = await runAxe(page, '.ev-float');
          check('P37 ' + name + ': axe finds nothing in the event panel', axd.length === 0, axd);
          await page.keyboard.press('Escape');
          await page.waitForTimeout(400);
          const back = await page.evaluate(() => ({ open: !!document.querySelector('.ev-float[role="dialog"]') && getComputedStyle(document.querySelector('.ev-float-bg')).visibility !== 'hidden' && document.querySelector('.ev-float-bg').classList.contains('is-on'),
            focus: !!(document.activeElement && document.activeElement.matches('[data-ev-open]')) }));
          check('P37 ' + name + ': Escape closes the panel and focus returns to the event', !back.open && back.focus, back);
        }
      } catch (e) {
        await shot(page, name + '-error').catch(() => undefined);
        fail('P37 ' + name + ' could not be checked', String(e && e.message || e).slice(0, 400));
      }
      await ctx.close();
    }
  }

  // ── global and club events on one page: whose each event is, the Global and Club filters, the organiser's drafts ─────
  const showTab = async (pg, tab) => {
    await pg.locator('#ev-root .ev-chip[data-ev-tab="' + tab + '"]').click();
    await pg.waitForFunction((t) => {
      const c = document.querySelector('#ev-root .ev-chip[data-ev-tab="' + t + '"]');
      return c && c.getAttribute('aria-selected') === 'true' && !document.querySelector('#ev-root [data-ev-slot="list"] .ev-card--skel')
        && document.querySelectorAll('#ev-root [data-ev-slot="list"] [data-ev-open]').length > 0;
    }, tab, { timeout: 20000 });
    await pg.waitForTimeout(300);
  };
  const owned = (pg) => pg.evaluate(() => Array.from(document.querySelectorAll('#ev-root [data-ev-slot="list"] .ev-card .ev-org')).map((e) => ({
    aud: e.getAttribute('data-ev-aud'), kind: ((e.querySelector('.ev-org-k') || {}).textContent || '').trim(), who: ((e.querySelector('.ev-org-n') || {}).textContent || '').trim() })));
  for (const [locale, vp, mobile, tag] of [['en-GB', { width: 1440, height: 900 }, false, 'desktop'], ['de-DE', { width: 1440, height: 900 }, false, 'desktop'],
    ['ar', { width: 1440, height: 900 }, false, 'desktop'], ['en-GB', { width: 390, height: 844 }, true, 'mobile'], ['ar', { width: 390, height: 844 }, true, 'mobile']]) {
    const { ctx, page, log } = await openAt(vp, locale, 'clubAdmin', '/#events', mobile);
    const name = 'publishing-' + tag + '-' + locale;
    const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/i18n/catalogue', locale + '.json'), 'utf8'));
    try {
      await waitPage(page);
      await settle(page);
      const all = await owned(page);
      const g = all.find((o) => o.aud === 'GLOBAL'), c = all.find((o) => o.aud === 'CLUB');
      check('P37 ' + name + ': "All" shows Familista\'s events beside the club\'s own, each labelled with its owner, in its language',
        !!g && !!c && g.kind === cat['Global event'] && g.who === cat['Familista Platform'] && c.kind === cat['Club event'] && c.who === 'Home FC', { global: g, club: c });
      const art = await page.evaluate(() => { const a = Array.from(document.querySelectorAll('#ev-root [data-ev-slot="list"] .ev-art .ev-art-svg'));
        return { n: a.length, scenes: a.filter((x) => x.querySelectorAll('path, rect, circle, ellipse').length > 120).length, text: a.reduce((t, x) => t + x.querySelectorAll('text').length, 0) }; });
      check('P37 ' + name + ': every card carries a stadium scene banner (no text drawn in the artwork)', art.n > 0 && art.scenes === art.n && art.text === 0, art);

      await showTab(page, 'global');
      const gl = await owned(page);
      check('P37 ' + name + ': "Global events" holds Familista\'s events only', gl.length >= 3 && gl.every((o) => o.aud === 'GLOBAL' || o.aud === 'TARGETED'), gl.map((o) => o.aud));
      await shot(page, name + '-global');

      await showTab(page, 'club');
      const cl = await page.evaluate((ids) => {
        const list = document.querySelector('#ev-root [data-ev-slot="list"]');
        const card = (id) => { const b = list.querySelector('[data-ev-open="' + id + '"]'); return b ? b.closest('.ev-card') : null; };
        const d = ids.home && card(ids.home);
        return { aud: Array.from(list.querySelectorAll('.ev-card .ev-org')).map((e) => e.getAttribute('data-ev-aud')),
          draft: !!d, draftChip: d ? ((d.querySelector('.ev-status') || {}).textContent || '').trim() : '', draftPub: d ? d.querySelectorAll('[data-ev-pub]').length : -1,
          published: list.querySelectorAll('[data-ev-pub="published"]').length, other: !!(ids.away && list.querySelector('[data-ev-open="' + ids.away + '"]')) };
      }, { home: homeDraft && homeDraft.id, away: awayDraft && awayDraft.id });
      check('P37 ' + name + ': "Club events" holds the club\'s own: its draft, marked Draft, and its published events marked Published',
        cl.aud.length >= 2 && cl.aud.every((a) => a === 'CLUB') && cl.draft && cl.draftChip === cat['Draft'] && cl.draftPub === 0 && cl.published >= 1, cl);
      check('P37 ' + name + ': the other club\'s draft is not on this club\'s page', !cl.other, { other: cl.other });
      await shot(page, name + '-club');
      const ax = await runAxe(page, '#ev-root');
      check('P37 ' + name + ': axe finds no WCAG 2.2 AA violation on the filtered pages', ax.length === 0, ax);
      check('P37 ' + name + ': nothing overflows sideways' + (locale === 'ar' ? ', and it runs right to left' : ''),
        (await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1 && (locale !== 'ar' || (await page.evaluate(() => document.documentElement.dir)) === 'rtl'));
      check('P37 ' + name + ': no CSP violation and no page error', (await csp(page)).length === 0 && log.errors.length === 0, log.errors.slice(0, 3));
    } catch (e) { await shot(page, name + '-error').catch(() => undefined); fail('P37 ' + name + ' could not be checked', String(e && e.message || e).slice(0, 400)); }
    await ctx.close();
  }

  // ── a club registers its team through the panel ──────────────────────────────────────────────────────────────────────
  if (cup) {
    const { ctx, page } = await openAt({ width: 1440, height: 900 }, 'en-GB', 'clubAdmin', '/#events', false);
    try {
      await waitPage(page);
      await page.locator('#ev-root [data-ev-open="' + cup.id + '"]').first().click();
      await page.waitForSelector('.ev-float [data-ev-act="tab:entries"]', { timeout: 20000 });
      await page.locator('.ev-float [data-ev-act="tab:entries"]').click();
      const enter = page.locator('.ev-float [data-ev-act^="enter:TEAM:ev-u13"]');
      await enter.waitFor({ timeout: 20000 });
      const clash = ((await page.locator('.ev-float .ev-row-i:has([data-ev-act^="enter:TEAM:ev-u13"]) .ev-clash').textContent({ timeout: 5000 }).catch(() => '')) || '').replace(/\s+/g, ' ').trim();
      check('P37 the entry list names the team\'s Match Center fixture while the cup runs, before it is entered', /Clashes with/.test(clash) && /Match/.test(clash) && /Berlin Youth League/.test(clash), { clash });
      await shot(page, 'club-desktop-en-GB-clash');
      await enter.click();
      await page.waitForSelector('.ev-float [data-ev-act^="withdraw:"]', { timeout: 20000 });
      await shot(page, 'club-desktop-en-GB-registered');
      const rows = await db.famEventRegistration.findMany({ where: { eventId: cup.id } });
      check('P37 a club registers its U13 team through the panel, and the entry is recorded', rows.length === 1 && rows[0].teamId === 'ev-u13' && rows[0].clubId === 'club-1', rows.map((r) => ({ team: r.teamId, club: r.clubId, status: r.status })));
    } catch (e) { await shot(page, 'register-error').catch(() => undefined); fail('P37 registration through the panel could not be checked', String(e && e.message || e).slice(0, 400)); }
    await ctx.close();
  }

  // ── the Owner's Events Control Center, in three languages; the approval through the panel ───────────────────────────
  for (const locale of ['en-GB', 'de-DE', 'ar']) {
    const { ctx, page, log } = await openAt({ width: 1440, height: 900 }, locale, 'owner', '/#system', false);
    const name = 'owner-' + locale;
    try {
      await page.waitForSelector('[data-sy-go="events-control"]', { timeout: 30000 });
      await page.locator('[data-sy-go="events-control"]').first().click();
      await page.waitForSelector('#evc-host .evc-metrics', { timeout: 30000 });
      await settle(page);
      const o = await page.evaluate(() => ({ text: (document.querySelector('#evc-host .evc-metrics') || {}).textContent || '', badge: ((document.querySelector('#evc-host [data-evc-badge]') || {}).textContent || '').trim(),
        badgeShown: (() => { const b = document.querySelector('#evc-host [data-evc-badge]'); return !!b && b.getClientRects().length > 0; })(),
        cats: Array.from(document.querySelectorAll('#evc-host .evc-top-t i span')).map((e) => e.textContent.trim()),
        tabs: document.querySelectorAll('#evc-host [data-evc-tab]').length, dir: document.documentElement.dir || 'ltr', sideways: document.documentElement.scrollWidth - innerWidth }));
      await shot(page, name);
      check('P37 ' + name + ': the Control Center shows every event on the platform' + (locale === 'en-GB' ? ' and the approval waiting' : ''), /\d/.test(o.text) && o.tabs >= 3 && (locale !== 'en-GB' || /1/.test(o.badge)), { badge: o.badge, tabs: o.tabs });
      check('P37 ' + name + ': nothing overflows sideways' + (locale === 'ar' ? ', and it runs right to left' : ''), o.sideways <= 1 && (locale !== 'ar' || o.dir === 'rtl'), { sideways: o.sideways, dir: o.dir });
      if (locale !== 'en-GB') {
        const EN_CATS = ['Tournament', 'Training challenge', 'Talent discovery', 'AI tactical challenge', 'Friendly match', 'Training camp', 'Offer', 'Rewards', 'Club event', 'Event'];
        check('P37 ' + name + ': the event types in the lists are translated', o.cats.length > 0 && o.cats.every((c) => !EN_CATS.includes(c)), o.cats);
        check('P37 ' + name + ': with nothing waiting, the approvals badge is not drawn', !o.badgeShown, { badge: o.badge, shown: o.badgeShown });
      }
      if (locale === 'en-GB') {
        const ov = (await call('owner', 'GET', EV + '/control/overview')).body.data;
        check('P37 the Owner counts the event live that the clubs are shown live (the clock\'s state, not a stored one)', ov && ov.events.byStatus.ACTIVE === 1, { byStatus: ov && ov.events.byStatus });
      }
      const ax = await runAxe(page, '#evc-host');
      check('P37 ' + name + ': axe finds no WCAG 2.2 AA violation', ax.length === 0, ax);
      check('P37 ' + name + ': no CSP violation and no page error', (await csp(page)).length === 0 && log.errors.length === 0, log.errors.slice(0, 3));
      await page.locator('#evc-host .evc-tabs [data-evc-tab="events"]').click();
      await page.waitForSelector('#evc-host [data-evc-open]', { timeout: 20000 });
      await page.waitForTimeout(300);
      await shot(page, name + '-events');
      if (locale === 'en-GB' && camp) {
        await page.locator('#evc-host .evc-tabs [data-evc-tab="approvals"]').click();
        await page.locator('#evc-host [data-evc-open="' + camp.id + '"]').first().click();
        await page.waitForSelector('.ev-float [data-ev-act="approve"]', { timeout: 20000 });
        await shot(page, name + '-approval');
        await page.locator('.ev-float [data-ev-act="approve"]').click();
        await page.waitForSelector('.fam-dlg .fam-dlg-ok', { timeout: 10000 });
        await page.locator('.fam-dlg .fam-dlg-input').first().fill('Approved for every club');
        await page.locator('.fam-dlg .fam-dlg-ok').click();
        await page.waitForFunction(() => !document.querySelector('.ev-float [data-ev-act="approve"]'), null, { timeout: 20000 });
        const row = await db.famEvent.findFirst({ where: { id: camp.id } });
        check('P37 the Owner approves a club\'s event for other clubs through the panel, and it is recorded', row && row.publication === 'APPROVED', { publication: row && row.publication });
        const seen = await call('otherAdmin', 'GET', EV + '/' + camp.id);
        check('P37 once approved, another club sees the event', seen.status === 200, { status: seen.status });
      }
    } catch (e) { await shot(page, name + '-error').catch(() => undefined); fail('P37 ' + name + ' could not be checked', String(e && e.message || e).slice(0, 400)); }
    await ctx.close();
  }

  // ── Events design: the Owner changes the tournament's accent, and the club's card draws it ───────────────────────────
  for (const locale of ['en-GB', 'ar']) {
    const { ctx, page, log } = await openAt({ width: 1440, height: 900 }, locale, 'owner', '/#system', false);
    const name = 'design-' + locale;
    try {
      await page.waitForSelector('[data-sy-go="events-control"]', { timeout: 30000 });
      await page.locator('[data-sy-go="events-control"]').first().click();
      await page.waitForSelector('#evc-host [data-evc-design]', { timeout: 30000 });
      await page.locator('#evc-host [data-evc-design]').first().click();
      await page.waitForSelector('[data-ed-card="TOURNAMENT"]', { timeout: 30000 });
      await settle(page);
      const d = await page.evaluate(() => ({ cards: document.querySelectorAll('[data-ed-card]').length, layouts: Array.from(document.querySelectorAll('.ed-seg [role="radio"]')).map((e) => e.textContent.trim()), swatches: document.querySelectorAll('[data-ed-acc="TOURNAMENT"]').length, dir: document.documentElement.dir || 'ltr', sideways: document.documentElement.scrollWidth - innerWidth }));
      check('P37 ' + name + ': Events design shows every category with its built-in colour and the eight accents', d.cards === 10 && d.swatches === 9, d);
      check('P37 ' + name + ': nothing overflows sideways' + (locale === 'ar' ? ', and it runs right to left' : ''), d.sideways <= 1 && (locale !== 'ar' || d.dir === 'rtl'), d);
      if (locale !== 'en-GB') check('P37 ' + name + ': the layout choices are translated', d.layouts.length === 2 && !d.layouts.includes('List') && !d.layouts.includes('Grid'), d.layouts);
      const ax = await runAxe(page, '[data-ed-card="TOURNAMENT"]');
      check('P37 ' + name + ': axe finds nothing in an Events design card', ax.length === 0, ax);
      const dsCat = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/design-system/i18n', locale === 'ar' ? 'ar.json' : 'en.json'), 'utf8'));
      const nb = await page.evaluate(() => ({ notice: ((document.querySelector('.ed-notice h3, .ed-notice-t') || {}).textContent || '').trim(), go: !!document.querySelector('.ed-notice [data-ed-act="control"]'),
        tpls: document.querySelectorAll('.ed-tpls .ed-tpl').length, tplArt: document.querySelectorAll('.ed-tpls .ed-tpl svg').length }));
      check('P37 ' + name + ': Events design says first that a design is not an event, with the way to the Control Center', nb.notice === dsCat['A design is not an event'] && nb.go, nb);
      check('P37 ' + name + ': the ten artwork templates are shown, each drawn', nb.tpls === 10 && nb.tplArt === 10, nb);
      if (locale === 'en-GB') {
        await page.locator('[data-ed-acc="TOURNAMENT"][data-ed-v="rose"]').click();
        await shot(page, name + '-edited');
        await page.locator('[data-ed-act="save"]').click();
        // Saved means the status line says so (or reports an error): the button is disabled while the request is in flight too.
        await page.waitForFunction(() => { const st = document.querySelector('[data-ed-state]'); return !!st && (st.classList.contains('ed-ok') || !!st.querySelector('.ed-err')); }, null, { timeout: 20000 });
        const g = await call('clubAdmin', 'GET', EV + '/design');
        const t = g.body && g.body.data && (g.body.data.categories || []).find((c) => c.category === 'TOURNAMENT');
        check('P37 the Owner\'s accent is saved for the tournament category', t && t.accent === 'rose', { accent: t && t.accent });
        const said = await page.evaluate(() => { const st = document.querySelector('[data-ed-state]'); return { text: st ? st.textContent.trim() : '', ok: !!(st && st.classList.contains('ed-ok')) }; });
        check('P37 the save says it succeeded, and that no event was created or published', said.ok && /No event was created or published/.test(said.text), said);
        await shot(page, name + '-saved');
        await page.locator('.ed-notice [data-ed-act="control"]').click();
        await page.waitForSelector('#evc-host .evc-table, #evc-host [data-evc-tab]', { timeout: 30000 });
        const back = await page.evaluate(() => ({ hash: location.hash, active: !!document.querySelector('#evc-host') }));
        check('P37 Events design opens the Global Events Control Center in one step', back.active && /system/.test(back.hash), back);
        await page.locator('#evc-host .evc-tabs [data-evc-tab="events"]').click();
        await page.waitForSelector('#evc-host .evc-table .ev-org', { timeout: 20000 });
        await settle(page);
        await shot(page, 'owner-en-GB-control-from-design');
        const ownerRows = await page.evaluate(() => Array.from(document.querySelectorAll('#evc-host .ev-org')).map((e) => e.getAttribute('data-ev-aud')));
        check('P37 the Control Center labels every event Global, Targeted or a club\'s', ownerRows.length > 0 && ownerRows.includes('GLOBAL') && ownerRows.includes('CLUB'), ownerRows);
      } else {
        await shot(page, name);
      }
      check('P37 ' + name + ': no CSP violation and no page error', (await csp(page)).length === 0 && log.errors.length === 0, log.errors.slice(0, 3));
    } catch (e) { await shot(page, name + '-error').catch(() => undefined); fail('P37 ' + name + ' could not be checked', String(e && e.message || e).slice(0, 400)); }
    await ctx.close();
  }
  {
    const { ctx, page } = await openAt({ width: 1440, height: 900 }, 'en-GB', 'clubAdmin', '/#events', false);
    try {
      await waitPage(page);
      const rose = cup ? await page.evaluate((id) => !!document.querySelector('#ev-root [data-ev-slot="list"] .ev-acc--rose [data-ev-open="' + id + '"], #ev-root [data-ev-slot="list"] [data-ev-open="' + id + '"].ev-acc--rose, #ev-root [data-ev-slot="list"] .ev-acc--rose[data-ev-card="' + id + '"]'), cup.id) : false;
      const any = (await page$(page)).rose;
      await shot(page, 'club-desktop-en-GB-after-design');
      check('P37 the club\'s tournament card draws the accent the Owner chose', rose || any >= 1, { card: rose, roseElements: any });
    } catch (e) { fail('P37 the design change could not be checked on the club page', String(e && e.message || e).slice(0, 400)); }
    await ctx.close();
  }
};
