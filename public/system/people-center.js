// Familista SYSTEM — People & Access, the Platform Owner's identity and access center
// ─────────────────────────────────────────────────────────────────────────────
// Eight tabs over one API (/system/people-access/*): Overview, Users, Club
// Presidents, Platform Admins, Roles & Permissions, Access Policies, Security
// Audit and Active Sessions. Every figure is a count or a row the server read;
// a value the platform does not keep is "—", and every list has an empty state.
//
// HOW IT LIVES INSIDE SYSTEM
//
// SYSTEM repaints its whole host on navigation, so this panel keeps its own
// DOM and is re-attached to `#pc-host` on every paint (window.pcMount), the way
// Live Data Flow is. A repaint of SYSTEM therefore never throws away a filter,
// a page or a scroll position here; a repaint here touches only the region
// that changed — the tab body, the drawer, or the status line.
//
// Text is English in the markup and translated by SYSTEM's own catalogue
// (window.sySyncTranslate / window.syT), so it speaks the five SYSTEM
// languages. Names, emails, club names and reasons are data-user-content.
// Every question is window.famDialog; every change asks for a reason, which
// the server records.
(function () {
  'use strict';

  var root = null;
  var lang = null;
  var PC = {
    tab: 'overview',
    data: {},
    q: {
      users: { page: 1, pageSize: 25, search: '', status: '', kind: '', sort: 'created', dir: 'desc' },
      sessions: { page: 1, pageSize: 25, search: '' },
      presidents: { page: 1, pageSize: 20, search: '', state: '' },
      history: { page: 1, pageSize: 25 },
      audit: { page: 1, pageSize: 25, source: '', outcome: '', search: '', from: '', to: '' },
    },
    detail: null,
    inspect: { result: null, error: null },
    status: '',
  };

  var TABS = [
    ['overview', 'Overview'], ['users', 'Users'], ['presidents', 'Club Presidents'], ['admins', 'Platform Admins'],
    ['roles', 'Roles & Permissions'], ['policies', 'Access Policies'], ['audit', 'Security Audit'], ['sessions', 'Active Sessions'],
  ];

  var ROLE_LABEL = {
    CLUB_OWNER: 'President', CLUB_ADMIN: 'Club administrator', HEAD_COACH: 'Head coach', ASSISTANT_COACH: 'Assistant coach',
    ANALYST: 'Analyst', MEDICAL_STAFF: 'Medical staff', PHYSIO: 'Physiotherapist', SCOUT: 'Scout', FINANCE_MANAGER: 'Finance manager',
    PARENT: 'Parent', PLAYER: 'Player', DEVICE: 'Device', GOALKEEPING_COACH: 'Goalkeeping coach', FITNESS_COACH: 'Fitness coach',
    TECHNICAL_COACH: 'Technical coach', TACTICAL_COACH: 'Tactical coach', YOUTH_COACH: 'Youth coach', PERFORMANCE_COACH: 'Performance coach',
    SUPER_ADMIN: 'Platform Owner', MANAGER: 'Manager', COACH: 'Coach',
    PLATFORM_OWNER: 'Platform Owner', PLATFORM_ADMIN: 'Platform administrator', PLATFORM_SUPPORT: 'Platform support',
    PLATFORM_BILLING: 'Platform billing', PLATFORM_READ_ONLY: 'Platform read-only',
  };
  var MEMBERSHIP_ACTION = {
    GRANT: 'Granted', REVOKE: 'Removed', ROLE_CHANGED: 'Role changed', TEAM_CHANGED: 'Team changed', REACTIVATE: 'Restored',
    CONTEXT_SWITCH: 'Switched club', SUSPEND: 'Suspended', UNSUSPEND: 'Restored', INVITED: 'Invited', INVITE_ACCEPTED: 'Invitation accepted',
    INVITE_REVOKED: 'Invitation withdrawn', INVITE_RESENT: 'Invitation resent',
  };

  var LIFECYCLE = { PENDING_SETUP: 'Being set up', PRESIDENT_INVITED: 'President invited', ACTIVE: 'Active', DEACTIVATED: 'Deactivated', ARCHIVED: 'Archived' };
  var SEVERITY = { INFO: 'Information', WARN: 'Warning', CRITICAL: 'Critical' };

  // ── helpers ────────────────────────────────────────────────────────────────
  function T(s) { try { return typeof window.syT === 'function' ? window.syT(s) : s; } catch (_) { return s; } }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function api(path, opts) { return window.syApi('/system/people-access' + path, opts); }
  function post(path, body) { return api(path, { method: 'POST', body: JSON.stringify(body || {}) }); }
  function qs(o) {
    var out = [];
    Object.keys(o).forEach(function (k) { if (o[k] !== '' && o[k] != null) out.push(encodeURIComponent(k) + '=' + encodeURIComponent(o[k])); });
    return out.length ? '?' + out.join('&') : '';
  }
  function locale() { var l = typeof window.syLang === 'function' ? window.syLang() : 'en'; return l === 'en' ? 'en-GB' : l === 'ar' ? 'ar-u-nu-latn' : l; }
  function when(v) {
    if (!v) return '<span class="pc-dim">—</span>';
    var d = new Date(v);
    if (isNaN(d.getTime())) return '<span class="pc-dim">—</span>';
    return '<time data-no-i18n datetime="' + esc(d.toISOString()) + '">'
      + esc(d.toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' })) + '</time>';
  }
  function num(n) { return n == null ? '—' : esc(Number(n).toLocaleString('en-GB')); }
  function role(r) { return r ? esc(ROLE_LABEL[r] || r) : '—'; }
  function person(name, email) {
    return '<span class="pc-person"><b data-user-content>' + esc(name || '—') + '</b>'
      + (email ? '<span data-user-content>' + esc(email) + '</span>' : '') + '</span>';
  }
  function chip(text, kind) { return '<span class="sy-chip sy-chip--' + kind + '">' + esc(text) + '</span>'; }
  function statusChip(s) { return s === 'ACTIVE' ? chip('Active', 'live') : s === 'SUSPENDED' ? chip('Suspended', 'critical') : chip(s || '—', 'none'); }
  function arrow(g) { return typeof window.famDirArrow === 'function' ? window.famDirArrow(g) : '<span class="fam-dir-ic" aria-hidden="true">' + g + '</span>'; }
  function empty(title, detail) {
    return '<div class="sy-empty pc-empty"><b>' + esc(title) + '</b><span>' + esc(detail) + '</span></div>';
  }
  function skeleton(rows) {
    var out = '<div class="pc-skel" aria-hidden="true">';
    for (var i = 0; i < (rows || 6); i++) out += '<div class="sy-skel pc-skel-row"></div>';
    return out + '</div>';
  }
  function translate(el) { try { if (typeof window.sySyncTranslate === 'function') window.sySyncTranslate(el); } catch (_) {} }
  function pager(d, key) {
    if (!d || !d.total) return '';
    var from = (d.page - 1) * d.pageSize + 1;
    var to = Math.min(d.total, d.page * d.pageSize);
    var last = Math.max(1, Math.ceil(d.total / d.pageSize));
    return '<nav class="pc-pager" aria-label="Pages">'
      + '<span>' + 'Showing ' + from + '–' + to + ' of ' + d.total + '</span>'
      + '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-page="' + key + ':-1"' + (d.page <= 1 ? ' disabled' : '') + '>'
      + arrow('←') + ' Previous</button>'
      + '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-page="' + key + ':1"' + (d.page >= last ? ' disabled' : '') + '>'
      + 'Next ' + arrow('→') + '</button></nav>';
  }
  function select(id, label, value, options) {
    return '<label class="pc-select"><span>' + esc(label) + '</span><select id="' + id + '" data-pc-filter="' + id + '">'
      + options.map(function (o) {
        return '<option value="' + esc(o[0]) + '"' + (String(value) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
      }).join('') + '</select></label>';
  }
  function search(id, label, value) {
    return '<label class="pc-search sy-search"><span class="sy-search-ic" aria-hidden="true">⌕</span>'
      + '<input id="' + id + '" type="search" data-pc-search="' + id + '" value="' + esc(value) + '" placeholder="' + esc(label) + '" aria-label="' + esc(label) + '" autocomplete="off"></label>';
  }
  function panel(title, aside, body, cls) {
    return '<section class="sy-panel pc-panel' + (cls ? ' ' + cls : '') + '"><div class="sy-panel-h"><h2>' + esc(title) + '</h2>'
      + (aside ? '<span>' + aside + '</span>' : '') + '</div>' + body + '</section>';
  }

  // ── dialogs ────────────────────────────────────────────────────────────────
  function ask(o) {
    if (!window.famDialog) return Promise.resolve(null);
    var fields = (o.fields || []).map(function (f) {
      return Object.assign({}, f, { label: T(f.label), options: f.options && f.options.map(function (p) { return p[2] ? p : [p[0], T(p[1])]; }) });
    });
    if (o.reason !== false) fields.push({ name: 'reason', label: T('Reason (recorded in the audit)'), type: 'textarea', required: true });
    return window.famDialog.form({
      title: T(o.title), message: o.message ? T(o.message) : undefined, fields: fields,
      submitLabel: T(o.submit || o.title), danger: !!o.danger,
    });
  }
  function failed(e) {
    var msg = (e && e.message) || '';
    if (window.famDialog) window.famDialog.alert({ title: T('The action did not complete'), message: T(msg) });
  }
  function done(message) {
    PC.status = message;
    var live = root && root.querySelector('.pc-live');
    if (live) { live.textContent = T(message); }
  }

  // ── data ───────────────────────────────────────────────────────────────────
  var loaders = {
    overview: function () { return api('/overview'); },
    users: function () { return api('/users' + qs(PC.q.users)); },
    presidents: function () {
      return Promise.all([api('/presidents' + qs(PC.q.presidents)), api('/presidents/history' + qs(PC.q.history))])
        .then(function (r) { return { list: r[0], history: r[1] }; });
    },
    admins: function () { return api('/platform-admins'); },
    roles: function () { return api('/roles'); },
    policies: function () { return api('/policies'); },
    audit: function () { return api('/audit' + qs(PC.q.audit)); },
    sessions: function () { return api('/sessions' + qs(PC.q.sessions)); },
  };
  var seq = 0;
  function load(tab) {
    var mine = ++seq;
    PC.data[tab] = { loading: true, value: PC.data[tab] && PC.data[tab].value };
    paintBody();
    return loaders[tab]().then(function (v) {
      if (mine !== seq && tab === PC.tab) return;
      PC.data[tab] = { value: v };
    }, function (e) {
      PC.data[tab] = { error: (e && e.message) || 'The request failed' };
    }).then(function () { if (tab === PC.tab) paintBody(); });
  }
  function refresh() { return load(PC.tab); }

  // ── tab bodies ─────────────────────────────────────────────────────────────
  function kpi(label, value, go, tone, sub) {
    var inner = '<span class="pc-kpi-l">' + esc(label) + '</span><b class="pc-kpi-v' + (tone ? ' pc-kpi-v--' + tone : '') + '">' + value + '</b>'
      + (sub ? '<span class="pc-kpi-s">' + esc(sub) + '</span>' : '');
    return go
      ? '<button class="pc-kpi" type="button" data-pc-go="' + esc(go) + '">' + inner + '</button>'
      : '<div class="pc-kpi">' + inner + '</div>';
  }
  function overviewHtml(v) {
    var u = v.users, p = v.presidents, a = v.platformAdmins, s = v.sessions, au = v.audit;
    return '<div class="pc-kpis">'
      + kpi('Accounts', num(u.total), 'users:')
      + kpi('Active', num(u.active), 'users:status=active')
      + kpi('Suspended', num(u.suspended), 'users:status=suspended', u.suspended ? 'warn' : '')
      + kpi('Signed in this week', num(u.signedInThisWeek))
      + kpi('Without a club', num(u.withoutClub), 'users:kind=no-club')
      + '</div>'
      + '<div class="pc-kpis">'
      + kpi('Clubs with a president', num(p.seated), 'presidents:state=seated')
      + kpi('Clubs without a president', num(p.vacant), 'presidents:state=vacant', p.vacant ? 'warn' : '')
      + kpi('Presidential invitations pending', num(p.pendingInvitations), 'presidents:state=pending')
      + kpi('Active platform administrators', num(a.active), 'admins:', '', a.total + ' assignments in all')
      + kpi('Active sessions', num(s.active), 'sessions:', '', s.accounts + ' accounts signed in')
      + '</div>'
      + '<div class="sy-grid sy-grid--2">'
      + panel('Security activity', 'from the audit',
        '<dl class="pc-dl"><div><dt>Platform audit events, last 24 hours</dt><dd>' + num(au.last24h) + '</dd></div>'
        + '<div><dt>Refused operations, last 7 days</dt><dd>' + num(au.rejectedThisWeek) + '</dd></div>'
        + '<div><dt>Membership changes, last 7 days</dt><dd>' + num(au.membershipChangesThisWeek) + '</dd></div>'
        + '<div><dt>Access policy changes</dt><dd>' + num(v.policies.changes) + '</dd></div></dl>'
        + '<div class="sy-row-btns"><button class="sy-btn sy-btn--sm" type="button" data-pc-go="audit:">Open the security audit</button></div>')
      + panel('Recent refusals', 'what was tried and stopped',
        v.recentRejected.length
          ? '<ul class="pc-list">' + v.recentRejected.map(function (r) {
            return '<li><code data-no-i18n>' + esc(r.action) + '</code><span>' + esc(r.message || '—') + '</span>' + when(r.at) + '</li>';
          }).join('') + '</ul>'
          : empty('Nothing has been refused', 'A refused change to an account, a role or a policy appears here with who tried it.'))
      + '</div>'
      + (a.byRole.length
        ? panel('Platform roles held', '', '<div class="pc-chips">' + a.byRole.map(function (r) {
          return '<span class="pc-tag">' + role(r.role) + ' <b data-no-i18n>' + num(r.count) + '</b></span>';
        }).join('') + '</div>')
        : '');
  }

  function usersHtml(v) {
    var q = PC.q.users;
    var bar = '<div class="pc-toolbar">'
      + search('pc-u-search', 'Search name or email', q.search)
      + select('pc-u-status', 'Status', q.status, [['', 'All accounts'], ['active', 'Active'], ['suspended', 'Suspended']])
      + select('pc-u-kind', 'Show', q.kind, [['', 'Everyone'], ['presidents', 'Club presidents'], ['platform', 'Platform staff'], ['no-club', 'Without a club']])
      + select('pc-u-sort', 'Sort by', q.sort + ':' + q.dir, [['created:desc', 'Newest first'], ['created:asc', 'Oldest first'], ['lastLogin:desc', 'Last sign-in'], ['name:asc', 'Name'], ['email:asc', 'Email']])
      + '</div>';
    if (!v) return bar + skeleton(8);
    var rows = v.rows.length
      ? '<div tabindex="0" class="sy-table-wrap"><table class="sy-table pc-table"><thead><tr><th>Person</th><th>Account</th><th>Status</th><th>Clubs and roles</th><th>Sessions</th><th>Last sign-in</th></tr></thead><tbody>'
        + v.rows.map(function (r) {
          var clubs = r.clubs.length
            ? r.clubs.map(function (c) {
              return '<span class="pc-tag' + (c.active ? '' : ' pc-tag--off') + '"><span data-user-content>' + esc(c.clubName || '—') + '</span> · <span>' + role(c.role) + '</span></span>';
            }).join('') + (r.clubCount > r.clubs.length ? '<span class="pc-dim">+' + (r.clubCount - r.clubs.length) + '</span>' : '')
            : '<span class="pc-dim">No club</span>';
          return '<tr><td><button class="pc-link" type="button" data-pc-user="' + esc(r.id) + '">' + person(r.name, r.email) + '</button></td>'
            + '<td>' + role(r.accountRole) + (r.platformRole && !r.isOwner ? '<br><span class="pc-dim">' + role(r.platformRole) + '</span>' : '')
            + (r.isOwner ? '<br>' + chip('Owner', 'protected') : '') + '</td>'
            + '<td>' + statusChip(r.status) + '</td><td><div class="pc-chips">' + clubs + '</div></td>'
            + '<td data-no-i18n>' + num(r.activeSessions) + '</td><td>' + when(r.lastLoginAt) + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : empty('No account matches', 'Change the search or the filters to see more accounts.');
    return bar + panel('Accounts', num(v.total) + ' matching', rows + pager(v, 'users'));
  }

  function presidentsHtml(v) {
    var q = PC.q.presidents;
    var bar = '<div class="pc-toolbar">' + search('pc-p-search', 'Search clubs', q.search)
      + select('pc-p-state', 'Show', q.state, [['', 'All clubs'], ['seated', 'With a president'], ['vacant', 'Without a president'], ['pending', 'Invitation pending']])
      + '</div>';
    if (!v) return bar + skeleton(6);
    var L = v.list;
    var rows = L.rows.length
      ? '<div tabindex="0" class="sy-table-wrap"><table class="sy-table pc-table"><thead><tr><th>Club</th><th>State</th><th>President</th><th>Pending invitations</th><th>Actions</th></tr></thead><tbody>'
        + L.rows.map(function (c) {
          var pres = c.presidents.length
            ? c.presidents.map(function (p) {
              return '<div class="pc-cellrow">' + person(p.name, p.email) + (p.status !== 'ACTIVE' || !p.accountActive ? chip('Suspended', 'critical') : '') + '</div>';
            }).join('')
            : '<span class="pc-dim">None</span>';
          var inv = c.invitations.length
            ? c.invitations.map(function (i) {
              return '<div class="pc-cellrow"><span data-user-content>' + esc(i.email) + '</span>'
                + (i.expired ? chip('Expired', 'partial') : '<span class="pc-dim">until ' + when(i.expiresAt) + '</span>')
                + '<span class="pc-btns"><button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-inv-resend="' + esc(i.id) + '">Resend</button>'
                + '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-inv-revoke="' + esc(i.id) + '">Withdraw</button></span></div>';
            }).join('')
            : '<span class="pc-dim">None</span>';
          var seated = c.presidents.some(function (p) { return p.status === 'ACTIVE'; });
          var acts = seated
            ? '<button class="sy-btn sy-btn--sm" type="button" data-pc-replace="' + esc(c.clubId) + '">Replace</button>'
              + '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-appoint="' + esc(c.clubId) + '">Add a president</button>'
              + '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-invite="' + esc(c.clubId) + '">Invite a successor</button>'
            : '<button class="sy-btn sy-btn--sm" type="button" data-pc-appoint="' + esc(c.clubId) + '">Appoint</button>'
              + '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-sy-go="clubs">Invite from Club Management</button>';
          var state = c.state === 'SEATED' ? chip('Seated', 'live') : c.state === 'PENDING' ? chip('Pending', 'partial') : chip('Vacant', 'critical');
          return '<tr><td><b data-user-content>' + esc(c.clubName) + '</b>' + (c.lifecycle !== 'ACTIVE' ? '<br><span class="pc-dim">' + esc(LIFECYCLE[c.lifecycle] || c.lifecycle) + '</span>' : '') + '</td>'
            + '<td>' + state + '</td><td>' + pres + '</td><td>' + inv + '</td><td><div class="pc-btns">' + acts + '</div></td></tr>';
        }).join('') + '</tbody></table></div>'
      : empty('No club matches', 'Change the search or the filter.');
    var H = v.history;
    var hist = H.rows.length
      ? '<div tabindex="0" class="sy-table-wrap"><table class="sy-table pc-table"><thead><tr><th>When</th><th>Club</th><th>What</th><th>Who</th><th>By</th><th>Reason</th></tr></thead><tbody>'
        + H.rows.map(function (h) {
          var what = esc(MEMBERSHIP_ACTION[h.action] || h.action) + (h.change.from || h.change.to
            ? ' <span class="pc-dim">' + role(h.change.from) + ' ' + arrow('→') + ' ' + role(h.change.to) + '</span>' : '');
          return '<tr><td>' + when(h.at) + '</td><td data-user-content>' + esc(h.clubName || '—') + '</td><td>' + what + '</td>'
            + '<td data-user-content>' + esc(h.subject ? h.subject.name : h.invitedEmail || '—') + '</td>'
            + '<td data-user-content>' + esc(h.actor ? h.actor.name : '—') + '</td><td data-user-content>' + esc(h.reason || '—') + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : empty('No presidential change is recorded', 'Appointments, replacements and invitations of presidents appear here.');
    return bar
      + panel('Club presidents', num(L.counts.vacant) + ' without a president · ' + num(L.counts.pending) + ' invitations pending', rows + pager(L, 'presidents'))
      + panel('Appointment history', num(H.total) + ' recorded', hist + pager(H, 'history'))
      + '<p class="sy-note">A club’s lifecycle — deactivate, archive, delete — stays in Club Management.</p>';
  }

  function adminsHtml(v) {
    if (!v) return skeleton(6);
    var head = '<div class="pc-callout"><b>Owner authority is not delegated.</b>'
      + '<span>The Platform Owner is the platform account role or an active Owner assignment. A scoped platform role holds only the capabilities shown under Roles & Permissions, and never reaches SYSTEM.</span></div>';
    var rows = v.admins.length
      ? '<div tabindex="0" class="sy-table-wrap"><table class="sy-table pc-table"><thead><tr><th>Person</th><th>Platform role</th><th>Status</th><th>Two-step sign-in</th><th>Appointed</th><th>Last seen</th><th>Actions</th></tr></thead><tbody>'
        + v.admins.map(function (a) {
          var acts = a.isOwnerAssignment
            ? '<span class="pc-protected">Protected · Owner authority</span>'
            : a.isSelf
              ? '<span class="pc-protected">Your own assignment</span>'
              : '<div class="pc-btns"><button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-admin-role="' + esc(a.id) + '" data-pc-current="' + esc(a.role) + '">Change role</button>'
                + (a.isActive
                  ? '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-admin-suspend="' + esc(a.id) + '">Suspend</button>'
                  : '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-admin-reactivate="' + esc(a.id) + '">Reactivate</button>')
                + '<button class="sy-btn sy-btn--danger sy-btn--sm" type="button" data-pc-admin-revoke="' + esc(a.id) + '">Remove</button></div>';
          return '<tr><td><button class="pc-link" type="button" data-pc-user="' + esc(a.user.id) + '">' + person(a.user.name, a.user.email) + '</button></td>'
            + '<td>' + role(a.role) + '</td><td>' + statusChip(a.isActive ? 'ACTIVE' : 'SUSPENDED') + '</td>'
            + '<td>' + (a.mfaEnforced ? 'Required' : 'Not required') + '</td><td>' + when(a.createdAt) + '</td><td>' + when(a.lastSeenAt) + '</td><td>' + acts + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : empty('No platform assignment exists', 'Appoint an existing account to a scoped platform role.');
    var act = v.activity.length
      ? '<ul class="pc-list">' + v.activity.map(function (a) {
        return '<li><code data-no-i18n>' + esc(a.action) + '</code>' + (a.result === 'REJECTED' ? chip('Refused', 'critical') : '')
          + '<span>' + (a.role.from || a.role.to ? role(a.role.from) + ' ' + arrow('→') + ' ' + role(a.role.to) : esc(a.message || '')) + '</span>' + when(a.at) + '</li>';
      }).join('') + '</ul>'
      : empty('No administrator activity yet', 'Appointments, role changes, suspensions and refusals appear here.');
    return head
      + panel('Platform administrators', num(v.admins.length) + ' assignments · ' + num(v.ownersByAccountRole) + ' Owner accounts by account role',
        '<div class="sy-row-btns pc-top-btns"><button class="sy-btn" type="button" data-pc-admin-appoint>Appoint an administrator</button></div>' + rows)
      + panel('Activity', 'latest 50', act);
  }

  function rolesHtml(v) {
    if (!v) return skeleton(8);
    var club = v.club.map(function (g) {
      return '<div class="pc-group"><h3>' + esc(g.group) + '</h3><div tabindex="0" class="sy-table-wrap"><table class="sy-table pc-table pc-table--roles"><thead><tr><th>Role</th><th>Rank</th><th>Administration</th><th>May manage</th></tr></thead><tbody>'
        + g.roles.map(function (r) {
          return '<tr><td><b>' + role(r.role) + '</b>' + (r.presidentOnlyByOwner ? '<br><span class="pc-dim">Appointed only by the Platform Owner</span>' : '') + '</td>'
            + '<td data-no-i18n>' + num(r.rank) + '</td><td>' + (r.clubWide ? 'Club-wide' : 'Own scope only') + '</td>'
            + '<td>' + (r.manages.length ? '<span class="pc-dim">' + r.manages.length + ' roles below</span>' : '<span class="pc-dim">Nobody</span>') + '</td></tr>';
        }).join('') + '</tbody></table></div></div>';
    }).join('');
    var m = v.platform.matrix;
    var order = ['PLATFORM_OWNER', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT', 'PLATFORM_BILLING', 'PLATFORM_READ_ONLY'];
    var byRole = {};
    m.roles.forEach(function (r) { byRole[r.role] = r.capabilities; });
    var matrix = '<div tabindex="0" class="sy-table-wrap pc-matrix"><table class="sy-table pc-table"><thead><tr><th>Capability</th>'
      + order.map(function (r) { return '<th>' + role(r) + '</th>'; }).join('') + '</tr></thead><tbody>'
      + m.capabilities.map(function (c) {
        return '<tr><td><code data-no-i18n>' + esc(c) + '</code></td>' + order.map(function (r) {
          var has = (byRole[r] || []).indexOf(c) >= 0;
          return '<td class="pc-cell">' + (has ? '<span class="pc-yes" title="Granted">✓</span>' : '<span class="pc-no" title="Not granted">—</span>') + '</td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>';
    var inv = '<ul class="pc-rules">' + v.invariants.map(function (r) { return '<li><span>' + esc(r.rule) + '</span></li>'; }).join('') + '</ul>';
    return panel('Effective-access inspector', 'what one account may do, and why', inspectorHtml())
      + panel('Club, academy and team roles', 'any role can be held club-wide or for one team; an academy squad is a team', club)
      + panel('Platform capability matrix', v.platform.operatorConsoleMounted ? '' : 'declared capabilities · the operator console that reads scoped roles is not part of this build', matrix)
      + panel('Delegation boundaries', 'enforced on the server, not editable', inv);
  }

  function inspectorHtml() {
    var r = PC.inspect.result;
    var form = '<form class="pc-inspect" data-pc-inspect><label class="sy-field"><span>Account email</span>'
      + '<input id="pc-i-email" type="email" required autocomplete="off" data-user-content></label>'
      + '<button class="sy-btn" type="submit">Inspect</button></form>';
    if (PC.inspect.error) return form + '<p class="pc-error" role="alert">' + esc(PC.inspect.error) + '</p>';
    if (!r) return form + '<p class="sy-note">Enter an account’s email to see its effective, inherited and restricted access in every club it belongs to.</p>';
    var inherited = r.platform.owner ? 'Owner authority: every club, every role, SYSTEM.'
      : r.platform.scoped ? 'A scoped platform role: no club authority and no SYSTEM.' : 'None: access comes only from memberships.';
    return form + '<div class="pc-inspect-out"><div class="pc-inspect-who">' + person(r.user.name, r.user.email) + statusChip(r.user.status)
      + '</div><p class="pc-inherit"><b>Inherited</b> <span>' + esc(inherited) + '</span></p>'
      + (r.clubs.length ? r.clubs.map(function (c) {
        var e = c.effective;
        return '<div class="pc-inspect-club"><h3 data-user-content>' + esc(c.clubName || '—') + '</h3>'
          + '<dl class="pc-dl"><div><dt>Strongest role</dt><dd>' + role(e.strongestRole) + '</dd></div>'
          + '<div><dt>Scope</dt><dd>' + (e.clubWide ? 'Club-wide' : (e.teams.length ? '<span data-user-content>' + esc(e.teams.join(', ')) + '</span>' : '—')) + '</dd></div>'
          + '<div><dt>Administers the club</dt><dd>' + (e.manageClub ? 'Allowed' : 'Not allowed') + '</dd></div>'
          + '<div><dt>Appoints a president</dt><dd>' + (e.appointPresident ? 'Allowed' : 'Not allowed') + '</dd></div></dl>'
          + '<p class="pc-sub">May manage</p><div class="pc-chips">' + (e.manageableRoles.length ? e.manageableRoles.map(function (x) { return '<span class="pc-tag">' + role(x) + '</span>'; }).join('') : '<span class="pc-dim">Nobody</span>') + '</div>'
          + (c.restrictions.length ? '<p class="pc-sub">Restricted</p><ul class="pc-rules">' + c.restrictions.map(function (x) { return '<li><span>' + esc(x) + '</span></li>'; }).join('') + '</ul>' : '')
          + '</div>';
      }).join('') : empty('No club membership', 'This account belongs to no club, so it holds no club access.'))
      + '</div>';
  }

  function policiesHtml(v) {
    if (!v) return skeleton(6);
    var unit = function (p, n) {
      if (n === 0 && p.zeroMeans) return esc(p.zeroMeans);
      return esc(n + ' ' + (p.unit === 'days' ? (n === 1 ? 'day' : 'days') : p.unit === 'minutes' ? 'minutes' : (n === 1 ? 'session' : 'sessions')));
    };
    var conf = v.configurable.map(function (p) {
      var hist = p.history.length
        ? '<ul class="pc-list">' + p.history.map(function (h) {
          return '<li><b data-no-i18n>v' + esc(h.version) + '</b><span>' + unit(p, Number(h.value)) + '</span><span data-user-content>' + esc(h.reason) + '</span>' + when(h.createdAt) + '</li>';
        }).join('') + '</ul>'
        : '<p class="sy-note">Never changed: the default holds.</p>';
      return '<article class="pc-policy"><header><h3>' + esc(p.title) + '</h3><button class="sy-btn sy-btn--sm" type="button" data-pc-policy="' + esc(p.key) + '">Change</button></header>'
        + '<p>' + esc(p.description) + '</p>'
        + '<dl class="pc-dl"><div><dt>Now</dt><dd>' + unit(p, p.value) + '</dd></div><div><dt>Default</dt><dd>' + unit(p, p.defaultValue) + '</dd></div>'
        + '<div><dt>Allowed</dt><dd><span>' + unit(p, p.min) + '</span> – <span>' + unit(p, p.max) + '</span></dd></div><div><dt>Version</dt><dd data-no-i18n>' + num(p.version) + '</dd></div></dl>'
        + '<p class="pc-sub">Enforced in <code data-no-i18n>' + esc(p.enforcedBy) + '</code></p>' + hist + '</article>';
    }).join('');
    var domains = {};
    v.immutable.forEach(function (r) { (domains[r.domain] = domains[r.domain] || []).push(r); });
    var imm = Object.keys(domains).map(function (d) {
      return '<div class="pc-group"><h3>' + esc(d) + '</h3><ul class="pc-rules">' + domains[d].map(function (r) {
        return '<li><span>' + esc(r.rule) + '</span><code data-no-i18n>' + esc(r.enforcedBy) + '</code></li>';
      }).join('') + '</ul></div>';
    }).join('');
    return panel('Configurable policies', 'bounded, versioned and audited', '<div class="pc-policies">' + conf + '</div>')
      + panel('Immutable rules', 'enforced on the server; no request can change them', imm);
  }

  function auditHtml(v) {
    var q = PC.q.audit;
    var bar = '<div class="pc-toolbar">' + search('pc-a-search', 'Search actions and messages', q.search)
      + select('pc-a-source', 'Trail', q.source, [['', 'All trails'], ['PLATFORM', 'Platform'], ['MEMBERSHIP', 'Memberships'], ['SECURITY', 'Security events']])
      + select('pc-a-outcome', 'Outcome', q.outcome, [['', 'Any outcome'], ['SUCCESS', 'Succeeded'], ['REJECTED', 'Refused'], ['FAILURE', 'Failed']])
      + '<label class="pc-select"><span>From</span><input id="pc-a-from" type="date" data-pc-filter="pc-a-from" value="' + esc(q.from) + '"></label>'
      + '<label class="pc-select"><span>To</span><input id="pc-a-to" type="date" data-pc-filter="pc-a-to" value="' + esc(q.to) + '"></label>'
      + '</div>';
    if (!v) return bar + skeleton(10);
    var rows = v.rows.length
      ? '<div tabindex="0" class="sy-table-wrap"><table class="sy-table pc-table"><thead><tr><th>When</th><th>Trail</th><th>Action</th><th>Outcome</th><th>Actor</th><th>Target</th><th>Club</th><th>Change or reason</th></tr></thead><tbody>'
        + v.rows.map(function (r) {
          var src = r.source === 'PLATFORM' ? 'Platform' : r.source === 'MEMBERSHIP' ? 'Membership' : 'Security';
          var action = r.source === 'MEMBERSHIP' ? esc(MEMBERSHIP_ACTION[r.action] || r.action) : '<code data-no-i18n>' + esc(r.action) + '</code>';
          var out = r.outcome === 'SUCCESS' ? chip('Succeeded', 'live') : r.outcome === 'REJECTED' ? chip('Refused', 'critical')
            : r.outcome === 'FAILURE' ? chip('Failed', 'critical') : chip(SEVERITY[r.severity] || 'Recorded', r.severity === 'CRITICAL' ? 'critical' : 'none');
          var change = r.change ? role(r.change.from) + ' ' + arrow('→') + ' ' + role(r.change.to) : '';
          var why = r.reason || r.message;
          return '<tr><td>' + when(r.at) + '</td><td>' + esc(src) + '</td><td>' + action + '</td><td>' + out + '</td>'
            + '<td>' + (r.actor ? person(r.actor.name, r.actor.email) : '<span class="pc-dim">—</span>') + '</td>'
            + '<td>' + (r.targetId ? '<code data-no-i18n>' + esc((r.targetType || '') + ' ' + r.targetId.slice(0, 8)) + '</code>' : '<span class="pc-dim">—</span>') + '</td>'
            + '<td data-user-content>' + esc(r.clubName || '—') + '</td>'
            + '<td>' + change + (why ? (change ? '<br>' : '') + '<span data-user-content>' + esc(why) + '</span>' : (change ? '' : '<span class="pc-dim">—</span>')) + '</td></tr>';
        }).join('') + '</tbody></table></div>'
      : empty('No audit event matches', 'Change the trail, the outcome or the dates.');
    var aside = 'Platform ' + num(v.counts.PLATFORM) + ' · Memberships ' + num(v.counts.MEMBERSHIP) + ' · Security ' + num(v.counts.SECURITY);
    return bar + panel('Security audit', aside, rows + pager(v, 'audit')
      + (v.truncated ? '<p class="sy-note">Showing the newest ' + v.maxWindow + ' events. Narrow the filters to go further back.</p>' : '')
      + '<p class="sy-note">No password, token, link or medical record is stored in or returned from these trails.</p>');
  }

  function sessionsHtml(v) {
    var q = PC.q.sessions;
    var bar = '<div class="pc-toolbar">' + search('pc-s-search', 'Search name or email', q.search) + '</div>';
    if (!v) return bar + skeleton(8);
    var rows = v.rows.length
      ? '<div tabindex="0" class="sy-table-wrap"><table class="sy-table pc-table"><thead><tr><th>Person</th><th>Device</th><th>Address</th><th>Opened</th><th>Expires</th><th>Actions</th></tr></thead><tbody>'
        + v.rows.map(function (s) {
          return '<tr><td><button class="pc-link" type="button" data-pc-user="' + esc(s.user.id) + '">' + person(s.user.name, s.user.email) + '</button></td>'
            + '<td>' + (s.device ? '<span data-no-i18n>' + esc(s.device) + '</span>' : '<span class="pc-dim">—</span>') + '</td>'
            + '<td>' + (s.ipAddress ? '<code data-no-i18n>' + esc(s.ipAddress) + '</code>' : '<span class="pc-dim">—</span>') + '</td>'
            + '<td>' + when(s.openedAt) + '</td><td>' + when(s.expiresAt) + '</td>'
            + '<td><button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-session-end="' + esc(s.id) + '">End session</button></td></tr>';
        }).join('') + '</tbody></table></div>'
      : empty('No signed-in session', 'A session appears here when somebody signs in, until it expires or is ended.');
    var mins = v.accessTokenMinutes;
    return bar + panel('Active sessions', num(v.total) + ' sessions · ' + num(v.accounts) + ' accounts', rows + pager(v, 'sessions')
      + '<p class="sy-note">' + (mins ? 'Ending one session stops it renewing; the access token it holds works for up to ' + mins + ' minutes. ' : '')
      + 'To stop an account at once, open it and end every session. A device or address shows “—” where the sign-in did not report one.</p>');
  }

  // ── the drawer: one account ────────────────────────────────────────────────
  function drawerHtml() {
    if (!PC.detail) return '';
    var d = PC.detail.value;
    var body;
    if (PC.detail.error) body = '<p class="pc-error" role="alert">' + esc(PC.detail.error) + '</p>';
    else if (!d) body = skeleton(8);
    else {
      var u = d.user, al = d.allowed;
      var btn = function (attr, label, ok, why, danger) {
        return '<button class="sy-btn' + (danger ? ' sy-btn--danger' : ' sy-btn--ghost') + ' sy-btn--sm" type="button" ' + attr + '="' + esc(u.id) + '"'
          + (ok ? '' : ' disabled title="' + esc(why) + '"') + '>' + esc(label) + '</button>';
      };
      var notWhy = u.isSelf ? 'Not available for your own account' : u.isOwner ? 'Protected · Owner authority' : '';
      body = '<div class="pc-d-head">' + person(u.name, u.email) + '<div class="pc-chips">' + statusChip(u.status) + (u.isOwner ? chip('Owner', 'protected') : '') + '</div></div>'
        + '<dl class="pc-dl"><div><dt>Account role</dt><dd>' + role(u.accountRole) + '</dd></div>'
        + '<div><dt>Platform role</dt><dd>' + (d.platformAdmin ? '<span>' + role(d.platformAdmin.role) + '</span>' + (d.platformAdmin.isActive ? '' : ' · <span>Suspended</span>') : '—') + '</dd></div>'
        + '<div><dt>Last sign-in</dt><dd>' + when(u.lastLoginAt) + '</dd></div><div><dt>Created</dt><dd>' + when(u.createdAt) + '</dd></div></dl>'
        + '<div class="pc-btns pc-d-actions">'
        + (u.status === 'ACTIVE'
          ? btn('data-pc-suspend', 'Suspend account', al.suspend, notWhy, true)
          : btn('data-pc-reactivate', 'Reactivate account', al.reactivate, notWhy))
        + btn('data-pc-recovery', 'Send recovery email', al.recovery, 'Reactivate the account first')
        + btn('data-pc-end-all', 'End every session', al.endSessions, notWhy)
        + '</div>'
        + '<section><h3 class="pc-sub">Clubs and roles</h3>' + (d.memberships.length
          ? '<ul class="pc-list">' + d.memberships.map(function (m) {
            return '<li><b data-user-content>' + esc(m.clubName || '—') + '</b><span><span>' + role(m.role) + '</span>' + (m.teamName ? ' · <span data-user-content>' + esc(m.teamName) + '</span>' : '') + '</span>'
              + (m.active && m.status === 'ACTIVE' ? chip('Active', 'live') : chip(m.active ? (m.status === 'SUSPENDED' ? 'Suspended' : 'Removed') : 'Ended', 'none')) + '</li>';
          }).join('') + '</ul>'
          : '<p class="sy-note">No club membership.</p>') + '</section>'
        + '<section><h3 class="pc-sub">Sessions</h3>' + (d.sessions.length
          ? '<ul class="pc-list">' + d.sessions.map(function (s) {
            return '<li><span data-no-i18n>' + esc(s.device || '—') + '</span><span>' + when(s.openedAt) + '</span>'
              + '<button class="sy-btn sy-btn--ghost sy-btn--sm" type="button" data-pc-session-end="' + esc(s.id) + '">End session</button></li>';
          }).join('') + '</ul>'
          : '<p class="sy-note">No signed-in session.</p>') + '</section>'
        + '<section><h3 class="pc-sub">History</h3>' + (d.history.platform.length + d.history.memberships.length
          ? '<ul class="pc-list">'
            + d.history.platform.map(function (h) {
              return '<li><code data-no-i18n>' + esc(h.action) + '</code>' + (h.result === 'REJECTED' ? chip('Refused', 'critical') : '')
                + '<span data-user-content>' + esc(h.reason || h.message || '') + '</span>' + when(h.at) + '</li>';
            }).join('')
            + d.history.memberships.map(function (h) {
              return '<li><b>' + esc(MEMBERSHIP_ACTION[h.action] || h.action) + '</b><span data-user-content>' + esc(h.clubName || '') + '</span>'
                + (h.change.from || h.change.to ? '<span>' + role(h.change.from) + ' ' + arrow('→') + ' ' + role(h.change.to) + '</span>' : '') + when(h.at) + '</li>';
            }).join('') + '</ul>'
          : '<p class="sy-note">Nothing recorded for this account yet.</p>') + '</section>';
    }
    return '<div class="sy-scrim" data-pc-close></div>'
      + '<aside class="sy-drawer pc-drawer" role="dialog" aria-modal="true" aria-labelledby="pc-d-title" tabindex="-1">'
      + '<header class="sy-drawer-h"><div><b id="pc-d-title">Account</b><span>Identity, access, sessions and history</span></div>'
      + '<button class="sy-icon-btn" type="button" data-pc-close aria-label="Close">✕</button></header>'
      + '<div class="sy-drawer-b">' + body + '</div></aside>';
  }

  // ── painting ───────────────────────────────────────────────────────────────
  function shellHtml() {
    return '<div class="pc-ws">'
      + '<div class="pc-tabs" role="tablist" aria-label="People & Access">'
      + TABS.map(function (t) {
        var on = PC.tab === t[0];
        return '<button class="pc-tab" type="button" role="tab" id="pc-tab-' + t[0] + '" aria-controls="pc-panel" aria-selected="' + on + '" tabindex="' + (on ? '0' : '-1') + '" data-pc-tab="' + t[0] + '">' + esc(t[1]) + '</button>';
      }).join('')
      + '</div>'
      + '<p class="pc-live" role="status" aria-live="polite"></p>'
      + '<div class="pc-body" id="pc-panel" role="tabpanel" aria-labelledby="pc-tab-' + PC.tab + '"></div>'
      + '</div><div class="pc-layer"></div>';
  }
  function bodyHtml() {
    var d = PC.data[PC.tab] || {};
    if (d.error) return '<div class="pc-error-panel" role="alert">' + empty('This section could not be loaded', d.error)
      + '<div class="sy-row-btns"><button class="sy-btn sy-btn--sm" type="button" data-pc-retry>Try again</button></div></div>';
    var v = d.value;
    switch (PC.tab) {
      case 'overview': return v ? overviewHtml(v) : skeleton(10);
      case 'users': return usersHtml(v);
      case 'presidents': return presidentsHtml(v);
      case 'admins': return adminsHtml(v);
      case 'roles': return rolesHtml(v);
      case 'policies': return policiesHtml(v);
      case 'audit': return auditHtml(v);
      case 'sessions': return sessionsHtml(v);
      default: return '';
    }
  }
  function paintBody() {
    if (!root) return;
    var body = root.querySelector('.pc-body');
    if (!body) return;
    var focusId = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : null;
    var caret = focusId && document.activeElement.selectionStart;
    body.innerHTML = bodyHtml();
    body.setAttribute('aria-busy', PC.data[PC.tab] && PC.data[PC.tab].loading ? 'true' : 'false');
    translate(body);
    if (focusId) {
      var el = document.getElementById(focusId);
      if (el) { el.focus(); try { if (caret != null && el.setSelectionRange) el.setSelectionRange(caret, caret); } catch (_) {} }
    }
  }
  var opener = null;
  function paintDrawer() {
    if (!root) return;
    var layer = root.querySelector('.pc-layer');
    var wasOpen = !!layer.firstChild;
    layer.innerHTML = drawerHtml();
    translate(layer);
    var aside = layer.querySelector('.pc-drawer');
    // A repaint replaces the control that had focus; keep the keyboard inside the drawer rather than on the page body.
    var lost = !document.activeElement || document.activeElement === document.body || !document.contains(document.activeElement);
    if (aside && (!wasOpen || lost)) aside.focus();
    if (!aside && opener && document.contains(opener)) { try { opener.focus(); } catch (_) {} opener = null; }
  }
  function paintTabs() {
    root.querySelectorAll('.pc-tab').forEach(function (b) {
      var on = b.getAttribute('data-pc-tab') === PC.tab;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.setAttribute('tabindex', on ? '0' : '-1');
    });
    var body = root.querySelector('.pc-body');
    body.setAttribute('aria-labelledby', 'pc-tab-' + PC.tab);
    body.scrollTop = 0;
  }
  function showTab(tab, filters) {
    PC.tab = tab;
    if (filters) Object.keys(filters).forEach(function (k) { if (PC.q[tab]) { PC.q[tab][k] = filters[k]; PC.q[tab].page = 1; } });
    paintTabs();
    load(tab);
  }

  // ── the account drawer's data ──────────────────────────────────────────────
  function openUser(id, from) {
    opener = from || null;
    PC.detail = { id: id };
    paintDrawer();
    api('/users/' + encodeURIComponent(id)).then(function (v) { if (PC.detail && PC.detail.id === id) PC.detail.value = v; },
      function (e) { if (PC.detail && PC.detail.id === id) PC.detail.error = (e && e.message) || 'The request failed'; })
      .then(paintDrawer);
  }
  function reloadUser() { if (PC.detail) openUser(PC.detail.id, opener); }

  // ── account lookup by email, for appointments and the inspector ────────────
  function accountByEmail(email) {
    var e = String(email || '').trim().toLowerCase();
    return api('/users' + qs({ search: e, pageSize: 10 })).then(function (v) {
      var hit = v.rows.filter(function (r) { return String(r.email).toLowerCase() === e; })[0];
      if (!hit) throw new Error('No account has this email address');
      return hit;
    });
  }

  // ── actions ────────────────────────────────────────────────────────────────
  function act(promise, message, after) {
    return promise.then(function () { done(message); if (after) after(); }, failed);
  }
  var handlers = {
    'data-pc-suspend': function (id) {
      ask({ title: 'Suspend this account?', message: 'Every session ends on its next request and the person cannot sign in anywhere. Their club memberships are kept.', submit: 'Suspend account', danger: true })
        .then(function (v) { if (v) act(post('/users/' + id + '/suspend', { reason: v.reason }), 'Account suspended', function () { reloadUser(); refresh(); }); });
    },
    'data-pc-reactivate': function (id) {
      ask({ title: 'Reactivate this account?', message: 'The person can sign in again, with the memberships they had.', submit: 'Reactivate account' })
        .then(function (v) { if (v) act(post('/users/' + id + '/reactivate', { reason: v.reason }), 'Account reactivated', function () { reloadUser(); refresh(); }); });
    },
    'data-pc-recovery': function (id) {
      if (!window.famDialog) return;
      window.famDialog.confirm({ title: T('Send a recovery email?'), message: T('The platform’s password reset email goes to the account’s own address. The link is never shown here.'), confirmLabel: T('Send recovery email') })
        .then(function (ok) { if (ok) act(post('/users/' + id + '/recovery'), 'Recovery email sent', reloadUser); });
    },
    'data-pc-end-all': function (id) {
      ask({ title: 'End every session?', message: 'Every device is signed out on its next request. The account stays active and can sign in again.', submit: 'End every session', danger: true })
        .then(function (v) { if (v) act(post('/users/' + id + '/sessions/end', { reason: v.reason }), 'Sessions ended', function () { reloadUser(); refresh(); }); });
    },
    'data-pc-session-end': function (id) {
      if (!window.famDialog) return;
      window.famDialog.confirm({ title: T('End this session?'), message: T('It cannot renew. The access token it already holds works until it expires.'), confirmLabel: T('End session'), danger: true })
        .then(function (ok) { if (ok) act(post('/sessions/' + id + '/end'), 'Session ended', function () { if (PC.detail) reloadUser(); refresh(); }); });
    },
    'data-pc-appoint': function (clubId) {
      ask({ title: 'Appoint a president', message: 'An existing account becomes a president of this club, beside any president it already has.', submit: 'Appoint',
        fields: [{ name: 'email', label: 'Email of an existing account', type: 'email', required: true }] })
        .then(function (v) {
          if (!v) return;
          accountByEmail(v.email).then(function (u) {
            return act(post('/presidents/' + clubId + '/appoint', { userId: u.id, reason: v.reason }), 'President appointed', refresh);
          }).catch(failed);
        });
    },
    'data-pc-replace': function (clubId) {
      var L = PC.data.presidents && PC.data.presidents.value && PC.data.presidents.value.list;
      var club = L && L.rows.filter(function (c) { return c.clubId === clubId; })[0];
      if (!club) return;
      var seats = club.presidents.filter(function (p) { return p.status === 'ACTIVE'; });
      ask({ title: 'Replace the president', message: 'The successor is appointed first; only then does the outgoing president step down, so the club is never without one.', submit: 'Replace president', danger: true,
        fields: [
          { name: 'from', label: 'Outgoing president', type: 'select', required: true, options: seats.map(function (p) { return [p.membershipId, p.name + ' · ' + p.email, true]; }) },
          { name: 'email', label: 'Email of the successor’s account', type: 'email', required: true },
          { name: 'outgoing', label: 'The outgoing president', type: 'select', required: true, value: 'CLUB_ADMIN', options: [['CLUB_ADMIN', 'Stays as club administrator'], ['REMOVE', 'Leaves the club']] },
        ] })
        .then(function (v) {
          if (!v) return;
          accountByEmail(v.email).then(function (u) {
            return post('/presidents/' + clubId + '/replace', { fromMembershipId: v.from, toUserId: u.id, outgoing: v.outgoing, reason: v.reason }).then(function (r) {
              if (r.stepDown === 'FAILED' && window.famDialog) {
                window.famDialog.alert({ title: T('The successor is president; the outgoing president did not step down'), message: T(r.stepDownError || '') });
              }
              done('President replaced'); refresh();
            });
          }).catch(failed);
        });
    },
    'data-pc-invite': function (clubId) {
      ask({ title: 'Invite a successor', message: 'The invitation makes its recipient a president beside the current one. Replace the current president after it is accepted.', submit: 'Send invitation',
        fields: [{ name: 'email', label: 'Email address', type: 'email', required: true }] })
        .then(function (v) {
          if (!v) return;
          post('/presidents/' + clubId + '/invite', { email: v.email, reason: v.reason }).then(function (r) {
            done('Invitation created'); refresh();
            if (r.link && window.famDialog) window.famDialog.alert({ title: T('The email did not go out'), message: T('Hand this link to the recipient yourself. It is shown once.') + '\n\n' + location.origin + '/invite/' + r.link });
          }, failed);
        });
    },
    'data-pc-inv-resend': function (id) {
      post('/presidential-invitations/' + id + '/resend').then(function (r) {
        done('Invitation resent'); refresh();
        if (r.link && window.famDialog) window.famDialog.alert({ title: T('The email did not go out'), message: T('Hand this link to the recipient yourself. It is shown once.') + '\n\n' + location.origin + '/invite/' + r.link });
      }, failed);
    },
    'data-pc-inv-revoke': function (id) {
      ask({ title: 'Withdraw this invitation?', message: 'The link stops working immediately.', submit: 'Withdraw invitation', danger: true })
        .then(function (v) { if (v) act(post('/presidential-invitations/' + id + '/revoke', { reason: v.reason }), 'Invitation withdrawn', refresh); });
    },
    'data-pc-admin-role': function (id, el) {
      var current = el.getAttribute('data-pc-current');
      ask({ title: 'Change platform role', submit: 'Change role', fields: [{ name: 'role', label: 'Platform role', type: 'select', required: true, value: current,
        options: [['PLATFORM_ADMIN', 'Platform administrator'], ['PLATFORM_SUPPORT', 'Platform support'], ['PLATFORM_BILLING', 'Platform billing'], ['PLATFORM_READ_ONLY', 'Platform read-only']] }] })
        .then(function (v) { if (v) act(post('/platform-admins/' + id + '/role', { role: v.role, reason: v.reason }), 'Role changed', refresh); });
    },
    'data-pc-admin-suspend': function (id) {
      ask({ title: 'Suspend this administrator?', message: 'The assignment stops counting until it is reactivated. The account itself stays active.', submit: 'Suspend', danger: true })
        .then(function (v) { if (v) act(post('/platform-admins/' + id + '/suspend', { reason: v.reason }), 'Administrator suspended', refresh); });
    },
    'data-pc-admin-reactivate': function (id) {
      ask({ title: 'Reactivate this administrator?', submit: 'Reactivate' })
        .then(function (v) { if (v) act(post('/platform-admins/' + id + '/reactivate', { reason: v.reason }), 'Administrator reactivated', refresh); });
    },
    'data-pc-admin-revoke': function (id) {
      ask({ title: 'Remove this administrator?', message: 'The assignment is deleted. Its audit history is kept.', submit: 'Remove', danger: true })
        .then(function (v) { if (v) act(post('/platform-admins/' + id + '/revoke', { reason: v.reason }), 'Administrator removed', refresh); });
    },
    'data-pc-admin-appoint': function () {
      ask({ title: 'Appoint an administrator', message: 'Owner authority cannot be delegated: only scoped roles are offered.', submit: 'Appoint',
        fields: [
          { name: 'email', label: 'Email of an existing account', type: 'email', required: true },
          { name: 'role', label: 'Platform role', type: 'select', required: true, value: 'PLATFORM_READ_ONLY',
            options: [['PLATFORM_ADMIN', 'Platform administrator'], ['PLATFORM_SUPPORT', 'Platform support'], ['PLATFORM_BILLING', 'Platform billing'], ['PLATFORM_READ_ONLY', 'Platform read-only']] },
        ] })
        .then(function (v) {
          if (!v) return;
          accountByEmail(v.email).then(function (u) {
            return act(post('/platform-admins', { userId: u.id, role: v.role, reason: v.reason }), 'Administrator appointed', refresh);
          }).catch(failed);
        });
    },
    'data-pc-policy': function (key) {
      var P = PC.data.policies && PC.data.policies.value;
      var p = P && P.configurable.filter(function (x) { return x.key === key; })[0];
      if (!p) return;
      ask({ title: p.title, message: T('Allowed') + ': ' + p.min + ' – ' + p.max + (p.zeroMeans ? ' · 0 = ' + T(p.zeroMeans) : ''), submit: 'Save policy',
        fields: [{ name: 'value', label: 'New value', type: 'number', required: true, min: p.min, max: p.max, value: String(p.value) }] })
        .then(function (v) {
          if (!v) return;
          act(post('/policies/' + encodeURIComponent(key), { value: Number(v.value), reason: v.reason, expectedVersion: p.version }), 'Policy changed', refresh);
        });
    },
  };

  function onClick(ev) {
    var t = ev.target.closest ? ev.target.closest('button, [data-pc-close]') : null;
    if (!t || !root.contains(t) || t.disabled) return;
    if (t.hasAttribute('data-pc-tab')) return showTab(t.getAttribute('data-pc-tab'));
    if (t.hasAttribute('data-pc-close')) { PC.detail = null; return paintDrawer(); }
    if (t.hasAttribute('data-pc-retry')) return refresh();
    if (t.hasAttribute('data-pc-user')) return openUser(t.getAttribute('data-pc-user'), t);
    if (t.hasAttribute('data-pc-go')) {
      var g = t.getAttribute('data-pc-go').split(':');
      var f = {};
      if (g[1]) { var kv = g[1].split('='); f[kv[0]] = kv[1]; }
      return showTab(g[0], f);
    }
    if (t.hasAttribute('data-pc-page')) {
      var p = t.getAttribute('data-pc-page').split(':');
      PC.q[p[0]].page = Math.max(1, PC.q[p[0]].page + Number(p[1]));
      return load(PC.tab);
    }
    for (var attr in handlers) {
      if (t.hasAttribute(attr)) { handlers[attr](t.getAttribute(attr), t); return; }
    }
  }

  var FILTERS = {
    'pc-u-search': ['users', 'search'], 'pc-u-status': ['users', 'status'], 'pc-u-kind': ['users', 'kind'],
    'pc-p-search': ['presidents', 'search'], 'pc-p-state': ['presidents', 'state'],
    'pc-a-search': ['audit', 'search'], 'pc-a-source': ['audit', 'source'], 'pc-a-outcome': ['audit', 'outcome'],
    'pc-a-from': ['audit', 'from'], 'pc-a-to': ['audit', 'to'], 'pc-s-search': ['sessions', 'search'],
  };
  function setFilter(id, value) {
    if (id === 'pc-u-sort') {
      var s = String(value).split(':');
      PC.q.users.sort = s[0]; PC.q.users.dir = s[1]; PC.q.users.page = 1;
      return load('users');
    }
    var f = FILTERS[id];
    if (!f) return;
    PC.q[f[0]][f[1]] = value;
    PC.q[f[0]].page = 1;
    if (f[0] === 'presidents') PC.q.history.page = 1;
    load(PC.tab);
  }
  var timer = null;
  function onInput(ev) {
    var el = ev.target;
    if (!el.hasAttribute || !el.hasAttribute('data-pc-search')) return;
    clearTimeout(timer);
    timer = setTimeout(function () { setFilter(el.id, el.value.trim()); }, 320);
  }
  function onChange(ev) {
    var el = ev.target;
    if (el.hasAttribute && el.hasAttribute('data-pc-filter')) setFilter(el.id, el.value);
  }
  function onSubmit(ev) {
    var f = ev.target;
    if (!f.hasAttribute || !f.hasAttribute('data-pc-inspect')) return;
    ev.preventDefault();
    var email = f.querySelector('#pc-i-email').value;
    PC.inspect = { result: null, error: null };
    accountByEmail(email).then(function (u) { return api('/inspect' + qs({ userId: u.id })); })
      .then(function (r) { PC.inspect.result = r; }, function (e) { PC.inspect.error = T((e && e.message) || 'The request failed'); })
      .then(paintBody);
  }
  // Escape closes the drawer wherever focus is, unless a dialog is open above it (the dialog takes its own Escape).
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape' || !PC.detail || !root || !root.isConnected || document.querySelector('.fam-dlg-backdrop')) return;
    PC.detail = null;
    paintDrawer();
  });
  function onKey(ev) {
    var tab = ev.target.closest && ev.target.closest('.pc-tab');
    if (!tab || (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft' && ev.key !== 'Home' && ev.key !== 'End')) return;
    var keys = TABS.map(function (t) { return t[0]; });
    var i = keys.indexOf(PC.tab);
    var rtl = (root.closest('[dir]') || document.documentElement).getAttribute('dir') === 'rtl';
    var step = ev.key === 'ArrowRight' ? (rtl ? -1 : 1) : ev.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
    var next = ev.key === 'Home' ? 0 : ev.key === 'End' ? keys.length - 1 : (i + step + keys.length) % keys.length;
    ev.preventDefault();
    showTab(keys[next]);
    var b = root.querySelector('#pc-tab-' + keys[next]);
    if (b) b.focus();
  }

  // ── mount ──────────────────────────────────────────────────────────────────
  window.pcMount = function (hostId) {
    var host = document.getElementById(hostId);
    if (!host) return;
    var now = typeof window.syLang === 'function' ? window.syLang() : 'en';
    if (!root) {
      root = document.createElement('div');
      root.className = 'pc-root';
      root.innerHTML = shellHtml();
      root.addEventListener('click', onClick);
      root.addEventListener('input', onInput);
      root.addEventListener('change', onChange);
      root.addEventListener('submit', onSubmit);
      root.addEventListener('keydown', onKey);
      lang = now;
      translate(root);
      host.appendChild(root);
      load(PC.tab);
      return;
    }
    host.appendChild(root);
    if (lang !== now) {
      lang = now;
      root.innerHTML = shellHtml();
      translate(root);
      paintBody();
      paintDrawer();
    }
  };
  window.pcUnmount = function () {
    if (PC.detail) { PC.detail = null; if (root) paintDrawer(); }
  };
}());
