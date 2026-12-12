/* MatPhone: the phone of the shell. It lives as long as the tab (nav.js swaps only the page), so a call goes on while the person moves through the app.
   Signalling over the WebSocket /ws/phone (JSON, one message per frame); audio over WebRTC, G.711 inside DTLS-SRTP. The server always offers, the browser answers.
   - incoming {leg, number, name, called, sdp}: it rings here until the person accepts (answer with our SDP), declines, redirects it or gives it to the mailbox.
   - dial: the microphone first, then {t:"dial"}; the server answers with outgoing {leg, sdp}, we answer at once and play the ring tone until "connected".
   - state {leg, state: ringing | connected | held | remote-held}, ended {leg, reason}; presence {id, state}; me {dnd, forward, voicemail, groups}.
   - deflect {leg, number} and tomailbox {leg}: a call that rings here goes elsewhere without being answered.
   The calls are cards in the call manager of the shell (_CallManager.cshtml: the template and every text, in the language of the person), in the layout of a
   UCC client: kind and time, who, the big round buttons, the tools, a field for the target of a redirect or a transfer. The ring tones are made here (WebAudio).
   Pages and the top bar talk to the phone through window.MpPhone (dial, pickup, send, search, suggest, presence, me, ...; on("ready" | "presence" | "me" |
   "connection" | "dialled" | "calls", fn)). */
(function () {
  'use strict';

  var root = document.querySelector('[data-call-manager]');
  if (!root || !window.WebSocket) { return; }

  var $ = function (sel, scope) { return (scope || document).querySelector(sel); };
  var text = function (name) { return root.getAttribute('data-text-' + name) || ''; };
  var toast = function (message, tone) { if (window.MatUi && window.MatUi.toast) { window.MatUi.toast(message, { tone: tone || 'info' }); } };

  var calls = {};             // leg -> call
  var presence = {};          // user id -> state
  var me = null;              // { id, name, extension, dnd, forward, voicemail }
  var groups = [];            // my groups { id, name, number, on }
  var colleagues = [];        // { id, name, extension }: the names on the cards and the search
  var groupDir = [];          // { id, name, extension }: every group with an internal number (the search)
  var favourites = [];        // { kind: User | Group | Number, id, group, number, label, category }: the favourites (top bar, phone page)
  var lastDialled = null;     // the redial button
  var ready = false;          // /api/phone answered: the phone may be used here
  var socket = null;
  var retry = 1000;
  var connection = 'off';     // off (not allowed or not started) | connecting | online | offline
  var pickupUntil = 0;        // a pickup was asked for: the next incoming call is accepted at once
  var ringHere = true;
  var leaving = false;        // the person agreed to leave the app with a call running: the browser does not ask again
  try { ringHere = localStorage.getItem('mp-ring-here') !== 'false'; } catch (e) { /* storage blocked */ }

  // ================================================================================================ listeners of the pages

  var listeners = { ready: [], presence: [], me: [], connection: [], dialled: [], calls: [], favourites: [] };
  function on(kind, fn) {
    listeners[kind].push(fn);
    return function () { listeners[kind] = listeners[kind].filter(function (f) { return f !== fn; }); };
  }

  function emit(kind) {
    var args = Array.prototype.slice.call(arguments, 1);
    listeners[kind].slice().forEach(function (fn) { try { fn.apply(null, args); } catch (e) { /* a page's problem stays the page's */ } });
  }

  function presenceTone(state) { return { idle: 'ok', ringing: 'warn', busy: 'error', dnd: 'error' }[state] || ''; }
  function presenceText(state) { return text('presence-' + (state || 'offline')); }

  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || '?').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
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

  // ================================================================================================ tones

  var audioContext = null;
  function audio() {
    if (!audioContext) {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { return null; }
      audioContext = new Ctx();
    }

    if (audioContext.state === 'suspended') { audioContext.resume(); }
    return audioContext;
  }

  // A tone pattern: [[frequency or two, milliseconds on], milliseconds off ...], repeated until stopped.
  function tone(pattern, volume) {
    var ctx = audio();
    if (!ctx) { return { stop: function () { } }; }
    var stopped = false;
    var timer = null;
    var nodes = [];
    function play(i) {
      if (stopped) { return; }
      var step = pattern[i % pattern.length];
      if (Array.isArray(step)) {
        var gain = ctx.createGain();
        gain.gain.value = volume || 0.08;
        gain.connect(ctx.destination);
        (Array.isArray(step[0]) ? step[0] : [step[0]]).forEach(function (f) {
          var osc = ctx.createOscillator();
          osc.frequency.value = f;
          osc.connect(gain);
          osc.start();
          osc.stop(ctx.currentTime + step[1] / 1000);
          nodes.push(osc);
        });
        timer = setTimeout(function () { play(i + 1); }, step[1]);
      } else {
        timer = setTimeout(function () { play(i + 1); }, step);
      }
    }
    play(0);
    return { stop: function () { stopped = true; clearTimeout(timer); nodes.forEach(function (n) { try { n.stop(); } catch (e) { } }); } };
  }

  // The German ring back tone (425 Hz, 1 s on, 4 s off), the ringer (a two-tone chime) and the busy tone.
  var ringback = function () { return tone([[425, 1000], 4000], 0.06); };
  var ringer = function () { return tone([[[880, 1320], 300], 120, [[660, 990], 300], 1800], 0.12); };
  function busyTone() { var t = tone([[425, 480], 480], 0.06); setTimeout(t.stop, 2900); }
  function dtmfTone(key) {
    var map = { '1': [697, 1209], '2': [697, 1336], '3': [697, 1477], '4': [770, 1209], '5': [770, 1336], '6': [770, 1477], '7': [852, 1209], '8': [852, 1336], '9': [852, 1477], '*': [941, 1209], '0': [941, 1336], '#': [941, 1477] };
    if (map[key]) { var t = tone([[map[key], 120], 10000], 0.05); setTimeout(t.stop, 130); }
  }

  // ================================================================================================ the WebSocket

  function setConnection(value) {
    connection = value;
    emit('connection', value);
  }

  function connect() {
    setConnection('connecting');
    var url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws/phone';
    socket = new WebSocket(url);
    socket.onopen = function () {
      retry = 1000;
      setConnection('online');
      send({ t: 'hello', ring: ringHere });
    };
    socket.onmessage = function (event) {
      var message;
      try { message = JSON.parse(event.data); } catch (e) { return; }
      handle(message);
    };
    socket.onclose = function () {
      setConnection('offline');
      Object.keys(calls).forEach(function (leg) { endCall(leg, null); });
      setTimeout(connect, retry);
      retry = Math.min(retry * 2, 30000);
    };
  }

  function send(message) {
    if (socket && socket.readyState === WebSocket.OPEN) { socket.send(JSON.stringify(message)); }
  }

  setInterval(function () { send({ t: 'ping' }); }, 25000);

  function handle(m) {
    switch (m.t) {
      case 'welcome':
        Object.keys(m.presence || {}).forEach(function (id) { presence[id] = m.presence[id]; });
        emit('presence', null);
        break;
      case 'presence':
        presence[m.id] = m.state;
        emit('presence', m.id);
        break;
      case 'me':
        if (me) {
          me.dnd = m.dnd;
          me.forward = m.forward;
          me.voicemail = m.voicemail;
        }

        groups = m.groups || [];
        emit('me');
        break;
      case 'incoming':
        incoming(m);
        break;
      case 'outgoing':
        outgoing(m);
        break;
      case 'state':
        state(m.leg, m.state);
        break;
      case 'ended':
        endCall(m.leg, m.reason);
        break;
      case 'error':
        toast(text({ transfer: 'transfer-failed', deflect: 'deflect-failed', pickup: 'pickup-failed', 'not-allowed': 'not-allowed' }[m.message] || 'failed'), 'danger');
        break;
    }
  }

  // ================================================================================================ calls

  var localStream = null;
  function microphone() {
    if (localStream && localStream.getAudioTracks().some(function (t) { return t.readyState === 'live'; })) { return Promise.resolve(localStream); }
    // Without a microphone (none there, not allowed, or plain HTTP outside localhost) the call goes on with silence: one hears, but is not heard.
    var ask = navigator.mediaDevices && navigator.mediaDevices.getUserMedia
      ? navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false })
      : Promise.reject(new Error('no media devices'));
    return ask.catch(function () {
      var stream = silence();
      if (!stream) { throw new Error('no audio'); }
      toast(text('no-mic'), 'warning');
      return stream;
    }).then(function (stream) {
      localStream = stream;
      return stream;
    });
  }

  function silence() {
    var ctx = audio();
    if (!ctx || !ctx.createMediaStreamDestination) { return null; }
    return ctx.createMediaStreamDestination().stream;
  }

  function releaseMicrophone() {
    if (Object.keys(calls).length === 0 && localStream) {
      localStream.getTracks().forEach(function (t) { t.stop(); });
      localStream = null;
    }
  }

  function nameOfNumber(number) {
    if (!number) { return null; }
    var hit = colleagues.filter(function (p) { return p.extension === number; })[0] || groupDir.filter(function (g) { return g.extension === number; })[0];
    return hit ? hit.name : null;
  }

  function createCard(call) {
    var card = $('[data-call-template]', root).content.firstElementChild.cloneNode(true);
    card.setAttribute('data-leg', call.leg);
    $('[data-call-avatar]', card).textContent = initials(call.name || call.number);
    $('[data-call-name]', card).textContent = call.name || call.number || text('unknown');
    $('[data-call-number]', card).textContent = call.name ? call.number || '' : '';
    // the number that was called, when it is not my own extension (a group, another number of mine)
    if (call.called && (!me || call.called !== me.extension)) {
      var forLine = $('[data-call-for]', card);
      var calledName = nameOfNumber(call.called);
      forLine.textContent = text('for').replace('{0}', calledName ? call.called + ' ' + calledName : call.called);
      forLine.hidden = false;
    }

    root.prepend(card);
    call.card = card;
    root.classList.add('has-calls');
    emit('calls');
    return card;
  }

  // The state of a card: incoming (rings here), outgoing (dialling, ringing there), connected, held, remote-held, ended.
  function setCardState(call, key) {
    var c = call.card;
    var ended = key === 'ended';
    var ringingHere = call.incoming && !call.answered && !ended;
    var talking = key === 'connected' || key === 'held' || key === 'remote-held';
    var kind = ringingHere ? text('incoming')
      : (!call.incoming && !call.answered && !ended) ? text('outgoing') + (key === 'ringing' ? ' · ' + text('ringing') : '')
      : text(key);
    $('[data-call-kind]', c).textContent = kind;
    c.setAttribute('data-state', ringingHere ? 'incoming' : key);
    $('[data-call-accept]', c).hidden = !ringingHere;
    $('[data-call-reject]', c).hidden = !ringingHere;
    $('[data-call-hangup]', c).hidden = ringingHere || ended;
    $('[data-call-mute]', c).hidden = ringingHere || ended;
    $('[data-call-mute]', c).disabled = !talking;
    $('[data-call-tools-ringing]', c).hidden = !ringingHere;
    $('[data-call-tools-active]', c).hidden = ringingHere || ended;
    ['[data-call-hold]', '[data-call-keypad]', '[data-call-transfer]'].forEach(function (sel) { $(sel, c).disabled = !talking; });
    if (ended) {
      closeTarget(call);
      $('[data-call-pad]', c).hidden = true;
    }
  }

  // The field for the target of a redirect (a call that rings here) or a transfer (a call in progress).
  function openTarget(call, mode) {
    var form = $('[data-call-target]', call.card);
    call.targetMode = mode;
    form.hidden = false;
    $('[data-call-target-go]', form).textContent = text(mode === 'deflect' ? 'redirect-go' : 'transfer-go');
    var input = $('[data-call-target-input]', form);
    input.value = '';
    if (!call.suggest) {
      call.suggest = suggest(input, $('[data-suggest-list]', form), function (number) { submitTarget(call, number); });
      form.addEventListener('submit', function (e) { e.preventDefault(); submitTarget(call, call.suggest.pick()); });
    }

    input.focus();
  }

  function closeTarget(call) {
    var form = call.card && $('[data-call-target]', call.card);
    if (form) { form.hidden = true; }
    if (call.suggest) { call.suggest.close(); }
    call.targetMode = null;
  }

  function submitTarget(call, number) {
    number = String(number || '').trim();
    if (!number || !calls[call.leg] || !call.targetMode) { return; }
    send({ t: call.targetMode === 'deflect' ? 'deflect' : 'transfer', leg: call.leg, number: number });
    closeTarget(call);
  }

  function peer(call) {
    var pc = new RTCPeerConnection({ iceServers: [] });
    pc.ontrack = function (event) {
      var player = $('[data-call-audio]', call.card);
      player.srcObject = event.streams[0] || new MediaStream([event.track]);
      player.play().catch(function () { });
    };
    pc.onicecandidate = function (event) {
      if (event.candidate) { send({ t: 'candidate', leg: call.leg, candidate: event.candidate.toJSON() }); }
    };
    call.pc = pc;
    return pc;
  }

  function answerOffer(call, sdp) {
    var pc = peer(call);
    return microphone().then(function (stream) {
      stream.getAudioTracks().forEach(function (track) { pc.addTrack(track, stream); });
      return pc.setRemoteDescription({ type: 'offer', sdp: sdp });
    }).then(function () { return pc.createAnswer(); })
      .then(function (answer) { return pc.setLocalDescription(answer); })
      .then(function () { return gathered(pc); })
      .then(function () { return pc.localDescription.sdp; });
  }

  // Waits until the browser has its candidates (at most a second: the host candidates are there at once, the server finds the rest by itself).
  function gathered(pc) {
    if (pc.iceGatheringState === 'complete') { return Promise.resolve(); }
    return new Promise(function (resolve) {
      var done = function () { if (pc.iceGatheringState === 'complete') { resolve(); } };
      pc.addEventListener('icegatheringstatechange', done);
      setTimeout(resolve, 1000);
    });
  }

  function incoming(m) {
    var call = { leg: m.leg, incoming: true, number: m.number, name: m.name, called: m.called, offer: m.sdp, answered: false };
    calls[m.leg] = call;
    createCard(call);
    setCardState(call, 'incoming');
    if (Date.now() < pickupUntil) {
      pickupUntil = 0;
      accept(call);
      return;
    }

    call.tone = ringer();
    notify(call);
  }

  function accept(call) {
    if (call.answered) { return; }
    call.answered = true;
    stopTone(call);
    setCardState(call, 'connected');
    answerOffer(call, call.offer).then(function (sdp) {
      send({ t: 'answer', leg: call.leg, sdp: sdp });
    }).catch(function () {
      toast(text('mic-denied'), 'danger');
      send({ t: 'reject', leg: call.leg });
      endCall(call.leg, null);
    });
  }

  function outgoing(m) {
    var call = { leg: m.leg, incoming: false, number: m.number, name: nameOfNumber(m.number), answered: false };
    calls[m.leg] = call;
    createCard(call);
    setCardState(call, 'outgoing');
    answerOffer(call, m.sdp).then(function (sdp) {
      send({ t: 'answer', leg: call.leg, sdp: sdp });
    }).catch(function () {
      toast(text('mic-denied'), 'danger');
      send({ t: 'hangup', leg: call.leg });
      endCall(call.leg, null);
    });
  }

  function state(leg, value) {
    var call = calls[leg];
    if (!call) { return; }
    if (value === 'ringing') {
      setCardState(call, 'ringing');
      if (!call.incoming && !call.tone) { call.tone = ringback(); }
    } else if (value === 'connected') {
      stopTone(call);
      call.answered = true;
      call.connectedAt = call.connectedAt || Date.now();
      setCardState(call, 'connected');
      startTimer(call);
    } else if (value === 'held' || value === 'remote-held') {
      setCardState(call, value);
    }
  }

  function startTimer(call) {
    if (call.timer) { return; }
    var out = $('[data-call-timer]', call.card);
    call.timer = setInterval(function () {
      var s = Math.floor((Date.now() - call.connectedAt) / 1000);
      out.textContent = Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2);
    }, 1000);
  }

  function stopTone(call) {
    if (call.tone) { call.tone.stop(); call.tone = null; }
  }

  function endCall(leg, reason) {
    var call = calls[leg];
    if (!call) { return; }
    stopTone(call);
    clearInterval(call.timer);
    if (call.pc) { try { call.pc.close(); } catch (e) { } }
    if (call.notification) { call.notification.close(); }
    delete calls[leg];
    var reasons = { '486': 'busy', '480': 'unavailable', '404': 'notfound', '403': 'forbidden', '488': 'failed', '408': 'failed', '503': 'unavailable', '484': 'notfound' };
    if (reason && reasons[reason]) {
      toast(text(reasons[reason]), 'warning');
      if (reason === '486') { busyTone(); }
    }

    // a call that rang here and was not taken: the bell has something new
    if (call.incoming && !call.answered) { setTimeout(function () { document.dispatchEvent(new CustomEvent('mp:bell')); }, 1500); }
    emit('calls');
    if (call.card) {
      setCardState(call, 'ended');
      setTimeout(function () {
        if (call.card.parentNode) { call.card.parentNode.removeChild(call.card); }
        root.classList.toggle('has-calls', !!$('[data-call]', root));
      }, 2500);
    }

    releaseMicrophone();
  }

  function dial(number) {
    number = String(number || '').trim();
    if (!number) { return; }
    // The microphone before the call: the browser asks once, and the audio is ready when the server offers.
    microphone().then(function () {
      send({ t: 'dial', number: number });
      lastDialled = number;
      emit('dialled', number);
    }).catch(function () { toast(text('mic-denied'), 'danger'); });
  }

  function pickup(userId) {
    pickupUntil = Date.now() + 6000;
    microphone().then(function () { send({ t: 'pickup', user: userId }); }).catch(function () { toast(text('mic-denied'), 'danger'); });
  }

  // A notification of the system while the tab is not in front (asked for with the first click on the page).
  function notify(call) {
    if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') { return; }
    try {
      call.notification = new Notification(text('call-from').replace('{0}', call.name || call.number || text('unknown')), { tag: 'mp-call-' + call.leg, requireInteraction: true });
      call.notification.onclick = function () { window.focus(); accept(call); };
    } catch (e) { /* not supported here */ }
  }

  function connectedCall() {
    return Object.keys(calls).map(function (k) { return calls[k]; }).filter(function (c) { return c.answered; })[0] || null;
  }

  // ================================================================================================ the cards

  root.addEventListener('click', function (e) {
    var t = e.target;
    var card = t.closest('[data-call]');
    var call = card ? calls[card.getAttribute('data-leg')] : null;
    if (!call) { return; }
    if (t.closest('[data-call-accept]')) { accept(call); }
    else if (t.closest('[data-call-reject]')) { send({ t: 'reject', leg: call.leg }); endCall(call.leg, null); }
    else if (t.closest('[data-call-hangup]')) { send({ t: 'hangup', leg: call.leg }); endCall(call.leg, null); }
    else if (t.closest('[data-call-redirect]')) { if (call.targetMode) { closeTarget(call); } else { openTarget(call, 'deflect'); } }
    else if (t.closest('[data-call-tomailbox]')) { send({ t: 'tomailbox', leg: call.leg }); }
    else if (t.closest('[data-call-transfer]')) { if (call.targetMode) { closeTarget(call); } else { openTarget(call, 'transfer'); } }
    else if (t.closest('[data-call-target-cancel]')) { closeTarget(call); }
    else if (t.closest('[data-call-mute]')) {
      var mute = t.closest('[data-call-mute]');
      var muted = mute.getAttribute('aria-pressed') !== 'true';
      mute.setAttribute('aria-pressed', muted ? 'true' : 'false');
      if (localStream) { localStream.getAudioTracks().forEach(function (track) { track.enabled = !muted; }); }
    } else if (t.closest('[data-call-hold]')) {
      var hold = t.closest('[data-call-hold]');
      var held = hold.getAttribute('aria-pressed') !== 'true';
      hold.setAttribute('aria-pressed', held ? 'true' : 'false');
      send({ t: 'hold', leg: call.leg, on: held });
    } else if (t.closest('[data-call-keypad]')) {
      var pad = $('[data-call-pad]', card);
      pad.hidden = !pad.hidden;
      t.closest('[data-call-keypad]').setAttribute('aria-pressed', pad.hidden ? 'false' : 'true');
    } else if (t.closest('[data-dtmf]')) {
      var digit = t.closest('[data-dtmf]').getAttribute('data-dtmf');
      dtmfTone(digit);
      send({ t: 'dtmf', leg: call.leg, digit: digit });
    }
  });

  // During a call the keys of the keyboard are tones (DTMF), on every page, while nothing is being typed.
  document.addEventListener('keydown', function (e) {
    var active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA' || active.isContentEditable) || e.ctrlKey || e.metaKey || e.altKey) { return; }
    var call = connectedCall();
    if (!call || !/^[0-9*#]$/.test(e.key)) { return; }
    dtmfTone(e.key);
    send({ t: 'dtmf', leg: call.leg, digit: e.key });
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);

  // The first click unlocks the audio of the page (browsers start it only after a gesture) and asks once whether calls may be shown as notifications.
  document.addEventListener('click', function once() {
    audio();
    if ('Notification' in window && Notification.permission === 'default') { Notification.requestPermission().catch(function () { }); }
    document.removeEventListener('click', once);
  });

  // Closing the tab or loading another site ends the calls of this browser: say so first.
  window.addEventListener('beforeunload', function (e) {
    if (connectedCall() && !leaving) { e.preventDefault(); e.returnValue = ''; }
  });

  // ================================================================================================ search

  // Colleagues and groups by name (from the second letter) or by extension (from the first digit), at most eight.
  function search(query) {
    var q = String(query || '').trim();
    var lower = q.toLowerCase();
    var digits = /^[0-9]+$/.test(q);
    if (!digits && lower.length < 2) { return []; }
    var match = function (x) { return digits ? String(x.extension || '').indexOf(q) === 0 : String(x.name || '').toLowerCase().indexOf(lower) >= 0; };
    var people = colleagues.filter(function (p) { return p.extension && match(p); })
      .map(function (p) { return { kind: 'user', id: p.id, name: p.name, extension: p.extension, state: presence[p.id] || 'offline' }; });
    var teams = groupDir.filter(function (g) { return g.extension && match(g); })
      .map(function (g) { return { kind: 'group', id: g.id, name: g.name, extension: g.extension }; });
    return people.concat(teams).slice(0, 8);
  }

  var suggestCount = 0;
  var NUMBER = /^[+0-9*#][0-9*#\s/-]*$/;

  // A field that suggests while one types (an ARIA combobox): the number as typed ("dial 0301234"), colleagues with their state, groups. Arrow keys move,
  // Enter takes the marked entry (or what was typed), Escape closes. onPick(number, entry).
  function suggest(input, list, onPick) {
    var items = [];
    var active = -1;
    var id = 'mp-suggest-' + (++suggestCount);
    list.id = id;
    input.setAttribute('aria-controls', id);

    function numberOf(item) { return item.kind === 'number' ? item.number : item.extension; }

    function mark() {
      Array.prototype.forEach.call(list.children, function (li, i) { li.setAttribute('aria-selected', i === active ? 'true' : 'false'); });
      if (active >= 0) { input.setAttribute('aria-activedescendant', id + '-' + active); } else { input.removeAttribute('aria-activedescendant'); }
    }

    function close() {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }

    function row(item, i) {
      var li = document.createElement('li');
      li.className = 'mp-suggest__item';
      li.id = id + '-' + i;
      li.setAttribute('role', 'option');
      li.setAttribute('data-index', i);
      var lead = document.createElement('span');
      lead.className = 'mat-avatar mat-avatar--sm';
      lead.setAttribute('aria-hidden', 'true');
      var body = document.createElement('span');
      body.className = 'mp-suggest__body';
      var title = document.createElement('span');
      title.className = 'mp-suggest__title';
      var sub = document.createElement('span');
      sub.className = 'mp-suggest__sub';
      if (item.kind === 'number') {
        lead.appendChild(icon('phone'));
        title.textContent = text('dial').replace('{0}', item.number);
      } else if (item.kind === 'user') {
        lead.textContent = initials(item.name);
        var dot = document.createElement('span');
        dot.className = 'mat-avatar__status' + (presenceTone(item.state) ? ' mat-avatar__status--' + presenceTone(item.state) : '');
        lead.appendChild(dot);
        title.textContent = item.name;
        sub.textContent = text('ext') + ' ' + item.extension + ' · ' + presenceText(item.state);
      } else {
        lead.appendChild(icon('layers'));
        title.textContent = item.name;
        sub.textContent = text('group') + ' · ' + text('ext') + ' ' + item.extension;
      }

      body.appendChild(title);
      if (sub.textContent) { body.appendChild(sub); }
      li.appendChild(lead);
      li.appendChild(body);
      return li;
    }

    function render() {
      var q = input.value.trim();
      items = q ? search(q) : [];
      if (NUMBER.test(q)) { items.unshift({ kind: 'number', number: q.replace(/[\s/-]+/g, '') }); }
      list.textContent = '';
      items.forEach(function (item, i) { list.appendChild(row(item, i)); });
      active = items.length ? 0 : -1;
      mark();
      list.hidden = items.length === 0;
      input.setAttribute('aria-expanded', items.length ? 'true' : 'false');
    }

    function take(item) {
      close();
      onPick(numberOf(item), item);
    }

    input.addEventListener('input', render);
    input.addEventListener('focus', function () { if (input.value.trim()) { render(); } });
    input.addEventListener('blur', function () { setTimeout(close, 150); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!items.length) { return; }
        e.preventDefault();
        if (list.hidden) { list.hidden = false; input.setAttribute('aria-expanded', 'true'); }
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        mark();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (!list.hidden && active >= 0 && items[active]) { take(items[active]); } else if (input.value.trim()) { close(); onPick(input.value.trim(), null); }
      } else if (e.key === 'Escape') {
        if (!list.hidden) { close(); } else { input.value = ''; }
        e.stopPropagation();
      }
    });
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) {
      var li = e.target.closest('[data-index]');
      if (li) { take(items[+li.getAttribute('data-index')]); }
    });

    return {
      close: close,
      refresh: render,
      pick: function () { var item = list.hidden ? null : items[active]; return item ? numberOf(item) : input.value.trim(); },
    };
  }

  // ================================================================================================ favourites

  function sameFavourite(f, kind, key) {
    if (f.kind !== kind) { return false; }
    return kind === 'User' ? f.id === key : kind === 'Group' ? f.group === key : f.number === String(key).replace(/[^0-9+*#]/g, '');
  }

  function isFavourite(kind, key) { return favourites.some(function (f) { return sameFavourite(f, kind, key); }); }

  // The star: adds a colleague (kind User, key = id), a group (Group, id) or a number (Number, the number) to the own favourites, or takes it away.
  function setFavourite(kind, key, on, label) {
    var meta = document.querySelector('meta[name="mp-csrf"]');
    var body = new FormData();
    body.append('kind', kind);
    if (kind === 'Number') { body.append('number', key); } else { body.append('id', key); }
    if (label) { body.append('label', label); }
    if (!on) { body.append('remove', '1'); }
    return fetch('/api/phone/favourites', { method: 'POST', credentials: 'same-origin', headers: { 'RequestVerificationToken': meta ? meta.content : '' }, body: body })
      .then(function (r) { return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
      .then(function (res) {
        if (!res.ok) { toast(res.data && res.data.error || text('favourite-failed'), 'error'); return false; }
        favourites = res.data.favourites || [];
        emit('favourites');
        toast(text(on ? 'favourite-added' : 'favourite-removed'), 'success');
        return true;
      })
      .catch(function () { toast(text('favourite-failed'), 'error'); return false; });
  }

  // A click on a favourite: a colleague is called (a ringing call of theirs is picked up), a group or a number is dialled.
  function callFavourite(f) {
    if (f.kind === 'User') {
      var person = colleagues.filter(function (p) { return p.id === f.id; })[0];
      if ((presence[f.id] || 'offline') === 'ringing') { pickup(f.id); } else if (person && person.extension) { dial(person.extension); }
    } else if (f.kind === 'Group') {
      var g = groupDir.filter(function (x) { return x.id === f.group; })[0];
      if (g && g.extension) { dial(g.extension); }
    } else if (f.number) {
      dial(f.number);
    }
  }

  // A page may have changed the favourites (the star of the directory, the editor of "Meine Telefonie"): read them again after every page of the shell.
  document.addEventListener('mp:page', function () {
    if (!ready) { return; }
    fetch('/api/phone', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
      if (!data || !data.allowed) { return; }
      if (JSON.stringify(data.favourites || []) !== JSON.stringify(favourites)) { favourites = data.favourites || []; emit('favourites'); }
    }).catch(function () { /* the next page tries again */ });
  });

  // ================================================================================================ start

  window.MpPhone = {
    dial: dial,
    pickup: pickup,
    send: send,
    dtmf: function (digit) { dtmfTone(digit); },
    on: on,
    search: search,
    suggest: suggest,
    initials: initials,
    presenceTone: presenceTone,
    presenceText: presenceText,
    presence: function (id) { return presence[id] || 'offline'; },
    me: function () { return me; },
    groups: function () { return groups; },
    colleague: function (id) { return colleagues.filter(function (p) { return p.id === id; })[0] || null; },
    favourites: function () { return favourites; },
    isFavourite: isFavourite,
    setFavourite: setFavourite,
    callFavourite: callFavourite,
    group: function (id) { return groupDir.filter(function (g) { return g.id === id; })[0] || null; },
    lastDialled: function () { return lastDialled; },
    ready: function () { return ready; },
    connection: function () { return connection; },
    hasCalls: function () { return Object.keys(calls).length > 0; },
    ringHere: function (value) {
      if (value !== undefined) {
        ringHere = !!value;
        try { localStorage.setItem('mp-ring-here', ringHere ? 'true' : 'false'); } catch (e) { /* storage blocked */ }
        send({ t: 'ring', on: ringHere });
      }

      return ringHere;
    },
    // A full load of a page would end the calls: the person decides (nav.js asks before such a load).
    confirmLeave: function () {
      if (!connectedCall() || !window.MatUi || !window.MatUi.confirm) { return Promise.resolve(true); }
      return window.MatUi.confirm(text('leave'), { ok: text('leave-ok'), danger: true }).then(function (ok) { leaving = !!ok; return leaving; });
    },
  };

  fetch('/api/phone', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (data) {
    if (!data || !data.allowed) { return; }
    me = data.me;
    colleagues = data.colleagues || [];
    groupDir = data.groups || [];
    favourites = data.favourites || [];
    lastDialled = data.lastDialled || null;
    ready = true;
    emit('ready');
    connect();
  }).catch(function () { /* without the server there is no phone; the page says why */ });
})();
