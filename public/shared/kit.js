/* Shared helpers for every Jhatpat screen. Plain browser JavaScript, no build step. */
(function () {
  'use strict';

  var TOKEN_PREFIX = 'jh_token_';

  function getToken(scope) {
    return localStorage.getItem(TOKEN_PREFIX + scope) || '';
  }

  function setToken(scope, token) {
    if (token) localStorage.setItem(TOKEN_PREFIX + scope, token);
    else localStorage.removeItem(TOKEN_PREFIX + scope);
  }

  async function api(path, opts) {
    var options = opts || {};
    var scope = options.scope || 'customer';
    var headers = {};
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    var token = getToken(scope);
    if (token) headers.Authorization = 'Bearer ' + token;
    var res = await fetch('/api' + path, {
      method: options.method || 'GET',
      headers: headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    var data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) {
      var message = (data.error && data.error.message) || 'Kuch gadbad ho gayi. Dobara try karein.';
      var err = new Error(message);
      err.code = data.error && data.error.code;
      err.status = res.status;
      err.details = data.error && data.error.details;
      throw err;
    }
    return data;
  }

  function money(n) {
    var value = Math.round(Number(n) || 0);
    return '₹' + value.toLocaleString('en-IN');
  }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(message, kind) {
    var host = document.getElementById('toast');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toast';
      host.className = 'toast';
      host.setAttribute('role', 'status');
      document.body.appendChild(host);
    }
    host.textContent = message;
    host.dataset.kind = kind || '';
    host.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { host.classList.remove('show'); }, 2800);
  }

  function timeLabel(ms) {
    var d = new Date(ms);
    return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }

  function dateTimeLabel(ms) {
    var d = new Date(ms);
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  }

  // Short beep for new-order alerts. Silent if the browser blocks audio until a tap.
  function beep() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = beep.ctx || (beep.ctx = new Ctx());
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.15;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
    } catch (e) { /* audio is optional */ }
  }

  window.JH = {
    api: api,
    getToken: getToken,
    setToken: setToken,
    money: money,
    esc: esc,
    toast: toast,
    timeLabel: timeLabel,
    dateTimeLabel: dateTimeLabel,
    beep: beep,
  };
})();
