/* Jhatpat customer app. Plain browser JavaScript with hash routes and no build step. */
(function () {
  'use strict';

  var JH = window.JH;
  var esc = JH.esc;
  var money = JH.money;
  var app = document.getElementById('app');
  var cartbar = document.getElementById('cartbar');
  var icon = window.JHIcon;
  var CAT_ICON = { 'dairy-eggs': 'milk', staples: 'wheat', 'breakfast-bakery': 'croissant', snacks: 'cookie', beverages: 'cup-soda', instant: 'soup', 'personal-care': 'droplets', 'home-care': 'spray-can' };
  var BANNER_ICON = ['milk', 'ticket-percent', 'popcorn'];
  var BANNER_TONE = ['b-indigo', 'b-vermilion', 'b-ochre'];
  var RECENT_MAX = 5;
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
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ }
  }

  var state = {
    config: null,
    areas: null,
    loc: load('jh_loc', null),
    cart: load('jh_cart', {}),
    tip: load('jh_tip', 0),
    coupon: load('jh_coupon', ''),
    addrId: load('jh_addr', null),
    recent: load('jh_recent', []),
    waitlist: load('jh_waitlist', []),
    addresses: [],
    catalog: null,
    products: {},
    categories: {},
    brand: { slug: '', name: '' },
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

  // Product art is a category icon on a flat tile. Server emoji and tints are not shown.
  function artIcon(categoryId) {
    var c = state.categories[categoryId];
    return icon(CAT_ICON[c && c.slug] || 'package');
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
      '<button class="icon-btn" data-act="back" aria-label="Back">' + icon('chevron-left') + '</button>';
    return '<header class="topbar">' + back +
      '<div class="brand"><strong>' + esc(title) + '</strong></div><span class="spacer"></span></header>';
  }

  function homeBar(area, etaMin) {
    var label = etaMin ? 'Delivery in ~' + etaMin + ' min' : 'Set location';
    return '<header class="topbar"><div class="brand"><img src="/icons/icon.svg" alt="" width="32" height="32">' +
      '<strong>Jhatpat</strong></div><span class="spacer"></span>' +
      '<button class="chip-btn" data-act="orders">Orders</button> ' +
      '<button class="chip-btn loc-chip" data-act="location"><span>' + esc(label) + '</span><small>' + esc(area || 'Choose area') + '</small></button></header>';
  }

  function skeletonLines() {
    return '<div class="sk art-big"></div><div class="sk sk-line"></div><div class="sk sk-line" style="width:70%"></div>';
  }

  function skeletonHome() {
    return '<div class="sk sk-banner"></div><div class="sk-tiles">' + '<div class="sk"></div>'.repeat(8) + '</div>' +
      '<div class="sk sk-line"></div><div class="sk-row">' + '<div class="sk"></div>'.repeat(3) + '</div>';
  }

  function stepperHtml(p, small) {
    var qty = state.cart[p.id] || 0;
    var cap = maxQty(p);
    if (!qty) {
      if (cap <= 0) return '<div class="sold-out">Out of stock</div>';
      return '<button class="add-btn" data-act="add" data-pid="' + p.id + '">ADD</button>';
    }
    return '<div class="stepper' + (small ? ' small-step' : '') + '">' +
      '<button data-act="dec" data-pid="' + p.id + '" aria-label="Remove one">' + icon('minus') + '</button>' +
      '<span>' + qty + '</span>' +
      '<button data-act="inc" data-pid="' + p.id + '" aria-label="Add one"' + (qty >= cap ? ' disabled' : '') + '>' + icon('plus') + '</button></div>';
  }

  function cardHtml(p) {
    var off = p.mrp > p.price ? Math.round((1 - p.price / p.mrp) * 100) : 0;
    return '<div class="card">' +
      (p.bestseller ? '<span class="badge">Bestseller</span>' : '') +
      '<a class="card-link" href="#/p/' + p.id + '">' +
      '<div class="art">' + artIcon(p.category_id) + '</div>' +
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
        (priced ? '<small>Subtotal ' + money(cartSubtotal()) + '</small>' : '') + '</span><span class="go">View cart' + icon('chevron-right') + '</span>';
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
      '<div class="state-box"><h2>Login required</h2><p class="muted">Login with your mobile number to continue.</p>' +
      '<button class="btn teal" data-act="login" data-ret="' + esc(state.returnTo) + '">Login</button></div>';
  }

  function failBox(title, text) {
    return topBar('Jhatpat', true) + '<div class="state-box"><h2>' + esc(title) + '</h2>' +
      '<p class="muted">' + esc(text) + '</p>' +
      '<button class="btn teal retry" data-act="retry">Try again</button> ' +
      '<button class="btn ghost retry" data-act="home">Go home</button></div>';
  }

  // Loads the catalog for the saved delivery point once; the cache is cleared by setLoc().
  async function loadCatalog(my) {
    if (state.catalog) return true;
    var data = await JH.api('/catalog?' + pointQuery(state.loc));
    if (my !== seq) return false;
    state.catalog = data;
    state.categories = {};
    (data.categories || []).forEach(function (c) { state.categories[c.id] = c; });
    (data.products || []).forEach(function (p) { state.products[p.id] = p; });
    return true;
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
      '<div class="section"><p class="muted">Pick the area you want groceries delivered to. This decides the nearest store and delivery time.</p>' +
      '<button class="btn teal" data-act="use-geo">Use my current location</button>' +
      '<div class="panel">' + list + '</div></div>';
  }

  function waitlistBlock(area) {
    var saved = state.waitlist.some(function (w) { return w.area === area; });
    return '<div class="state-box"><h2>Delivery is not here yet</h2>' +
      '<p class="muted">' + esc(area || 'This area') + ' is outside our delivery zone for now.</p>' +
      (saved
        ? '<div class="notice ok">Saved on this phone for ' + esc(area) + '. This demo does not send alerts yet.</div>'
        : '<button class="btn teal" data-act="waitlist" data-area="' + esc(area) + '">Join waitlist</button>') +
      '<p class="muted small">In this demo the waitlist is kept on this phone only.</p>' +
      '<button class="btn ghost retry" data-act="location">Change area</button></div>';
  }

  async function orderAgainHtml() {
    if (!loggedIn()) return '';
    try {
      var data = await JH.api('/orders');
      var last = (data.orders || []).filter(function (o) { return o.status === 'delivered'; })[0];
      if (!last) return '';
      return '<div class="order-again"><div class="grow"><div class="muted small">Order again</div>' +
        '<strong>' + esc(last.store_name) + '</strong> <span class="muted small">' + esc(last.order_no) + ' - ' + money(last.grand_total) + '</span></div>' +
        '<button class="btn teal small" data-act="reorder" data-id="' + last.id + '">Reorder</button></div>';
    } catch (e) {
      return '';
    }
  }

  function saveRecent(term) {
    var t = term.trim();
    if (!t) return;
    state.recent = [t].concat(state.recent.filter(function (r) { return r.toLowerCase() !== t.toLowerCase(); })).slice(0, RECENT_MAX);
    save('jh_recent', state.recent);
  }

  async function renderHome(my) {
    if (!state.loc) return renderLocation(my, true);
    app.innerHTML = homeBar(state.loc.area || '', 0) + skeletonHome();
    if (!(await loadCatalog(my))) return;
    var data = state.catalog;
    var area = state.loc.area || '';
    var html = homeBar(area, data.serviceable ? data.etaMin : 0) +
      '<p class="demo-note">Demo app. Payments and OTP are fake.</p>';
    if (!data.serviceable) {
      html += waitlistBlock(area);
      app.innerHTML = html;
      return;
    }
    var again = await orderAgainHtml();
    if (my !== seq) return;
    var banners = (data.banners || []).map(function (b, i) {
      return '<div class="banner ' + BANNER_TONE[i % BANNER_TONE.length] + '"><div><div class="big">' + esc(b.title) +
        '</div><div class="sub">' + esc(b.subtitle) + '</div></div><span class="emblem">' + icon(BANNER_ICON[i % BANNER_ICON.length]) + '</span></div>';
    }).join('');
    var dots = (data.banners || []).length > 1 ? '<div class="dots" aria-hidden="true">' +
      data.banners.map(function (b, i) { return '<span' + (i ? '' : ' class="on"') + '></span>'; }).join('') + '</div>' : '';
    var tiles = (data.categories || []).map(function (c) {
      return '<a class="tile" href="#/c/' + esc(c.slug) + '">' +
        '<span class="tile-ico">' + icon(CAT_ICON[c.slug] || 'package') + '</span><span>' + esc(c.name) + '</span></a>';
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
      sections += '<section class="section"><div class="row-head"><h2>' + esc(c.name) +
        '</h2><a class="muted small" href="#/c/' + esc(c.slug) + '">See all</a></div><div class="row">' + items.map(cardHtml).join('') + '</div></section>';
    });
    html += '<form id="f-search" class="search-form"><label class="search">' + icon('search') + '<input type="search" id="q" aria-label="Search groceries" placeholder="Search atta, dal, milk, soap" autocomplete="off"></label></form>' +
      '<div id="suggest"></div>' +
      '<div id="results" class="grid" hidden></div>' +
      '<div id="sections">' + again + '<div class="banners">' + banners + '</div>' + dots +
      '<div class="tiles">' + tiles + '</div>' + sections + '</div>';
    app.innerHTML = html;
  }

  function recentHtml() {
    if (!state.recent.length) return '';
    return '<div class="recent-head">Recent searches <button class="chip-btn" data-act="clear-recent">Clear</button></div>' +
      '<ul class="suggest">' + state.recent.map(function (r) {
        return '<li><button data-act="recent" data-name="' + esc(r) + '">' + esc(r) + '</button></li>';
      }).join('') + '</ul>';
  }

  function onSearch(text) {
    var results = document.getElementById('results');
    var sections = document.getElementById('sections');
    var suggest = document.getElementById('suggest');
    if (!results || !sections || !suggest) return;
    var term = text.trim().toLowerCase();
    if (!term) {
      results.hidden = true;
      results.innerHTML = '';
      sections.hidden = false;
      suggest.innerHTML = recentHtml();
      return;
    }
    var all = ((state.catalog && state.catalog.products) || []);
    var list = all.filter(function (p) {
      return (p.name + ' ' + (p.brand || '') + ' ' + p.unit).toLowerCase().indexOf(term) !== -1;
    });
    var names = [];
    list.forEach(function (p) { if (names.indexOf(p.name) === -1) names.push(p.name); });
    suggest.innerHTML = names.length ? '<ul class="suggest">' + names.slice(0, 5).map(function (n) {
      return '<li><button data-act="recent" data-name="' + esc(n) + '">' + esc(n) + '</button></li>';
    }).join('') + '</ul>' : '';
    results.innerHTML = list.length ? list.map(cardHtml).join('') :
      '<div class="state-box"><h2>No match for "' + esc(text) + '"</h2><p class="muted">Try a shorter word, like atta, dal or milk.</p></div>';
    results.hidden = false;
    sections.hidden = true;
  }

  async function renderCategory(my, slug) {
    if (!state.loc) return renderLocation(my, true);
    app.innerHTML = topBar('Category', true) + '<div class="sk sk-line"></div><div class="sk-row">' + '<div class="sk"></div>'.repeat(4) + '</div>';
    if (!(await loadCatalog(my))) return;
    var cat = (state.catalog.categories || []).filter(function (c) { return c.slug === slug; })[0];
    if (!state.catalog.serviceable || !cat) {
      app.innerHTML = topBar('Category', true) + '<div class="state-box"><h2>Category not available</h2>' +
        '<p class="muted">We could not find this category here.</p><button class="btn retry" data-act="home">Go home</button></div>';
      return;
    }
    if (state.brand.slug !== slug) state.brand = { slug: slug, name: '' };
    var items = (state.catalog.products || []).filter(function (p) { return p.category_id === cat.id; });
    var brands = [];
    items.forEach(function (p) { if (p.brand && brands.indexOf(p.brand) === -1) brands.push(p.brand); });
    brands.sort();
    var active = state.brand.name;
    var shown = active ? items.filter(function (p) { return p.brand === active; }) : items;
    var chips = '<button class="chip' + (active ? '' : ' on') + '" data-act="brand" data-name="">All</button>' +
      brands.map(function (b) {
        return '<button class="chip' + (active === b ? ' on' : '') + '" data-act="brand" data-name="' + esc(b) + '">' + esc(b) + '</button>';
      }).join('');
    app.innerHTML = topBar(cat.name, true) +
      (brands.length ? '<nav class="subnav" aria-label="Brands">' + chips + '</nav>' : '') +
      (shown.length ? '<div class="grid">' + shown.map(cardHtml).join('') + '</div>' :
        '<div class="state-box"><h2>No items here</h2><p class="muted">Nothing in ' + esc(cat.name) + ' is available for this brand.</p></div>');
  }

  async function renderProduct(my, id) {
    if (!state.loc) return renderLocation(my, true);
    app.innerHTML = topBar('Product', true) + skeletonLines();
    var data = await JH.api('/products/' + encodeURIComponent(id) + '?' + pointQuery(state.loc));
    if (my !== seq) return;
    if (!(await loadCatalog(my))) return;
    var p = data.product;
    var stock = data.stock || {};
    p.free_qty = typeof stock.available === 'number' ? stock.available : (stock.qty || 0);
    state.products[p.id] = p;
    var off = p.mrp > p.price ? Math.round((1 - p.price / p.mrp) * 100) : 0;
    var stockNote = p.free_qty <= 0 ? 'Out of stock at this store' :
      (stock.low ? 'Only ' + p.free_qty + ' left' : 'In stock at ' + storeName(data.store));
    // Pack sizes are the same product name in other units, taken from the loaded catalog.
    var sameName = ((state.catalog && state.catalog.products) || []).filter(function (s) {
      return s.name.toLowerCase() === p.name.toLowerCase();
    });
    var variants = sameName.length > 1 ? '<div class="variants" aria-label="Pack sizes">' + sameName.map(function (s) {
      return '<button class="variant-chip' + (s.id === p.id ? ' on' : '') + '" data-act="go-p" data-id="' + s.id + '">' +
        esc(s.unit) + ' - ' + money(s.price) + '</button>';
    }).join('') + '</div>' : '';
    var similar = (data.similar || []).map(function (s) {
      state.products[s.id] = s;
      return cardHtml(s);
    }).join('');
    app.innerHTML = topBar(p.name, true) +
      '<div class="art-big">' + artIcon(p.category_id) + '</div>' +
      '<div class="section"><div class="muted small">' + esc(p.brand || '') + '</div>' +
      '<h1>' + esc(p.name) + '</h1>' +
      '<div class="muted">' + esc(p.unit) + '</div>' + variants +
      '<div class="price-line"><span class="price">' + money(p.price) + '</span>' +
      (off ? ' <span class="mrp">' + money(p.mrp) + '</span> <span class="off">' + off + '% off</span>' : '') + '</div>' +
      '<div class="track-note">' + esc(stockNote) + '</div>' +
      '<div class="stepper-slot" data-pid="' + p.id + '">' + stepperHtml(p) + '</div>' +
      '<p>' + esc(p.description || '') + '</p></div>' +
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

  function addressBlock(areas) {
    var addrs = state.addresses || [];
    var sel = selectedAddress();
    var html = '<h2 class="section-title">Deliver to</h2>';
    if (!addrs.length) html += '<p class="muted cart-pad">No saved address yet. Add one below.</p>';
    html += '<div class="panel">' + addrs.map(function (a) {
      var on = sel && sel.id === a.id;
      return '<button class="list-item" data-act="pick-addr" data-id="' + a.id + '">' +
        '<span class="grow"><strong>' + esc(a.label) + (on ? ' (selected)' : '') + '</strong>' +
        '<span class="small muted" style="display:block">' + esc(a.line + ', ' + a.area) + '</span></span></button>';
    }).join('') + '</div>';
    html += '<div class="btn-row addr-add"><button class="btn ghost small" data-act="toggle-addr">Add new address</button></div>';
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
        '<div class="state-box"><h2>Your cart is empty</h2><p class="muted">Add groceries from any shelf and they will wait here.</p>' +
        '<button class="btn" data-act="home">Browse groceries</button></div>';
      return;
    }
    app.innerHTML = topBar('Cart', true) + '<div class="sk sk-line"></div><div class="sk-row"><div class="sk"></div><div class="sk"></div></div>';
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
    var point = selectedAddress() ? { lat: selectedAddress().lat, lng: selectedAddress().lng } : state.loc;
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
        '<div class="thumb">' + artIcon((state.products[l.productId] || {}).category_id) + '</div>' +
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
      '<div class="field-row cart-pad"><input type="text" id="coupon-in" value="' + esc(state.coupon) + '" placeholder="Enter coupon code" maxlength="20" aria-label="Coupon code">' +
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
        '<input type="tel" name="phone" inputmode="numeric" maxlength="10" placeholder="10-digit mobile number" required></label>' +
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
    app.innerHTML = topBar('My orders', true) + '<div class="sk sk-line"></div><div class="sk-row"><div class="sk"></div></div>';
    var data = await JH.api('/orders');
    if (my !== seq) return;
    var list = (data.orders || []).map(function (o) {
      return '<div class="order-wrap"><a class="order-card" href="#/o/' + o.id + '"><h3>' + esc(o.order_no) + ' - ' + esc(o.store_name) + '</h3>' +
        '<span class="pill">' + esc(o.statusLabel) + '</span> ' + money(o.grand_total) +
        ' <span class="muted small">' + esc(JH.dateTimeLabel(o.created_at)) + '</span></a>' +
        (o.status === 'delivered' ? '<div class="btn-row"><button class="btn ghost small" data-act="reorder" data-id="' + o.id + '">Reorder</button></div>' : '') +
        '</div>';
    }).join('');
    app.innerHTML = topBar('My orders', true) +
      (list || '<div class="state-box"><h2>No orders yet</h2><p class="muted">Your orders will show up here after you place one.</p><button class="btn" data-act="home">Browse groceries</button></div>') +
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
    if (o.rider && o.rider.name) {
      html += '<div class="rider-card"><div class="rider-avatar" aria-hidden="true">' + esc(o.rider.name.charAt(0).toUpperCase()) + '</div>' +
        '<div class="grow"><div class="muted small">Your rider</div><strong>' + esc(o.rider.name) + '</strong></div></div>';
    }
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
      else if (page === 'c') await renderCategory(my, decodeURIComponent(parts[1] || ''));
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
      // Plain wording only: the raw error text is never shown to the member.
      app.innerHTML = failBox('Page did not load', 'Check your internet connection and try again.');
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
    else if (act === 'retry') route();
    else if (act === 'go-p') go('#/p/' + el.dataset.id);
    else if (act === 'back') { if (history.length > 1) history.back(); else go('#/'); }
    else if (act === 'brand') {
      state.brand = { slug: state.brand.slug, name: el.dataset.name || '' };
      route();
    }
    else if (act === 'recent') {
      var input = document.getElementById('q');
      if (input) input.value = el.dataset.name || '';
      saveRecent(el.dataset.name || '');
      onSearch(el.dataset.name || '');
    }
    else if (act === 'clear-recent') {
      state.recent = [];
      save('jh_recent', []);
      onSearch('');
    }
    else if (act === 'waitlist') {
      var area = el.dataset.area || '';
      if (area && !state.waitlist.some(function (w) { return w.area === area; })) {
        state.waitlist.push({ area: area, at: Date.now() });
        save('jh_waitlist', state.waitlist);
      }
      JH.toast('Saved on this phone. We will show you when delivery opens here.');
      route();
    }
    else if (act === 'use-geo') useGeo();
    else if (act === 'pick-area') {
      var area2 = state.areas[Number(el.dataset.idx)];
      if (area2) {
        setLoc({ lat: area2.lat, lng: area2.lng, area: area2.name });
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
      var coupon = document.getElementById('coupon-in');
      state.coupon = coupon ? coupon.value.trim().toUpperCase() : '';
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
    else if (form.id === 'f-search') {
      var input = document.getElementById('q');
      saveRecent(input ? input.value : '');
      if (input) input.blur();
    }
  });

  document.addEventListener('input', function (e) {
    if (e.target.id === 'q') onSearch(e.target.value);
  });

  document.addEventListener('focusin', function (e) {
    if (e.target.id === 'q' && !e.target.value.trim()) onSearch('');
  });

  // Keeps the banner dots in step with the swipe position.
  document.addEventListener('scroll', function (e) {
    var track = e.target;
    if (!track || !track.classList || !track.classList.contains('banners')) return;
    var dots = track.parentNode.querySelectorAll('.dots span');
    if (!dots.length || !track.children.length) return;
    var step = track.children[1] ? track.children[1].offsetLeft - track.children[0].offsetLeft : track.children[0].offsetWidth;
    var idx = Math.min(dots.length - 1, Math.max(0, Math.round(track.scrollLeft / Math.max(1, step))));
    Array.prototype.forEach.call(dots, function (d, i) { d.classList.toggle('on', i === idx); });
  }, true);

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
