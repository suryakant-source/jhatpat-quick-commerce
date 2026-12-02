/* Jhatpat store / picker screen (demo). Plain browser JavaScript, no build step. */
(function () {
  'use strict';

  var JH = window.JH;
  var esc = JH.esc;
  var money = JH.money;
  var root = document.getElementById('app');
  var S = {
    store: null, tab: 'orders', orders: [], pick: [], low: [], lowAt: 5,
    replace: null, knownNew: {}, timer: null, firstLoad: true,
  };
  var POLL_MS = 5000;
  var TABS = [['orders', 'Orders'], ['picklist', 'Pick list'], ['lowstock', 'Low stock']];

  function api(path, opts) {
    return JH.api(path, Object.assign({ scope: 'store' }, opts || {}));
  }

  function loginView(message) {
    stopPolling();
    root.innerHTML = '<header class="topbar"><div class="brand"><img src="/icons/icon.svg" alt="" width="32" height="32">' +
      '<strong>Jhatpat store (demo)</strong></div></header>' +
      '<div class="panel"><form id="f-login"><h2>Log in to the store</h2>' +
      '<p class="demo-note">Demo only. Demo logins are listed in the README.</p>' +
      '<label>Username<input name="username" autocomplete="username" required></label>' +
      '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>' +
      '<button class="btn teal" type="submit">Log in</button>' +
      (message ? '<p class="error">' + esc(message) + '</p>' : '') + '</form></div>';
  }

  function shell() {
    root.innerHTML = '<header class="topbar"><div class="brand"><strong>' + esc(S.store ? S.store.name : 'Store') + '</strong>' +
      '<span class="small muted">' + esc(S.store ? S.store.colony : '') + '</span></div>' +
      '<span class="spacer"></span><button class="chip-btn" data-act="logout">Logout</button></header>' +
      '<nav class="tabs">' + TABS.map(function (t) {
        return '<button data-tab="' + t[0] + '"' + (S.tab === t[0] ? ' class="on"' : '') + '>' + t[1] + '</button>';
      }).join('') + '</nav>' +
      '<div id="alert"></div><section id="board" class="board"></section>';
  }

  // Only these statuses have store actions. Placed orders need accepting; packing ones need packing or removals.
  function actionsFor(o) {
    var out = [];
    if (o.status === 'placed') out.push(['accept', 'Accept order', 'teal']);
    if (o.status === 'packing') out.push(['packed', 'Mark as packed', 'teal']);
    if (o.status === 'placed' || o.status === 'packing') out.push(['cancel', 'Cancel order (no stock)', 'danger']);
    return out;
  }

  function replacePanel(o, it) {
    var r = S.replace;
    if (!r || r.itemId !== it.id) return '';
    if (!r.options.length) {
      return '<div class="replace-box"><p class="small">No replacement in stock for ' + esc(it.name) + ' in the same category.</p>' +
        '<button class="btn small ghost" data-act="replace-close">Close</button></div>';
    }
    return '<div class="replace-box"><p class="small">Swap ' + esc(it.name) + ' for:</p>' + r.options.map(function (p) {
      var diff = p.refundDifference;
      var note = diff > 0 ? ' - refund ' + money(diff) : (diff < 0 ? ' - extra ' + money(-diff) : '');
      return '<button class="btn small teal" data-act="replace-pick" data-id="' + o.id + '" data-item="' + it.id +
        '" data-pid="' + p.id + '">' + esc(p.name + ' (' + p.unit + ') ' + money(p.price) + note) + '</button> ';
    }).join('') + '<div class="btn-row"><button class="btn small ghost" data-act="replace-close">Close</button></div></div>';
  }

  function card(o) {
    var isNew = o.status === 'placed' && !S.knownNew[o.id] && !S.firstLoad;
    var canEdit = o.status === 'placed' || o.status === 'packing';
    var items = (o.items || []).map(function (it) {
      var canRemove = canEdit && !it.removed;
      var right = '';
      if (it.removed) right = '<span class="small">Removed: ' + esc(it.removeReason || 'out of stock') + '</span>' +
        (canEdit ? ' <button class="btn small ghost" data-act="replace-open" data-id="' + o.id + '" data-item="' + it.id + '">Replace</button>' : '');
      else if (canRemove) right = '<button class="btn small danger" data-act="remove" data-id="' + o.id + '" data-item="' + it.id + '">Remove from order</button>';
      return '<li class="item-line' + (it.removed ? ' removed' : '') + '"><span class="grow">' +
        esc(it.qty + ' x ' + it.name + (it.unit ? ' (' + it.unit + ')' : '')) + '</span>' + right + replacePanel(o, it) + '</li>';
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

  function renderOrders(board) {
    var active = S.orders.filter(function (o) { return ['placed', 'packing', 'packed', 'rider_assigned', 'picked_up', 'on_the_way'].indexOf(o.status) !== -1; });
    var recent = S.orders.filter(function (o) { return ['delivered', 'cancelled'].indexOf(o.status) !== -1; });
    var newCount = active.filter(function (o) { return o.status === 'placed'; }).length;
    var alert = document.getElementById('alert');
    alert.innerHTML = newCount ? '<div class="alert-bar">' + newCount + (newCount === 1 ? ' new order is' : ' new orders are') + ' waiting to be accepted.</div>' : '';
    board.innerHTML = (active.length ? active.map(card).join('') : '<div class="empty"><p>No open orders. New ones appear here on their own.</p></div>') +
      (recent.length ? '<h3>Recent</h3>' + recent.slice(0, 10).map(card).join('') : '');
  }

  function renderPickList(board) {
    var rows = S.pick.length ? '<div class="table-wrap"><table><thead><tr><th>Item</th><th>Unit</th><th>Total qty</th><th>Orders</th></tr></thead><tbody>' +
      S.pick.map(function (i) {
        return '<tr><td>' + esc(i.name) + '</td><td>' + esc(i.unit) + '</td><td><strong>' + esc(i.qty) + '</strong></td><td>' + esc(i.orders) + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="empty"><p>Nothing to pick right now.</p></div>';
    board.innerHTML = '<article class="order-card"><h3>Pick list</h3><p class="small muted">Everything across open orders that are not yet packed.</p>' + rows + '</article>';
  }

  function renderLowStock(board) {
    var rows = S.low.length ? '<div class="table-wrap"><table><thead><tr><th>SKU</th><th>Item</th><th>Free qty</th></tr></thead><tbody>' +
      S.low.map(function (i) {
        return '<tr><td>' + esc(i.sku) + '</td><td>' + esc(i.name) + ' (' + esc(i.unit) + ')</td><td>' + esc(i.free_qty) + '</td></tr>';
      }).join('') + '</tbody></table></div>' : '<div class="empty"><p>Every item has enough stock.</p></div>';
    board.innerHTML = '<article class="order-card"><h3>Low stock</h3><p class="small muted">Items with ' + esc(S.lowAt) +
      ' or fewer free units. Ask the admin to restock.</p>' + rows + '</article>';
  }

  function render() {
    var board = document.getElementById('board');
    if (!board) return;
    if (S.tab === 'picklist') return renderPickList(board);
    if (S.tab === 'lowstock') return renderLowStock(board);
    renderOrders(board);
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

  function handleAuthError(e) {
    if (e.status === 401 || e.status === 403) {
      JH.setToken('store', '');
      loginView(e.status === 403 ? 'This login is not a store login.' : 'Please login again.');
      return true;
    }
    return false;
  }

  // Loads whichever screen is open. Orders always refresh so the new-order alert keeps working.
  async function load() {
    try {
      var r = await api('/store/orders');
      S.orders = r.orders || [];
      alertNewOrders();
      if (S.tab === 'picklist') S.pick = (await api('/store/picklist')).items || [];
      if (S.tab === 'lowstock') {
        var low = await api('/store/low-stock');
        S.low = low.items || [];
        S.lowAt = low.threshold;
      }
      render();
    } catch (e) {
      if (handleAuthError(e)) return;
      JH.toast(e.message, 'bad');
    }
  }

  async function switchTab(tab) {
    S.tab = tab;
    S.replace = null;
    shell();
    await load();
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

  async function openReplace(orderId, itemId) {
    try {
      var r = await api('/store/orders/' + orderId + '/items/' + itemId + '/replacements');
      var item = null;
      S.orders.forEach(function (o) {
        if (o.id !== orderId) return;
        (o.items || []).forEach(function (it) { if (it.id === itemId) item = it; });
      });
      S.replace = { orderId: orderId, itemId: itemId, options: r.options || [], name: item ? item.name : '' };
      render();
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function replaceWith(orderId, itemId, productId) {
    try {
      await api('/store/orders/' + orderId + '/items/' + itemId + '/replace', { method: 'POST', body: { productId: productId } });
      S.replace = null;
      JH.toast('Item replaced');
      await load();
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  document.addEventListener('click', function (e) {
    var tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) return switchTab(tabBtn.dataset.tab);
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act0 = el.dataset.act;
    if (act0 === 'logout') {
      JH.setToken('store', '');
      return loginView('Logged out.');
    }
    if (act0 === 'remove') return act('remove', Number(el.dataset.id), Number(el.dataset.item));
    if (act0 === 'replace-open') return openReplace(Number(el.dataset.id), Number(el.dataset.item));
    if (act0 === 'replace-close') { S.replace = null; return render(); }
    if (act0 === 'replace-pick') return replaceWith(Number(el.dataset.id), Number(el.dataset.item), Number(el.dataset.pid));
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
        S.tab = 'orders';
        return boot();
      })
      .catch(function (err) { loginView(err.message); });
  });

  boot();
})();
