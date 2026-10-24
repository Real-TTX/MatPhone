/* MatPhone: soft navigation. A link or a form of the app loads the next page with fetch and swaps only the parts of the shell that change: the title, the
   menu (panels and switcher), the breadcrumb, the actions of the top bar and the page (<main>). Everything else stays where it is, above all the phone of the
   shell (phone-core.js) with its connection and its calls: a call goes on while the person moves through the app, the administration included.
   The pages stay Razor Pages: the server renders every page as before, and a page loaded directly (a bookmark, a reload) is the same page.
   A full load happens only when the next page does not fit into this shell: a page without the shell (sign-in, setup), another version of the app, another
   language, a copy kept for offline use. With a call running the person is asked first.
   Events on document: "mp:leave" before a page is swapped out (a page script stops its timers), "mp:page" after the new one is in (detail.main). */
(function () {
  'use strict';

  var doc = document;
  var root = doc.documentElement;
  if (!doc.querySelector('.mat-app') || !window.fetch || !window.history || !history.pushState) { return; }

  var $ = function (sel, scope) { return (scope || doc).querySelector(sel); };
  var $$ = function (sel, scope) { return Array.prototype.slice.call((scope || doc).querySelectorAll(sel)); };
  var version = root.getAttribute('data-sw') || '';
  var language = root.getAttribute('lang') || '';
  var running = null;
  var shown = location.href.split('#')[0];    // the page that is on screen (without its anchor)

  // Addresses that are not pages of the shell: files, the API, the socket, the static files. A link to them works as the browser does it.
  var NOT_PAGES = /^\/(api|ws|voicemail|greeting|health|sw\.js|ui|css|js|img|fonts|manifest\.webmanifest|favicon|robots\.txt|llms\.txt)(\/|$|\.|\?)/i;

  function isPage(url) {
    return url.origin === location.origin && !NOT_PAGES.test(url.pathname);
  }

  function callRunning() { return !!(window.MpPhone && window.MpPhone.hasCalls()); }

  // A full load of the address; with a call running only when the person agrees (it would end the call).
  function hardLoad(url) {
    if (!callRunning() || !window.MpPhone.confirmLeave) {
      location.href = url;
      return;
    }

    window.MpPhone.confirmLeave().then(function (ok) { if (ok) { location.href = url; } });
  }

  // A file as the answer (an export, a backup): saved like a download, the page stays.
  function saveFile(response) {
    var disposition = response.headers.get('content-disposition') || '';
    var match = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(disposition);
    var name = match ? decodeURIComponent(match[1] || match[2]) : (new URL(response.url).pathname.split('/').pop() || 'download');
    return response.blob().then(function (blob) {
      var link = doc.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = name;
      doc.body.appendChild(link);
      link.click();
      setTimeout(function () { URL.revokeObjectURL(link.href); link.remove(); }, 1000);
    });
  }

  function replace(current, next) {
    if (current && next) { current.replaceWith(doc.importNode(next, true)); }
  }

  // The new page into the shell. False when it does not fit (then the caller loads it in full).
  function apply(html, url, push) {
    var next = new DOMParser().parseFromString(html, 'text/html');
    var nextRoot = next.documentElement;
    if (!next.querySelector('.mat-app') || !next.querySelector('main#main') || (nextRoot.getAttribute('data-sw') || '') !== version
      || (nextRoot.getAttribute('lang') || '') !== language || nextRoot.hasAttribute('data-offline-copy')) {
      return false;
    }

    doc.dispatchEvent(new CustomEvent('mp:leave'));

    doc.title = next.title;
    // the menu: its panels (the current item, the badges, which menu is shown), the switcher and its popup
    var nav = $('.mat-nav');
    var foot = $('.mat-nav__foot', nav);
    $$('[data-nav-panel]', nav).forEach(function (panel) { panel.remove(); });
    $$('.mat-nav [data-nav-panel]', next).forEach(function (panel) { nav.insertBefore(doc.importNode(panel, true), foot); });
    replace($('.mat-nav__switch', nav), $('.mat-nav__switch', next));
    replace($('#nav-switch-menu'), next.getElementById('nav-switch-menu'));
    replace($('.mat-crumbs'), $('.mat-crumbs', next));
    replace($('.mat-topbar__actions'), $('.mat-topbar__actions', next));
    var token = $('meta[name="mp-csrf"]', next);
    if (token) { $('meta[name="mp-csrf"]').setAttribute('content', token.getAttribute('content')); }

    var main = doc.importNode($('main#main', next), true);
    $('main#main').replaceWith(main);

    if (push === 'push') { history.pushState({ mp: true }, '', url); } else if (push === 'replace') { history.replaceState({ mp: true }, '', url); }
    shown = location.href.split('#')[0];

    // the drawer of a phone closes, the page starts at the top (or at its anchor), the focus is on the new page
    var shell = $('.mat-app');
    if (shell.classList.contains('is-nav-open')) {
      shell.classList.remove('is-nav-open');
      root.classList.remove('mat-lock');
      $$('[data-nav-toggle]').forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
    }

    var anchor = location.hash && doc.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (anchor) { anchor.scrollIntoView(); } else { var scroller = $('.mat-main'); if (scroller) { scroller.scrollTop = 0; } window.scrollTo(0, 0); }
    main.setAttribute('tabindex', '-1');
    main.focus({ preventScroll: true });

    if (window.MatUi) {
      if (window.MatUi.refresh) {
        window.MatUi.refresh(main);
        $$('.mat-nav [data-nav-panel]').forEach(function (panel) { window.MatUi.refresh(panel); });
      }

      $$('dialog[data-autoopen]', main).forEach(function (d) { window.MatUi.dialog.open(d); });
      $$('[data-toast]', next.body).forEach(function (el) { window.MatUi.toast(el.getAttribute('data-toast'), { tone: el.getAttribute('data-tone') || undefined }); });
    }

    doc.dispatchEvent(new CustomEvent('mp:page', { detail: { main: main } }));
    return true;
  }

  // Loads an address into the shell. push: "push" (a new entry of the history), "replace" or "none" (the way back and forward).
  function load(url, options) {
    options = options || {};
    if (running) { running.abort(); }
    var controller = new AbortController();
    running = controller;
    root.classList.add('is-navigating');
    var method = options.method || 'GET';
    return fetch(url, {
      method: method,
      body: options.body,
      credentials: 'same-origin',
      redirect: 'follow',
      headers: { 'Accept': 'text/html', 'X-MatPhone-Nav': '1' },
      signal: controller.signal,
    }).then(function (response) {
      var type = response.headers.get('content-type') || '';
      if (/attachment/i.test(response.headers.get('content-disposition') || '') || !/text\/html/i.test(type)) {
        return saveFile(response);
      }

      return response.text().then(function (html) {
        // the address the answer came from (a POST redirects to the page that shows the result)
        var finalUrl = response.url || url;
        if (!apply(html, finalUrl, options.push || 'push')) { hardLoad(finalUrl); }
      });
    }).catch(function (error) {
      if (error && error.name === 'AbortError') { return; }
      // no connection: a GET goes the normal way (the service worker shows the kept copy); a POST says so and keeps what was typed
      if (method === 'GET') { hardLoad(url); return; }
      if (window.MatUi) { window.MatUi.toast((window.MpTexts && window.MpTexts('Js.Connection.NotSaved')) || '', { tone: 'warning' }); }
    }).then(function () {
      if (running === controller) {
        running = null;
        root.classList.remove('is-navigating');
      }
    });
  }

  doc.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) { return; }
    var link = e.target.closest && e.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || link.hasAttribute('data-hard') || (link.target && link.target !== '_self')) { return; }
    var href = link.getAttribute('href');
    if (!href || href.charAt(0) === '#' || /^(mailto|tel|javascript):/i.test(href)) { return; }
    var url = new URL(link.href, location.href);
    if (!isPage(url)) { return; }
    // an anchor on the same page
    if (url.pathname === location.pathname && url.search === location.search && url.hash) { return; }
    e.preventDefault();
    load(url.href, { push: 'push' });
  });

  // Forms: after validation, confirmation and the guard against sending twice (all MatUi, on document before this one).
  doc.addEventListener('submit', function (e) {
    if (e.defaultPrevented) { return; }
    var form = e.target;
    var submitter = e.submitter || null;
    if (!form || form.hasAttribute('data-hard')) { return; }
    var target = (submitter && submitter.getAttribute('formtarget')) || form.getAttribute('target') || '';
    if (target && target !== '_self') { return; }
    var action = new URL((submitter && submitter.getAttribute('formaction')) || form.getAttribute('action') || location.href, location.href);
    if (!isPage(action)) { return; }
    var method = ((submitter && submitter.getAttribute('formmethod')) || form.getAttribute('method') || 'get').toLowerCase();
    var data;
    try { data = new FormData(form, submitter); } catch (err) {
      data = new FormData(form);
      if (submitter && submitter.name) { data.append(submitter.name, submitter.value); }
    }

    e.preventDefault();
    if (method === 'post') {
      load(action.href, { method: 'POST', body: data, push: 'push' });
    } else {
      action.search = new URLSearchParams(data).toString();
      load(action.href, { push: 'push' });
    }
  });

  // Back and forward: the page of that entry (an entry that differs only by its anchor is the same page).
  window.addEventListener('popstate', function () {
    if (location.href.split('#')[0] === shown) { return; }
    load(location.href, { push: 'none' });
  });

  // The first entry is ours as well, so the way back to it is soft too.
  history.replaceState({ mp: true }, '', location.href);

  window.MpNav = {
    go: function (url) { return load(new URL(url, location.href).href, { push: 'push' }); },
    reload: function () { return load(location.href, { push: 'replace' }); },
  };
})();
