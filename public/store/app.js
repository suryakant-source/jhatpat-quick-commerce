/* Jhatpat store / picker screen (demo). Plain browser JavaScript, no build step. */
(function () {
  'use strict';

  var JH = window.JH;
  var esc = JH.esc;
  var money = JH.money;
  var root = document.getElementById('app');
  var S = { store: null, orders: [], knownNew: {}, timer: null, firstLoad: true };
  var POLL_MS = 5000;

  function api(path, opts) {
    return JH.api(path, Object.assign({ scope: 'store' }, opts || {}));
  }

  function loginView(message) {
    stopPolling();
    root.innerHTML = '<header class="topbar"><div class="brand"><img src="/icons/icon.svg" alt="" width="32" height="32">' +
      '<strong>Jhatpat store (demo)</strong></div></header>' +
      '<div class="panel"><form id="f-login"><h2>Store login</h2>' +
      '<p class="demo-note">Demo only. Demo logins are listed in the README.</p>' +
      '<label>Username<input name="username" autocomplete="username" required></label>' +
      '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>' +
      '<button class="btn teal" type="submit">Login</button>' +
      (message ? '<p class="error">' + esc(message) + '</p>' : '') + '</form></div>';
  }

  function shell() {
    root.innerHTML = '<header class="topbar"><div class="brand"><strong>' + esc(S.store ? S.store.name : 'Store') + '</strong>' +
      '<span class="small muted">' + esc(S.store ? S.store.colony : '') + '</span></div>' +
      '<span class="spacer"></span><button class="chip-btn" data-act="logout">Logout</button></header>' +
      '<div id="alert"></div><section id="board" class="board"></section>';
  }

  // Only these statuses have store actions. Placed orders need accepting; packing ones need packing or removals.
  function actionsFor(o) {
    var out = [];
    if (o.status === 'placed') out.push(['accept', 'Accept order', 'teal']);
    if (o.status === 'packing') out.push(['packed', 'Mark packed', 'teal']);
    if (o.status === 'placed' || o.status === 'packing') out.push(['cancel', 'Cancel (no stock)', 'danger']);
    return out;
  }

  function card(o) {
    var isNew = o.status === 'placed' && !S.knownNew[o.id] && !S.firstLoad;
    var items = (o.items || []).map(function (it) {
      var canRemove = (o.status === 'placed' || o.status === 'packing') && !it.removed;
      return '<li class="item-line' + (it.removed ? ' removed' : '') + '"><span class="grow">' +
        esc(it.qty + ' x ' + it.name + (it.unit ? ' (' + it.unit + ')' : '')) + '</span>' +
        (it.removed ? '<span class="small">Removed: ' + esc(it.removeReason || 'out of stock') + '</span>' :
          (canRemove ? '<button class="btn small danger" data-act="remove" data-id="' + o.id + '" data-item="' + it.id + '">Out of stock</button>' : '')) +
        '</li>';
    }).join('');
    var acts = actionsFor(o).map(function (a) {
      return '<button class="btn small ' + a[2] + '" data-act="' + a[0] + '" data-id="' + o.id + '">' + esc(a[1]) + '</button>';
    }).join(' ');
    return '<article class="order-card' + (isNew ? ' new' : '') + '"><h3>' + esc(o.orderNo) + ' - ' + esc(o.statusLabel) + '</h3>' +
      '<p class="small muted">Bill ' + money(o.bill && o.bill.grandTotal) + ' - ' + esc(o.address && o.address.area) +
      (o.createdAt ? ' - ' + esc(JH.timeLabel(o.createdAt)) : '') + '</p>' +
      (o.status === 'packed' || o.status === 'rider_assigned' ? '<p>Pickup code for rider: <strong>' + esc(o.pickupCode || '----') + '</strong></p>' : '') +
      '<ul class="list">' + items + '</ul>' +
      (acts ? '<div class="btn-row">' + acts + '</div>' : '') + '</article>';
  }

  function render() {
    var board = document.getElementById('board');
    if (!board) return;
    var active = S.orders.filter(function (o) { return ['placed', 'packing', 'packed', 'rider_assigned', 'picked_up', 'on_the_way'].indexOf(o.status) !== -1; });
    var recent = S.orders.filter(function (o) { return ['delivered', 'cancelled'].indexOf(o.status) !== -1; });
    var newCount = active.filter(function (o) { return o.status === 'placed'; }).length;
    var alert = document.getElementById('alert');
    alert.innerHTML = newCount ? '<div class="alert-bar">' + newCount + ' order(s) waiting to be accepted.</div>' : '';
    board.innerHTML = (active.length ? active.map(card).join('') : '<div class="empty"><p>No open orders right now.</p></div>') +
      (recent.length ? '<h3>Recent</h3>' + recent.slice(0, 10).map(card).join('') : '');
  }

  function alertNewOrders() {
    var fresh = false;
    S.orders.forEach(function (o) {
      if (o.status === 'placed' && !S.knownNew[o.id]) fresh = true;
      if (o.status === 'placed') S.knownNew[o.id] = true;
    });
    if (fresh && !S.firstLoad) JH.beep();
    S.firstLoad = false;
  }

  async function load() {
    try {
      var r = await api('/store/orders');
      S.orders = r.orders || [];
      alertNewOrders();
      render();
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        JH.setToken('store', '');
        return loginView(e.status === 403 ? 'This login is not a store login.' : 'Please login again.');
      }
      JH.toast(e.message, 'bad');
    }
  }

  function startPolling() {
    stopPolling();
    S.timer = setInterval(load, POLL_MS);
  }

  function stopPolling() {
    if (S.timer) clearInterval(S.timer);
    S.timer = null;
  }

  async function boot() {
    if (!JH.getToken('store')) return loginView('');
    try {
      S.store = (await api('/store/me')).store;
    } catch (e) {
      JH.setToken('store', '');
      return loginView('Please login again.');
    }
    shell();
    await load();
    startPolling();
  }

  async function act(name, id, itemId) {
    var path = '/store/orders/' + id + (name === 'remove' ? '/items/' + itemId + '/remove' : '/' + name);
    try {
      await api(path, { method: 'POST', body: {} });
      JH.toast(name === 'remove' ? 'Item removed from the order' : 'Done');
      await load();
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act0 = el.dataset.act;
    if (act0 === 'logout') {
      JH.setToken('store', '');
      return loginView('Logged out.');
    }
    if (act0 === 'remove') return act('remove', Number(el.dataset.id), Number(el.dataset.item));
    if (['accept', 'packed', 'cancel'].indexOf(act0) !== -1) return act(act0, Number(el.dataset.id));
  });

  document.addEventListener('submit', function (e) {
    if (e.target.id !== 'f-login') return;
    e.preventDefault();
    var f = new FormData(e.target);
    api('/staff/login', { method: 'POST', body: { username: f.get('username'), password: f.get('password') } })
      .then(function (res) {
        if (res.role !== 'store') return loginView('This login is not a store login.');
        JH.setToken('store', res.token);
        S.knownNew = {};
        S.firstLoad = true;
        return boot();
      })
      .catch(function (err) { loginView(err.message); });
  });

  boot();
})();
