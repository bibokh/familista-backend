/**
 * Familista dialog — the platform's one accessible replacement for the browser's alert, confirm and prompt.
 *
 *   famDialog.alert({ title, message })                                    → Promise<void>
 *   famDialog.confirm({ title, subject, message, confirmLabel, danger })   → Promise<boolean>
 *   famDialog.form({ title, message, fields: [...], submitLabel, danger }) → Promise<{ name: value } | null>
 *
 *   field: { name, label, type: 'text' | 'textarea' | 'email' | 'number' | 'datetime-local' | 'select',
 *            value, required, min, max, options: [[value, label] | [value, label, true /* a name: data, not translated *\/]] }
 *
 * Why one component: a native dialog cannot be translated, styled, read properly by a screen reader in the reader's
 * language, or show more than one field; and forty separate hand-rolled replacements would be forty designs.
 *
 * - It renders into its own host on <body>, touched by nothing else, so a page that repaints behind it (the transfer
 *   market every second) never throws away a half-typed value or moves the box (the transfer forms' precedent).
 * - One dialog at a time; a second request waits its turn.
 * - role="alertdialog" (alert, confirm) or "dialog" (form), aria-modal, labelled by its title and described by its text.
 * - Focus moves in (a destructive confirm starts on Cancel, the safe answer), Tab stays inside, Escape and the backdrop
 *   cancel, and focus returns to the control that opened it.
 * - Validation is inline: the field is marked aria-invalid and named in its own message.
 * - Text goes through the platform's catalogue like any other DOM text (public/i18n/dom.js); a `subject` — a player's
 *   or a club's name — is data-user-content and never translated. Layout uses logical properties, so it reads right to
 *   left in Arabic; it animates opacity and transform only, and not at all under prefers-reduced-motion.
 *
 * Styles: public/ui/fam-dialog.css. Buttons are the app's own .btn classes. Proof: P33.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.famDialog) return;

  var FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  var queue = [];
  var current = null;
  var seq = 0;

  function node(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (attrs[k] != null && attrs[k] !== false) n.setAttribute(k, attrs[k] === true ? '' : String(attrs[k])); });
    if (text != null) n.textContent = String(text);
    return n;
  }

  function host() {
    var h = document.getElementById('fam-dialog-host');
    if (!h) { h = node('div', { id: 'fam-dialog-host' }); document.body.appendChild(h); }
    return h;
  }

  function show(spec) {
    return new Promise(function (resolve) { queue.push({ spec: spec, resolve: resolve }); next(); });
  }
  function next() { if (!current && queue.length) render(queue.shift()); }

  function fieldControl(f, id) {
    var c;
    if (f.type === 'select') {
      c = node('select', { id: id, name: f.name, required: !!f.required });
      (f.options || []).forEach(function (o) {
        var opt = node('option', { value: o[0], 'data-user-content': o[2] ? true : null }, o[1]);
        if (String(f.value != null ? f.value : '') === String(o[0])) opt.selected = true;
        c.appendChild(opt);
      });
    } else if (f.type === 'textarea') {
      c = node('textarea', { id: id, name: f.name, rows: 3, required: !!f.required });
      c.value = f.value != null ? String(f.value) : '';
    } else {
      c = node('input', { id: id, name: f.name, type: f.type || 'text', required: !!f.required, min: f.min, max: f.max,
        inputmode: f.type === 'number' ? 'numeric' : null, autocomplete: 'off' });
      c.value = f.value != null ? String(f.value) : '';
    }
    c.className = 'fam-dlg-input';
    return c;
  }

  function problem(f, v) {
    if (f.required && !v) return 'This field is required.';
    if (v && f.type === 'email' && !EMAIL.test(v)) return 'Enter a valid email address.';
    if (v && f.type === 'number') {
      var n = Number(v);
      if (!isFinite(n) || (f.min != null && n < f.min) || (f.max != null && n > f.max)) return 'Enter a number.';
    }
    return null;
  }

  function render(item) {
    var spec = item.spec;
    var id = 'fam-dlg-' + (++seq);
    var opener = document.activeElement;
    var kind = spec.kind;
    var fields = kind === 'form' ? (spec.fields || []) : [];

    var back = node('div', { class: 'fam-dlg-backdrop' });
    var box = node('div', { class: 'fam-dlg' + (spec.danger ? ' is-danger' : ''), role: kind === 'form' ? 'dialog' : 'alertdialog',
      'aria-modal': 'true', 'aria-labelledby': id + '-t' });
    var form = node('form', { class: 'fam-dlg-form', novalidate: true });
    var described = [];
    form.appendChild(node('h2', { class: 'fam-dlg-title', id: id + '-t' }, spec.title || (kind === 'alert' ? 'Something went wrong' : '')));
    if (spec.subject) { form.appendChild(node('p', { class: 'fam-dlg-subject', id: id + '-s', 'data-user-content': true }, spec.subject)); described.push(id + '-s'); }
    if (spec.message) { form.appendChild(node('p', { class: 'fam-dlg-text', id: id + '-d' }, spec.message)); described.push(id + '-d'); }
    if (described.length) box.setAttribute('aria-describedby', described.join(' '));

    var controls = [];
    fields.forEach(function (f, i) {
      var fid = id + '-f' + i;
      var wrap = node('div', { class: 'fam-dlg-field' });
      wrap.appendChild(node('label', { for: fid, class: 'fam-dlg-label' }, f.label));
      var c = fieldControl(f, fid);
      var err = node('p', { class: 'fam-dlg-err', id: fid + '-e', hidden: true });
      wrap.appendChild(c); wrap.appendChild(err);
      form.appendChild(wrap);
      controls.push({ f: f, c: c, err: err });
    });

    var foot = node('div', { class: 'fam-dlg-foot' });
    var cancel = null;
    if (kind !== 'alert') {
      cancel = node('button', { type: 'button', class: 'btn btn-outline fam-dlg-cancel' }, spec.cancelLabel || 'Cancel');
      foot.appendChild(cancel);
    }
    var ok = node('button', { type: 'submit', class: 'btn ' + (spec.danger ? 'btn-danger' : 'btn-primary') + ' fam-dlg-ok' },
      spec.confirmLabel || spec.submitLabel || 'OK');
    foot.appendChild(ok);
    form.appendChild(foot);
    box.appendChild(form);

    function finish(result) {
      if (!current || current.box !== box) return;
      document.removeEventListener('keydown', onKey, true);
      back.remove(); box.remove();
      current = null;
      if (opener && opener.isConnected && typeof opener.focus === 'function') { try { opener.focus(); } catch (_) { /* gone */ } }
      item.resolve(result);
      next();
    }
    var cancelResult = kind === 'confirm' ? false : kind === 'form' ? null : undefined;
    function onKey(e) {
      if (!current || current.box !== box) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(cancelResult); return; }
      if (e.key !== 'Tab') return;
      var f = Array.prototype.filter.call(box.querySelectorAll(FOCUSABLE), function (n) { return n.getClientRects().length > 0; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (!box.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }

    if (cancel) cancel.addEventListener('click', function () { finish(cancelResult); });
    back.addEventListener('click', function () { finish(cancelResult); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (kind !== 'form') { finish(kind === 'confirm' ? true : undefined); return; }
      var values = {};
      var firstBad = null;
      controls.forEach(function (x) {
        var v = x.c.value != null ? String(x.c.value).trim() : '';
        var p = problem(x.f, v);
        if (p) {
          x.c.setAttribute('aria-invalid', 'true'); x.c.setAttribute('aria-describedby', x.err.id);
          x.err.textContent = p; x.err.hidden = false; firstBad = firstBad || x.c;
        } else {
          x.c.removeAttribute('aria-invalid'); x.c.removeAttribute('aria-describedby');
          x.err.textContent = ''; x.err.hidden = true;
        }
        values[x.f.name] = x.f.type === 'number' && v !== '' ? Number(v) : v;
      });
      if (firstBad) { firstBad.focus(); return; }
      finish(values);
    });

    current = { box: box };
    var h = host();
    h.appendChild(back); h.appendChild(box);
    document.addEventListener('keydown', onKey, true);
    var start = controls.length ? controls[0].c : (spec.danger && cancel ? cancel : ok);
    try { start.focus(); } catch (_) { /* not focusable yet */ }
  }

  function norm(o) { return typeof o === 'string' ? { message: o } : Object.assign({}, o || {}); }

  window.famDialog = Object.freeze({
    alert: function (o) { return show(Object.assign(norm(o), { kind: 'alert' })).then(function () { return undefined; }); },
    confirm: function (o) { return show(Object.assign(norm(o), { kind: 'confirm' })).then(function (r) { return r === true; }); },
    form: function (o) { return show(Object.assign(norm(o), { kind: 'form' })); },
  });
})();
