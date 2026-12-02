/* Jhatpat admin console (demo). Plain browser JavaScript, no build step. */
(function () {
  'use strict';

  var JH = window.JH;
  var esc = JH.esc;
  var money = JH.money;
  var root = document.getElementById('app');
  var TABS = [
    ['orders', 'Orders'], ['products', 'Products'], ['stock', 'Stock'], ['categories', 'Categories'],
    ['coupons', 'Coupons'], ['stores', 'Stores'], ['report', 'Daily report'], ['riders', 'Riders'], ['staff', 'Staff'],
  ];
  var S = { tab: 'orders', status: '', statuses: [], orderId: null, stores: [], storeId: null, date: todayIst(), cashDate: todayIst() };

  function todayIst() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  }

  function api(path, opts) {
    return JH.api(path, Object.assign({ scope: 'admin' }, opts || {}));
  }

  function loginView(message) {
    root.innerHTML = '<header class="topbar"><div class="brand"><img src="/icons/icon.svg" alt="" width="32" height="32">' +
      '<strong>Jhatpat admin (demo)</strong></div></header>' +
      '<div class="admin-grid"><form id="f-login" class="panel"><h2>Admin login</h2>' +
      '<p class="demo-note">Demo only. Demo logins are listed in the README.</p>' +
      '<label>Username<input name="username" autocomplete="username" required></label>' +
      '<label>Password<input type="password" name="password" autocomplete="current-password" required></label>' +
      '<button class="btn teal" type="submit">Login</button>' +
      (message ? '<p class="error">' + esc(message) + '</p>' : '') + '</form></div>';
  }

  function shell() {
    root.innerHTML = '<header class="topbar"><div class="brand"><strong>Jhatpat admin (demo)</strong></div>' +
      '<span class="spacer"></span><button class="chip-btn" data-act="logout">Logout</button></header>' +
      '<nav class="tabs">' + TABS.map(function (t) {
        return '<button data-tab="' + t[0] + '"' + (S.tab === t[0] ? ' class="on"' : '') + '>' + t[1] + '</button>';
      }).join('') + '</nav><main id="pane" class="admin-grid"></main>';
  }

  // Generic table from an array of plain objects.
  function table(rows, columns) {
    if (!rows || !rows.length) return '<p class="muted">Nothing here yet.</p>';
    return '<div class="table-wrap"><table><thead><tr>' + columns.map(function (c) {
      return '<th>' + esc(c[1]) + '</th>';
    }).join('') + '</tr></thead><tbody>' + rows.map(function (r) {
      return '<tr>' + columns.map(function (c) {
        var v = r[c[0]];
        if (c[2]) v = c[2](r);
        return '<td>' + (c[3] ? v : esc(v == null ? '' : v)) + '</td>';
      }).join('') + '</tr>';
    }).join('') + '</tbody></table></div>';
  }

  function formValues(form) {
    var out = {};
    Array.prototype.forEach.call(form.elements, function (el) {
      if (!el.name) return;
      out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    });
    return out;
  }

  var VIEWS = {};

  VIEWS.orders = async function (pane) {
    var data = await api('/admin/orders' + (S.status ? '?status=' + encodeURIComponent(S.status) : ''));
    S.statuses = data.statuses || S.statuses;
    var options = ['<option value="">All statuses</option>'].concat(S.statuses.map(function (s) {
      return '<option value="' + esc(s) + '"' + (S.status === s ? ' selected' : '') + '>' + esc(s) + '</option>';
    })).join('');
    var list = table(data.orders, [
      ['order_no', 'Order'], ['store_name', 'Store'], ['area', 'Area'], ['status', 'Status'],
      ['grand_total', 'Total', function (r) { return money(r.grand_total); }],
      ['rider_name', 'Rider', function (r) { return r.rider_name || '-'; }],
      ['open', '', function (r) {
        return '<button class="btn small" data-act="open-order" data-id="' + r.id + '">Open</button>';
      }, true],
    ]);
    pane.innerHTML = '<div class="panel"><h2>Orders</h2><label>Status<select id="f-status">' + options +
      '</select></label>' + list + '</div><div class="panel" id="detail">' +
      (S.orderId ? '<p class="muted">Loading order...</p>' : '<p class="muted">Open an order to see details and move it on.</p>') + '</div>';
    if (S.orderId) await openOrder(S.orderId);
  };

  async function openOrder(id) {
    S.orderId = id;
    var o = await api('/admin/orders/' + id);
    var detail = document.getElementById('detail');
    if (!detail) return;
    var riderPick = '';
    var riders = (await api('/admin/riders')).riders || [];
    var riderOptions = riders.map(function (r) {
      return '<option value="' + r.id + '">' + esc(r.name) + (r.online ? '' : ' (offline)') + '</option>';
    }).join('');
    if ((o.nextStatuses || []).indexOf('rider_assigned') !== -1) {
      riderPick = '<label>Rider<select id="f-rider">' + riderOptions + '</select></label>';
    }
    var onRide = ['rider_assigned', 'picked_up', 'on_the_way'].indexOf(o.status) !== -1;
    var reassign = onRide ? '<div class="panel"><h3>Move to another rider</h3>' +
      '<label>Rider<select id="f-reassign-rider">' + riderOptions + '</select></label>' +
      '<div class="btn-row"><button class="btn small" data-act="reassign" data-id="' + o.id + '">Reassign rider</button></div></div>' : '';
    var refundable = ['delivered', 'cancelled'].indexOf(o.status) !== -1;
    var refund = refundable ? '<div class="panel"><h3>Refund</h3>' +
      '<p class="muted small">Refund status: ' + esc(o.refundStatus || 'none') + '</p>' +
      '<form id="f-refund"><input type="hidden" name="id" value="' + o.id + '">' +
      '<label>Amount (rupees)<input type="number" name="amount" min="1" required></label>' +
      '<label>Reason<input name="reason" maxlength="120" required></label>' +
      '<div class="btn-row"><button class="btn small danger" type="submit">Record refund</button></div></form></div>' : '';
    var buttons = (o.nextStatuses || []).map(function (s) {
      return '<button class="btn small' + (s === 'cancelled' ? ' danger' : '') + '" data-act="set-status" data-id="' + o.id +
        '" data-to="' + esc(s) + '">Move to ' + esc(s) + '</button>';
    }).join(' ');
    detail.innerHTML = '<h2>' + esc(o.orderNo) + ' - ' + esc(o.statusLabel) + '</h2>' +
      '<p class="muted small">Store: ' + esc(o.store && o.store.name) + '. Address: ' + esc(o.address && (o.address.line + ', ' + o.address.area)) + '</p>' +
      (o.pickupCode ? '<p>Pickup code: <strong>' + esc(o.pickupCode) + '</strong></p>' : '') +
      (o.deliveryOtp ? '<p>Delivery code: <strong>' + esc(o.deliveryOtp) + '</strong></p>' : '') +
      table(o.items, [['name', 'Item'], ['qty', 'Qty'], ['price', 'Price', function (r) { return money(r.price); }],
        ['removed', 'State', function (r) { return r.removed ? 'Removed (' + (r.removeReason || '') + ')' : 'Kept'; }]]) +
      '<p>Total ' + money(o.bill && o.bill.grandTotal) + ' (cash collected: ' + money(o.cashCollected) + ')</p>' +
      riderPick + '<div class="btn-row">' + (buttons || '<span class="muted">No further moves.</span>') + '</div>' +
      reassign + refund +
      '<h3>Status log</h3><ul class="track">' + (o.statusLog || []).map(function (l) {
        return '<li class="done"><span class="dot"></span>' + esc(l.label || l.to) + ' - ' + esc(l.actor || '') +
          ' ' + esc(JH.dateTimeLabel(l.at)) + (l.note ? ' (' + esc(l.note) + ')' : '') + '</li>';
      }).join('') + '</ul>';
  }

  async function reassign(id) {
    var rider = document.getElementById('f-reassign-rider');
    if (!rider) return;
    await api('/admin/orders/' + id + '/reassign', { method: 'POST', body: { riderId: Number(rider.value) } });
    JH.toast('Rider changed');
    show('orders');
  }

  async function recordRefund(form) {
    var v = formValues(form);
    try {
      await api('/admin/orders/' + v.id + '/refund', { method: 'POST', body: { amount: Number(v.amount), reason: v.reason } });
      JH.toast('Refund recorded');
      show('orders');
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function setStatus(id, to) {
    var body = { to: to };
    var rider = document.getElementById('f-rider');
    if (to === 'rider_assigned') {
      if (!rider) return JH.toast('Pick a rider', 'bad');
      body.riderId = Number(rider.value);
    }
    if (to === 'cancelled') body.cancelReason = 'admin_cancelled';
    await api('/admin/orders/' + id + '/status', { method: 'POST', body: body });
    JH.toast('Order moved to ' + to);
    show('orders');
  }

  VIEWS.products = async function (pane) {
    var data = await api('/admin/products');
    var cats = (await api('/admin/categories')).categories || [];
    var catOptions = cats.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('');
    var rows = data.products || [];
    pane.innerHTML = '<div class="panel"><h2>Products</h2>' + table(rows, [
      ['sku', 'SKU'], ['name', 'Name'], ['category_name', 'Category'],
      ['price', 'Price', function (r) { return money(r.price); }],
      ['active', 'Active', function (r) { return r.active ? 'Yes' : 'No'; }],
      ['edit', '', function (r) {
        return '<button class="btn small" data-act="edit-product" data-id="' + r.id + '">Edit</button> ' +
          '<button class="btn small danger" data-act="delete-product" data-id="' + r.id + '">Delete</button>';
      }, true],
    ]) + '</div>' +
      '<div class="panel"><h2 id="product-form-title">Add product</h2><form id="f-product">' +
      '<input type="hidden" name="id">' +
      '<label>SKU<input name="sku" maxlength="40" required></label>' +
      '<label>Name<input name="name" maxlength="120" required></label>' +
      '<label>Brand<input name="brand" maxlength="60"></label>' +
      '<label>Category<select name="category_id">' + catOptions + '</select></label>' +
      '<label>Unit<input name="unit" maxlength="40" required></label>' +
      '<div class="field-row"><label>MRP<input type="number" name="mrp" min="1" required></label>' +
      '<label>Price<input type="number" name="price" min="1" required></label></div>' +
      '<label>Emoji (not shown in the app)<input name="emoji" maxlength="8"></label>' +
      '<label>Description<textarea name="description" rows="2" maxlength="300"></textarea></label>' +
      '<label><input type="checkbox" name="bestseller" value="1"> Bestseller</label>' +
      '<label><input type="checkbox" name="active" value="1" checked> Active</label>' +
      '<div class="btn-row"><button class="btn teal" type="submit">Save product</button>' +
      '<button class="btn ghost" type="button" data-act="new-product">New</button></div></form></div>' +
      '<div class="panel"><h2>CSV import</h2><p class="muted small">Columns: sku, name, category, unit, mrp, price (and optional brand, emoji, description, bestseller, active).</p>' +
      '<textarea id="csv-in" rows="5" placeholder="Paste CSV here"></textarea>' +
      '<button class="btn" data-act="import-csv">Import CSV</button><div id="csv-result"></div></div>';
    S.products = rows;
  };

  function fillProduct(p) {
    var form = document.getElementById('f-product');
    if (!form) return;
    Object.keys(p).forEach(function (k) {
      var el = form.elements[k];
      if (!el) return;
      if (el.type === 'checkbox') el.checked = Boolean(p[k]);
      else el.value = p[k] == null ? '' : p[k];
    });
    form.elements.active.checked = Boolean(p.active);
    document.getElementById('product-form-title').textContent = 'Edit ' + p.name;
  }

  async function saveProduct(form) {
    var v = formValues(form);
    var body = {
      sku: v.sku, name: v.name, brand: v.brand, category_id: Number(v.category_id), unit: v.unit,
      mrp: Number(v.mrp), price: Number(v.price), emoji: v.emoji, description: v.description,
      bestseller: v.bestseller ? 1 : 0, active: v.active ? 1 : 0,
    };
    try {
      if (v.id) await api('/admin/products/' + v.id, { method: 'PUT', body: body });
      else await api('/admin/products', { method: 'POST', body: body });
      JH.toast('Product saved');
      show('products');
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function importCsv() {
    var text = (document.getElementById('csv-in') || {}).value || '';
    try {
      var r = await api('/admin/products/import', { method: 'POST', body: { csv: text } });
      document.getElementById('csv-result').innerHTML = '<p>Rows: ' + r.total + ', created ' + r.created +
        ', updated ' + r.updated + ', skipped ' + r.skipped + '</p>' +
        ((r.errors || []).length ? '<ul>' + r.errors.map(function (x) { return '<li>' + esc(x.message || JSON.stringify(x)) + '</li>'; }).join('') + '</ul>' : '');
      JH.toast('Import finished');
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  VIEWS.stock = async function (pane) {
    if (!S.stores.length) S.stores = (await api('/admin/stores')).stores || [];
    if (!S.storeId && S.stores.length) S.storeId = S.stores[0].id;
    var rows = S.storeId ? ((await api('/admin/stock?storeId=' + S.storeId)).stock || []) : [];
    var options = S.stores.map(function (s) {
      return '<option value="' + s.id + '"' + (s.id === S.storeId ? ' selected' : '') + '>' + esc(s.name) + '</option>';
    }).join('');
    var body = rows.length ? '<div class="table-wrap"><table><thead><tr><th>SKU</th><th>Name</th><th>Qty</th><th>Reserved</th><th>Free</th><th></th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td>' + esc(r.sku) + '</td><td>' + esc(r.name) + '</td>' +
          '<td><input type="number" id="qty-' + r.product_id + '" value="' + r.qty + '" min="0" style="width:90px"></td>' +
          '<td>' + r.reserved + '</td><td>' + (r.qty - r.reserved) + '</td>' +
          '<td><button class="btn small" data-act="save-stock" data-pid="' + r.product_id + '">Save</button></td></tr>';
      }).join('') + '</tbody></table></div>' : '<p class="muted">No stock rows for this store.</p>';
    pane.innerHTML = '<div class="panel"><h2>Stock per store</h2><label>Store<select id="f-store">' + options + '</select></label>' +
      '<p class="muted small">A product shows to customers only if the nearest store has free stock (qty minus reserved).</p>' + body + '</div>';
  };

  VIEWS.categories = async function (pane) {
    var cats = (await api('/admin/categories')).categories || [];
    S.categories = cats;
    pane.innerHTML = '<div class="panel"><h2>Categories</h2>' + table(cats, [
      ['name', 'Name'], ['slug', 'Slug'], ['emoji', 'Emoji'], ['tint', 'Tint'], ['sort', 'Sort'],
      ['active', 'Active', function (r) { return r.active ? 'Yes' : 'No'; }],
      ['edit', '', function (r) { return '<button class="btn small" data-act="edit-cat" data-id="' + r.id + '">Edit</button>'; }, true],
    ]) + '</div><div class="panel"><h2 id="cat-title">Add category</h2><form id="f-cat">' +
      '<input type="hidden" name="id">' +
      '<label>Name<input name="name" maxlength="60" required></label>' +
      '<label>Slug<input name="slug" maxlength="40" required></label>' +
      '<label>Emoji (not shown in the app)<input name="emoji" maxlength="8"></label>' +
      '<label>Tint (#RRGGBB, not shown in the app)<input name="tint" pattern="#[0-9a-fA-F]{6}" value="#E9ECF7"></label>' +
      '<label>Sort order<input type="number" name="sort" value="0"></label>' +
      '<label><input type="checkbox" name="active" value="1" checked> Active</label>' +
      '<div class="btn-row"><button class="btn teal" type="submit">Save category</button></div></form></div>';
  };

  async function saveCategory(form) {
    var v = formValues(form);
    var body = { name: v.name, slug: v.slug, emoji: v.emoji, tint: v.tint, sort: Number(v.sort || 0), active: v.active ? 1 : 0 };
    try {
      if (v.id) await api('/admin/categories/' + v.id, { method: 'PUT', body: body });
      else await api('/admin/categories', { method: 'POST', body: body });
      JH.toast('Category saved');
      show('categories');
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  VIEWS.coupons = async function (pane) {
    var coupons = (await api('/admin/coupons')).coupons || [];
    S.coupons = coupons;
    pane.innerHTML = '<div class="panel"><h2>Coupons</h2>' + table(coupons, [
      ['code', 'Code'], ['kind', 'Kind'], ['value', 'Value'], ['min_subtotal', 'Min order', function (r) { return money(r.min_subtotal); }],
      ['max_discount', 'Max discount', function (r) { return r.max_discount == null ? '-' : money(r.max_discount); }],
      ['active', 'Active', function (r) { return r.active ? 'Yes' : 'No'; }],
      ['edit', '', function (r) {
        return '<button class="btn small" data-act="edit-coupon" data-id="' + r.id + '">Edit</button> ' +
          '<button class="btn small danger" data-act="delete-coupon" data-id="' + r.id + '">Delete</button>';
      }, true],
    ]) + '</div><div class="panel"><h2 id="coupon-title">Add coupon</h2><form id="f-coupon">' +
      '<input type="hidden" name="id">' +
      '<label>Code (letters and digits)<input name="code" maxlength="20" required></label>' +
      '<label>Kind<select name="kind"><option value="percent">Percent off</option><option value="flat">Flat off (rupees)</option></select></label>' +
      '<label>Value<input type="number" name="value" min="1" required></label>' +
      '<label>Minimum order (rupees)<input type="number" name="min_subtotal" min="0" value="0"></label>' +
      '<label>Maximum discount (percent coupons, optional)<input type="number" name="max_discount" min="0"></label>' +
      '<label><input type="checkbox" name="active" value="1" checked> Active</label>' +
      '<div class="btn-row"><button class="btn teal" type="submit">Save coupon</button></div></form></div>';
  };

  async function saveCoupon(form) {
    var v = formValues(form);
    var body = {
      code: v.code, kind: v.kind, value: Number(v.value), min_subtotal: Number(v.min_subtotal || 0),
      max_discount: v.max_discount === '' ? null : Number(v.max_discount), active: v.active ? 1 : 0,
    };
    try {
      if (v.id) await api('/admin/coupons/' + v.id, { method: 'PUT', body: body });
      else await api('/admin/coupons', { method: 'POST', body: body });
      JH.toast('Coupon saved');
      show('coupons');
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  VIEWS.stores = async function (pane) {
    var stores = (await api('/admin/stores')).stores || [];
    S.stores = stores;
    pane.innerHTML = '<div class="panel"><h2>Stores and delivery zones</h2>' +
      '<p class="muted small">Each store delivers within its radius. Nearest active store serves a customer inside the radius.</p>' +
      (stores.length ? '<div class="table-wrap"><table><thead><tr><th>Store</th><th>Colony</th><th>Radius (km)</th><th>Active</th><th></th></tr></thead><tbody>' +
        stores.map(function (s) {
          return '<tr><td>' + esc(s.name) + '</td><td>' + esc(s.colony) + '</td>' +
            '<td><input type="number" step="0.5" min="0.5" id="radius-' + s.id + '" value="' + s.radius_km + '" style="width:90px"></td>' +
            '<td><input type="checkbox" id="active-' + s.id + '"' + (s.active ? ' checked' : '') + '></td>' +
            '<td><button class="btn small" data-act="save-store" data-id="' + s.id + '">Save</button></td></tr>';
        }).join('') + '</tbody></table></div>' : '<p class="muted">No stores yet.</p>') + '</div>';
  };

  VIEWS.report = async function (pane) {
    var data = await api('/admin/report?date=' + encodeURIComponent(S.date));
    var scalars = Object.keys(data).filter(function (k) { return data[k] === null || typeof data[k] !== 'object'; });
    var lines = scalars.map(function (k) {
      return '<div class="bill-row"><span>' + esc(k) + '</span><span>' + esc(data[k]) + '</span></div>';
    }).join('');
    var lists = Object.keys(data).filter(function (k) { return data[k] && typeof data[k] === 'object'; }).map(function (k) {
      var v = data[k];
      if (!Array.isArray(v)) {
        return '<h3>' + esc(k) + '</h3>' + Object.keys(v).map(function (kk) {
          return '<div class="bill-row"><span>' + esc(kk) + '</span><span>' + esc(v[kk]) + '</span></div>';
        }).join('');
      }
      if (!v.length) return '<h3>' + esc(k) + '</h3><p class="muted">None</p>';
      var cols = Object.keys(v[0]).map(function (c) { return [c, c]; });
      return '<h3>' + esc(k) + '</h3>' + table(v, cols);
    }).join('');
    pane.innerHTML = '<div class="panel"><h2>Daily report</h2><label>Date<input type="date" id="f-date" value="' + esc(S.date) + '"></label>' +
      '<p class="muted small">Timezone: Asia/Kolkata</p>' + lines + lists + '</div>';
  };

  VIEWS.riders = async function (pane) {
    var riders = (await api('/admin/riders')).riders || [];
    var cash = await api('/admin/riders/cash?date=' + encodeURIComponent(S.cashDate));
    pane.innerHTML = '<div class="panel"><h2>Riders</h2>' + table(riders, [
      ['name', 'Name'], ['online', 'Online', function (r) { return r.online ? 'Yes' : 'No'; }],
    ]) + '<p class="muted small">Riders go online from their own screen. Assign them to packed orders from the Orders tab.</p></div>' +
      '<div class="panel"><h2>Cash and earnings</h2><label>Day<input type="date" id="f-cash-date" value="' + esc(cash.day) + '"></label>' +
      '<p class="muted small">Pay per delivery: ' + money(cash.payPerDelivery) + ' plus tips. Timezone: Asia/Kolkata.</p>' +
      table(cash.riders, [
        ['name', 'Rider'], ['deliveries', 'Deliveries'],
        ['cash_collected', 'Cash to hand in', function (r) { return money(r.cash_collected); }],
        ['tips', 'Tips', function (r) { return money(r.tips); }],
        ['earnings', 'Earnings', function (r) { return money(r.earnings); }],
      ]) + '</div>';
  };

  VIEWS.staff = async function (pane) {
    var data = await api('/admin/staff');
    var stores = (await api('/admin/stores')).stores || [];
    var riders = (await api('/admin/riders')).riders || [];
    S.stores = stores;
    var storeOptions = '<option value="">-</option>' + stores.map(function (s) {
      return '<option value="' + s.id + '">' + esc(s.name) + '</option>';
    }).join('');
    var riderOptions = '<option value="">-</option>' + riders.map(function (r) {
      return '<option value="' + r.id + '">' + esc(r.name) + '</option>';
    }).join('');
    var roleOptions = (data.roles || []).map(function (r) { return '<option value="' + esc(r) + '">' + esc(r) + '</option>'; }).join('');
    pane.innerHTML = '<div class="panel"><h2>Staff logins</h2>' + table(data.staff, [
      ['username', 'Username'], ['name', 'Name'], ['role', 'Role'],
      ['store_name', 'Store', function (r) { return r.store_name || '-'; }],
      ['rider_name', 'Rider', function (r) { return r.rider_name || '-'; }],
    ]) + '</div><div class="panel"><h2>Add staff login</h2><form id="f-staff">' +
      '<label>Username (3 to 30 letters, digits, dot, dash or underscore)<input name="username" maxlength="30" required></label>' +
      '<label>Name<input name="name" maxlength="60" required></label>' +
      '<label>Role<select name="role">' + roleOptions + '</select></label>' +
      '<label>Store (for store logins)<select name="store_id">' + storeOptions + '</select></label>' +
      '<label>Rider (for rider logins)<select name="rider_id">' + riderOptions + '</select></label>' +
      '<label>Password<input type="password" name="password" minlength="6" required autocomplete="new-password"></label>' +
      '<div class="btn-row"><button class="btn teal" type="submit">Add login</button></div></form></div>';
  };

  async function saveStaff(form) {
    var v = formValues(form);
    var body = {
      username: v.username, name: v.name, role: v.role, password: v.password,
      store_id: v.store_id ? Number(v.store_id) : null, rider_id: v.rider_id ? Number(v.rider_id) : null,
    };
    try {
      await api('/admin/staff', { method: 'POST', body: body });
      JH.toast('Login added');
      show('staff');
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function deleteItem(path, label, after) {
    if (!window.confirm('Delete this ' + label + '? This cannot be undone.')) return;
    try {
      var r = await api(path, { method: 'DELETE' });
      JH.toast(r.mode === 'hidden' ? label + ' is used in orders, so it was hidden instead' : label + ' deleted');
      show(after);
    } catch (e) {
      JH.toast(e.message, 'bad');
    }
  }

  async function show(tab) {
    if (tab) S.tab = tab;
    if (!document.getElementById('pane')) shell();
    Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (b) {
      b.classList.toggle('on', b.dataset.tab === S.tab);
    });
    var pane = document.getElementById('pane');
    pane.innerHTML = '<div class="panel"><p class="muted">Loading...</p></div>';
    try {
      await VIEWS[S.tab](pane);
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        JH.setToken('admin', '');
        return loginView(e.status === 403 ? 'This login is not an admin login.' : 'Please login again.');
      }
      pane.innerHTML = '<div class="panel error">' + esc(e.message) + '</div>';
    }
  }

  document.addEventListener('click', function (e) {
    var tabBtn = e.target.closest('[data-tab]');
    if (tabBtn) {
      S.orderId = null;
      return show(tabBtn.dataset.tab);
    }
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.dataset.act;
    var id = Number(el.dataset.id);
    if (act === 'logout') {
      JH.setToken('admin', '');
      return loginView('Logged out.');
    }
    if (act === 'open-order') { S.orderId = id; return show('orders'); }
    if (act === 'set-status') return setStatus(id, el.dataset.to).catch(function (err) { JH.toast(err.message, 'bad'); });
    if (act === 'edit-product') {
      var p = (S.products || []).filter(function (x) { return x.id === id; })[0];
      return p && fillProduct(p);
    }
    if (act === 'new-product') {
      var form = document.getElementById('f-product');
      form.reset();
      form.elements.id.value = '';
      document.getElementById('product-form-title').textContent = 'Add product';
      return;
    }
    if (act === 'import-csv') return importCsv();
    if (act === 'reassign') return reassign(id).catch(function (err) { JH.toast(err.message, 'bad'); });
    if (act === 'delete-product') return deleteItem('/admin/products/' + id, 'product', 'products');
    if (act === 'delete-coupon') return deleteItem('/admin/coupons/' + id, 'coupon', 'coupons');
    if (act === 'save-stock') {
      var qty = Number(document.getElementById('qty-' + el.dataset.pid).value);
      return api('/admin/stock', { method: 'PUT', body: { storeId: S.storeId, productId: Number(el.dataset.pid), qty: qty } })
        .then(function () { JH.toast('Stock saved'); show('stock'); })
        .catch(function (err) { JH.toast(err.message, 'bad'); });
    }
    if (act === 'edit-cat') {
      var c = (S.categories || []).filter(function (x) { return x.id === id; })[0];
      if (!c) return;
      var cf = document.getElementById('f-cat');
      Object.keys(c).forEach(function (k) {
        var field = cf.elements[k];
        if (!field) return;
        if (field.type === 'checkbox') field.checked = Boolean(c[k]);
        else field.value = c[k] == null ? '' : c[k];
      });
      cf.elements.active.checked = Boolean(c.active);
      document.getElementById('cat-title').textContent = 'Edit ' + c.name;
      return;
    }
    if (act === 'edit-coupon') {
      var cp = (S.coupons || []).filter(function (x) { return x.id === id; })[0];
      if (!cp) return;
      var kf = document.getElementById('f-coupon');
      Object.keys(cp).forEach(function (k) {
        var field = kf.elements[k];
        if (!field) return;
        if (field.type === 'checkbox') field.checked = Boolean(cp[k]);
        else field.value = cp[k] == null ? '' : cp[k];
      });
      kf.elements.active.checked = Boolean(cp.active);
      document.getElementById('coupon-title').textContent = 'Edit ' + cp.code;
      return;
    }
    if (act === 'save-store') {
      var store = (S.stores || []).filter(function (s) { return s.id === id; })[0];
      var body = {
        name: store.name,
        radius_km: Number(document.getElementById('radius-' + id).value),
        active: document.getElementById('active-' + id).checked ? 1 : 0,
      };
      return api('/admin/stores/' + id, { method: 'PUT', body: body })
        .then(function () { JH.toast('Store saved'); show('stores'); })
        .catch(function (err) { JH.toast(err.message, 'bad'); });
    }
  });

  document.addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.target;
    if (form.id === 'f-login') {
      var v = formValues(form);
      api('/staff/login', { method: 'POST', body: { username: v.username, password: v.password } })
        .then(function (res) {
          if (res.role !== 'admin') return loginView('This login is not an admin login.');
          JH.setToken('admin', res.token);
          S.tab = 'orders';
          shell();
          return show('orders');
        })
        .catch(function (err) { loginView(err.message); });
    } else if (form.id === 'f-product') saveProduct(form);
    else if (form.id === 'f-cat') saveCategory(form);
    else if (form.id === 'f-coupon') saveCoupon(form);
    else if (form.id === 'f-refund') recordRefund(form);
    else if (form.id === 'f-staff') saveStaff(form);
  });

  document.addEventListener('change', function (e) {
    if (e.target.id === 'f-status') { S.status = e.target.value; S.orderId = null; show('orders'); }
    if (e.target.id === 'f-store') { S.storeId = Number(e.target.value); show('stock'); }
    if (e.target.id === 'f-date') { S.date = e.target.value; show('report'); }
    if (e.target.id === 'f-cash-date') { S.cashDate = e.target.value; show('riders'); }
  });

  function boot() {
    if (!JH.getToken('admin')) return loginView('');
    shell();
    show('orders');
  }

  boot();
})();
