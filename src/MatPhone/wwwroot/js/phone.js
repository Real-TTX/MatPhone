/* MatPhone: the phone page (Pages/Phone.cshtml): the dial pad, my state, the function keys, the colleagues and the last calls. The calls themselves are the
   phone of the shell (phone-core.js, window.MpPhone): they go on when this page is left. The page carries what it shows as a JSON block (#mp-phone-data) and
   follows the phone's events (presence, me, connection) while it is on screen; nav.js tells it when it comes and goes (mp:page, mp:leave).
   Every text comes from data-text-* of the page (the language of the person). */
(function () {
  'use strict';

  var $ = function (sel, scope) { return (scope || document).querySelector(sel); };

  function start(scope) {
    var root = $('[data-phone]', scope);
    var dataEl = $('#mp-phone-data', scope);
    var phone = window.MpPhone;
    if (!root || !dataEl || !phone) { return null; }

    var data;
    try { data = JSON.parse(dataEl.textContent || '{}'); } catch (e) { return null; }
    var text = function (name) { return root.getAttribute('data-text-' + name) || ''; };
    var people = (data.colleagues || []).slice();
    var byId = {};
    people.forEach(function (p) { byId[p.id] = p; });
    var initialState = {};
    people.forEach(function (p) { initialState[p.id] = p.state || 'offline'; });
    // the state of a colleague: what the phone knows once it is connected, else what the page was drawn with
    var presenceOf = function (id) { return phone.connection() === 'online' ? phone.presence(id) : (initialState[id] || 'offline'); };
    var me = function () { var m = phone.me() || {}; return { name: data.me.name, extension: data.me.extension, dnd: m.dnd === undefined ? data.me.dnd : m.dnd, forward: m.forward === undefined ? data.me.forward : m.forward, voicemail: m.voicemail || 0 }; };
    var groups = function () { return phone.connection() === 'online' && phone.me() ? phone.groups() : (data.groups || []); };

    function initials(name) {
      var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
      return ((parts[0] || '?').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
    }

    function stateTone(state) { return { idle: 'ok', ringing: 'warn', busy: 'error', dnd: 'busy' }[state] || 'plain'; }
    function stateText(state) { return text('presence-' + (state || 'offline')); }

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

    // ---------------------------------------------------------------------------------------------- the connection

    function renderConnection() {
      var pill = $('[data-phone-connection]', scope);
      if (!pill) { return; }
      var state = phone.connection();
      if (state === 'off') { state = 'connecting'; }
      pill.textContent = pill.getAttribute('data-text-' + state) || state;
      pill.className = 'mat-pill mat-pill--' + ({ online: 'ok', connecting: 'warn', offline: 'error' }[state] || 'plain');
    }

    // ---------------------------------------------------------------------------------------------- the favourites

    // The star beside a colleague: on when the colleague is one of the favourites; a click adds or removes them.
    function star(kind, key, name) {
      var on = phone.isFavourite(kind, key);
      var aside = el('span', 'mat-item__aside');
      var b = el('button', 'mat-btn mat-btn--ghost mat-btn--icon mat-btn--sm mp-star' + (on ? ' is-on' : ''));
      b.type = 'button';
      b.setAttribute('data-star', kind + ':' + key);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var label = (on ? text('star-remove') : text('star-add')) + ': ' + name;
      b.setAttribute('aria-label', label);
      b.setAttribute('data-tip', label);
      b.appendChild(icon('star'));
      aside.appendChild(b);
      return aside;
    }

    // All favourites in their categories (in the order of their first favourite); a colleague with the state.
    function renderFavourites() {
      var box = $('[data-favs]', root);
      box.textContent = '';
      var order = [];
      var byCategory = {};
      phone.favourites().forEach(function (f, i) {
        var c = f.category || '';
        if (!byCategory[c]) { byCategory[c] = []; order.push(c); }
        byCategory[c].push({ f: f, i: i });
      });
      order.forEach(function (c) {
        if (c) { box.appendChild(el('h3', 'mp-favs__title', c)); }
        var list = el('ul', 'mat-itemlist mat-itemlist--compact');
        list.setAttribute('aria-label', c || $('#fav-title', root).textContent);
        byCategory[c].forEach(function (x) {
          var f = x.f;
          var person = f.kind === 'User' ? (byId[f.id] || phone.colleague(f.id)) : null;
          var group = f.kind === 'Group' ? phone.group(f.group) : null;
          var name = f.label || (person && person.name) || (group && group.name) || f.number || '';
          var li = el('li', 'mat-item');
          var main = el('button', 'mat-item__main');
          main.type = 'button';
          main.setAttribute('data-fav', x.i);
          var lead = el('span', 'mat-item__lead');
          if (f.kind === 'User') {
            var avatar = el('span', 'mat-avatar mat-avatar--sm', initials(name));
            avatar.setAttribute('aria-hidden', 'true');
            lead.appendChild(avatar);
          } else {
            lead.appendChild(icon(f.kind === 'Group' ? 'layers' : 'phone'));
          }
          var body = el('span', 'mat-item__body');
          body.appendChild(el('span', 'mat-item__title', name));
          var sub = f.kind === 'User' ? (person && person.extension ? text('ext') + ' ' + person.extension : '')
            : f.kind === 'Group' ? text('group') + (group && group.extension ? ' · ' + text('ext') + ' ' + group.extension : '') : (f.number !== name ? f.number : '');
          body.appendChild(el('span', 'mat-item__text', sub));
          main.appendChild(lead);
          main.appendChild(body);
          var state = f.kind === 'User' ? presenceOf(f.id) : null;
          if (state) {
            var end = el('span', 'mat-item__end');
            end.appendChild(el('span', 'mat-pill mat-pill--' + stateTone(state), stateText(state)));
            main.appendChild(end);
          }
          main.setAttribute('aria-label', (state === 'ringing' ? text('pickup') : text('call')) + ': ' + name + (state ? ', ' + stateText(state) : ''));
          li.appendChild(main);
          list.appendChild(li);
        });
        box.appendChild(list);
      });
      $('[data-favs-empty]', root).hidden = phone.favourites().length > 0;
    }

    // ---------------------------------------------------------------------------------------------- the colleagues

    function renderPeople() {
      var list = $('[data-people]', root);
      var filter = ($('[data-people-filter]', root).value || '').toLowerCase();
      var team = $('[data-people-team]', root).value;
      list.textContent = '';
      var shown = people.filter(function (p) {
        return (!filter || p.name.toLowerCase().indexOf(filter) >= 0 || String(p.extension || '').indexOf(filter) >= 0)
          && (!team || (p.teams || []).indexOf(+team) >= 0);
      });
      shown.forEach(function (p) {
        var state = presenceOf(p.id);
        var li = el('li', 'mat-item');
        var main = el('button', 'mat-item__main');
        main.type = 'button';
        main.setAttribute('data-person', p.id);
        var lead = el('span', 'mat-item__lead');
        var avatar = el('span', 'mat-avatar', initials(p.name));
        avatar.setAttribute('aria-hidden', 'true');
        lead.appendChild(avatar);
        var body = el('span', 'mat-item__body');
        body.appendChild(el('span', 'mat-item__title', p.name));
        body.appendChild(el('span', 'mat-item__text', p.extension ? text('ext') + ' ' + p.extension : ''));
        var end = el('span', 'mat-item__end');
        end.appendChild(el('span', 'mat-pill mat-pill--' + stateTone(state), stateText(state)));
        main.appendChild(lead);
        main.appendChild(body);
        main.appendChild(end);
        main.setAttribute('aria-label', (state === 'ringing' ? text('pickup') : text('call')) + ': ' + p.name + ', ' + stateText(state));
        li.appendChild(main);
        li.appendChild(star('User', p.id, p.name));
        list.appendChild(li);
      });
      $('[data-people-empty]', root).hidden = shown.length > 0;
    }

    function renderTeams() {
      var select = $('[data-people-team]', root);
      (data.teams || []).forEach(function (t) {
        var option = el('option', null, t.name);
        option.value = t.id;
        select.appendChild(option);
      });
    }

    // ---------------------------------------------------------------------------------------------- the function keys

    function keyState(k) {
      var m = me();
      switch (k.kind) {
        case 'BusyLamp':
          var s = presenceOf(k.user);
          return { lamp: s, text: stateText(s) };
        case 'GroupToggle':
          var g = groups().filter(function (x) { return x.id === k.group; })[0];
          return { lamp: g && g.on ? 'on' : 'off', text: g ? (g.on ? text('group-on') : text('group-off')) : '', pressed: !!(g && g.on) };
        case 'DoNotDisturb':
          return { lamp: m.dnd ? 'dnd' : 'off', pressed: !!m.dnd };
        case 'Forward':
          var on = !!m.forward && m.forward === k.number;
          return { lamp: on ? 'on' : 'off', pressed: on };
        case 'Mailbox':
          return { lamp: m.voicemail > 0 ? 'on' : 'off', text: m.voicemail > 0 ? String(m.voicemail) : '' };
        default:
          return { lamp: 'none' };
      }
    }

    function renderKeys() {
      var box = $('[data-keys]', root);
      var keys = data.keys || [];
      $('[data-keys-card]', root).hidden = keys.length === 0;
      box.textContent = '';
      keys.forEach(function (k, i) {
        var b = el('button', 'mp-key');
        b.type = 'button';
        b.setAttribute('data-key-index', i);
        var lamp = el('span', 'mp-key__lamp');
        lamp.setAttribute('aria-hidden', 'true');
        var state = keyState(k);
        lamp.setAttribute('data-state', state.lamp);
        b.appendChild(lamp);
        b.appendChild(el('span', 'mp-key__label', k.label));
        if (state.text) { b.appendChild(el('span', 'mp-key__state', state.text)); }
        b.setAttribute('aria-label', k.label + (state.text ? ', ' + state.text : ''));
        if (state.pressed !== undefined) { b.setAttribute('aria-pressed', state.pressed ? 'true' : 'false'); }
        box.appendChild(b);
      });
    }

    function callPerson(id) {
      if (presenceOf(id) === 'ringing') { phone.pickup(id); } else if (byId[id] && byId[id].extension) { phone.dial(byId[id].extension); }
    }

    function pressKey(k) {
      switch (k.kind) {
        case 'BusyLamp':
          callPerson(k.user);
          break;
        case 'SpeedDial':
          phone.dial(k.number);
          break;
        case 'GroupToggle':
          phone.send({ t: 'group', group: k.group });
          break;
        case 'DoNotDisturb':
          phone.send({ t: 'dnd' });
          break;
        case 'Forward':
          phone.send({ t: 'forward', number: k.number });
          break;
        case 'Mailbox':
          if (window.MpNav) { window.MpNav.go('/Voicemail'); } else { location.href = '/Voicemail'; }
          break;
      }
    }

    // ---------------------------------------------------------------------------------------------- my state

    function renderMe() {
      var m = me();
      $('[data-phone-me]', scope).textContent = m.name + (m.extension ? ' · ' + text('ext') + ' ' + m.extension : '');
      $('[data-me-dnd]', root).checked = !!m.dnd;
      $('[data-me-ring]', root).checked = phone.ringHere();
      var fw = $('[data-me-forward]', root);
      fw.hidden = !m.forward;
      fw.textContent = m.forward ? (fw.getAttribute('data-text') || '').replace('{0}', m.forward) : '';
      var vm = $('[data-me-voicemail]', root);
      vm.hidden = !(m.voicemail > 0);
      vm.textContent = m.voicemail > 0 ? String(m.voicemail) : '';
      var list = $('[data-me-groups]', root);
      list.textContent = '';
      groups().forEach(function (g) {
        var li = el('li', 'mat-item');
        var label = el('label', 'mat-item__main');
        var body = el('span', 'mat-item__body');
        body.appendChild(el('span', 'mat-item__title', g.name));
        body.appendChild(el('span', 'mat-item__text', g.number ? text('ext') + ' ' + g.number : ''));
        var sw = el('span', 'mat-item__end');
        var switchLabel = el('span', 'mat-switch');
        var input = el('input');
        input.type = 'checkbox';
        input.checked = !!g.on;
        input.setAttribute('data-group-toggle', g.id);
        input.setAttribute('aria-label', g.name);
        switchLabel.appendChild(input);
        switchLabel.appendChild(el('span', 'mat-switch__track'));
        sw.appendChild(switchLabel);
        label.appendChild(body);
        label.appendChild(sw);
        li.appendChild(label);
        list.appendChild(li);
      });
    }

    // ---------------------------------------------------------------------------------------------- recent calls

    function renderRecent() {
      var list = $('[data-recent]', root);
      list.textContent = '';
      (data.recent || []).forEach(function (c) {
        if (!c.number) { return; }
        var li = el('li', 'mat-item');
        var main = el('button', 'mat-item__main');
        main.type = 'button';
        main.setAttribute('data-redial', c.number);
        var lead = el('span', 'mat-item__lead');
        var missed = c.result === 'Missed' || c.result === 'Busy' || c.result === 'Rejected' || c.result === 'Failed' || c.result === 'Cancelled';
        lead.appendChild(icon(missed ? 'phone-missed' : (c.incoming ? 'phone-incoming' : 'phone-outgoing')));
        var body = el('span', 'mat-item__body');
        body.appendChild(el('span', 'mat-item__title', c.name || c.shown));
        var when = new Date(c.when);
        body.appendChild(el('span', 'mat-item__text', (c.name ? c.shown + ' · ' : '') + when.toLocaleString(document.documentElement.getAttribute('data-locale') || undefined, { dateStyle: 'short', timeStyle: 'short' }) + ' · ' + c.label));
        main.appendChild(lead);
        main.appendChild(body);
        main.setAttribute('aria-label', text('call') + ': ' + (c.name || c.shown));
        li.appendChild(main);
        list.appendChild(li);
      });
      $('[data-recent-empty]', root).hidden = list.children.length > 0;
    }

    // ---------------------------------------------------------------------------------------------- the page

    function dialInput() { return $('[data-dial-input]', root); }

    root.addEventListener('click', function (e) {
      var t = e.target;
      var key = t.closest('[data-key]');
      if (key) {
        dialInput().value += key.getAttribute('data-key');
        phone.dtmf(key.getAttribute('data-key'));
        dialInput().focus();
        return;
      }

      if (t.closest('[data-dial-backspace]')) {
        dialInput().value = dialInput().value.slice(0, -1);
        dialInput().focus();
        return;
      }

      var starButton = t.closest('[data-star]');
      if (starButton) {
        var parts = starButton.getAttribute('data-star').split(':');
        starButton.disabled = true;
        phone.setFavourite(parts[0], parts[0] === 'Number' ? parts[1] : +parts[1], !starButton.classList.contains('is-on')).then(function () { starButton.disabled = false; });
        return;
      }

      var fav = t.closest('[data-fav]');
      if (fav) { var f = phone.favourites()[+fav.getAttribute('data-fav')]; if (f) { phone.callFavourite(f); } return; }
      var person = t.closest('[data-person]');
      if (person) { callPerson(+person.getAttribute('data-person')); return; }
      var redial = t.closest('[data-redial]');
      if (redial) { phone.dial(redial.getAttribute('data-redial')); return; }
      var fkey = t.closest('[data-key-index]');
      if (fkey) { pressKey((data.keys || [])[+fkey.getAttribute('data-key-index')]); }
    });

    $('[data-dial-form]', root).addEventListener('submit', function (e) {
      e.preventDefault();
      phone.dial(dialInput().value);
      dialInput().value = '';
    });

    root.addEventListener('input', function (e) { if (e.target.matches('[data-people-filter]')) { renderPeople(); } });

    root.addEventListener('change', function (e) {
      var t = e.target;
      if (t.matches('[data-people-team]')) { renderPeople(); }
      else if (t.matches('[data-me-dnd]')) { phone.send({ t: 'dnd', on: t.checked }); }
      else if (t.matches('[data-me-ring]')) { phone.ringHere(t.checked); }
      else if (t.matches('[data-group-toggle]')) { phone.send({ t: 'group', group: +t.getAttribute('data-group-toggle'), on: t.checked }); }
    });

    // Typing on the page (not in a field) dials: digits, * and #. During a call the phone of the shell takes the keys as tones first.
    function onKey(e) {
      var active = document.activeElement;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA' || active.isContentEditable) || e.ctrlKey || e.metaKey || e.altKey) { return; }
      if (/^[0-9*#+]$/.test(e.key)) {
        dialInput().value += e.key;
        dialInput().focus();
        e.preventDefault();
      }
    }

    document.addEventListener('keydown', onKey);
    var offs = [
      phone.on('presence', function () { renderPeople(); renderKeys(); renderFavourites(); }),
      phone.on('favourites', function () { renderPeople(); renderFavourites(); }),
      phone.on('ready', function () { renderPeople(); renderFavourites(); }),
      phone.on('me', function () { renderMe(); renderKeys(); }),
      phone.on('connection', function () { renderConnection(); renderPeople(); renderKeys(); renderMe(); renderFavourites(); }),
    ];

    renderTeams();
    renderConnection();
    renderMe();
    renderPeople();
    renderFavourites();
    renderKeys();
    renderRecent();
    if (data.dial) { dialInput().value = data.dial; dialInput().focus(); }

    return function stop() {
      document.removeEventListener('keydown', onKey);
      offs.forEach(function (off) { off(); });
    };
  }

  var stop = start(document);
  document.addEventListener('mp:leave', function () { if (stop) { stop(); stop = null; } });
  document.addEventListener('mp:page', function (e) { stop = start(e.detail.main); });
})();
