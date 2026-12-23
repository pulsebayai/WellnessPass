/* 14 web app start-up watchdog (spec 4.2a, AC-14, ux 3). Plain ES5 classic script, first in <head>. */
(function () {
  var w = window;
  var d = document;
  var shown = false;

  function supported() {
    var c = w.crypto;
    var n = w.navigator;
    return !!(c && c.randomUUID && w.AbortController && w.BroadcastChannel && n && n.locks && ('localStorage' in w));
  }

  function show() {
    if (shown || !d.body || d.getElementById('wp-fallback')) return;
    shown = true;
    var f = d.createElement('div');
    f.id = 'wp-fallback';
    f.setAttribute('data-testid', 'unsupported-browser');
    f.setAttribute('role', 'alert');
    f.setAttribute('style', 'font-family:sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#1a1a1a');
    var h = d.createElement('h1');
    h.textContent = "This browser can't run Wellness Pass";
    var p = d.createElement('p');
    p.textContent = 'Open this page in Chrome on Android, Safari on iPhone or iPad (iOS 17 or later), or Chrome or Edge on a computer.';
    f.appendChild(h);
    f.appendChild(p);
    var r = d.getElementById('root');
    if (r) r.style.display = 'none';
    d.body.appendChild(f);
  }

  function onLoad() {
    setTimeout(function () {
      if (w.__wpBooted !== true) show();
    }, 20000);
  }

  var ok = true;
  try {
    ok = supported();
  } catch (e) {
    ok = true;
  }

  if (!ok) {
    w.__wpUnsupported = true;
    if (d.readyState === 'loading') d.addEventListener('DOMContentLoaded', show);
    else show();
    return;
  }

  if (d.readyState === 'complete') onLoad();
  else w.addEventListener('load', onLoad);
})();
