/* ─────────────────────────────────────────────────────────────────────────────
   FAMILISTA DESIGN SYSTEM CONTROL — PRODUCT DESIGN STUDIO

   THE OWNER'S ONE PLACE FOR EVERY DESIGN STUDIO: EVERY CLUB'S, EVERY CREATOR'S
   AND THE PLATFORM'S OWN

   Loaded on demand by public/design-system/design-system.js (public/design-system/product.js) the
   first time the Platform Owner opens the Product Design Studio section; never by the page or
   Owner Home. It reads the Owner's routes (src/routes/product-design.routes.ts, behind authenticate
   and assertPlatformOwner) through the room's GET reader:

     GET /system/product-design/overview | /rollout | /workspaces | /workspaces/:kind/:id
     GET /system/product-design/analytics | /catalogue/materials | /catalogue/products
     GET /system/agents        the agent registry, read where it lives (the Operations Room)

   and writes through one function, `send`, to the audited routes alone: a club's releases
   (PUT /rollout/:clubId), the platform defaults (PUT /rollout-defaults/:key), a material or a
   product (PUT /catalogue/...), a workspace's override (PUT /workspaces/:kind/:id/overrides/:key).
   Suppliers, orders, plans and billing keep their consoles in the studio room, which this section
   opens on the right tab. The agents' emergency stop is the Operations Room's; the design-specific
   stop is the assistant release, per club and platform-wide, here.

   WHAT IS ON SCREEN, AND WHAT IS NOT

   Every figure is a count of real rows or a recorded event, and says which. A synthetic catalogue
   entry says it is test data. What depends on something outside the platform (payments, supplier
   integrations, email) says so. A club's or a creator's name is data, marked data-user-content.

   CSP-SAFE: no style attribute, no inline handler, no string evaluated.
   ───────────────────────────────────────────────────────────────────────────── */
(function () {
  'use strict';

  var K = null;   // the room's kit: T, tf, esc, num, code, chip, emptyState, skeleton, api (GET), contractError, dir
  var R = null;   // this section's state while mounted

  var TABS = [
    ['overview', 'Overview'], ['workspaces', 'Workspaces'], ['catalogue', 'Catalogue & materials'],
    ['making', 'Manufacturing'], ['commercial', 'Commercial'], ['analytics', 'Analytics'], ['governance', 'AI & governance'],
  ];
  var KEYS = ['studio', 'teamKit', 'brandKit', 'manufacturing', 'reviews', 'assistant'];
  var KEY_LABEL = { studio: 'Studio', teamKit: 'Team kit', brandKit: 'Brand kit', manufacturing: 'Manufacturing', reviews: 'Reviews', assistant: 'Design agents' };
  var SETTING_LABEL = { on: 'On', 'default': 'Default', off: 'Off' };
  var FORM_LABEL = { top: 'Top', shorts: 'Shorts', socks: 'Socks' };
  var SCOPE_LABEL = { club: 'Club', creator: 'Creator', platform: 'Platform' };
  var CATEGORY_LABEL = { FABRIC: 'Fabric', TRIM: 'Trim', PRINT: 'Print' };
  var METHOD_LABEL = { SUBLIMATION: 'Sublimation', SCREEN_PRINT: 'Screen print', HEAT_TRANSFER: 'Heat transfer', EMBROIDERY: 'Embroidery' };
  var SOURCE_LABEL = { platform: 'Platform', workspace: 'Workspace', 'default': 'Default', none: 'Not priced' };
  var TEMPLATE_LABEL = {
    'Match shirt': 'Match shirt', 'Goalkeeper shirt': 'Goalkeeper shirt', 'Training top': 'Training top', 'T-shirt': 'T-shirt',
    Shorts: 'Shorts', 'Goalkeeper shorts': 'Goalkeeper shorts', Socks: 'Socks',
  };
  var EVENT_LABEL = {
    'design.project.created': 'Designs created', 'design.revision.saved': 'Versions saved', 'design.approval.decided': 'Approval decisions',
    'design.validation.completed': 'Print validations', 'design.manufacturing.requested': 'Quotation requests',
    'design.agent.completed': 'Agent analyses', 'design.catalogue.changed': 'Catalogue changes',
  };
  var AGENT_LABEL = {
    DESIGN_INTELLIGENCE: 'Design Intelligence', DESIGN_BRAND: 'Brand and Creative Assistant', DESIGN_QUALITY: 'Design Quality and Print Validation',
    DESIGN_MATERIALS: 'Materials and Manufacturing', DESIGN_PRICING: 'Cost and Pricing Optimisation', DESIGN_ANALYTICS: 'Design Analytics',
  };
  var EXTERNAL = {
    payments: ['Payments', 'No payment provider is configured, so nothing is charged. Connecting one is an Owner decision and an external contract.'],
    'supplier-integrations': ['Supplier integrations', 'No supplier is connected to the platform. Quotations are brokered by the Platform Owner, by hand.'],
    email: ['Email', 'Delivery depends on an email provider being configured.'],
  };
  var OVERVIEW_FIELDS = ['workspaces', 'designs', 'catalogue', 'manufacturing', 'commercial', 'activity', 'governance'];
  var PAGE = 50;

  function T(s) { return K.T(s); }
  function esc(s) { return K.esc(s); }
  function n(v) { return K.num(v); }
  function q(s) { return encodeURIComponent(s); }

  // ── the one writer: the audited Owner routes ────────────────────────────────
  function apiBase() {
    return (typeof window.FAM_CONFIG !== 'undefined' && window.FAM_CONFIG.API_BASE) ? window.FAM_CONFIG.API_BASE : '/api/v1';
  }
  function token() {
    try { return (window.State && window.State.token) || localStorage.getItem('familista_token') || ''; } catch (_) { return ''; }
  }
  /** PUT to one of the five audited Owner routes this section may change; anything else is refused here. */
  function send(path, body) {
    if (!/^\/system\/product-design\/(rollout\/[A-Za-z0-9_-]+|rollout-defaults\/[a-zA-Z]+|catalogue\/(materials|products)\/[a-z0-9.-]+|workspaces\/(club|creator)\/[A-Za-z0-9_-]+\/overrides\/[a-z0-9.-]+)$/.test(path)) {
      return Promise.resolve({ ok: false, data: null, message: '' });
    }
    var headers = { Accept: 'application/json', 'Content-Type': 'application/json' }, t = token();
    if (t) headers.Authorization = 'Bearer ' + t;
    return fetch(apiBase() + path, { method: 'PUT', headers: headers, credentials: 'include', cache: 'no-store', body: JSON.stringify(body) }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (b) { return { ok: r.ok && b && b.success !== false, data: b && b.data, message: b && typeof b.message === 'string' ? b.message : '' }; });
    }, function () { return { ok: false, data: null, message: '' }; });
  }

  // ── money: a price is typed in major units and kept in minor units, in the currency's own digits ─────────────
  function digits(cur) { try { return new Intl.NumberFormat('en', { style: 'currency', currency: cur }).resolvedOptions().maximumFractionDigits; } catch (_) { return 2; } }
  function money(minor, cur) {
    if (minor === null || minor === undefined) return '—';
    var d = digits(cur || 'EUR');
    try { return new Intl.NumberFormat(K.dir() === 'rtl' ? 'ar' : undefined, { style: 'currency', currency: cur || 'EUR' }).format(minor / Math.pow(10, d)); } catch (_) { return (minor / Math.pow(10, d)).toFixed(d) + ' ' + (cur || ''); }
  }
  function toMinor(text, cur) {
    var s = String(text || '').trim().replace(',', '.');
    if (s === '') return null;
    if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
    return Math.round(Number(s) * Math.pow(10, digits(cur || 'EUR')));
  }
  function toMajor(minor, cur) { return minor === null || minor === undefined ? '' : (minor / Math.pow(10, digits(cur || 'EUR'))).toFixed(digits(cur || 'EUR')); }
  function list(text) { return String(text || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); }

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
  /** A button; a submit button when `extra` says type="submit" (an attribute written twice keeps its first value). */
  function act(label, a, extra) {
    var submit = /type="submit"/.test(extra || '');
    return '<button class="ds-btn ps-act"' + (submit ? '' : ' type="button"') + ' data-ps-act="' + a + '"' + (extra || '') + '>' + esc(T(label)) + '</button>';
  }
  function external(key) {
    var w = EXTERNAL[key];
    return '<div class="ps-nb">' + K.chip('warn', T('Externally dependent'), '', 'ds-chip--sm')
      + '<div class="ps-nb-t">' + esc(T(w[0])) + '</div><div class="ps-nb-why">' + esc(T(w[1])) + '</div></div>';
  }
  function table(cls, head, rows, empty) {
    if (!rows.length) return K.emptyState(empty[0], T(empty[1]));
    return '<div class="ds-tablewrap"><table class="ds-table ' + cls + '"><thead><tr>' + head.map(function (h) {
      return '<th scope="col"' + (h[1] ? ' class="ds-num"' : '') + '>' + esc(T(h[0])) + '</th>';
    }).join('') + '</tr></thead><tbody>' + rows.join('') + '</tbody></table></div>';
  }
  function field(label, control) { return '<label class="ds-field ps-field"><span class="ds-field-l">' + esc(T(label)) + '</span>' + control + '</label>'; }
  function input(name, value, extra) { return '<input class="ds-input" name="' + name + '" value="' + esc(value == null ? '' : value) + '"' + (extra || '') + '>'; }
  function select(name, options, cur, label) {
    return '<select class="ds-input" name="' + name + '"' + (label ? ' aria-label="' + esc(label) + '"' : '') + '>' + options.map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(cur) ? ' selected' : '') + '>' + esc(T(o[1])) + '</option>';
    }).join('') + '</select>';
  }
  function checks(name, options, chosen) {
    return '<div class="ps-checks" role="group">' + options.map(function (o) {
      return '<label class="ps-check"><input type="checkbox" name="' + name + '" value="' + esc(o[0]) + '"' + (chosen.indexOf(o[0]) !== -1 ? ' checked' : '') + '> ' + esc(T(o[1])) + '</label>';
    }).join('') + '</div>';
  }
  function formValues(f) {
    var out = {};
    for (var i = 0; i < f.elements.length; i++) {
      var e = f.elements[i];
      if (!e.name) continue;
      if (e.type === 'checkbox') { out[e.name] = out[e.name] || []; if (e.checked) out[e.name].push(e.value); }
      else out[e.name] = e.value;
    }
    return out;
  }

  // ── Overview ──────────────────────────────────────────────────────────────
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
      + panel('Three workspaces', '<p class="ps-p">' + esc(T('Every club has its own studio in its workspace; creators have the Creator Studio; the Platform Owner has the platform’s. This section administers all three; none can see another’s designs.')) + '</p>'
        + '<div class="ps-actions">' + goBtn('Open the Owner’s Design Studio', 'room', '') + '</div>')
      + panel('Externally dependent', (o.externallyDependent || []).filter(function (k) { return EXTERNAL[k]; }).map(external).join(''));
  }

  // ── Workspaces ────────────────────────────────────────────────────────────
  function settingSelect(club, key) {
    var cur = club.settings && club.settings[key] || 'default', busy = R.busy[club.id + ':' + key];
    return '<select class="ds-input ps-sel" data-ps-club="' + esc(club.id) + '" data-ps-key="' + key + '"'
      + ' aria-label="' + esc(T(KEY_LABEL[key]) + ' · ' + club.name) + '"' + (busy ? ' disabled aria-busy="true"' : '') + '>'
      + ['on', 'default', 'off'].map(function (v) { return '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + esc(T(SETTING_LABEL[v])) + '</option>'; }).join('') + '</select>';
  }
  function clubRow(c) {
    var eff = c.effective || {}, count = (R.ov.workspaces.designsByClub || {})[c.id] || 0;
    return '<tr data-ps-row="' + esc(c.id) + '"><th scope="row" class="ps-club"><span data-user-content>' + esc(c.name) + '</span>'
      + '<div class="ds-sub">' + K.code(c.plan) + '</div>'
      + '<button class="ps-link" type="button" data-ps-act="open-ws" data-ps-kind="club" data-ps-id="' + esc(c.id) + '">' + esc(T('Open')) + '</button></th>'
      + '<td class="ds-num">' + esc(n(count)) + '</td>'
      + KEYS.map(function (k) { return '<td class="ps-cell">' + settingSelect(c, k) + '<div class="ps-eff">' + yes(!!eff[k], 'Open', 'Closed') + '</div></td>'; }).join('') + '</tr>';
  }
  function defaultsPanel() {
    var keys = (R.ro.keys || []).map(function (k) {
      return '<li class="ps-key"><span class="ps-key-n">' + esc(T(KEY_LABEL[k.key] || k.key)) + '</span>'
        + '<select class="ds-input ps-sel ps-sel--sm" data-ps-default="' + esc(k.key) + '" aria-label="' + esc(T('Platform default') + ' · ' + T(KEY_LABEL[k.key] || k.key)) + '"' + (R.busy['default:' + k.key] ? ' disabled' : '') + '>'
        + '<option value="on"' + (k.defaultEnabled ? ' selected' : '') + '>' + esc(T('Open by default')) + '</option>'
        + '<option value="off"' + (!k.defaultEnabled ? ' selected' : '') + '>' + esc(T('Closed by default')) + '</option></select></li>';
    }).join('');
    return panel('Platform defaults', '<p class="ps-p">' + esc(T('What every club gets unless its own setting says otherwise. Design agents off stops them in every club that has no setting of its own.')) + '</p><ul class="ps-keys">' + keys + '</ul>');
  }
  function pager(total, offset) {
    var from = total ? offset + 1 : 0, to = Math.min(offset + PAGE, total);
    return '<div class="ps-pager"><span class="ps-count" aria-live="polite">' + esc(K.tf('Showing %d–%d of %d', from, to, total)) + '</span>'
      + act('Previous', 'page-prev', offset <= 0 ? ' disabled' : '') + act('Next', 'page-next', offset + PAGE >= total ? ' disabled' : '') + '</div>';
  }
  function workspacesTab() {
    var ws = R.ws, isClub = ws.kind === 'club';
    var seg = '<div class="ds-seg" role="group" aria-label="' + esc(T('Workspace kind')) + '">'
      + [['club', 'Clubs'], ['creator', 'Creators']].map(function (k) {
        return '<button class="ds-seg-b' + (ws.kind === k[0] ? ' is-on' : '') + '" type="button" data-ps-act="ws-kind" data-ps-kind="' + k[0] + '" aria-pressed="' + (ws.kind === k[0] ? 'true' : 'false') + '">' + esc(T(k[1])) + '</button>';
      }).join('') + '</div>';
    var search = '<form class="ps-search" data-ps-form="search" role="search">' + input('q', ws.q, ' type="search" aria-label="' + esc(T('Search by name')) + '" placeholder="' + esc(T('Search by name')) + '"') + act('Search', 'search-submit', ' type="submit"') + '</form>';
    var body;
    if (ws.loading) body = K.skeleton(4, 'row');
    else if (isClub) {
      body = table('ps-table--clubs', [['Club'], ['Designs', 1]].concat(KEYS.map(function (k) { return [KEY_LABEL[k]]; })), (R.ro.clubs || []).map(clubRow),
        ['No club matches', 'A club’s studio appears here when the club is created.']) + pager(R.ro.total || 0, ws.offset);
    } else {
      body = table('ps-table--creators', [['Creator'], ['Status'], ['Designs', 1], ['']], (ws.rows || []).map(function (c) {
        return '<tr><th scope="row" class="ps-club"><span data-user-content dir="auto">' + esc(c.name) + '</span></th><td>' + K.code(c.status) + '</td><td class="ds-num">' + esc(n(c.designs)) + '</td>'
          + '<td><button class="ps-link" type="button" data-ps-act="open-ws" data-ps-kind="creator" data-ps-id="' + esc(c.id) + '">' + esc(T('Open')) + '</button></td></tr>';
      }), ['No creator matches', 'A creator appears here after signing up through an invitation.']) + pager(ws.total || 0, ws.offset);
    }
    return defaultsPanel()
      + panel('Workspaces', '<div class="ps-toolbar">' + seg + search + '</div>' + (isClub ? '<p class="ps-p">' + esc(T('Default follows the platform rule; On or Off overrides it for one club. Every change is recorded in the platform audit log with the club.')) + '</p>' : '') + body)
      + (R.detail ? detailPanel() : '')
      + panel('Who may design in a club', '<div class="ds-kv-list">'
        + '<div class="ds-kv"><div class="ds-kv-k">' + esc(T('Design and edit')) + '</div><div class="ds-kv-v">' + R.ov.workspaces.designRoles.map(K.code).join(' ') + '</div></div>'
        + '<div class="ds-kv"><div class="ds-kv-k">' + esc(T('Approve and order')) + '</div><div class="ds-kv-v">' + K.code(R.ov.workspaces.decisionRole) + '</div></div>'
        + '</div><p class="ps-p">' + esc(T('A club’s designs, rosters and requests stay inside that club: the database refuses any other club’s session.')) + '</p>');
  }
  function detailPanel() {
    var d = R.detail.data;
    if (!d) return panel('Workspace', K.skeleton(4, 'row'));
    var c = d.counts;
    var counts = '<div class="ds-grid ds-grid--3 ps-metrics">' + metric('Designs', esc(n(c.designs)), esc(K.tf('Revisions in all: %d', c.revisions)))
      + metric('Collections', esc(n(c.collections)), esc(K.tf('Team rosters: %d', c.rosters))) + metric('Approvals', esc(n(c.approvals)), esc(K.tf('Quotation requests: %d', c.requests))) + '</div>';
    var designs = table('ps-table--designs', [['Design'], ['Garment'], ['Version', 1], ['Updated', 1]], d.designs.map(function (p) {
      return '<tr><td><span data-user-content dir="auto">' + esc(p.name) + '</span>' + (p.archived ? ' ' + K.chip('none', T('Archived'), '', 'ds-chip--sm') : '') + '</td><td>' + K.code(p.templateKey) + '</td>'
        + '<td class="ds-num">' + esc(n(p.headRevision)) + '</td><td class="ds-num"><bdi dir="ltr">' + esc(String(p.updatedAt).slice(0, 10)) + '</bdi></td></tr>';
    }), ['No design yet', 'Designs appear here when this workspace saves one.']);
    var ov = {}; (d.overrides || []).forEach(function (o) { ov[o.templateKey] = o; });
    var overrides = table('ps-table--ov', [['Garment'], ['Offered'], ['Price (workspace)'], ['Effective'], ['']], d.catalogue.products.map(function (p) {
      var o = ov[p.key] || {}, cur = p.currency || 'EUR';
      return '<tr><td>' + esc(T(TEMPLATE_LABEL[p.name] || p.name)) + '<div class="ds-sub">' + K.code(p.key) + '</div></td>'
        + '<td colspan="3"><form class="ps-inline" data-ps-form="override" data-ps-template="' + esc(p.key) + '">'
        + select('enabled', [['', 'Platform default'], ['true', 'Offered'], ['false', 'Not offered']], o.enabled === true ? 'true' : o.enabled === false ? 'false' : '', T('Offered') + ' · ' + p.key)
        + input('price', toMajor(o.basePriceMinor, cur), ' inputmode="decimal" aria-label="' + esc(T('Price (workspace)') + ' · ' + p.key) + '" placeholder="' + esc(T('Platform price')) + '"')
        + '<span class="ps-eff">' + yes(p.enabled, 'Offered', 'Not offered') + ' <bdi dir="ltr">' + esc(money(p.basePriceMinor, p.currency)) + '</bdi> · ' + esc(T(SOURCE_LABEL[p.source.price] || p.source.price)) + '</span>'
        + act('Save', 'override-save', ' type="submit"') + '</form></td><td></td></tr>';
    }), ['', '']);
    return panel('Workspace', '<div class="ps-detail-head"><h3 class="ps-h3"><span data-user-content dir="auto">' + esc(d.workspace.name) + '</span></h3>'
      + K.chip('info', T(SCOPE_LABEL[d.workspace.kind] || d.workspace.kind), '', 'ds-chip--sm') + act('Close', 'close-ws') + '</div>'
      + counts + '<h3 class="ps-h3">' + esc(T('Designs')) + '</h3>' + designs + '<h3 class="ps-h3">' + esc(T('Catalogue overrides')) + '</h3>'
      + '<p class="ps-p">' + esc(T('An override replaces the platform’s setting for this workspace alone. Empty follows the platform.')) + '</p>' + overrides);
  }

  // ── Catalogue & materials ─────────────────────────────────────────────────
  function catalogueTab(o) {
    var mats = R.mats || [], prods = R.prods || [];
    var productRows = prods.map(function (p) {
      var editing = R.editProd === p.key, cur = p.currency || 'EUR';
      var row = '<tr><td>' + esc(T(TEMPLATE_LABEL[p.name] || p.name)) + '<div class="ds-sub">' + K.code(p.key + '@' + p.version) + '</div></td>'
        + '<td>' + esc(T(FORM_LABEL[p.form] || p.form)) + '</td><td>' + yes(p.enabled, 'Offered', 'Not offered') + '</td>'
        + '<td><bdi dir="ltr">' + esc(p.sizes.join(' ')) + '</bdi></td><td>' + esc(n(p.materialKeys.length)) + '</td>'
        + '<td class="ds-num"><bdi dir="ltr">' + esc(money(p.basePriceMinor, p.currency)) + '</bdi></td>'
        + '<td>' + act(editing ? 'Cancel' : 'Edit', editing ? 'prod-cancel' : 'prod-edit', ' data-ps-template="' + esc(p.key) + '"') + '</td></tr>';
      if (!editing) return row;
      var formMats = mats.filter(function (m) { return m.forms.indexOf(p.form) !== -1; }).map(function (m) { return [m.key, m.name]; });
      return row + '<tr class="ps-editrow"><td colspan="7"><form class="ps-form" data-ps-form="product" data-ps-template="' + esc(p.key) + '">'
        + field('Offered', select('enabled', [['true', 'Offered'], ['false', 'Not offered']], String(p.enabled)))
        + field('Sizes (comma separated)', input('sizes', p.sizes.join(', ')))
        + field('Base price', input('price', toMajor(p.basePriceMinor, cur), ' inputmode="decimal"'))
        + field('Currency', input('currency', p.currency || 'EUR', ' maxlength="3"'))
        + field('Minimum quantity', input('min', p.minQuantity == null ? '' : p.minQuantity, ' inputmode="numeric"'))
        + '<div class="ps-field ps-field--wide"><span class="ds-field-l">' + esc(T('Materials')) + '</span>' + (formMats.length ? checks('materials', formMats, p.materialKeys) : '<span class="ps-p">' + esc(T('No material suits this garment yet: add one below.')) + '</span>') + '</div>'
        + '<div class="ps-actions">' + act('Save', 'prod-save', ' type="submit"') + '</div></form></td></tr>';
    });
    var matRows = mats.map(function (m) {
      return '<tr><td>' + esc(m.name) + (m.synthetic ? ' ' + K.chip('warn', T('Synthetic test data'), '', 'ds-chip--sm') : '') + '<div class="ds-sub">' + K.code(m.key) + '</div></td>'
        + '<td>' + esc(T(CATEGORY_LABEL[m.category] || m.category)) + '</td><td>' + m.forms.map(function (f) { return esc(T(FORM_LABEL[f] || f)); }).join(', ') + '</td>'
        + '<td>' + m.printMethods.map(function (x) { return esc(T(METHOD_LABEL[x] || x)); }).join(', ') + '</td><td class="ds-num">' + esc(m.weightGsm == null ? '—' : n(m.weightGsm)) + '</td>'
        + '<td class="ds-num"><bdi dir="ltr">' + esc(money(m.unitCostMinor, m.currency)) + '</bdi></td><td>' + yes(m.active, 'Active', 'Inactive') + '</td>'
        + '<td>' + act('Edit', 'mat-edit', ' data-ps-key="' + esc(m.key) + '"') + '</td></tr>';
    });
    return panel('Products', '<p class="ps-p">' + esc(T('Each released garment’s platform settings: whether it is offered, its sizes, the materials it may be made in and its base price. A price is a configured estimate, never a binding offer.')) + '</p>'
        + table('ps-table--prod', [['Garment'], ['Form'], ['Offered'], ['Sizes'], ['Materials'], ['Base price', 1], ['']], productRows, ['No template is released', 'A garment joins the catalogue as a template file.']),
      '<bdi dir="ltr">' + esc(n(prods.length)) + '</bdi>')
      + panel('Materials and fabrics', '<p class="ps-p">' + esc(T('The platform’s materials. No supplier certification is recorded here; a quotation states its own.')) + '</p>'
        + table('ps-table--mat', [['Material'], ['Category'], ['Forms'], ['Print methods'], ['Weight (gsm)', 1], ['Unit cost', 1], ['State'], ['']], matRows, ['No material is configured yet', 'Add the fabrics, trims and print media garments may be made with.'])
        + materialForm(), '<bdi dir="ltr">' + esc(n(mats.length)) + '</bdi>')
      + panel('Brand assets', '<div class="ds-grid ds-grid--3 ps-metrics">' + metric('Brand kits', esc(n(o.designs.brandKits)), esc(T('Colours, crests and type per workspace'))) + '</div>');
  }
  function materialForm() {
    var m = R.editMat;
    if (!m) return '<div class="ps-actions">' + act('Add a material', 'mat-new') + '</div>';
    var cur = m.currency || 'EUR';
    return '<form class="ps-form" data-ps-form="material"><h3 class="ps-h3">' + esc(T(m.existing ? 'Edit material' : 'New material')) + '</h3>'
      + field('Key', input('key', m.key, m.existing ? ' readonly' : ' pattern="[a-z0-9][a-z0-9-]{1,47}" required'))
      + field('Name', input('name', m.name, ' required maxlength="80"'))
      + field('Category', select('category', [['FABRIC', 'Fabric'], ['TRIM', 'Trim'], ['PRINT', 'Print']], m.category || 'FABRIC'))
      + field('Composition', input('composition', m.composition || '', ' maxlength="160"'))
      + field('Weight (gsm)', input('weightGsm', m.weightGsm == null ? '' : m.weightGsm, ' inputmode="numeric"'))
      + field('Unit cost', input('cost', toMajor(m.unitCostMinor, cur), ' inputmode="decimal"'))
      + field('Currency', input('currency', m.currency || 'EUR', ' maxlength="3"'))
      + field('Properties (comma separated)', input('properties', (m.properties || []).join(', ')))
      + '<div class="ps-field ps-field--wide"><span class="ds-field-l">' + esc(T('Forms')) + '</span>' + checks('forms', [['top', 'Top'], ['shorts', 'Shorts'], ['socks', 'Socks']], m.forms || []) + '</div>'
      + '<div class="ps-field ps-field--wide"><span class="ds-field-l">' + esc(T('Print methods')) + '</span>' + checks('printMethods', [['SUBLIMATION', 'Sublimation'], ['SCREEN_PRINT', 'Screen print'], ['HEAT_TRANSFER', 'Heat transfer'], ['EMBROIDERY', 'Embroidery']], m.printMethods || []) + '</div>'
      + '<div class="ps-field ps-field--wide">' + checks('flags', [['active', 'Active'], ['synthetic', 'Synthetic test data']], [m.active === false ? '' : 'active', m.synthetic ? 'synthetic' : '']) + '</div>'
      + '<div class="ps-actions">' + act('Save', 'mat-save', ' type="submit"') + act('Cancel', 'mat-cancel') + '</div></form>';
  }

  // ── Manufacturing, Commercial ─────────────────────────────────────────────
  function makingTab(o) {
    var m = o.manufacturing, s = m.suppliers;
    var rows = Object.keys(m.requests).sort().map(function (k) { return '<tr><td>' + K.code(k) + '</td><td class="ds-num">' + esc(n(m.requests[k])) + '</td></tr>'; });
    return '<div class="ds-grid ds-grid--3 ps-metrics">'
      + metric('Verified suppliers', esc(n(s.verified)), esc(K.tf('Prospects: %d · Suspended: %d', s.prospects, s.suspended)))
      + metric('Quotations', esc(n(m.quotes)), yes(m.quotationsPossible, 'Can be issued', 'Need a verified supplier'))
      + metric('Requests', esc(n(Object.keys(m.requests).reduce(function (a, k) { return a + m.requests[k]; }, 0))), esc(T('From clubs and creators')))
      + '</div>'
      + panel('Requests by status', table('ps-table--st', [['Status'], ['Requests', 1]], rows, ['No request has been made', 'A request appears when a club or creator asks for a quotation.']))
      + panel('Manage', '<p class="ps-p">' + esc(T('Requests reach the Platform Owner, who brokers every quotation. No supplier is contacted automatically.')) + '</p>'
        + '<div class="ps-actions">' + goBtn('Open orders', 'mfg', 'requests') + goBtn('Open factories & suppliers', 'mfg', 'suppliers') + '</div>')
      + panel('Supplier integrations', external('supplier-integrations'));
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
        + '<p class="ps-p">' + esc(T('Product prices are set per garment in Catalogue & materials, with workspace overrides in Workspaces.')) + '</p>'
        + '<div class="ps-actions">' + goBtn('Open plans & billing', 'bl', 'plans') + goBtn('Edit product prices', 'tab', 'catalogue') + '</div>')
      + (c.payments.configured ? '' : panel('Payments', external('payments')));
  }

  // ── Analytics ─────────────────────────────────────────────────────────────
  function analyticsTab() {
    var a = R.an;
    if (!a) return K.emptyState('Design analytics could not be read', T('The platform could not be reached.'));
    var h = a.historical, r = a.recorded, g = a.agents;
    var max = Math.max.apply(null, r.perDay.map(function (d) { return d.events; }).concat([1]));
    var days = r.perDay.map(function (d) {
      return '<tr><td><bdi dir="ltr">' + esc(d.day) + '</bdi></td><td class="ps-bar"><meter min="0" max="' + max + '" value="' + d.events + '" aria-label="' + esc(d.day) + '"></meter></td><td class="ds-num">' + esc(n(d.events)) + '</td></tr>';
    });
    var types = Object.keys(r.byType).map(function (t) { return '<tr><td>' + esc(T(EVENT_LABEL[t] || t)) + '<div class="ds-sub">' + K.code(t) + '</div></td><td class="ds-num">' + esc(n(r.byType[t])) + '</td></tr>'; });
    var templates = Object.keys(h.templates).sort().map(function (k) { return '<tr><td>' + K.code(k) + '</td><td class="ds-num">' + esc(n(h.templates[k])) + '</td></tr>'; });
    var agentRows = Object.keys(AGENT_LABEL).map(function (k) {
      var s = g.byAgent[k] || {};
      return '<tr><td>' + esc(T(AGENT_LABEL[k])) + '</td><td class="ds-num">' + esc(n(s.SUCCESS || 0)) + '</td><td class="ds-num">' + esc(n(s.FAILED || 0)) + '</td></tr>';
    });
    var aw = r.activeWorkspaces || {};
    return panel('Recorded usage', '<p class="ps-p">' + esc(K.tf('Events the studio recorded on the Data Fabric in the last %d days.', r.windowDays)) + ' '
        + (r.since ? esc(T('Recording began on')) + ' <bdi dir="ltr">' + esc(String(r.since).slice(0, 10)) + '</bdi>' : esc(T('No design event has been recorded yet.'))) + '</p>'
        + '<div class="ds-grid ds-grid--3 ps-metrics">' + metric('Active club workspaces', esc(n(aw.club || 0)), esc(T('With at least one recorded event')))
        + metric('Active creator workspaces', esc(n(aw.creator || 0)), esc(T('Counted together, never named'))) + metric('Platform studio', esc(n(aw.platform || 0)), esc(T('The Owner’s own'))) + '</div>'
        + table('ps-table--types', [['Event'], ['In the window', 1]], types, ['', ''])
        + table('ps-table--days', [['Day'], [''], ['Events', 1]], days, ['No event in the window', 'Events appear here as designs are created, saved, validated and approved.']))
      + panel('Database records', '<p class="ps-p">' + esc(T('What the studio holds now, since it began. These are rows, not behaviour.')) + '</p>'
        + '<div class="ds-grid ds-grid--3 ps-metrics">' + metric('Club designs', esc(n(h.designs.CLUB || 0)), esc(K.tf('Revisions in all: %d', h.revisions)))
        + metric('Creator designs', esc(n(h.designs.PERSONAL || 0)), esc(K.tf('Collections: %d', h.collections))) + metric('Approvals', esc(n(h.approvals)), esc(K.tf('Review comments: %d', h.reviewComments))) + '</div>'
        + table('ps-table--tpl-use', [['Template used'], ['Designs', 1]], templates, ['No design yet', 'Template usage appears with the first design.']))
      + panel('Design agents', '<p class="ps-p">' + esc(K.tf('Analyses the runtime ran in the last %d days.', g.windowDays)) + ' '
        + esc(g.averageMs === null ? T('No analysis has completed yet.') : K.tf('Average duration: %d ms.', g.averageMs)) + '</p>'
        + table('ps-table--agents', [['Agent'], ['Completed', 1], ['Failed', 1]], agentRows, ['', ''])
        + '<div class="ds-grid ds-grid--3 ps-metrics">' + metric('Ready to print', esc(n(g.validation.verdicts.ready)), esc(T('Print validation verdicts')))
        + metric('With warnings', esc(n(g.validation.verdicts.warnings)), esc(K.tf('Warnings in all: %d', g.validation.warnings)))
        + metric('Blocked', esc(n(g.validation.verdicts.blocked)), esc(K.tf('Blockers in all: %d', g.validation.blockers))) + '</div>');
  }

  // ── AI & governance ───────────────────────────────────────────────────────
  function agentsPanel() {
    var ag = R.ag;
    if (!ag || !ag.registry || !Array.isArray(ag.agents)) return K.emptyState('The agent registry could not be read', T('The AI Agents Operations Room answers this; open it to see why.'));
    var design = ag.agents.filter(function (x) { return x.domain === 'DESIGN'; });
    var rows = design.map(function (x) {
      return '<tr><td>' + esc(T(x.title)) + '<div class="ds-sub">' + K.code(x.id + ' ' + x.version) + '</div></td><td>' + K.code(x.lifecycle) + '</td><td>' + K.code(x.autonomyCeiling) + '</td>'
        + '<td>' + K.code(x.supervisor) + '</td><td class="ds-num">' + esc(n(x.tools)) + '</td><td>' + K.code(x.dataCeiling) + '</td></tr>';
    });
    return '<p class="ps-p">' + esc(K.tf('Agents registered on the platform: %d', ag.registry.agents)) + ' ' + esc(K.tf('Design agents: %d', design.length)) + '</p>'
      + table('ps-table--ag', [['Agent'], ['Lifecycle'], ['Autonomy ceiling'], ['Supervisor'], ['Tools', 1], ['Data']], rows, ['No design agent is registered', 'Design agents join the registry as reviewed manifests.'])
      + '<p class="ps-p">' + esc(T('They read a club’s own designs and write a report; none may order, pay, message or contact a supplier. The emergency stop for every agent is the Operations Room’s; Design agents in Workspaces stops them per club or platform-wide.')) + '</p>'
      + (ag.killSwitch && ag.killSwitch.engaged ? K.chip('crit', T('Kill switch engaged'), '', 'ds-chip--sm') : '');
  }
  function governanceTab(o) {
    var g = o.governance;
    var act0 = o.activity.map(function (x) {
      return '<tr><td>' + K.code(x.action) + '</td><td>' + esc(T(SCOPE_LABEL[x.scope] || x.scope)) + '</td><td class="ds-num"><bdi dir="ltr">' + esc(String(x.at).replace('T', ' ').slice(0, 16)) + '</bdi></td></tr>';
    });
    var tables = g.tenantTables.map(function (t) { return '<tr><td>' + K.code(t.table) + '</td><td>' + yes(t.protected, 'Protected', 'Not protected') + '</td><td class="ds-num">' + esc(n(t.policies)) + '</td></tr>'; });
    var guards = g.guards.map(function (x) { return '<tr><td>' + K.code(x.name) + '</td><td>' + yes(x.present, 'Present', 'Missing') + '</td></tr>'; });
    return panel('AI agents', agentsPanel() + '<div class="ps-actions">' + goBtn('Open the AI Agents Operations Room', 'page', 'agents-room') + goBtn('Open analytics', 'tab', 'analytics') + '</div>')
      + panel('Recent activity', table('ps-table--act', [['Action'], ['Workspace'], ['When', 1]], act0, ['Nothing recorded yet', 'Design, manufacturing and commercial actions appear here as they are audited.']))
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
    if (R.tab === 'workspaces') return workspacesTab();
    if (R.tab === 'catalogue') return catalogueTab(R.ov);
    if (R.tab === 'making') return makingTab(R.ov);
    if (R.tab === 'commercial') return commercialTab(R.ov);
    if (R.tab === 'analytics') return analyticsTab();
    if (R.tab === 'governance') return governanceTab(R.ov);
    return overviewTab(R.ov);
  }
  function paintBody(keep) {
    var body = R.slot.querySelector('#ps-panel');
    if (!body) return;
    var y = body.scrollTop;
    body.innerHTML = bodyHtml();
    body.setAttribute('aria-labelledby', 'ps-tab-' + R.tab);
    body.scrollTop = keep || R.keep ? y : 0;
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

  // ── loading ───────────────────────────────────────────────────────────────
  function soft(p) { return p.catch(function () { return null; }); }
  function load() {
    R.error = null;
    var seq = ++R.seq;
    return Promise.all([
      K.api('/system/product-design/overview'), K.api(rolloutPath()),
      soft(K.api('/system/agents')), soft(K.api('/system/product-design/analytics')),
      soft(K.api('/system/product-design/catalogue/materials')), soft(K.api('/system/product-design/catalogue/products')),
    ]).then(function (rs) {
      if (!R || seq !== R.seq) return;
      var miss = OVERVIEW_FIELDS.filter(function (f) { return !rs[0] || rs[0][f] == null; });
      if (miss.length) R.error = K.contractError('/system/product-design/overview', miss);
      else if (!rs[1] || !rs[1].keys || !rs[1].clubs) R.error = K.contractError('/system/product-design/rollout', ['keys', 'clubs']);
      else { R.ov = rs[0]; R.ro = rs[1]; R.ag = rs[2]; R.an = rs[3]; R.mats = rs[4] ? rs[4].materials : []; R.prods = rs[5] ? rs[5].products : []; }
      R.keep = true; paintBody();
    }).catch(function (e) {
      if (!R || seq !== R.seq) return;
      R.error = e && e.message ? e.message : T('The platform could not be reached.');
      paintBody();
    });
  }
  function rolloutPath() { return '/system/product-design/rollout?limit=' + PAGE + '&offset=' + R.ws.offset + (R.ws.q ? '&q=' + q(R.ws.q) : ''); }
  function loadPage() {
    var ws = R.ws, seq = ++R.wseq;
    ws.loading = true; paintBody(true);
    var p = ws.kind === 'club' ? K.api(rolloutPath()) : K.api('/system/product-design/workspaces?kind=creator&limit=' + PAGE + '&offset=' + ws.offset + (ws.q ? '&q=' + q(ws.q) : ''));
    p.then(function (d) {
      if (!R || seq !== R.wseq) return;
      if (ws.kind === 'club') R.ro = d; else { ws.rows = d.workspaces; ws.total = d.total; }
      ws.loading = false; paintBody(true);
    }, function () { if (!R || seq !== R.wseq) return; ws.loading = false; say(T('The platform could not be reached.')); paintBody(true); });
  }
  function openWorkspace(kind, id) {
    R.detail = { kind: kind, id: id, data: null }; paintBody(true);
    K.api('/system/product-design/workspaces/' + kind + '/' + q(id)).then(function (d) {
      if (!R || !R.detail || R.detail.id !== id) return;
      R.detail.data = d; paintBody(true);
      var h = R.slot.querySelector('.ps-detail-head h3'); if (h) { h.setAttribute('tabindex', '-1'); h.focus({ preventScroll: false }); }
    }, function () { say(T('The workspace could not be read.')); });
  }
  function reloadCatalogue() {
    return Promise.all([K.api('/system/product-design/catalogue/materials'), K.api('/system/product-design/catalogue/products')]).then(function (rs) {
      if (!R) return; R.mats = rs[0].materials; R.prods = rs[1].products; paintBody(true);
    });
  }

  // ── changes ───────────────────────────────────────────────────────────────
  function changeRelease(sel) {
    var clubId = sel.getAttribute('data-ps-club'), key = sel.getAttribute('data-ps-key'), value = sel.value;
    if (KEYS.indexOf(key) < 0 || !SETTING_LABEL[value]) return;
    var club = (R.ro.clubs || []).filter(function (c) { return c.id === clubId; })[0];
    if (!club) return;
    var body = {}; body[key] = value;
    R.busy[clubId + ':' + key] = true; sel.disabled = true; sel.setAttribute('aria-busy', 'true');
    send('/system/product-design/rollout/' + clubId, body).then(function (r) {
      if (!R || !R.slot) return;
      delete R.busy[clubId + ':' + key];
      if (r.ok && r.data && r.data.club) { club.settings = r.data.club.settings; club.effective = r.data.club.effective; say(T('Saved. The change is in the audit log.')); }
      else say(T('The change was not saved. Nothing was changed.'));
      // Only this club's row is redrawn: nothing else on the page moves.
      var cid = window.CSS && CSS.escape ? CSS.escape(clubId) : clubId;
      var row = R.slot.querySelector('tr[data-ps-row="' + cid + '"]');
      if (row) {
        var tmp = document.createElement('tbody'); tmp.innerHTML = clubRow(club);
        row.parentNode.replaceChild(tmp.firstChild, row);
        var again = R.slot.querySelector('select[data-ps-club="' + cid + '"][data-ps-key="' + key + '"]'); if (again) again.focus();
      }
    });
  }
  function changeDefault(sel) {
    var key = sel.getAttribute('data-ps-default');
    if (KEYS.indexOf(key) < 0) return;
    R.busy['default:' + key] = true; sel.disabled = true;
    send('/system/product-design/rollout-defaults/' + key, { enabled: sel.value === 'on' }).then(function (r) {
      if (!R) return;
      delete R.busy['default:' + key];
      if (r.ok && r.data && r.data.keys) { R.ro.keys = r.data.keys; say(T('Saved. The change is in the audit log.')); loadPage(); }
      else { say(T('The change was not saved. Nothing was changed.')); paintBody(true); }
    });
  }
  function saved(r) { say(r.ok ? T('Saved. The change is in the audit log.') : (r.message ? T('The change was not saved.') + ' ' + r.message : T('The change was not saved. Nothing was changed.'))); return r.ok; }
  function submitProduct(f) {
    var v = formValues(f), key = f.getAttribute('data-ps-template'), cur = String(v.currency || '').trim().toUpperCase();
    var price = toMinor(v.price, cur), min = String(v.min || '').trim();
    if (Number.isNaN(price) || (min && !/^\d+$/.test(min)) || (price !== null && !/^[A-Z]{3}$/.test(cur))) { say(T('Check the price, the currency and the minimum quantity.')); return; }
    send('/system/product-design/catalogue/products/' + key, { enabled: v.enabled === 'true', sizes: list(v.sizes), materialKeys: v.materials || [],
      basePriceMinor: price, currency: price === null ? null : cur, minQuantity: min ? Number(min) : null }).then(function (r) { if (saved(r)) { R.editProd = null; reloadCatalogue(); } });
  }
  function submitMaterial(f) {
    var v = formValues(f), cur = String(v.currency || '').trim().toUpperCase(), cost = toMinor(v.cost, cur), w = String(v.weightGsm || '').trim();
    if (Number.isNaN(cost) || (w && !/^\d+$/.test(w)) || (cost !== null && !/^[A-Z]{3}$/.test(cur))) { say(T('Check the weight, the cost and the currency.')); return; }
    var flags = v.flags || [];
    send('/system/product-design/catalogue/materials/' + String(v.key || '').trim(), { name: String(v.name || '').trim(), category: v.category, composition: String(v.composition || '').trim() || null,
      weightGsm: w ? Number(w) : null, forms: v.forms || [], printMethods: v.printMethods || [], properties: list(v.properties), unitCostMinor: cost, currency: cost === null ? null : cur,
      active: flags.indexOf('active') !== -1, synthetic: flags.indexOf('synthetic') !== -1 }).then(function (r) { if (saved(r)) { R.editMat = null; reloadCatalogue(); } });
  }
  function submitOverride(f) {
    if (!R.detail || !R.detail.data) return;
    var v = formValues(f), key = f.getAttribute('data-ps-template'), d = R.detail;
    var p = d.data.catalogue.products.filter(function (x) { return x.key === key; })[0], price = toMinor(v.price, (p && p.currency) || 'EUR');
    if (Number.isNaN(price)) { say(T('Check the price.')); return; }
    send('/system/product-design/workspaces/' + d.kind + '/' + d.id + '/overrides/' + key, { enabled: v.enabled === '' ? null : v.enabled === 'true', basePriceMinor: price })
      .then(function (r) { if (saved(r)) openWorkspace(d.kind, d.id); });
  }

  function go(btn) {
    var kind = btn.getAttribute('data-ps-go'), tab = btn.getAttribute('data-ps-tab-go') || '';
    if (kind === 'tab') { selectTab(tab, true); return; }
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
    if (b) { go(b); return; }
    var a = t.closest('[data-ps-act]');
    if (!a || a.disabled || a.type === 'submit') return;
    var x = a.getAttribute('data-ps-act');
    if (x === 'ws-kind') { R.ws.kind = a.getAttribute('data-ps-kind') === 'creator' ? 'creator' : 'club'; R.ws.offset = 0; R.detail = null; loadPage(); }
    else if (x === 'page-prev') { R.ws.offset = Math.max(0, R.ws.offset - PAGE); loadPage(); }
    else if (x === 'page-next') { R.ws.offset += PAGE; loadPage(); }
    else if (x === 'open-ws') openWorkspace(a.getAttribute('data-ps-kind'), a.getAttribute('data-ps-id'));
    else if (x === 'close-ws') { R.detail = null; paintBody(true); }
    else if (x === 'prod-edit') { R.editProd = a.getAttribute('data-ps-template'); paintBody(true); }
    else if (x === 'prod-cancel') { R.editProd = null; paintBody(true); }
    else if (x === 'mat-new') { R.editMat = { key: '', name: '', category: 'FABRIC', forms: [], printMethods: [], properties: [], active: true, synthetic: false }; paintBody(true); }
    else if (x === 'mat-edit') { var m = (R.mats || []).filter(function (y) { return y.key === a.getAttribute('data-ps-key'); })[0]; if (m) { R.editMat = Object.assign({ existing: true }, m); paintBody(true); } }
    else if (x === 'mat-cancel') { R.editMat = null; paintBody(true); }
  }
  function onChange(ev) {
    var s = ev.target;
    if (!s || !s.matches) return;
    if (s.matches('select[data-ps-key]')) changeRelease(s);
    else if (s.matches('select[data-ps-default]')) changeDefault(s);
  }
  function onSubmit(ev) {
    var f = ev.target;
    if (!f || !f.getAttribute) return;
    var k = f.getAttribute('data-ps-form');
    if (!k) return;
    ev.preventDefault();
    if (k === 'search') { R.ws.q = String(formValues(f).q || '').trim().slice(0, 80); R.ws.offset = 0; loadPage(); }
    else if (k === 'product') submitProduct(f);
    else if (k === 'material') submitMaterial(f);
    else if (k === 'override') submitOverride(f);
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
    R = { slot: slot, tab: keepTab || 'overview', ov: null, ro: null, ag: null, an: null, mats: null, prods: null, error: null, busy: {}, seq: 0, wseq: 0, keep: false,
      ws: { kind: 'club', q: '', offset: 0, total: 0, rows: [], loading: false }, detail: null, editMat: null, editProd: null };
    slot.addEventListener('click', onClick);
    slot.addEventListener('change', onChange);
    slot.addEventListener('submit', onSubmit);
    slot.addEventListener('keydown', onKey);
    paint();
    load();
  }
  function unmount() {
    if (!R) return;
    R.slot.removeEventListener('click', onClick);
    R.slot.removeEventListener('change', onChange);
    R.slot.removeEventListener('submit', onSubmit);
    R.slot.removeEventListener('keydown', onKey);
    R.seq++;
    R = { tab: R.tab };
  }
  function reset() { R = null; }

  window.FamilistaDesignProductAdmin = { mount: mount, unmount: unmount, reset: reset };
})();
