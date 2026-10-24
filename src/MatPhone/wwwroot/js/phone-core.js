/* MatPhone: the phone of the shell. It lives as long as the tab (nav.js swaps only the page), so a call goes on while the person moves through the app.
   Signalling over the WebSocket /ws/phone (JSON, one message per frame); audio over WebRTC, G.711 inside DTLS-SRTP. The server always offers, the browser answers.
   - incoming {leg, number, name, sdp}: it rings here until the person accepts (answer with our SDP) or rejects.
   - dial: the microphone first, then {t:"dial"}; the server answers with outgoing {leg, sdp}, we answer at once and play the ring tone until "connected".
   - state {leg, state: ringing | connected | held | remote-held}, ended {leg, reason}; presence {id, state}; me {dnd, forward, voicemail, groups}.
   The calls are cards in the call manager of the shell (_CallManager.cshtml: the template and every text, in the language of the person). The ring tones are
   made here (WebAudio). Pages talk to the phone through window.MpPhone (dial, pickup, send, presence, me; on("presence" | "me" | "connection", fn)). */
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
  var colleagues = [];        // { id, name, extension }: the names on the cards
  var socket = null;
  var retry = 1000;
  var connection = 'off';     // off (not allowed or not started) | connecting | online | offline
  var pickupUntil = 0;        // a pickup was asked for: the next incoming call is accepted at once
  var ringHere = true;
  var leaving = false;        // the person agreed to leave the app with a call running: the browser does not ask again
  try { ringHere = localStorage.getItem('mp-ring-here') !== 'false'; } catch (e) { /* storage blocked */ }

  // ================================================================================================ listeners of the pages

  var listeners = { presence: [], me: [], connection: [] };
  function on(kind, fn) {
    listeners[kind].push(fn);
    return function () { listeners[kind] = listeners[kind].filter(function (f) { return f !== fn; }); };
  }

  function emit(kind) {
    var args = Array.prototype.slice.call(arguments, 1);
    listeners[kind].slice().forEach(function (fn) { try { fn.apply(null, args); } catch (e) { /* a page's problem stays the page's */ } });
  }

  function initials(name) {
    var parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    return ((parts[0] || '?').charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : '')).toUpperCase();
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
        toast(text({ transfer: 'transfer-failed', pickup: 'pickup-failed', 'not-allowed': 'not-allowed' }[m.message] || 'failed'), 'danger');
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

  function createCard(call) {
    var card = $('[data-call-template]', root).content.firstElementChild.cloneNode(true);
    card.setAttribute('data-leg', call.leg);
    $('[data-call-avatar]', card).textContent = initials(call.name || call.number);
    $('[data-call-name]', card).textContent = call.name || call.number || text('unknown');
    $('[data-call-number]', card).textContent = call.name ? call.number || '' : '';
    root.prepend(card);
    call.card = card;
    root.classList.add('has-calls');
    return card;
  }

  function setCardState(call, key, tone) {
    var pill = $('[data-call-state]', call.card);
    pill.textContent = text(key);
    pill.className = 'mat-pill mat-pill--' + (tone || 'plain');
    var active = key === 'connected' || key === 'held' || key === 'remote-held';
    $('[data-call-ringing]', call.card).hidden = !(call.incoming && !call.answered);
    $('[data-call-active]', call.card).hidden = !(call.answered || !call.incoming);
    $('[data-call-mute]', call.card).disabled = !active;
    $('[data-call-hold]', call.card).disabled = !active;
    $('[data-call-keypad]', call.card).disabled = !active;
    $('[data-call-transfer]', call.card).disabled = !active;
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
    var call = { leg: m.leg, incoming: true, number: m.number, name: m.name, offer: m.sdp, answered: false };
    calls[m.leg] = call;
    createCard(call);
    setCardState(call, 'incoming', 'warn');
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
    setCardState(call, 'connected', 'ok');
    answerOffer(call, call.offer).then(function (sdp) {
      send({ t: 'answer', leg: call.leg, sdp: sdp });
    }).catch(function () {
      toast(text('mic-denied'), 'danger');
      send({ t: 'reject', leg: call.leg });
      endCall(call.leg, null);
    });
  }

  function outgoing(m) {
    var call = { leg: m.leg, incoming: false, number: m.number, name: nameOf(m.number), answered: false };
    calls[m.leg] = call;
    createCard(call);
    setCardState(call, 'outgoing', 'info');
    answerOffer(call, m.sdp).then(function (sdp) {
      send({ t: 'answer', leg: call.leg, sdp: sdp });
    }).catch(function () {
      toast(text('mic-denied'), 'danger');
      send({ t: 'hangup', leg: call.leg });
      endCall(call.leg, null);
    });
  }

  function nameOf(number) {
    var person = colleagues.filter(function (p) { return p.extension && p.extension === number; })[0];
    return person ? person.name : null;
  }

  function state(leg, value) {
    var call = calls[leg];
    if (!call) { return; }
    if (value === 'ringing') {
      setCardState(call, 'ringing', 'warn');
      if (!call.incoming && !call.tone) { call.tone = ringback(); }
    } else if (value === 'connected') {
      stopTone(call);
      call.answered = true;
      call.connectedAt = call.connectedAt || Date.now();
      setCardState(call, 'connected', 'ok');
      startTimer(call);
    } else if (value === 'held' || value === 'remote-held') {
      setCardState(call, value, 'busy');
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

    if (call.card) {
      setCardState(call, 'ended', 'plain');
      $('[data-call-ringing]', call.card).hidden = true;
      $('[data-call-active]', call.card).hidden = true;
      $('[data-call-pad]', call.card).hidden = true;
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
    } else if (t.closest('[data-call-transfer]')) {
      var ask = window.MatUi && window.MatUi.prompt
        ? window.MatUi.prompt(text('transfer-prompt'), { title: text('transfer-title') })
        : Promise.resolve(null);
      ask.then(function (number) {
        if (number) { send({ t: 'transfer', leg: call.leg, number: String(number) }); }
      });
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

  // ================================================================================================ start

  window.MpPhone = {
    dial: dial,
    pickup: pickup,
    send: send,
    dtmf: function (digit) { dtmfTone(digit); },
    on: on,
    presence: function (id) { return presence[id] || 'offline'; },
    me: function () { return me; },
    groups: function () { return groups; },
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
    connect();
  }).catch(function () { /* without the server there is no phone; the page says why */ });
})();
