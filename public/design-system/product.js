/* ─────────────────────────────────────────────────────────────────────────────
   FAMILISTA DESIGN SYSTEM CONTROL — PRODUCT DESIGN STUDIO

   THE OWNER'S ONE PLACE FOR EVERY CLUB'S DESIGN STUDIO

   Loaded on demand by public/design-system/design-system.js (public/design-system/product.js) the
   first time the Platform Owner opens the Product Design Studio section; never by the page or
   Owner Home. It reads two Owner-only endpoints, both behind authenticate and
   assertPlatformOwner on the server (src/routes/product-design.routes.ts):

     GET /system/product-design/overview   counts, keys and states, no design
     GET /system/product-design/rollout    every club and its studio settings

   and the AI Agents Operations Room's GET /system/agents (the agent registry,
   read where it lives), and changes exactly one thing: a club's studio and its four parts, through
   PUT /system/product-design/rollout/:clubId, the audited route the studio
   room's own Club releases tab uses (rollout.service.ts). Nothing else here
   writes. Suppliers, orders, plans and billing are managed in the studio room's
   own consoles, which this section opens on the right tab.

   WHAT IS ON SCREEN, AND WHAT IS NOT

   Every figure is a count of real rows. A capability the platform does not have
   yet (a materials library, a design agent, design analytics) is said not to
   exist, in words, and is never drawn as an empty chart. No club's design, name
   list or address is read here: the club column is the club's name, data the
   Owner already sees in Clubs, marked data-user-content and never translated.

   CSP-SAFE: no style attribute, no inline handler, no string evaluated.
   ───────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  var K = null;   // the room's kit: T, tf, esc, num, code, chip, emptyState, skeleton, api (GET), contractError, dir
  var R = null;   // this section's state while mounted

  var TABS = [
    ['overview', 'Overview'], ['clubs', 'Club workspaces'], ['catalogue', 'Catalogue & materials'],
    ['making', 'Manufacturing'], ['commercial', 'Commercial'], ['governance', 'AI & governance'],
  ];
  var KEYS = ['studio', 'teamKit', 'brandKit', 'manufacturing', 'reviews'];
  var KEY_LABEL = { studio: 'Studio', teamKit: 'Team kit', brandKit: 'Brand kit', manufacturing: 'Manufacturing', reviews: 'Reviews' };
  var SETTING_LABEL = { on: 'On', 'default': 'Default', off: 'Off' };
  var FORM_LABEL = { top: 'Top', shorts: 'Shorts', socks: 'Socks' };
  var SCOPE_LABEL = { club: 'Club', creator: 'Creator', platform: 'Platform' };
  var TEMPLATE_LABEL = {
    'Match shirt': 'Match shirt', 'Goalkeeper shirt': 'Goalkeeper shirt', 'Training top': 'Training top', 'T-shirt': 'T-shirt',
    Shorts: 'Shorts', 'Goalkeeper shorts': 'Goalkeeper shorts', Socks: 'Socks',
  };
  var NOT_BUILT = {
    materials: ['Materials and fabrics', 'The platform keeps no material or fabric library. A template describes a garment’s shape and print surfaces, not what it is made of.'],
    'design-agents': ['Design agents', 'No AI agent is registered for design. The studio’s assistance (colourways, lettering legibility, supplier fit) is deterministic and runs without one.'],
    'design-analytics': ['Design analytics', 'No usage analytics are recorded for the studio. The counts on this page are rows in the database, not behaviour.'],
  };
  var OVERVIEW_FIELDS = ['workspaces', 'designs', 'catalogue', 'manufacturing', 'commercial', 'activity', 'governance', 'notImplemented'];
  var ROLLOUT_FIELDS = ['keys', 'clubs'];

  function T(s) { return K.T(s); }
  function esc(s) { return K.esc(s); }
  function n(v) { return K.num(v); }

  // ── the one writer: a club's studio release ────────────────────────────────
  function apiBase() {
    return (typeof window.FAM_CONFIG !== 'undefined' && window.FAM_CONFIG.API_BASE) ? window.FAM_CONFIG.API_BASE : '/api/v1';
  }
  function token() {
    try { return (window.State && window.State.token) || localStorage.getItem('familista_token') || ''; } catch (_) { return ''; }
  }
  function setRelease(clubId, key, value) {
    var body = {}; body[key] = value;
    var headers = { Accept: 'application/json', 'Content-Type': 'application/json' }, t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(apiBase() + '/system/product-design/rollout/' + encodeURIComponent(clubId), {
      method: 'PUT', headers: headers, credentials: 'include', cache: 'no-store', body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok && b && b.success !== false, data: b && b.data }; });
    }, function () { return { ok: false, data: null }; });
  }

  // ── pieces ────────────────────────────────────────────────────────────────
  function panel(title, body, note) {
    return '<section class="ds-panel ps-panel"><div class="ds-panel-head"><h2 class="ds-panel-title">' + esc(T(title)) + '</h2>'
      + (note ? '<span class="ds-panel-note">' + note + '</span>' : '') + '</div>' + body + '</section>';
  }
  function metric(label, value, sub) {
    return '<div class="ds-metric ps-metric"><div class="ds-metric-label">' + esc(T(label)) + '</div>'
      + '<div class="ds-metric-value">' + value + '</div><div class="ds-metric-sub">' + (sub || '&nbsp;') + '</div></div>';
  }
  function yes(ok, onLabel, offLabel) { return K.chip(ok ? 'ok' : 'none', T(ok ? onLabel : offLabel), '', 'ds-chip--sm'); }
  function goBtn(label, act, tab) {
    return '<button class="ds-btn ps-go" type="button" data-ps-go="' + act + '"' + (tab ? ' data-ps-tab-go="' + tab + '"' : '') + '>'
      + esc(T(label)) + ' <span class="fam-dir-ic" aria-hidden="true">→</span></button>';
  }
  function notBuilt(key) {
    var w = NOT_BUILT[key];
    return '<div class="ps-nb">' + K.chip('none', T('Not implemented'), '', 'ds-chip--sm')
      + '<div class="ps-nb-t">' + esc(T(w[0])) + '</div><div class="ps-nb-why">' + esc(T(w[1])) + '</div></div>';
  }
  function table(cls, head, rows, empty) {
    if (!rows.length) return K.emptyState(empty[0], T(empty[1]));
    return '<div class="ds-tablewrap"><table class="ds-table ' + cls + '"><thead><tr>' + head.map(function (h) {
      return '<th scope="col"' + (h[1] ? ' class="ds-num"' : '') + '>' + esc(T(h[0])) + '</th>';
    }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }

  // ── tabs ──────────────────────────────────────────────────────────────────
  function overviewTab(o) {
    var w = o.workspaces, d = o.designs;
    return '<div class="ds-grid ds-grid--3 ps-metrics">'
      + metric('Clubs with the studio open', '<bdi dir="ltr">' + esc(n(w.clubsWithStudio) + ' / ' + n(w.clubs)) + '</bdi>', esc(T('Open in every club unless closed here')))
      + metric('Clubs that have designed', esc(n(w.clubsWithDesigns)), esc(T('At least one active design')))
      + metric('Club designs', esc(n(d.club)), esc(K.tf('Revisions in all: %d', d.revisions)))
      + metric('Creator designs', esc(n(d.creator)), esc(T('Creator Studio workspaces')))
      + metric('Platform designs', esc(n(d.platform)), esc(T('The Owner’s own studio')))
      + metric('Approvals', esc(n(d.approvals)), esc(K.tf('Review comments: %d', d.reviewComments)))
      + metric('Collections', esc(n(d.collections)), esc(K.tf('Team rosters: %d', d.rosters)))
      + metric('Brand kits', esc(n(d.brandKits)), esc(K.tf('Live share links: %d', d.liveShares)))
      + metric('Templates', esc(n(o.catalogue.templates.length)), esc(T('Released garments')))
      + '</div>'
      + panel('Open the studio', '<p class="ps-p">' + esc(T('Designs are made in the Design Studio room. Every club has its own studio in its workspace, under Design Studio; this section administers them all.')) + '</p>'
        + '<div class="ps-actions">' + goBtn('Open the Owner’s Design Studio', 'room', '') + '</div>');
  }

  function settingSelect(club, key) {
    var cur = club.settings && club.settings[key] || 'default', busy = R.busy[club.id + ':' + key];
    return '<select class="ds-input ps-sel" data-ps-club="' + esc(club.id) + '" data-ps-key="' + key + '"'
      + ' aria-label="' + esc(T(KEY_LABEL[key]) + ' · ' + club.name) + '"' + (busy ? ' disabled aria-busy="true"' : '') + '>'
      + ['on', 'default', 'off'].map(function (v) {
        return '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + esc(T(SETTING_LABEL[v])) + '</option>';
      }).join('') + '</select>';
  }
  function clubRow(c) {
    var eff = c.effective || {}, count = (R.ov.workspaces.designsByClub || {})[c.id] || 0;
    return '<tr data-ps-row="' + esc(c.id) + '"><th scope="row" class="ps-club"><span data-user-content>' + esc(c.name) + '</span>'
      + '<div class="ds-sub">' + K.code(c.plan) + '</div></th>'
      + '<td class="ds-num">' + esc(n(count)) + '</td>'
      + KEYS.map(function (k) {
        return '<td class="ps-cell">' + settingSelect(c, k) + '<div class="ps-eff">' + yes(!!eff[k], 'Open', 'Closed') + '</div></td>';
      }).join('') + '</tr>';
  }
  function clubsTab() {
    var ro = R.ro, w = R.ov.workspaces;
    var keys = (ro.keys || []).map(function (k) {
      return '<li class="ps-key"><span class="ps-key-n">' + esc(T(KEY_LABEL[k.key] || k.key)) + '</span>'
        + yes(!!k.defaultEnabled, 'Open by default', 'Closed by default') + '</li>';
    }).join('');
    return panel('Club workspaces', '<p class="ps-p">' + esc(T('Default follows the platform rule; On or Off overrides it for one club. Every change is recorded in the platform audit log with the club.')) + '</p>'
        + '<ul class="ps-keys">' + keys + '</ul>'
        + table('ps-table--clubs', [['Club'], ['Designs', 1]].concat(KEYS.map(function (k) { return [KEY_LABEL[k]]; })),
          (ro.clubs || []).map(clubRow), ['No club exists yet', 'A club’s studio appears here when the club is created.'])
        + (ro.truncated ? '<p class="ds-note">' + esc(K.tf('Showing the first %d clubs.', ro.limit)) + '</p>' : ''),
      '<bdi dir="ltr">' + esc(n((ro.clubs || []).length)) + '</bdi>')
      + panel('Who may design in a club', '<div class="ds-kv-list">'
        + '<div class="ds-kv"><div class="ds-kv-k">' + esc(T('Design and edit')) + '</div><div class="ds-kv-v">' + w.designRoles.map(K.code).join(' ') + '</div></div>'
        + '<div class="ds-kv"><div class="ds-kv-k">' + esc(T('Approve and order')) + '</div><div class="ds-kv-v">' + K.code(w.decisionRole) + '</div></div>'
        + '</div><p class="ps-p">' + esc(T('A club’s designs, rosters and requests stay inside that club: the database refuses any other club’s session.')) + '</p>');
  }

  function catalogueTab(o) {
    var rows = o.catalogue.templates.map(function (t) {
      return '<tr><td>' + esc(T(TEMPLATE_LABEL[t.name] || t.name)) + '<div class="ds-sub">' + K.code(t.key + '@' + t.version) + '</div></td>'
        + '<td>' + esc(T(FORM_LABEL[t.form] || t.form)) + '</td><td class="ds-num">' + esc(n(t.surfaces)) + '</td></tr>';
    });
    return panel('Templates', table('ps-table--tpl', [['Garment'], ['Form'], ['Print surfaces', 1]], rows, ['No template is released', 'A garment joins the catalogue as a template file.']),
      '<bdi dir="ltr">' + esc(n(rows.length)) + '</bdi>')
      + panel('Brand assets', '<div class="ds-grid ds-grid--3 ps-metrics">' + metric('Brand kits', esc(n(o.designs.brandKits)), esc(T('Colours, crests and type per workspace'))) + '</div>')
      + panel('Materials and fabrics', notBuilt('materials'));
  }

  function makingTab(o) {
    var m = o.manufacturing, s = m.suppliers;
    var rows = Object.keys(m.requests).sort().map(function (k) {
      return '<tr><td>' + K.code(k) + '</td><td class="ds-num">' + esc(n(m.requests[k])) + '</td></tr>';
    });
    return '<div class="ds-grid ds-grid--3 ps-metrics">'
      + metric('Verified suppliers', esc(n(s.verified)), esc(K.tf('Prospects: %d · Suspended: %d', s.prospects, s.suspended)))
      + metric('Quotations', esc(n(m.quotes)), yes(m.quotationsPossible, 'Can be issued', 'Need a verified supplier'))
      + metric('Requests', esc(n(Object.keys(m.requests).reduce(function (a, k) { return a + m.requests[k]; }, 0))), esc(T('From clubs and creators')))
      + '</div>'
      + panel('Requests by status', table('ps-table--st', [['Status'], ['Requests', 1]], rows, ['No request has been made', 'A request appears when a club or creator asks for a quotation.']))
      + panel('Manage', '<p class="ps-p">' + esc(T('Requests reach the Platform Owner, who brokers every quotation. No supplier is contacted automatically.')) + '</p>'
        + '<div class="ps-actions">' + goBtn('Open orders', 'mfg', 'requests') + goBtn('Open factories & suppliers', 'mfg', 'suppliers') + '</div>');
  }

  function commercialTab(o) {
    var c = o.commercial, p = c.plans;
    return '<div class="ds-grid ds-grid--3 ps-metrics">'
      + metric('Club plans', esc(n(p.club)), yes(p.clubDefault, 'Default set', 'No default'))
      + metric('Creator plans', esc(n(p.creator)), yes(p.creatorDefault, 'Default set', 'No default'))
      + metric('Paid plans', esc(n(p.paid)), esc(T('Active plans with a price')))
      + metric('Payments', yes(c.payments.configured, 'Configured', 'Not configured'), K.code(c.payments.provider))
      + metric('Email', yes(c.email.configured, 'Configured', 'Not configured'), K.code(c.email.provider))
      + metric('Creators', esc(n(c.creators.active)), esc(K.tf('Suspended: %d', c.creators.suspended)))
      + '</div>'
      + panel('Manage', '<p class="ps-p">' + esc(T(c.payments.configured ? 'A payment provider is configured: invoices can be settled.' : 'No payment provider is configured, so nothing is charged. Plans can still be granted for testing.')) + '</p>'
        + '<div class="ps-actions">' + goBtn('Open plans & billing', 'bl', 'plans') + '</div>');
  }

  // The agent registry, as the AI Agents Operations Room reads it (GET /system/agents): its count, and any agent whose
  // manifest names design. None does: the registry has no design domain, which is said in words.
  function agentsPanel() {
    var ag = R.ag;
    if (!ag || !ag.registry || !Array.isArray(ag.agents)) return K.emptyState('The agent registry could not be read', T('The AI Agents Operations Room answers this; open it to see why.'));
    var design = ag.agents.filter(function (x) { return /design|kit|apparel|garment/i.test(String(x.id) + ' ' + String(x.title) + ' ' + String(x.domain)); });
    return '<p class="ps-p">' + esc(K.tf('Agents registered on the platform: %d', ag.registry.agents)) + '</p>'
      + (design.length
        ? table('ps-table--ag', [['Agent'], ['Domain']], design.map(function (x) { return '<tr><td>' + esc(x.title) + '</td><td>' + K.code(x.domain) + '</td></tr>'; }), ['', ''])
        : notBuilt('design-agents'));
  }
  function governanceTab(o) {
    var g = o.governance;
    var act = o.activity.map(function (x) {
      return '<tr><td>' + K.code(x.action) + '</td><td>' + esc(T(SCOPE_LABEL[x.scope] || x.scope)) + '</td><td class="ds-num"><bdi dir="ltr">' + esc(String(x.at).replace('T', ' ').slice(0, 16)) + '</bdi></td></tr>';
    });
    var tables = g.tenantTables.map(function (t) {
      return '<tr><td>' + K.code(t.table) + '</td><td>' + yes(t.protected, 'Protected', 'Not protected') + '</td><td class="ds-num">' + esc(n(t.policies)) + '</td></tr>';
    });
    var guards = g.guards.map(function (x) { return '<tr><td>' + K.code(x.name) + '</td><td>' + yes(x.present, 'Present', 'Missing') + '</td></tr>'; });
    return panel('AI agents', agentsPanel()
        + '<div class="ps-actions">' + goBtn('Open the AI Agents Operations Room', 'page', 'agents-room') + '</div>')
      + panel('Recent activity', table('ps-table--act', [['Action'], ['Workspace'], ['When', 1]], act, ['Nothing recorded yet', 'Design, manufacturing and commercial actions appear here as they are audited.']))
      + panel('Design analytics', notBuilt('design-analytics'))
      + panel('Tenant isolation', table('ps-table--rls', [['Table'], ['Row-level security'], ['Policies', 1]], tables, ['', '']))
      + panel('Database guards', table('ps-table--gd', [['Guard'], ['State']], guards, ['', '']));
  }

  // ── paint ─────────────────────────────────────────────────────────────────
  function tabsHtml() {
    return '<div class="ds-tabs ps-tabs" role="tablist" aria-label="' + esc(T('Product Design Studio views')) + '">' + TABS.map(function (t) {
      var on = R.tab === t[0];
      return '<button class="ds-tab' + (on ? ' is-on' : '') + '" type="button" role="tab" id="ps-tab-' + t[0] + '" aria-controls="ps-panel"'
        + ' aria-selected="' + (on ? 'true' : 'false') + '" tabindex="' + (on ? '0' : '-1') + '" data-ps-tab="' + t[0] + '">' + esc(T(t[1])) + '</button>';
    }).join('') + '</div>';
  }
  function bodyHtml() {
    if (R.error) return K.emptyState('The Product Design Studio could not be read', R.error);
    if (!R.ov || !R.ro) return K.skeleton(6, 'row');
    if (R.tab === 'clubs') return clubsTab();
    if (R.tab === 'catalogue') return catalogueTab(R.ov);
    if (R.tab === 'making') return makingTab(R.ov);
    if (R.tab === 'commercial') return commercialTab(R.ov);
    if (R.tab === 'governance') return governanceTab(R.ov);
    return overviewTab(R.ov);
  }
  function paintBody() {
    var body = R.slot.querySelector('#ps-panel');
    if (!body) return;
    var y = body.scrollTop;
    body.innerHTML = bodyHtml();
    body.setAttribute('aria-labelledby', 'ps-tab-' + R.tab);
    body.scrollTop = R.keep ? y : 0;
    R.keep = false;
  }
  function paint() {
    R.slot.innerHTML = '<div class="ps">' + tabsHtml() + '<p class="ps-live ds-sr" aria-live="polite" id="ps-live"></p>'
      + '<div class="ps-body" id="ps-panel" role="tabpanel" tabindex="0"></div></div>';
    paintBody();
  }
  function say(text) { var l = R.slot.querySelector('#ps-live'); if (l) l.textContent = text; }
  function selectTab(key, focus) {
    if (R.tab === key) return;
    R.tab = key;
    var bs = R.slot.querySelectorAll('[data-ps-tab]');
    for (var i = 0; i < bs.length; i++) {
      var on = bs[i].getAttribute('data-ps-tab') === key;
      bs[i].classList.toggle('is-on', on); bs[i].setAttribute('aria-selected', on ? 'true' : 'false'); bs[i].setAttribute('tabindex', on ? '0' : '-1');
      if (on && focus) bs[i].focus();
    }
    paintBody();
  }

  function load() {
    R.error = null;
    var seq = ++R.seq;
    // The agent registry is read where it lives, the Operations Room; if that read fails, only its panel says so.
    var agents = K.api('/system/agents').catch(function () { return null; });
    return Promise.all([K.api('/system/product-design/overview'), K.api('/system/product-design/rollout'), agents]).then(function (rs) {
      if (!R || seq !== R.seq) return;
      var miss = OVERVIEW_FIELDS.filter(function (f) { return !rs[0] || rs[0][f] == null; });
      var miss2 = ROLLOUT_FIELDS.filter(function (f) { return !rs[1] || rs[1][f] == null; });
      if (miss.length) R.error = K.contractError('/system/product-design/overview', miss);
      else if (miss2.length) R.error = K.contractError('/system/product-design/rollout', miss2);
      else { R.ov = rs[0]; R.ro = rs[1]; R.ag = rs[2]; }
      R.keep = true; paintBody();
    }).catch(function (e) {
      if (!R || seq !== R.seq) return;
      R.error = e && e.message ? e.message : T('The platform could not be reached.');
      paintBody();
    });
  }

  function change(sel) {
    var clubId = sel.getAttribute('data-ps-club'), key = sel.getAttribute('data-ps-key'), value = sel.value;
    if (KEYS.indexOf(key) < 0 || !SETTING_LABEL[value]) return;
    var club = (R.ro.clubs || []).filter(function (c) { return c.id === clubId; })[0];
    if (!club) return;
    R.busy[clubId + ':' + key] = true;
    sel.disabled = true; sel.setAttribute('aria-busy', 'true');
    setRelease(clubId, key, value).then(function (r) {
      if (!R || !R.slot) return;
      delete R.busy[clubId + ':' + key];
      if (r.ok && r.data && r.data.club) {
        club.settings = r.data.club.settings; club.effective = r.data.club.effective;
        say(T('Saved. The change is in the audit log.'));
      } else {
        say(T('The change was not saved. Nothing was changed.'));
      }
      // Only this club's row is redrawn: nothing else on the page moves.
      var row = R.slot.querySelector('tr[data-ps-row="' + (window.CSS && CSS.escape ? CSS.escape(clubId) : clubId) + '"]');
      if (row) {
        var tmp = document.createElement('tbody');
        tmp.innerHTML = clubRow(club);
        row.parentNode.replaceChild(tmp.firstChild, row);
        var again = R.slot.querySelector('select[data-ps-club="' + (window.CSS && CSS.escape ? CSS.escape(clubId) : clubId) + '"][data-ps-key="' + key + '"]');
        if (again) again.focus();
      }
      // The overview's count of open studios follows the change on the next read; the row already shows it.
    });
  }

  function go(btn) {
    var kind = btn.getAttribute('data-ps-go'), tab = btn.getAttribute('data-ps-tab-go') || '';
    try {
      if (kind === 'page' && /^[a-z-]+$/.test(tab)) { window.navTo(tab); return; }
      if (kind === 'mfg' || kind === 'bl') window.__famPdOpen = { act: kind, tab: tab };
      window.navTo('product-design');
    } catch (_) { /* the shell's navigation is not there: nothing to open */ }
  }

  function onClick(ev) {
    var t = ev.target && ev.target.closest ? ev.target : null;
    if (!t) return;
    var tab = t.closest('[data-ps-tab]');
    if (tab) { selectTab(tab.getAttribute('data-ps-tab'), false); return; }
    var b = t.closest('[data-ps-go]');
    if (b) go(b);
  }
  function onChange(ev) {
    var s = ev.target;
    if (s && s.matches && s.matches('select[data-ps-key]')) change(s);
  }
  function onKey(ev) {
    var t = ev.target;
    if (!t || !t.getAttribute || !t.getAttribute('data-ps-tab')) return;
    var i = TABS.map(function (x) { return x[0]; }).indexOf(t.getAttribute('data-ps-tab')), rtl = K.dir() === 'rtl', j;
    if (ev.key === 'ArrowRight') j = i + (rtl ? -1 : 1);
    else if (ev.key === 'ArrowLeft') j = i + (rtl ? 1 : -1);
    else if (ev.key === 'Home') j = 0;
    else if (ev.key === 'End') j = TABS.length - 1;
    else return;
    ev.preventDefault();
    selectTab(TABS[(j + TABS.length) % TABS.length][0], true);
  }

  function mount(slot, kit) {
    K = kit;
    var keepTab = R && R.tab;
    R = { slot: slot, tab: keepTab || 'overview', ov: null, ro: null, ag: null, error: null, busy: {}, seq: 0, keep: false };
    slot.addEventListener('click', onClick);
    slot.addEventListener('change', onChange);
    slot.addEventListener('keydown', onKey);
    paint();
    load();
  }
  function unmount() {
    if (!R) return;
    R.slot.removeEventListener('click', onClick);
    R.slot.removeEventListener('change', onChange);
    R.slot.removeEventListener('keydown', onKey);
    R.seq++;
    R = { tab: R.tab };
  }
  function reset() { R = null; }

  window.FamilistaDesignProductAdmin = { mount: mount, unmount: unmount, reset: reset };
})();
