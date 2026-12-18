// A small stand-in for the Claude dashboard runtime, so board/index.html runs
// unchanged outside Claude. It provides the same `dash` API the page uses:
// loader, calc, draw, data, params, setParams, refresh and colors.
//
// Data comes from the Worker's /api/data, which returns the four datasets
// already shaped like the artifact loaders' rows, so the loaders registered by
// the page are kept for reference but never run here.
(function () {
  'use strict';
  var DATASETS = ['tasks', 'closed', 'opened_2026', 'closed_2026'];
  var DATA_URL = window.TB_DATA_URL || '/api/data';
  var state = {};
  var calcs = [];
  var draws = {};
  var params = {};
  var loaded = false;
  var loading = false;
  var drawQueued = false;
  var lastUpdated = null;
  var refreshError = '';

  DATASETS.forEach(function (n) { state[n] = { status: 'loading', data: null }; });

  function runDraw(name) {
    var fn = draws[name];
    if (!fn) return;
    document.querySelectorAll('[data-draw="' + name + '"]').forEach(function (el) {
      try { fn(el); } catch (e) { console.error('Drawing "' + name + '" failed:', e); }
    });
  }
  function drawAll() {
    drawQueued = false;
    Object.keys(draws).forEach(runDraw);
    stamp();
  }
  function queueDraw() {
    if (drawQueued) return;
    drawQueued = true;
    (window.queueMicrotask || function (f) { Promise.resolve().then(f); })(drawAll);
  }

  // Run every calc whose inputs are ready, in the order the page registered
  // them (the page registers inputs before the calcs that use them).
  function recompute() {
    for (var pass = 0; pass < 3; pass++) {
      calcs.forEach(function (c) {
        var ins = c.inputs.map(function (n) { return state[n] || { status: 'error', data: null }; });
        if (ins.some(function (s) { return s.status === 'error'; })) {
          state[c.name] = { status: 'error', data: null, error: 'An input failed to load' };
        } else if (ins.every(function (s) { return s.status === 'ok'; })) {
          try {
            state[c.name] = { status: 'ok', data: c.fn.apply(null, ins.map(function (s) { return s.data; })) };
          } catch (e) {
            console.error('Calc "' + c.name + '" failed:', e);
            state[c.name] = { status: 'error', data: null, error: String(e) };
          }
        } else {
          state[c.name] = { status: 'loading', data: null };
        }
      });
    }
  }

  function setStatusLine(text, isError) {
    var el = document.getElementById('tb-updated');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
  }
  function stamp() {
    if (!lastUpdated) return;
    var mins = Math.round((Date.now() - lastUpdated.getTime()) / 60000);
    var t = lastUpdated.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    var line = 'Updated from ClickUp at ' + t + (mins >= 2 ? ' (' + mins + ' min ago)' : '');
    if (refreshError) line += '. Could not refresh: ' + refreshError;
    setStatusLine(line, !!refreshError);
  }

  function load(fresh) {
    if (loading) return;
    loading = true;
    if (!loaded) setStatusLine('Loading from ClickUp…');
    fetch(DATA_URL + (fresh ? '?fresh=1' : ''), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (r.status === 401) throw new Error('Your sign-in has expired. Reload the page to sign in again.');
          if (!r.ok) throw new Error(body.error || ('The server answered ' + r.status));
          return body;
        });
      })
      .then(function (body) {
        DATASETS.forEach(function (n) {
          var d = body.datasets && body.datasets[n];
          state[n] = d ? { status: 'ok', data: d.rows, truncated: !!d.truncated } : { status: 'error', data: null, error: 'Missing from the server' };
        });
        loaded = true;
        lastUpdated = body.generated_at ? new Date(body.generated_at) : new Date();
        refreshError = body.refresh_error || '';
        recompute();
        drawAll();
      })
      .catch(function (e) {
        console.error(e);
        // Keep showing the last good data if there is any.
        if (!loaded) {
          DATASETS.forEach(function (n) { state[n] = { status: 'error', data: null, error: String(e.message || e) }; });
          recompute();
          drawAll();
        }
        setStatusLine((loaded ? 'Could not refresh: ' : 'Could not load tasks: ') + (e.message || e), true);
      })
      .then(function () { loading = false; });
  }

  window.dash = {
    loader: function () { /* data comes from /api/data; see worker/index.js */ },
    calc: function (name, def) {
      calcs = calcs.filter(function (c) { return c.name !== name; });
      calcs.push({ name: name, inputs: def.inputs || [], fn: def.fn });
      if (loaded) recompute();
      else state[name] = { status: 'loading', data: null };
      queueDraw();
    },
    draw: function (name, fn) {
      if (typeof fn === 'function') { draws[name] = fn; runDraw(name); }
      else runDraw(name);
    },
    data: function (name) { return state[name] || { status: 'error', data: null, error: 'Unknown dataset ' + name }; },
    params: function () { return Object.assign({}, params); },
    setParams: function (p) {
      var refetch = false;
      Object.keys(p || {}).forEach(function (k) {
        var v = p[k];
        if ((k === 'week_end' || k === 'week_ago') && params[k] !== undefined && params[k] !== v) refetch = true;
        if (v == null || v === '') delete params[k]; else params[k] = v;
      });
      if (refetch && loaded) load();
      queueDraw();
    },
    refresh: function () { if (loaded) load(); },
    colors: ['#2f6fdb', '#e0782f', '#2e9e6b', '#8b5cf6', '#d1477a', '#0f9fb5', '#b8860b', '#64748b', '#c2410c', '#4d7c0f']
  };

  // The page's Refresh button: fetch straight from ClickUp, skipping the cache.
  window.tbRefreshNow = function () { load(true); };

  // Keep the "updated" line current, and reload when the screen wakes up
  // after being hidden for a while (the office touchscreen).
  setInterval(stamp, 60000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && loaded && lastUpdated && Date.now() - lastUpdated.getTime() > 15 * 60000) load();
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { load(false); });
  else load(false);
})();
