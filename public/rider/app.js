/* Jhatpat rider screen (demo). Plain browser JavaScript, no build step.
   Live map is not included: the demo shows the store and the customer's area only. */
(function () {
  'use strict';

  var JH = window.JH;
  var esc = JH.esc;
  var money = JH.money;
  var icon = window.JHIcon;
  var root = document.getElementById('app');
  var S = { rider: null, earnings: null, available: [], mine: [], timer: null, knownAvailable: {}, firstLoad: true };
  var POLL_MS = 6000;

  function api(path, opts) {
    return JH.api(path, Object.assign({ scope: 'rider' }, opts || {}));
  }

  function loginView(message) {
    stopPolling();
    root.innerHTML = '<header class="topbar"><div class="brand"><img src="/icons/icon.svg" alt="" width="32" height="32">' +
      '<strong>Jhatpat rider (demo)</strong></div></header>' +
      '<div class="panel"><form id="f-login"><h2>Rider login</h2>' +
      '<p class="demo-note">Demo sign-in only. Test rider logins are listed in the README.</p>' +
      '<label>Username<input name="username" autocomplete="username" required></label>' +
      '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>' +
      '<button class="btn teal" type="submit">Log in</button>' +
      (message ? '<p class="error">' + esc(message) + '</p>' : '') + '</form></div>';
  }

  function stopPolling() {
    if (S.timer) clearInterval(S.timer);
    S.timer = null;
  }

  function jobCard(o, mine) {
    var addr = o.address ? (o.address.line + ', ' + o.address.area) : '';
    var head = '<h3>' + esc(o.orderNo) + ' - ' + esc(o.statusLabel) + '</h3>';
    var pickup = '<p class="small">Pick up from: <strong>' + esc(o.store && o.store.name) + '</strong> (' + esc(o.store && o.store.colony) + ')</p>';
    var drop = '<p class="small">Drop at: ' + esc(addr) + '</p>';
    var cash = o.paymentMethod === 'cod' ? '<p class="small">Cash to collect: <strong>' + money(o.bill && o.bill.grandTotal) + '</strong></p>' : '';
    var body = '';
    if (!mine) {
      body = '<div class="btn-row"><button class="btn teal" data-act="accept" data-id="' + o.id + '">Accept order</button></div>';
    } else if (o.status === 'rider_assigned') {
      body = '<label>Pickup code from store<input inputmode="numeric" maxlength="4" pattern="[0-9]{4}" id="pc-' + o.id + '" placeholder="4-digit code"></label>' +
        '<div class="btn-row"><button class="btn teal" data-act="pickup" data-id="' + o.id + '">Picked up</button>' +
        '<button class="btn ghost" data-act="drop" data-id="' + o.id + '">Return to store</button></div>';
    } else if (o.status === 'picked_up') {
      body = '<div class="btn-row"><button class="btn teal" data-act="start" data-id="' + o.id + '">Start delivery</button></div>';
    } else if (o.status === 'on_the_way') {
      body = '<label>Customer delivery code<input inputmode="numeric" maxlength="4" pattern="[0-9]{4}" id="ot-' + o.id + '" placeholder="4-digit code"></label>' +
        '<label>Cash collected (rupees)<input inputmode="numeric" id="cc-' + o.id + '" value="' + (o.bill ? o.bill.grandTotal : '') + '"></label>' +
        '<div class="btn-row"><button class="btn teal" data-act="deliver" data-id="' + o.id + '">Mark delivered</button></div>';
    }
    return '<article class="order-card' + (!mine && !S.firstLoad && !S.knownAvailable[o.id] ? ' new' : '') + '">' +
      head + pickup + drop + cash + body + '</article>';
  }

  function earningsBlock(e) {
    if (!e) return '';
    return '<section class="panel"><h2>Today</h2>' +
      '<div class="bill-row"><span>Deliveries</span><span>' + esc(e.deliveries) + '</span></div>' +
      '<div class="bill-row"><span>Pay per delivery</span><span>' + money(e.payPerDelivery) + '</span></div>' +
      '<div class="bill-row"><span>Tips</span><span>' + money(e.tips) + '</span></div>' +
      '<div class="bill-row"><span>Your earnings</span><span><strong>' + money(e.earnings) + '</strong></span></div>' +
      '<div class="bill-row"><span>Cash to hand in</span><span>' + money(e.cashToDeposit) + '</span></div>' +
      '</section>';
  }

  function render() {
    var app = document.getElementById('app');
    if (!app || !S.rider) return;
    var r = S.rider;
    var sharing = r.location ? 'Location shared with the store.' : 'Location not shared yet. Allow location to get nearby orders.';
    app.innerHTML = '<header class="topbar"><div class="brand"><strong>' + esc(r.name) + '</strong></div>' +
      '<span class="spacer"></span><button class="chip-btn" data-act="logout">' + icon('log-out') + 'Log out</button></header>' +
      '<section class="panel"><label class="toggle"><input type="checkbox" id="online"' + (r.online ? ' checked' : '') + '> ' +
      (r.online ? 'You are online' : 'You are offline') + '</label>' +
      '<p class="small muted">Turn on to see packed orders waiting for pickup.</p>' +
      '<p class="small muted">' + esc(sharing) + '</p></section>' +
      earningsBlock(S.earnings) +
      '<section class="panel"><h2>Available</h2>' + (r.online ? '' : '<p class="muted">Go online to see jobs.</p>') +
      (r.online && S.available.length ? S.available.map(function (o) { return jobCard(o, false); }).join('') :
        (r.online ? '<p class="muted">No packed orders right now.</p>' : '')) + '</section>' +
      '<section class="panel"><h2>My deliveries</h2>' +
      (S.mine.length ? S.mine.map(function (o) { return jobCard(o, true); }).join('') : '<p class="muted">No active deliveries.</p>') +
      '</section>';
  }

  function apply(st) {
    S.rider = st.rider;
    S.earnings = st.earnings || S.earnings;
    S.available = st.available || [];
    S.mine = st.mine || [];
  }

  async function load() {
    try {
      apply(await api('/rider/state'));
      S.available.forEach(function (o) {
        if (!S.firstLoad && !S.knownAvailable[o.id]) JH.beep();
      });
      S.available.forEach(function (o) { S.knownAvailable[o.id] = true; });
      S.firstLoad = false;
      render();
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        JH.setToken('rider', '');
        return loginView(e.status === 403 ? 'This login is not a rider login.' : 'Please log in again.');
      }
      JH.toast(e.message, 'bad');
    }
  }

  // Sends the phone's position to the server. Silent if the browser or the rider refuses location.
  function shareLocation() {
    if (!navigator.geolocation) return Promise.resolve();
    return new Promise(function (resolve) {
      navigator.geolocation.getCurrentPosition(function (pos) {
        api('/rider/location', { method: 'POST', body: { lat: pos.coords.latitude, lng: pos.coords.longitude } })
          .then(resolve, resolve);
      }, function () { resolve(); }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 8000 });
    });
  }

  function startPolling() {
    stopPolling();
    S.timer = setInterval(function () {
      var typing = document.activeElement && document.activeElement.tagName === 'INPUT' && root.contains(document.activeElement);
      if (S.rider && S.rider.online && !typing) {
        shareLocation();
        load();
      }
    }, POLL_MS);
  }

  async function boot() {
    if (!JH.getToken('rider')) return loginView('');
    startPolling();
    await load();
  }

  function inputVal(id) {
    var el = document.getElementById(id);
    return el ? el.value.trim() : '';
  }

  async function action(name, id) {
    var body = {};
    var path = '/rider/orders/' + id + '/' + name;
    if (name === 'pickup') {
      body.code = inputVal('pc-' + id);
      if (!/^\d{4}$/.test(body.code)) return JH.toast('Enter the 4-digit pickup code', 'bad');
    }
    if (name === 'deliver') {
      body.otp = inputVal('ot-' + id);
      body.cashCollected = Number(inputVal('cc-' + id));
      if (!/^\d{4}$/.test(body.otp)) return JH.toast('Enter the 4-digit delivery code', 'bad');
    }
    try {
      await api(path, { method: 'POST', body: body });
      JH.toast(name === 'deliver' ? 'Delivered' : 'Saved');
      await load();
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var name = el.dataset.act;
    if (name === 'logout') {
      JH.setToken('rider', '');
      return loginView('Logged out.');
    }
    if (['accept', 'pickup', 'drop', 'start', 'deliver'].indexOf(name) !== -1) return action(name, Number(el.dataset.id));
  });

  document.addEventListener('change', function (e) {
    if (e.target.id !== 'online') return;
    api('/rider/online', { method: 'POST', body: { online: e.target.checked } })
      .then(function (st) {
        apply(st);
        render();
        if (S.rider.online) shareLocation().then(load);
      })
      .catch(function (err) { JH.toast(err.message, 'bad'); load(); });
  });

  document.addEventListener('submit', function (e) {
    if (e.target.id !== 'f-login') return;
    e.preventDefault();
    var f = new FormData(e.target);
    api('/staff/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } })
      .then(function (res) {
        if (res.role !== 'rider') return loginView('This login is not a rider login.');
        JH.setToken('rider', res.token);
        S.firstLoad = true;
        S.knownAvailable = {};
        return boot();
      })
      .catch(function (err) { loginView(err.message); });
  });

  boot();
})();
