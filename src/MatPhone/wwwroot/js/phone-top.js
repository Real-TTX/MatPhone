/* MatPhone: the telephony of the top bar (_TopPhone.cshtml), part of the shell like the phone itself (phone-core.js, window.MpPhone):
   - the search that dials: colleagues and groups by name or extension, or the number as typed; Enter calls (a colleague whose phone rings is picked up);
   - redial: the number dialled last;
   - the favourites (the first eight; own, else those of the administration): colleagues with their state, groups, numbers; a click calls (or picks up a ringing call);
   - the bell: the calls missed in the last days and the new mailbox messages; what was seen is remembered in this browser (localStorage);
   - my state: an avatar with a dot; its panel switches "do not disturb", ringing in this window, the own groups, and ends a forwarding.
   The panels (bell, my state) open below their button and close with Escape or a click elsewhere. Every text is a data-text-* of the partial. */
(function () {
  'use strict';

  var root = document.querySelector('[data-top]');
  if (!root) { return; }

  var $ = function (sel, scope) { return (scope || root).querySelector(sel); };
  var text = function (name) { return root.getAttribute('data-text-' + name) || ''; };
  var phone = window.MpPhone || null;
  var locale = document.documentElement.getAttribute('data-locale') || undefined;

  function el(tag, cls, content) {
    var node = document.createElement(tag);
    if (cls) { node.className = cls; }
    if (content !== undefined && content !== null) { node.textContent = content; }
    return node;
  }

  function icon(name) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'mat-icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#mat-i-' + name);
    svg.appendChild(use);
    return svg;
  }

  // ================================================================================================ the panels

  function closePanels(except) {
    root.querySelectorAll('[data-top-pop]').forEach(function (pop) {
      if (pop === except || pop.hidden) { return; }
      pop.hidden = true;
      var button = root.querySelector('[data-top-toggle="' + pop.id + '"]');
      if (button) { button.setAttribute('aria-expanded', 'false'); }
    });
  }

  root.addEventListener('click', function (e) {
    var toggle = e.target.closest('[data-top-toggle]');
    if (!toggle) { return; }
    var pop = document.getElementById(toggle.getAttribute('data-top-toggle'));
    var open = pop.hidden;
    closePanels(pop);
    pop.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) { pop.dispatchEvent(new CustomEvent('mp:open')); }
  });

  document.addEventListener('click', function (e) {
    if (!e.target.closest('[data-top-pop]') && !e.target.closest('[data-top-toggle]')) { closePanels(null); }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') { return; }
    var open = root.querySelector('[data-top-pop]:not([hidden])');
    if (!open) { return; }
    closePanels(null);
    var button = root.querySelector('[data-top-toggle="' + open.id + '"]');
    if (button) { button.focus(); }
  });

  // a link in a panel leads elsewhere: the panel closes (nav.js loads the page)
  root.addEventListener('click', function (e) { if (e.target.closest('[data-top-pop] a[href]')) { closePanels(null); } });

  // ================================================================================================ the bell

  var bellButton = root.querySelector('[data-top-toggle="mp-bell"]');
  var bell = document.getElementById('mp-bell');
  var bellData = { missed: [], voicemail: 0 };

  function seen() {
    try { return +(localStorage.getItem('mp-bell-seen') || 0); } catch (e) { return 0; }
  }

  function renderBell() {
    var since = seen();
    var fresh = bellData.missed.filter(function (c) { return new Date(c.when).getTime() > since; });
    var count = fresh.length + (bellData.voicemail || 0);
    var badge = $('[data-top-bell-count]');
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    bellButton.setAttribute('aria-label', count > 0 ? text('bell-new').replace('{0}', count) : text('bell'));

    var voicemail = $('[data-top-voicemail]', bell);
    voicemail.hidden = !(bellData.voicemail > 0);
    $('span', voicemail).textContent = text('voicemail').replace('{0}', bellData.voicemail);

    var list = $('[data-top-missed]', bell);
    list.textContent = '';
    bellData.missed.forEach(function (c) {
      var li = el('li', 'mat-item' + (new Date(c.when).getTime() > since ? ' is-new' : ''));
      var main = el('div', 'mat-item__main');
      var lead = el('span', 'mat-item__lead');
      lead.appendChild(icon(c.voicemail ? 'voicemail' : 'phone-missed'));
      var body = el('span', 'mat-item__body');
      body.appendChild(el('span', 'mat-item__title', c.name || c.shown || text('unknown')));
      var when = new Date(c.when).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
      body.appendChild(el('span', 'mat-item__text', (c.name && c.shown ? c.shown + ' · ' : '') + when + (c.voicemail ? ' · ' + text('left-message') : '')));
      main.appendChild(lead);
      main.appendChild(body);
      li.appendChild(main);
      if (c.number && phone && phone.ready()) {
        var back = el('button', 'mat-btn mat-btn--ghost mat-btn--icon mat-btn--sm');
        back.type = 'button';
        back.setAttribute('data-call-back', c.number);
        back.setAttribute('aria-label', text('call-back'));
        back.setAttribute('data-tip', text('call-back'));
        back.appendChild(icon('phone'));
        var end = el('span', 'mat-item__end');
        end.appendChild(back);
        li.appendChild(end);
      }

      list.appendChild(li);
    });
    $('[data-top-missed-title]', bell).hidden = bellData.missed.length === 0;
    $('[data-top-bell-empty]', bell).hidden = bellData.missed.length > 0 || bellData.voicemail > 0;
  }

  function loadBell() {
    if (document.hidden || !navigator.onLine) { return; }
    fetch('/api/phone/bell', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      if (!data) { return; }
      bellData = { missed: data.missed || [], voicemail: data.voicemail || 0 };
      renderBell();
    }).catch(function () { });
  }

  // Opening the bell marks the missed calls as seen (the count of new messages stays until they are heard).
  bell.addEventListener('mp:open', function () {
    var newest = bellData.missed.reduce(function (max, c) { return Math.max(max, new Date(c.when).getTime()); }, 0);
    if (newest > seen()) {
      try { localStorage.setItem('mp-bell-seen', String(newest)); } catch (e) { /* storage blocked */ }
    }

    setTimeout(renderBell, 1500);
  });

  bell.addEventListener('click', function (e) {
    var back = e.target.closest('[data-call-back]');
    if (!back || !phone) { return; }
    phone.dial(back.getAttribute('data-call-back'));
    closePanels(null);
  });

  document.addEventListener('mp:bell', loadBell);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { loadBell(); } });
  setInterval(loadBell, 60000);
  loadBell();

  // ================================================================================================ the phone parts

  if (!phone) { return; }

  var phoneBox = $('[data-top-phone]');
  var meItem = $('[data-top-me-item]');
  var redial = $('[data-top-redial]');

  // ---------------------------------------------------------------------------------------------- the search that dials

  var input = $('[data-top-input]');
  var search = phone.suggest(input, $('[data-suggest-list]', $('[data-top-search]')), function (number, item) {
    if (item && item.kind === 'user' && phone.presence(item.id) === 'ringing') { phone.pickup(item.id); } else { phone.dial(number); }
    input.value = '';
    input.blur();
  });
  $('[data-top-search]').addEventListener('submit', function (e) { e.preventDefault(); });

  // "/" or Ctrl+K puts the cursor into the search, as in other apps
  document.addEventListener('keydown', function (e) {
    var active = document.activeElement;
    var typing = active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
    if (phoneBox.hidden || typing) { return; }
    if (e.key === '/' || (e.key.toLowerCase() === 'k' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      input.focus();
    }
  });

  // ---------------------------------------------------------------------------------------------- redial

  function renderRedial() {
    var last = phone.lastDialled();
    var label = last ? text('redial').replace('{0}', last) : text('redial-none');
    redial.disabled = !last;
    redial.setAttribute('aria-label', label);
    redial.setAttribute('data-tip', label);
  }

  redial.addEventListener('click', function () { if (phone.lastDialled()) { phone.dial(phone.lastDialled()); } });

  // ---------------------------------------------------------------------------------------------- the favourites

  // The first eight favourites (the phone page shows all of them in their categories): a colleague with the state, a group or a number without.
  function renderVips() {
    var box = $('[data-top-vips]');
    box.textContent = '';
    phone.favourites().slice(0, 8).forEach(function (v, i) {
      var person = v.kind === 'User' ? phone.colleague(v.id) : null;
      var group = v.kind === 'Group' ? phone.group(v.group) : null;
      var name = v.label || (person && person.name) || (group && group.name) || v.number || '';
      var state = v.kind === 'User' ? phone.presence(v.id) : null;
      var b = el('button', 'mp-top__vip');
      b.type = 'button';
      b.setAttribute('role', 'listitem');
      b.setAttribute('data-vip', i);
      var label = state ? name + ' · ' + phone.presenceText(state) : name + (group && group.extension ? ' · ' + group.extension : v.number && v.number !== name ? ' · ' + v.number : '');
      b.setAttribute('aria-label', label);
      b.setAttribute('data-tip', label);
      var avatar = el('span', 'mat-avatar mat-avatar--sm', phone.initials(name));
      avatar.setAttribute('aria-hidden', 'true');
      if (state) {
        avatar.appendChild(el('span', 'mat-avatar__status' + (phone.presenceTone(state) ? ' mat-avatar__status--' + phone.presenceTone(state) : '')));
      } else {
        avatar.classList.add('mp-top__vip-other');
      }
      b.appendChild(avatar);
      if (state === 'ringing') { b.classList.add('is-ringing'); }
      box.appendChild(b);
    });
    $('[data-top-vips-edit]').hidden = false;
  }

  $('[data-top-vips]').addEventListener('click', function (e) {
    var b = e.target.closest('[data-vip]');
    if (!b) { return; }
    var f = phone.favourites()[+b.getAttribute('data-vip')];
    if (f) { phone.callFavourite(f); }
  });

  // ---------------------------------------------------------------------------------------------- my state

  var mePanel = document.getElementById('mp-me');

  function myState() {
    var me = phone.me();
    if (!me) { return 'offline'; }
    if (me.dnd) { return 'dnd'; }
    var s = phone.presence(me.id);
    return s === 'offline' && phone.connection() === 'online' ? 'idle' : s;
  }

  function renderMe() {
    var me = phone.me();
    if (!me) { return; }
    var state = myState();
    var tone = phone.presenceTone(state);
    $('[data-top-me-initials]').textContent = phone.initials(me.name);
    $('[data-top-me-dot]').className = 'mat-avatar__status' + (tone ? ' mat-avatar__status--' + tone : '');
    $('[data-top-me]').setAttribute('aria-label', text('me').replace('{0}', phone.presenceText(state)));
    var pill = $('[data-top-me-state]', mePanel);
    pill.textContent = phone.presenceText(state);
    pill.className = 'mat-pill mat-pill--' + ({ ok: 'ok', warn: 'warn', error: 'error' }[tone] || 'plain');
    $('[data-top-me-name]', mePanel).textContent = me.name + (me.extension ? ' · ' + text('ext') + ' ' + me.extension : '');
    $('[data-top-dnd]', mePanel).checked = !!me.dnd;
    $('[data-top-ring]', mePanel).checked = phone.ringHere();
    var forward = $('[data-top-forward]', mePanel);
    forward.hidden = !me.forward;
    $('[data-top-forward-text]', mePanel).textContent = me.forward ? text('forward').replace('{0}', me.forward) : '';
    var list = $('[data-top-groups]', mePanel);
    list.textContent = '';
    phone.groups().forEach(function (g) {
      var li = el('li', 'mat-item');
      var label = el('label', 'mat-item__main');
      var body = el('span', 'mat-item__body');
      body.appendChild(el('span', 'mat-item__title', g.name));
      body.appendChild(el('span', 'mat-item__text', (g.number ? text('ext') + ' ' + g.number + ' · ' : '') + (g.on ? text('group-on') : text('group-off'))));
      var end = el('span', 'mat-item__end');
      var sw = el('span', 'mat-switch');
      var box = el('input');
      box.type = 'checkbox';
      box.checked = !!g.on;
      box.setAttribute('data-top-group', g.id);
      box.setAttribute('aria-label', g.name);
      sw.appendChild(box);
      sw.appendChild(el('span', 'mat-switch__track'));
      end.appendChild(sw);
      label.appendChild(body);
      label.appendChild(end);
      li.appendChild(label);
      list.appendChild(li);
    });
    $('[data-top-groups-title]', mePanel).hidden = phone.groups().length === 0;
  }

  mePanel.addEventListener('change', function (e) {
    var t = e.target;
    if (t.matches('[data-top-dnd]')) { phone.send({ t: 'dnd', on: t.checked }); }
    else if (t.matches('[data-top-ring]')) { phone.ringHere(t.checked); }
    else if (t.matches('[data-top-group]')) { phone.send({ t: 'group', group: +t.getAttribute('data-top-group'), on: t.checked }); }
  });

  mePanel.addEventListener('click', function (e) {
    if (!e.target.closest('[data-top-forward-off]')) { return; }
    var me = phone.me();
    if (me && me.forward) { phone.send({ t: 'forward', number: me.forward }); }
  });

  // ---------------------------------------------------------------------------------------------- start

  function start() {
    phoneBox.hidden = false;
    meItem.hidden = false;
    renderRedial();
    renderVips();
    renderMe();
    loadBell();
  }

  phone.on('ready', start);
  phone.on('presence', function () { renderVips(); renderMe(); });
  phone.on('favourites', renderVips);
  phone.on('me', function () { renderMe(); loadBell(); });
  phone.on('connection', renderMe);
  phone.on('dialled', renderRedial);
  if (phone.ready()) { start(); }
})();
