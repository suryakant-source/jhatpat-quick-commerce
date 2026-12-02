/* Jhatpat customer app. Plain browser JavaScript with hash routes and no build step. */
(function () {
  'use strict';

  var JH = window.JH;
  var esc = JH.esc;
  var money = JH.money;
  var app = document.getElementById('app');
  var cartbar = document.getElementById('cartbar');
  var DEFAULT_TINT = '#E8F1EF';
  var REASON_TEXT = {
    customer_cancelled: 'Cancelled by you',
    store_cancelled: 'Cancelled by the store',
    out_of_stock: 'Items out of stock',
    admin_cancelled: 'Cancelled by Jhatpat',
  };

  function load(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key));
      return v === null || v === undefined ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function save(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  }

  var state = {
    config: null,
    areas: null,
    loc: load('jh_loc', null),
    cart: load('jh_cart', {}),
    tip: load('jh_tip', 0),
    coupon: load('jh_coupon', ''),
    addrId: load('jh_addr', null),
    addresses: [],
    catalog: null,
    products: {},
    categories: {},
    loginPhone: '',
    loginDemo: '',
    returnTo: '#/',
  };

  var seq = 0;
  var pollTimer = null;

  function loggedIn() {
    return Boolean(JH.getToken('customer'));
  }

  function storeName(s) {
    return typeof s === 'string' ? s : (s && s.name) || '';
  }

  function pointQuery(p) {
    return 'lat=' + encodeURIComponent(p.lat) + '&lng=' + encodeURIComponent(p.lng);
  }

  function maxQty(p) {
    return typeof p.free_qty === 'number' ? Math.max(0, p.free_qty) : 20;
  }

  function tintOf(p) {
    var c = state.categories[p.category_id];
    return (c && c.tint) || DEFAULT_TINT;
  }

  function cartCount() {
    return Object.keys(state.cart).reduce(function (n, k) { return n + state.cart[k]; }, 0);
  }

  function cartSubtotal() {
    return Object.keys(state.cart).reduce(function (sum, k) {
      var p = state.products[k];
      return sum + (p ? p.price * state.cart[k] : 0);
    }, 0);
  }

  function go(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  }

  function setLoc(loc) {
    state.loc = loc;
    save('jh_loc', loc);
    state.catalog = null;
  }

  function topBar(title, showBack) {
    var back = showBack === false ? '' :
      '<button class="icon-btn" data-act="back" aria-label="Back">&larr;</button>';
    return '<header class="topbar">' + back +
      '<div class="brand"><strong>' + esc(title) + '</strong></div><span class="spacer"></span></header>';
  }

  function homeBar(area, etaMin) {
    var label = etaMin ? 'Delivery in ~' + etaMin + ' min' : 'Set location';
    return '<header class="topbar"><div class="brand"><img src="/icons/icon.svg" alt="" width="32" height="32">' +
      '<strong>Jhatpat</strong></div><span class="spacer"></span>' +
      '<button class="chip-btn" data-act="orders">Orders</button> ' +
      '<button class="chip-btn" data-act="location">' + esc(label) + '<small>' + esc(area || 'Choose area') + '</small></button></header>';
  }

  function stepperHtml(p, small) {
    var qty = state.cart[p.id] || 0;
    var cap = maxQty(p);
    if (!qty) {
      if (cap <= 0) return '<div class="sold-out">Out of stock</div>';
      return '<button class="add-btn" data-act="add" data-pid="' + p.id + '">ADD</button>';
    }
    return '<div class="stepper' + (small ? ' small-step' : '') + '">' +
      '<button data-act="dec" data-pid="' + p.id + '" aria-label="Remove one">-</button>' +
      '<span>' + qty + '</span>' +
      '<button data-act="inc" data-pid="' + p.id + '" aria-label="Add one"' + (qty >= cap ? ' disabled' : '') + '>+</button></div>';
  }

  function cardHtml(p) {
    var off = p.mrp > p.price ? Math.round((1 - p.price / p.mrp) * 100) : 0;
    return '<div class="card">' +
      (p.bestseller ? '<span class="badge">Bestseller</span>' : '') +
      '<a class="card-link" href="#/p/' + p.id + '">' +
      '<div class="art" style="background:' + esc(tintOf(p)) + '">' + esc(p.emoji) + '</div>' +
      '<div class="name">' + esc(p.name) + '</div>' +
      '<div class="unit">' + esc(p.unit) + '</div></a>' +
      '<div class="price-line"><span class="price">' + money(p.price) + '</span>' +
      (off ? ' <span class="mrp">' + money(p.mrp) + '</span> <span class="off">' + off + '% off</span>' : '') + '</div>' +
      '<div class="stepper-slot" data-pid="' + p.id + '">' + stepperHtml(p) + '</div></div>';
  }

  function refreshSlots() {
    var slots = document.querySelectorAll('.stepper-slot[data-pid]');
    Array.prototype.forEach.call(slots, function (el) {
      var id = el.dataset.pid;
      var p = state.products[id] || { id: Number(id), free_qty: 20 };
      el.innerHTML = stepperHtml(p);
    });
  }

  function updateCartBar() {
    var n = cartCount();
    var show = n > 0 && (location.hash || '#/').indexOf('#/cart') !== 0;
    cartbar.hidden = !show;
    if (show) {
      var priced = Object.keys(state.cart).every(function (k) { return Boolean(state.products[k]); });
      cartbar.innerHTML = '<span class="lhs"><strong>' + n + ' item' + (n > 1 ? 's' : '') + '</strong>' +
        (priced ? '<small>Subtotal ' + money(cartSubtotal()) + '</small>' : '') + '</span><span>View cart</span>';
    }
  }

  function onCartChange() {
    refreshSlots();
    updateCartBar();
    if ((location.hash || '#/').indexOf('#/cart') === 0) route();
  }

  function setQty(id, qty) {
    var p = state.products[id];
    var cap = p ? maxQty(p) : 20;
    var next = Math.max(0, Math.min(qty, cap));
    if (qty > cap) JH.toast('Only ' + cap + ' left in stock here', 'bad');
    if (next === 0) delete state.cart[id];
    else state.cart[id] = next;
    save('jh_cart', state.cart);
    onCartChange();
  }

  function needLogin(my) {
    if (my !== undefined && my !== seq) return;
    state.returnTo = location.hash || '#/';
    app.innerHTML = topBar('Login', true) +
      '<div class="empty"><h2>Login required</h2><p>Login with your mobile number to continue.</p>' +
      '<button class="btn teal" data-act="login" data-ret="' + esc(state.returnTo) + '">Login</button></div>';
  }

  async function renderLocation(my, first) {
    if (!state.areas) {
      state.areas = (await JH.api('/areas')).areas || [];
      if (my !== seq) return;
    }
    var list = state.areas.map(function (a, i) {
      var sub = a.serviceable ? 'Delivery from ' + storeName(a.store) + ' (' + a.distanceKm + ' km)' : 'Not delivering yet';
      return '<button class="area' + (a.serviceable ? '' : ' off') + '" data-act="pick-area" data-idx="' + i + '">' +
        '<span class="name">' + esc(a.name) + '</span><small>' + esc(sub) + '</small></button>';
    }).join('');
    app.innerHTML = topBar(first ? 'Choose your area' : 'Choose area', !first) +
      '<p class="muted">Pick the area you want groceries delivered to. This decides the nearest store and delivery time.</p>' +
      '<button class="btn teal" data-act="use-geo">Use my current location</button>' +
      '<div class="panel">' + list + '</div>';
  }

  async function renderHome(my) {
    if (!state.loc) return renderLocation(my, true);
    var data = await JH.api('/catalog?' + pointQuery(state.loc));
    if (my !== seq) return;
    state.catalog = data;
    state.categories = {};
    (data.categories || []).forEach(function (c) { state.categories[c.id] = c; });
    (data.products || []).forEach(function (p) { state.products[p.id] = p; });
    var area = state.loc.area || '';
    var html = homeBar(area, data.serviceable ? data.etaMin : 0) +
      '<p class="demo-note">Demo app. Payments and OTP are fake.</p>';
    if (!data.serviceable) {
      html += '<div class="empty"><h2>No delivery in this area yet</h2>' +
        '<p>' + (data.store ? 'Nearest store: ' + esc(storeName(data.store)) + '. It does not reach here yet.' : 'Try another area.') + '</p>' +
        '<button class="btn teal" data-act="location">Change area</button></div>';
      app.innerHTML = html;
      return;
    }
    var banners = (data.banners || []).map(function (b) {
      return '<div class="banner" style="background:' + esc(b.color) + '"><div><div class="big">' + esc(b.title) +
        '</div><div>' + esc(b.subtitle) + '</div></div><div class="emoji">' + esc(b.emoji) + '</div></div>';
    }).join('');
    var tiles = (data.categories || []).map(function (c) {
      return '<button class="tile" data-act="scroll" data-target="cat-' + esc(c.slug) + '">' +
        '<span class="ico" style="background:' + esc(c.tint) + '">' + esc(c.emoji) + '</span><span>' + esc(c.name) + '</span></button>';
    }).join('');
    var bestsellers = (data.products || []).filter(function (p) { return p.bestseller; });
    var sections = '';
    if (bestsellers.length) {
      sections += '<section class="section" id="cat-bestsellers"><div class="row-head"><h2>Bestsellers</h2></div><div class="row">' +
        bestsellers.map(cardHtml).join('') + '</div></section>';
    }
    (data.categories || []).forEach(function (c) {
      var items = (data.products || []).filter(function (p) { return p.category_id === c.id; });
      if (!items.length) return;
      sections += '<section class="section" id="cat-' + esc(c.slug) + '"><div class="row-head"><h2>' + esc(c.name) +
        '</h2></div><div class="row">' + items.map(cardHtml).join('') + '</div></section>';
    });
    html += '<label class="search"><input type="search" id="q" placeholder="Search atta, dal, milk, soap" autocomplete="off"></label>' +
      '<div id="results" class="grid" hidden></div>' +
      '<div id="sections"><div class="banners">' + banners + '</div>' +
      '<div class="tiles">' + tiles + '</div>' + sections + '</div>';
    app.innerHTML = html;
  }

  function onSearch(text) {
    var results = document.getElementById('results');
    var sections = document.getElementById('sections');
    if (!results || !sections) return;
    var term = text.trim().toLowerCase();
    if (!term) {
      results.hidden = true;
      results.innerHTML = '';
      sections.hidden = false;
      return;
    }
    var list = ((state.catalog && state.catalog.products) || []).filter(function (p) {
      return (p.name + ' ' + (p.brand || '') + ' ' + p.unit).toLowerCase().indexOf(term) !== -1;
    });
    results.innerHTML = list.length ? list.map(cardHtml).join('') :
      '<div class="empty">Nothing found for "' + esc(text) + '"</div>';
    results.hidden = false;
    sections.hidden = true;
  }

  async function renderProduct(my, id) {
    if (!state.loc) return renderLocation(my, true);
    var data = await JH.api('/products/' + encodeURIComponent(id) + '?' + pointQuery(state.loc));
    if (my !== seq) return;
    var p = data.product;
    var stock = data.stock || {};
    p.free_qty = typeof stock.available === 'number' ? stock.available : (stock.qty || 0);
    state.products[p.id] = p;
    var off = p.mrp > p.price ? Math.round((1 - p.price / p.mrp) * 100) : 0;
    var stockNote = p.free_qty <= 0 ? 'Out of stock at this store' :
      (stock.low ? 'Only ' + p.free_qty + ' left' : 'In stock at ' + esc(storeName(data.store)));
    var similar = (data.similar || []).map(function (s) {
      state.products[s.id] = s;
      return cardHtml(s);
    }).join('');
    app.innerHTML = topBar(p.name, true) +
      '<div class="art-big" style="background:' + esc(tintOf(p)) + '">' + esc(p.emoji) + '</div>' +
      '<div class="muted small">' + esc(p.brand || '') + '</div>' +
      '<h1>' + esc(p.name) + '</h1>' +
      '<div class="muted">' + esc(p.unit) + '</div>' +
      '<div class="price-line"><span class="price">' + money(p.price) + '</span>' +
      (off ? ' <span class="mrp">' + money(p.mrp) + '</span> <span class="off">' + off + '% off</span>' : '') + '</div>' +
      '<div class="track-note">' + esc(stockNote) + '</div>' +
      '<div class="stepper-slot" data-pid="' + p.id + '">' + stepperHtml(p) + '</div>' +
      '<p>' + esc(p.description || '') + '</p>' +
      (similar ? '<div class="section"><div class="row-head"><h2>Similar items</h2></div><div class="row">' + similar + '</div></div>' : '');
  }

  function reasonText(line) {
    if (line.reason === 'out_of_stock') {
      return line.availableQty > 0 ? 'Only ' + line.availableQty + ' left' : 'Out of stock';
    }
    return 'Not available here';
  }

  function selectedAddress() {
    var list = state.addresses || [];
    if (!list.length) return null;
    var hit = list.filter(function (a) { return a.id === state.addrId; })[0];
    return hit || list[0];
  }

  function deliveryPoint() {
    var a = selectedAddress();
    return a ? { lat: a.lat, lng: a.lng } : state.loc;
  }

  function addressBlock(areas) {
    var addrs = state.addresses || [];
    var sel = selectedAddress();
    var html = '<h2 class="section-title">Deliver to</h2>';
    if (!addrs.length) html += '<p class="muted">No saved address yet. Add one below.</p>';
    html += '<div class="panel">' + addrs.map(function (a) {
      var on = sel && sel.id === a.id;
      return '<button class="list-item" data-act="pick-addr" data-id="' + a.id + '">' +
        '<span class="grow"><strong>' + esc(a.label) + (on ? ' (selected)' : '') + '</strong>' +
        '<span class="small muted" style="display:block">' + esc(a.line + ', ' + a.area) + '</span></span></button>';
    }).join('') + '</div>';
    html += '<button class="btn ghost small" data-act="toggle-addr">Add new address</button>';
    var options = areas.filter(function (a) { return a.serviceable; }).map(function (a) {
      return '<option>' + esc(a.name) + '</option>';
    }).join('');
    html += '<form id="f-addr" class="panel"' + (addrs.length ? ' hidden' : '') + '>' +
      '<label>Label<select name="label"><option>Home</option><option>Work</option><option>Other</option></select></label>' +
      '<label>Flat, house, street<input type="text" name="line" maxlength="200" required></label>' +
      '<label>Area<select name="area">' + options + '</select></label>' +
      '<button class="btn teal" type="submit">Save address</button></form>';
    return html;
  }

  async function renderCart(my) {
    if (!state.loc) return renderLocation(my, true);
    var ids = Object.keys(state.cart);
    if (!ids.length) {
      app.innerHTML = topBar('Cart', true) +
        '<div class="empty"><h2>Your cart is empty</h2><p>Add some groceries to get started.</p>' +
        '<button class="btn teal" data-act="home">Shop now</button></div>';
      return;
    }
    if (loggedIn()) {
      state.addresses = (await JH.api('/addresses')).addresses || [];
      if (my !== seq) return;
    } else {
      state.addresses = [];
    }
    if (!state.areas) {
      state.areas = (await JH.api('/areas')).areas || [];
      if (my !== seq) return;
    }
    var point = deliveryPoint();
    var items = ids.map(function (id) { return { productId: Number(id), qty: state.cart[id] }; });
    var quote = await JH.api('/cart/quote', {
      method: 'POST',
      body: { items: items, lat: point.lat, lng: point.lng, couponCode: state.coupon || null, tip: state.tip },
    });
    if (my !== seq) return;

    var anyUnavailable = quote.lines.some(function (l) { return !l.available; });
    var lines = quote.lines.map(function (l) {
      var p = state.products[l.productId] || {
        id: l.productId,
        free_qty: typeof l.availableQty === 'number' ? l.availableQty : 20,
      };
      return '<div class="list-item' + (l.available ? '' : ' item-line removed') + '">' +
        '<div class="thumb">' + esc(l.emoji) + '</div>' +
        '<div class="grow"><strong>' + esc(l.name) + '</strong><div class="muted small">' + esc(l.unit) + '</div>' +
        (l.available ? '' : '<div class="pill bad">' + esc(reasonText(l)) + '</div>') + '</div>' +
        '<div>' + money(l.price * l.qty) + '</div>' +
        '<div class="slot-wrap"><div class="stepper-slot" data-pid="' + l.productId + '">' + stepperHtml(p, true) + '</div></div></div>';
    }).join('');

    var bill = quote.bill;
    var rowsHtml = '<div class="bill-row"><span>Items total</span><span>' + money(bill.itemsTotal) + '</span></div>' +
      (bill.discount ? '<div class="bill-row discount"><span>Coupon ' + esc(bill.couponCode) + '</span><span>-' + money(bill.discount) + '</span></div>' : '') +
      '<div class="bill-row"><span>Delivery fee</span><span>' + (bill.deliveryFee ? money(bill.deliveryFee) : 'Free') + '</span></div>' +
      '<div class="bill-row"><span>Handling fee</span><span>' + money(bill.handlingFee) + '</span></div>' +
      '<div class="bill-row"><span>Tax</span><span>' + money(bill.tax) + '</span></div>' +
      '<div class="bill-row"><span>Tip</span><span>' + money(bill.tip) + '</span></div>' +
      '<div class="bill-row total"><span>To pay (cash on delivery)</span><span>' + money(bill.grandTotal) + '</span></div>';

    var couponNote = bill.couponMessage || (quote.coupon && quote.coupon.message) || '';
    var opts = (state.config && state.config.tip && state.config.tip.options) || [0, 10, 20, 50];
    var tipChips = opts.map(function (v) {
      return '<button class="chip' + (state.tip === v ? ' on' : '') + '" data-act="tip" data-v="' + v + '">' +
        (v ? money(v) : 'No tip') + '</button>';
    }).join('');

    var addr = addressBlock(state.areas);
    var placeReason = '';
    var canPlace = quote.serviceable && !anyUnavailable && loggedIn() && Boolean(selectedAddress());
    if (!quote.serviceable) placeReason = 'Delivery is not available for this area.';
    else if (anyUnavailable) placeReason = 'Remove or reduce the unavailable items first.';
    else if (!loggedIn()) placeReason = 'Login to place your order.';
    else if (!selectedAddress()) placeReason = 'Add a delivery address.';

    var loginBlock = loggedIn() ? '' :
      '<div class="panel"><p>Login with your mobile number to choose an address and order.</p>' +
      '<button class="btn teal" data-act="login" data-ret="#/cart">Login</button></div>';

    app.innerHTML = topBar('Cart', true) +
      '<div class="panel">' + lines + '</div>' +
      '<div class="field-row cart-pad"><input type="text" id="coupon-in" value="' + esc(state.coupon) + '" placeholder="Coupon code" maxlength="20">' +
      '<button class="btn small" data-act="apply-coupon">Apply</button>' +
      (state.coupon ? '<button class="btn ghost small" data-act="remove-coupon">Remove</button>' : '') + '</div>' +
      (couponNote ? '<p class="muted small cart-pad">' + esc(couponNote) + '</p>' : '') +
      '<div class="panel">' + rowsHtml + '</div>' +
      '<h2 class="section-title cart-pad">Tip for your rider</h2><div class="tip-chips cart-pad">' + tipChips + '</div>' +
      loginBlock + (loggedIn() ? addr : '') +
      '<div class="panel"><div class="bill-row"><span>Payment</span><span>Cash on delivery</span></div></div>' +
      '<button class="btn teal" data-act="place"' + (canPlace ? '' : ' disabled') + '>Place order - ' + money(bill.grandTotal) + '</button>' +
      (placeReason ? '<p class="muted small">' + esc(placeReason) + '</p>' : '');
  }

  function renderLogin() {
    if (!state.loginPhone) {
      app.innerHTML = topBar('Login', true) +
        '<p class="demo-note">Demo login. No real SMS is sent.</p>' +
        '<form id="f-phone" class="panel"><label>Mobile number' +
        '<input type="tel" name="phone" inputmode="numeric" maxlength="10" placeholder="10 digit number" required></label>' +
        '<button class="btn teal" type="submit">Send code</button></form>';
      return;
    }
    app.innerHTML = topBar('Enter code', true) +
      '<p class="demo-note">Demo code: <strong>' + esc(state.loginDemo) + '</strong> (fake, for testing only)</p>' +
      '<form id="f-otp" class="panel">' +
      '<label>Code<input type="text" name="otp" inputmode="numeric" maxlength="6" required></label>' +
      '<label>Your name (optional)<input type="text" name="name" maxlength="60"></label>' +
      '<button class="btn teal" type="submit">Verify and login</button></form>' +
      '<button class="btn ghost" data-act="change-phone">Change number</button>';
  }

  async function renderOrders(my) {
    if (!loggedIn()) return needLogin(my);
    var data = await JH.api('/orders');
    if (my !== seq) return;
    var list = (data.orders || []).map(function (o) {
      return '<a class="order-card" href="#/o/' + o.id + '"><h3>' + esc(o.order_no) + ' - ' + esc(o.store_name) + '</h3>' +
        '<span class="pill">' + esc(o.statusLabel) + '</span> ' + money(o.grand_total) +
        ' <span class="muted small">' + esc(JH.dateTimeLabel(o.created_at)) + '</span></a>';
    }).join('');
    app.innerHTML = topBar('My orders', true) +
      (list || '<div class="empty"><h2>No orders yet</h2><button class="btn teal" data-act="home">Shop now</button></div>') +
      '<button class="btn ghost" data-act="logout">Logout</button>';
  }

  async function renderOrder(my, id) {
    if (!loggedIn()) return needLogin(my);
    var o = await JH.api('/orders/' + encodeURIComponent(id));
    if (my !== seq) return;
    var final = o.status === 'delivered' || o.status === 'cancelled';
    var cancelled = o.status === 'cancelled';
    var hash = '#/o/' + id;
    var html = topBar(o.orderNo, true) +
      '<div class="status-hero"><div class="big">' + esc(o.statusLabel) + '</div>' +
      '<div class="muted">' + (final || cancelled ? esc(o.store && storeName(o.store)) : 'Expected in about ' + o.etaMin + ' min') + '</div>' +
      (o.cancelReason ? '<div class="pill warn">' + esc(REASON_TEXT[o.cancelReason] || 'Cancelled') + '</div> ' : '') +
      (o.refundStatus && o.refundStatus !== 'not_required' && o.refundStatus !== 'none' ? '<div class="pill ok">Refund: ' + esc(o.refundStatus) + '</div>' : '') + '</div>';
    if (o.deliveryOtp) {
      html += '<div class="otp-box"><span>Give this code to the rider at delivery</span> <strong>' + esc(o.deliveryOtp) + '</strong></div>';
    }
    if (o.rider && o.rider.name) html += '<p class="muted small">Rider: ' + esc(o.rider.name) + '</p>';
    if (!cancelled) {
      html += '<ul class="track">' + (o.trackSteps || []).map(function (s) {
        return '<li class="' + (s.done ? 'done' : '') + '"><span class="dot"></span>' + esc(s.label) + '</li>';
      }).join('') + '</ul>';
    }
    html += '<div class="panel">' + (o.items || []).map(function (it) {
      return '<div class="list-item' + (it.removed ? ' item-line removed' : '') + '"><div class="grow"><strong>' + esc(it.name) +
        '</strong><div class="muted small">' + esc(it.unit) + ' x ' + it.qty +
        (it.removed ? ' - removed (' + esc(it.removeReason || 'out of stock') + ')' : '') + '</div></div>' +
        '<div>' + money(it.price * it.qty) + '</div></div>';
    }).join('') + '</div>';
    var b = o.bill;
    html += '<div class="panel">' +
      '<div class="bill-row"><span>Items total</span><span>' + money(b.itemsTotal) + '</span></div>' +
      (b.discount ? '<div class="bill-row discount"><span>Coupon ' + esc(b.couponCode) + '</span><span>-' + money(b.discount) + '</span></div>' : '') +
      '<div class="bill-row"><span>Delivery fee</span><span>' + (b.deliveryFee ? money(b.deliveryFee) : 'Free') + '</span></div>' +
      '<div class="bill-row"><span>Handling fee</span><span>' + money(b.handlingFee) + '</span></div>' +
      '<div class="bill-row"><span>Tax</span><span>' + money(b.tax) + '</span></div>' +
      '<div class="bill-row"><span>Tip</span><span>' + money(b.tip) + '</span></div>' +
      '<div class="bill-row total"><span>Total (cash on delivery)</span><span>' + money(b.grandTotal) + '</span></div></div>';
    if (o.address) {
      html += '<div class="panel"><strong>' + esc(o.address.label) + '</strong><div class="muted small">' +
        esc(o.address.line + ', ' + o.address.area) + '</div></div>';
    }
    html += '<div class="btn-row">';
    if (o.status === 'placed' || o.status === 'packing') {
      html += '<button class="btn danger" data-act="cancel-order" data-id="' + o.id + '">Cancel order</button>';
    }
    if (final) {
      html += '<button class="btn teal" data-act="reorder" data-id="' + o.id + '">Reorder</button>';
    }
    html += '</div>';
    app.innerHTML = html;
    if (!final) {
      pollTimer = setInterval(function () {
        if (location.hash === hash) route();
      }, 5000);
    }
  }

  async function sendOtp(form) {
    var phone = form.phone.value.replace(/\D/g, '');
    try {
      var res = await JH.api('/auth/otp', { method: 'POST', body: { phone: phone } });
      state.loginPhone = phone;
      state.loginDemo = res.demoOtp || '';
      route();
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function verifyOtp(form) {
    try {
      var res = await JH.api('/auth/verify', {
        method: 'POST',
        body: { phone: state.loginPhone, otp: form.otp.value.trim(), name: form.name.value.trim() },
      });
      JH.setToken('customer', res.token);
      state.loginPhone = '';
      state.loginDemo = '';
      JH.toast('Logged in');
      var next = state.returnTo || '#/';
      state.returnTo = '#/';
      go(next);
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function saveAddress(form) {
    var areaName = form.area.value;
    var area = (state.areas || []).filter(function (a) { return a.name === areaName; })[0];
    if (!area) return JH.toast('Pick a serviceable area', 'bad');
    try {
      await JH.api('/addresses', {
        method: 'POST',
        body: { label: form.label.value, line: form.line.value.trim(), area: area.name, lat: area.lat, lng: area.lng },
      });
      state.addrId = null;
      save('jh_addr', null);
      JH.toast('Address saved');
      route();
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function placeOrder() {
    var addr = selectedAddress();
    if (!addr) return JH.toast('Add a delivery address first', 'bad');
    var items = Object.keys(state.cart).map(function (id) { return { productId: Number(id), qty: state.cart[id] }; });
    var body = {
      address: { label: addr.label, line: addr.line, area: addr.area, location: { lat: addr.lat, lng: addr.lng } },
      items: items,
      couponCode: state.coupon || null,
      tip: state.tip,
    };
    try {
      var res = await JH.api('/orders', { method: 'POST', body: body });
      var id = res.id || (res.order && res.order.id);
      state.cart = {};
      save('jh_cart', state.cart);
      save('jh_coupon', '');
      state.coupon = '';
      JH.toast('Order placed. Cash on delivery.');
      go('#/o/' + id);
    } catch (e) {
      JH.toast(e.message, 'bad');
      if (e.code === 'items_unavailable') route();
    }
  }

  async function cancelOrder(id) {
    if (!window.confirm('Cancel this order?')) return;
    try {
      await JH.api('/orders/' + id + '/cancel', { method: 'POST', body: {} });
      JH.toast('Order cancelled');
      route();
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function reorder(id) {
    if (!state.loc) return go('#/location');
    try {
      var res = await JH.api('/orders/' + id + '/reorder', { method: 'POST', body: state.loc });
      (res.available || []).forEach(function (line) {
        state.cart[line.productId] = (state.cart[line.productId] || 0) + line.qty;
      });
      save('jh_cart', state.cart);
      if ((res.unavailable || []).length) JH.toast('Some items are not available here now', 'bad');
      else JH.toast('Items added to cart');
      go('#/cart');
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function logout() {
    try { await JH.api('/auth/logout', { method: 'POST', body: {} }); } catch (e) { /* token may already be gone */ }
    JH.setToken('customer', '');
    JH.toast('Logged out');
    go('#/');
  }

  function useGeo() {
    if (!navigator.geolocation) return JH.toast('Location is not available in this browser', 'bad');
    navigator.geolocation.getCurrentPosition(function (pos) {
      setLoc({ lat: pos.coords.latitude, lng: pos.coords.longitude, area: 'Current location' });
      go('#/');
    }, function () {
      JH.toast('Location permission was not given. Pick an area instead.', 'bad');
    }, { timeout: 8000 });
  }

  async function route() {
    var my = ++seq;
    clearInterval(pollTimer);
    var hash = location.hash || '#/';
    var parts = hash.replace(/^#\/?/, '').split('/');
    try {
      var page = parts[0];
      if (page === 'location') await renderLocation(my, false);
      else if (page === 'p') await renderProduct(my, parts[1]);
      else if (page === 'cart') await renderCart(my);
      else if (page === 'login') renderLogin();
      else if (page === 'orders') await renderOrders(my);
      else if (page === 'o') await renderOrder(my, parts[1]);
      else await renderHome(my);
    } catch (e) {
      if (my !== seq) return;
      if (e.status === 401) {
        JH.setToken('customer', '');
        return needLogin(my);
      }
      app.innerHTML = topBar('Jhatpat', true) + '<div class="empty"><h2>Something went wrong</h2><p>' +
        esc(e.message) + '</p><button class="btn teal" data-act="home">Home</button></div>';
    }
    updateCartBar();
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    var act = el.dataset.act;
    var pid = Number(el.dataset.pid);
    if (act === 'add' || act === 'inc') setQty(pid, (state.cart[pid] || 0) + 1);
    else if (act === 'dec') setQty(pid, (state.cart[pid] || 0) - 1);
    else if (act === 'location') go('#/location');
    else if (act === 'orders') go('#/orders');
    else if (act === 'go-cart') go('#/cart');
    else if (act === 'home') go('#/');
    else if (act === 'back') { if (history.length > 1) history.back(); else go('#/'); }
    else if (act === 'scroll') {
      var target = document.getElementById(el.dataset.target);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    else if (act === 'use-geo') useGeo();
    else if (act === 'pick-area') {
      var area = state.areas[Number(el.dataset.idx)];
      if (area) {
        setLoc({ lat: area.lat, lng: area.lng, area: area.name });
        go('#/');
      }
    }
    else if (act === 'pick-addr') {
      state.addrId = Number(el.dataset.id);
      save('jh_addr', state.addrId);
      route();
    }
    else if (act === 'toggle-addr') {
      var form = document.getElementById('f-addr');
      if (form) form.hidden = !form.hidden;
    }
    else if (act === 'tip') {
      state.tip = Number(el.dataset.v);
      save('jh_tip', state.tip);
      route();
    }
    else if (act === 'apply-coupon') {
      var input = document.getElementById('coupon-in');
      state.coupon = input ? input.value.trim().toUpperCase() : '';
      save('jh_coupon', state.coupon);
      route();
    }
    else if (act === 'remove-coupon') {
      state.coupon = '';
      save('jh_coupon', '');
      route();
    }
    else if (act === 'place') placeOrder();
    else if (act === 'login') {
      state.returnTo = el.dataset.ret || '#/';
      go('#/login');
    }
    else if (act === 'change-phone') {
      state.loginPhone = '';
      route();
    }
    else if (act === 'cancel-order') cancelOrder(Number(el.dataset.id));
    else if (act === 'reorder') reorder(Number(el.dataset.id));
    else if (act === 'logout') logout();
  });

  document.addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.target;
    if (form.id === 'f-phone') sendOtp(form);
    else if (form.id === 'f-otp') verifyOtp(form);
    else if (form.id === 'f-addr') saveAddress(form);
  });

  document.addEventListener('input', function (e) {
    if (e.target.id === 'q') onSearch(e.target.value);
  });

  async function init() {
    try {
      state.config = await JH.api('/config');
    } catch (e) {
      state.config = null;
    }
    window.addEventListener('hashchange', route);
    await route();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(function () { /* offline cache is optional */ });
    }
  }

  init();
})();
