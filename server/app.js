'use strict';

const path = require('node:path');
const express = require('express');
const { AppError, badRequest, notFound, forbidden, conflict } = require('./domain/errors');
const { createSession, sessionFor, deleteSession, verifyPassword } = require('./domain/auth');
const ops = require('./domain/ops');
const { nearestStore } = require('./domain/geo');
const { TAX_PERCENT, FREE_DELIVERY_ABOVE, DELIVERY_FEE, HANDLING_FEE, MAX_TIP, TIP_OPTIONS } = require('./domain/pricing');
const { CANCEL_REASONS, STATUSES } = require('./domain/stateMachine');
const catalog = require('./domain/catalog');
const orders = require('./domain/orders');
const seedData = require('./domain/seedData');
const cash = require('./domain/cash');
const ledger = require('./domain/payments/ledger');
const paymentEvents = require('./domain/paymentEvents');
const lifecycle = require('./domain/lifecycle');
const { policyFromEnv } = require('./domain/policy');
const { createLimiter } = require('./domain/rateLimit');
const { SIGNATURE_HEADER } = require('./domain/payments/webhook');
const { securityHeaders, bodyShapeGuard } = require('./middleware');
const { tx } = require('./db');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const OTP_MINUTES = 5;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

// Default limits. Tests pass smaller ones through createApp's `limits` option.
const DEFAULT_LIMITS = {
  otpPhone: { windowMs: 10 * 60000, max: 5 }, // codes asked per phone number
  otpIp: { windowMs: 10 * 60000, max: 20 }, // codes asked per network address
  otpVerify: { windowMs: 10 * 60000, max: 5 }, // wrong or right code tries per phone number
  staffLogin: { windowMs: 15 * 60000, max: 10 }, // staff login tries per address and username
};

function wrap(fn) {
  return (req, res, next) => {
    try {
      fn(req, res, next);
    } catch (err) {
      next(err);
    }
  };
}

function numericId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw notFound('Item');
  return n;
}

function normalisePhone(value) {
  const digits = String(value || '').replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
  if (!/^[6-9]\d{9}$/.test(digits)) throw badRequest('invalid_phone', 'Enter a 10 digit mobile number');
  return digits;
}

function locationFrom(source) {
  const lat = Number(source?.lat);
  const lng = Number(source?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw badRequest('invalid_location', 'Pick a delivery area first');
  return { lat, lng };
}

// Refuses the request with 429 when the key has used up its allowance in the current window.
function throttle(res, limiter, key, message) {
  const r = limiter.hit(key);
  if (!r.allowed) {
    res.set('Retry-After', String(r.retryAfterSec));
    throw new AppError(429, 'too_many_requests', message, { retryAfterSec: r.retryAfterSec });
  }
}

function dayParam(value) {
  if (value === undefined || value === '') return cash.istDay(Date.now());
  if (!DAY_RE.test(String(value))) throw badRequest('invalid_day', 'Day must look like 2026-12-01');
  return String(value);
}

// gateway: payment gateway from server/domain/payments (null means cash on delivery only).
// exposeDemoOtp: include the login code in the response and the log. Only for local demos.
function createApp(db, {
  demoOtp = '123456',
  log = console.log,
  gateway = null,
  exposeDemoOtp = false,
  limits = {},
} = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const otpPhone = createLimiter(lim.otpPhone);
  const otpIp = createLimiter(lim.otpIp);
  const otpVerify = createLimiter(lim.otpVerify);
  const staffLogin = createLimiter(lim.staffLogin);

  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);

  // Gateway webhooks: the raw bytes are needed to check the signature, so this route
  // is registered before the JSON parser.
  app.post('/api/webhooks/payments', express.raw({ type: '*/*', limit: '64kb' }), (req, res, next) => {
    try {
      if (!gateway) throw notFound('Route');
      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
      res.json(paymentEvents.handleWebhook(db, gateway, raw, req.get(SIGNATURE_HEADER), Date.now()));
    } catch (err) {
      next(err);
    }
  });

  app.use(express.json({ limit: '200kb' }));
  app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '1mb' }));

  const api = express.Router();
  api.use(bodyShapeGuard);

  const staffRow = (req, role) => {
    const session = sessionFor(db, req, role);
    const row = db.prepare('SELECT * FROM staff WHERE id = ?').get(session.subjectId);
    if (!row) throw forbidden('Not allowed for this login');
    return row;
  };
  const customerId = (req) => sessionFor(db, req, 'customer').subjectId;
  const storeId = (req) => {
    const row = staffRow(req, 'store');
    if (!row.store_id) throw forbidden('This login has no store');
    return row.store_id;
  };
  const riderId = (req) => {
    const row = staffRow(req, 'rider');
    if (!row.rider_id) throw forbidden('This login has no rider profile');
    return row.rider_id;
  };
  const adminCheck = (req) => sessionFor(db, req, 'admin');

  const activeStores = () => db.prepare('SELECT * FROM stores WHERE active = 1').all();
  const banners = () => seedData.BANNERS;

  // ---- Public ----
  api.get('/health', (req, res) => res.json({ ok: true }));

  api.get('/config', (req, res) => {
    res.json({
      appName: 'Jhatpat',
      city: 'Bhubaneswar',
      demo: true,
      banners: banners(),
      tax: { percent: TAX_PERCENT },
      delivery: { freeAbove: FREE_DELIVERY_ABOVE, fee: DELIVERY_FEE, handlingFee: HANDLING_FEE },
      tip: { max: MAX_TIP, options: TIP_OPTIONS },
      cancelReasons: CANCEL_REASONS,
      statuses: STATUSES,
    });
  });

  api.get('/areas', wrap((req, res) => {
    const stores = activeStores();
    res.json({
      areas: seedData.AREAS.map((a) => {
        const loc = nearestStore(stores, a);
        return {
          name: a.name,
          lat: a.lat,
          lng: a.lng,
          serviceable: loc.serviceable,
          store: loc.store ? loc.store.name : null,
          distanceKm: loc.distanceKm,
        };
      }),
    });
  }));

  api.post('/auth/otp', wrap((req, res) => {
    const phone = normalisePhone(req.body?.phone);
    throttle(res, otpIp, req.ip || 'unknown', 'Too many code requests from this network. Try again later.');
    throttle(res, otpPhone, phone, 'Too many codes asked for this number. Try again later.');
    const expires = Date.now() + OTP_MINUTES * 60000;
    db.prepare(`INSERT INTO otps (phone, code, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(phone) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at`)
      .run(phone, demoOtp, expires);
    if (exposeDemoOtp) {
      log(`[demo] login code for ...${phone.slice(-4)} is ${demoOtp} (fake OTP, dev only)`);
      return res.json({ sent: true, expiresInMin: OTP_MINUTES, demoOtp });
    }
    return res.json({ sent: true, expiresInMin: OTP_MINUTES });
  }));

  api.post('/auth/verify', wrap((req, res) => {
    const phone = normalisePhone(req.body?.phone);
    throttle(res, otpVerify, phone, 'Too many wrong code tries. Ask for a new code after a few minutes.');
    const otp = String(req.body?.otp || '').trim();
    const row = db.prepare('SELECT * FROM otps WHERE phone = ?').get(phone);
    if (!row || row.expires_at < Date.now()) throw badRequest('otp_expired', 'Code expired. Ask for a new one.');
    if (otp !== row.code) throw badRequest('otp_wrong', 'That code is not correct');
    otpVerify.reset(phone);
    const name = catalog.text(req.body?.name, 'Name', { max: 60 });
    const token = tx(db, () => {
      db.prepare('DELETE FROM otps WHERE phone = ?').run(phone);
      let customer = db.prepare('SELECT * FROM customers WHERE phone = ?').get(phone);
      if (!customer) {
        const res2 = db.prepare('INSERT INTO customers (phone, name, created_at) VALUES (?, ?, ?)')
          .run(phone, name, Date.now());
        customer = { id: Number(res2.lastInsertRowid), name };
      } else if (name && !customer.name) {
        db.prepare('UPDATE customers SET name = ? WHERE id = ?').run(name, customer.id);
        customer.name = name;
      }
      return { token: createSession(db, 'customer', customer.id), customer };
    });
    res.json({ token: token.token, customer: { id: token.customer.id, name: token.customer.name, phone } });
  }));

  api.post('/auth/logout', wrap((req, res) => {
    deleteSession(db, req);
    res.json({ ok: true });
  }));

  api.post('/staff/login', wrap((req, res) => {
    const username = String(req.body?.username || '').trim().toLowerCase().slice(0, 60);
    const password = String(req.body?.password || '').slice(0, 200);
    const key = `${req.ip || 'unknown'}|${username}`;
    throttle(res, staffLogin, key, 'Too many login tries. Wait a few minutes and try again.');
    const staff = db.prepare('SELECT * FROM staff WHERE username = ?').get(username);
    if (!staff || !verifyPassword(password, staff.password_hash)) {
      throw new AppError(401, 'bad_login', 'Username or password is wrong');
    }
    staffLogin.reset(key);
    const token = createSession(db, staff.role, staff.id);
    res.json({ token, role: staff.role, name: staff.name });
  }));

  // ---- Customer ----
  api.get('/me', wrap((req, res) => {
    const id = customerId(req);
    const c = db.prepare('SELECT id, name, phone FROM customers WHERE id = ?').get(id);
    if (!c) throw notFound('Customer');
    res.json({ customer: c });
  }));

  api.get('/catalog', wrap((req, res) => {
    const point = locationFrom(req.query);
    const loc = nearestStore(activeStores(), point);
    const base = { banners: banners(), distanceKm: loc.distanceKm };
    if (!loc.serviceable) {
      return res.json({ ...base, serviceable: false, store: loc.store ? { name: loc.store.name, colony: loc.store.colony } : null,
        categories: catalog.listCategories(db, { activeOnly: true }), products: [] });
    }
    const store = { id: loc.store.id, name: loc.store.name, colony: loc.store.colony };
    const { categories, products } = catalog.storeCatalog(db, store.id);
    res.json({ ...base, serviceable: true, store, etaMin: orders.etaFor(db, store.id), categories, products });
  }));

  api.get('/products/:id', wrap((req, res) => {
    const point = locationFrom(req.query);
    const loc = nearestStore(activeStores(), point);
    if (!loc.serviceable) throw badRequest('not_serviceable', 'We do not deliver to this area yet');
    const p = catalog.productForStore(db, loc.store.id, numericId(req.params.id));
    if (!p) throw notFound('Product');
    const free = Math.max(0, p.free_qty || 0);
    const others = db.prepare(`SELECT p2.id, p2.name, p2.unit, p2.price, p2.emoji FROM products p2
      WHERE p2.category_id = ? AND p2.id != ? AND p2.active = 1 ORDER BY p2.bestseller DESC, p2.name LIMIT 8`)
      .all(p.category_id, p.id);
    res.json({
      product: { id: p.id, name: p.name, brand: p.brand, unit: p.unit, mrp: p.mrp, price: p.price, emoji: p.emoji,
        description: p.description, categoryName: p.category_name, categorySlug: p.category_slug },
      stock: { available: free > 0, qty: free, low: free > 0 && free <= 3 },
      store: { id: loc.store.id, name: loc.store.name, colony: loc.store.colony },
      similar: others,
    });
  }));

  api.post('/cart/quote', wrap((req, res) => {
    const point = locationFrom(req.body);
    res.json(orders.quoteCart(db, {
      items: req.body?.items, lat: point.lat, lng: point.lng,
      couponCode: req.body?.couponCode, tip: Number(req.body?.tip || 0),
    }));
  }));

  api.post('/orders', wrap((req, res) => {
    const view = orders.placeOrder(db, customerId(req), req.body, Date.now(), { gateway });
    res.status(201).json(view);
  }));

  // Demo only: "pay now" in the app. The mock gateway reports the result as a signed webhook.
  api.post('/orders/:id/pay-mock', wrap((req, res) => {
    const cid = customerId(req);
    const id = numericId(req.params.id);
    if (!gateway || gateway.name !== 'mock') throw notFound('Route');
    orders.getOrderForCustomer(db, cid, id);
    paymentEvents.completeMockPayment(db, gateway, {
      orderId: id, outcome: String(req.body?.outcome || ''), now: Date.now(),
    });
    res.json(orders.getOrderForCustomer(db, cid, id));
  }));

  api.get('/orders', wrap((req, res) => {
    res.json({ orders: orders.listCustomerOrders(db, customerId(req)) });
  }));

  api.get('/orders/:id', wrap((req, res) => {
    res.json(orders.getOrderForCustomer(db, customerId(req), numericId(req.params.id)));
  }));

  api.post('/orders/:id/cancel', wrap((req, res) => {
    res.json(orders.customerCancel(db, customerId(req), numericId(req.params.id)));
  }));

  api.post('/orders/:id/reorder', wrap((req, res) => {
    res.json(orders.reorderPlan(db, customerId(req), numericId(req.params.id), req.body));
  }));

  api.get('/addresses', wrap((req, res) => {
    const rows = db.prepare('SELECT id, label, line, area, lat, lng FROM addresses WHERE customer_id = ? ORDER BY id DESC LIMIT 10')
      .all(customerId(req));
    res.json({ addresses: rows });
  }));

  api.post('/addresses', wrap((req, res) => {
    const cid = customerId(req);
    const point = locationFrom(req.body);
    const label = catalog.text(req.body?.label, 'Label', { max: 30 }) || 'Home';
    const line = catalog.text(req.body?.line, 'Address', { required: true, max: 200 });
    const area = catalog.text(req.body?.area, 'Area', { required: true, max: 80 });
    const res2 = db.prepare(`INSERT INTO addresses (customer_id, label, line, area, lat, lng, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(cid, label, line, area, point.lat, point.lng, Date.now());
    res.status(201).json({ id: Number(res2.lastInsertRowid), label, line, area, lat: point.lat, lng: point.lng });
  }));

  // ---- Store (picker) ----
  api.get('/store/me', wrap((req, res) => {
    const id = storeId(req);
    const store = db.prepare('SELECT id, name, colony FROM stores WHERE id = ?').get(id);
    res.json({ store });
  }));

  api.get('/store/orders', wrap((req, res) => {
    res.json({ orders: orders.storeOrderList(db, storeId(req)) });
  }));

  api.post('/store/orders/:id/accept', wrap((req, res) => {
    res.json(orders.storeAccept(db, storeId(req), numericId(req.params.id)));
  }));

  api.post('/store/orders/:id/packed', wrap((req, res) => {
    res.json(orders.storeMarkPacked(db, storeId(req), numericId(req.params.id)));
  }));

  api.post('/store/orders/:id/cancel', wrap((req, res) => {
    res.json(orders.storeCancel(db, storeId(req), numericId(req.params.id)));
  }));

  api.post('/store/orders/:id/items/:itemId/remove', wrap((req, res) => {
    res.json(orders.storeRemoveItem(db, storeId(req), numericId(req.params.id), numericId(req.params.itemId)));
  }));

  api.get('/store/picklist', wrap((req, res) => {
    res.json({ items: ops.storePickList(db, storeId(req)) });
  }));

  api.get('/store/low-stock', wrap((req, res) => {
    res.json({ items: ops.storeLowStock(db, storeId(req)), threshold: ops.LOW_STOCK_AT });
  }));

  api.get('/store/orders/:id/items/:itemId/replacements', wrap((req, res) => {
    res.json({ options: ops.storeReplacementOptions(db, storeId(req), numericId(req.params.id), numericId(req.params.itemId)) });
  }));

  api.post('/store/orders/:id/items/:itemId/replace', wrap((req, res) => {
    res.json(ops.storeReplaceItem(db, storeId(req), numericId(req.params.id), numericId(req.params.itemId), req.body?.productId));
  }));

  // ---- Rider ----
  const riderState = (rid) => {
    const rider = db.prepare('SELECT id, name, online, lat, lng, location_at FROM riders WHERE id = ?').get(rid);
    if (!rider) throw notFound('Rider');
    return {
      rider: {
        id: rider.id, name: rider.name, online: Boolean(rider.online),
        location: rider.location_at ? { lat: rider.lat, lng: rider.lng, at: rider.location_at } : null,
      },
      earnings: ops.riderEarnings(db, rid),
      ...orders.riderJobs(db, rid),
    };
  };

  api.post('/rider/location', wrap((req, res) => {
    res.json(ops.riderLocation(db, riderId(req), req.body));
  }));

  api.get('/rider/state', wrap((req, res) => {
    res.json(riderState(riderId(req)));
  }));

  api.get('/rider/cash', wrap((req, res) => {
    res.json(cash.riderCash(db, riderId(req), dayParam(req.query.day)));
  }));

  api.post('/rider/online', wrap((req, res) => {
    const rid = riderId(req);
    orders.setRiderOnline(db, rid, req.body?.online === true);
    res.json(riderState(rid));
  }));

  api.post('/rider/orders/:id/accept', wrap((req, res) => {
    res.json(orders.riderAccept(db, riderId(req), numericId(req.params.id)));
  }));

  api.post('/rider/orders/:id/drop', wrap((req, res) => {
    res.json(orders.riderDrop(db, riderId(req), numericId(req.params.id)));
  }));

  api.post('/rider/orders/:id/pickup', wrap((req, res) => {
    res.json(orders.riderPickup(db, riderId(req), numericId(req.params.id), req.body?.code));
  }));

  api.post('/rider/orders/:id/start', wrap((req, res) => {
    res.json(orders.riderStart(db, riderId(req), numericId(req.params.id)));
  }));

  api.post('/rider/orders/:id/deliver', wrap((req, res) => {
    res.json(orders.riderDeliver(db, riderId(req), numericId(req.params.id), {
      otp: req.body?.otp, cashCollected: req.body?.cashCollected,
    }));
  }));

  // ---- Admin ----
  api.get('/admin/report', wrap((req, res) => {
    adminCheck(req);
    res.json(orders.dailyReport(db, req.query.date));
  }));

  api.get('/admin/orders', wrap((req, res) => {
    adminCheck(req);
    res.json({
      orders: orders.adminOrderList(db, {
        status: req.query.status || null,
        storeId: req.query.store ? numericId(req.query.store) : null,
        riderId: req.query.rider ? numericId(req.query.rider) : null,
        q: String(req.query.q || '').trim().slice(0, 40),
      }),
      statuses: STATUSES,
    });
  }));

  api.get('/admin/orders/:id', wrap((req, res) => {
    adminCheck(req);
    res.json(orders.orderView(db, numericId(req.params.id), { role: 'admin' }));
  }));

  api.post('/admin/orders/:id/status', wrap((req, res) => {
    adminCheck(req);
    const to = String(req.body?.to || '');
    if (!STATUSES.includes(to)) throw badRequest('invalid_status', 'Unknown status');
    const riderIdValue = req.body?.riderId ? numericId(req.body.riderId) : null;
    if (to === 'rider_assigned' && !riderIdValue) throw badRequest('rider_required', 'Pick a rider');
    const cancelReason = to === 'cancelled' ? (CANCEL_REASONS.includes(req.body?.cancelReason) ? req.body.cancelReason : 'admin_cancelled') : null;
    res.json(orders.transitionOrder(db, numericId(req.params.id), to, {
      actor: 'admin', note: catalog.text(req.body?.note, 'Note', { max: 200 }) || 'Admin update',
      cancelReason, riderId: riderIdValue,
    }));
  }));

  api.get('/admin/categories', wrap((req, res) => {
    adminCheck(req);
    res.json({ categories: catalog.listCategories(db) });
  }));

  api.post('/admin/categories', wrap((req, res) => {
    adminCheck(req);
    res.status(201).json({ category: catalog.saveCategory(db, req.body || {}) });
  }));

  api.put('/admin/categories/:id', wrap((req, res) => {
    adminCheck(req);
    const id = numericId(req.params.id);
    if (!db.prepare('SELECT id FROM categories WHERE id = ?').get(id)) throw notFound('Category');
    res.json({ category: catalog.saveCategory(db, req.body || {}, id) });
  }));

  api.get('/admin/products', wrap((req, res) => {
    adminCheck(req);
    res.json({ products: catalog.listProducts(db) });
  }));

  api.post('/admin/products', wrap((req, res) => {
    adminCheck(req);
    const id = catalog.saveProduct(db, req.body || {});
    res.status(201).json({ id });
  }));

  api.put('/admin/products/:id', wrap((req, res) => {
    adminCheck(req);
    catalog.saveProduct(db, req.body || {}, numericId(req.params.id));
    res.json({ ok: true });
  }));

  api.post('/admin/products/import', wrap((req, res) => {
    adminCheck(req);
    const csv = typeof req.body === 'string' ? req.body : String(req.body?.csv || '');
    if (!csv.trim()) throw badRequest('empty_csv', 'Paste or upload a CSV file first');
    res.json(catalog.importProductsCsv(db, csv));
  }));

  api.get('/admin/stores', wrap((req, res) => {
    adminCheck(req);
    res.json({ stores: db.prepare('SELECT * FROM stores ORDER BY id').all() });
  }));

  api.put('/admin/stores/:id', wrap((req, res) => {
    adminCheck(req);
    const id = numericId(req.params.id);
    const current = db.prepare('SELECT * FROM stores WHERE id = ?').get(id);
    if (!current) throw notFound('Store');
    const radius = req.body?.radius_km === undefined ? current.radius_km : Number(req.body.radius_km);
    if (!Number.isFinite(radius) || radius < 0.5 || radius > 15) throw badRequest('invalid_radius', 'Radius must be between 0.5 and 15 km');
    const active = req.body?.active === undefined ? current.active : (req.body.active ? 1 : 0);
    const name = req.body?.name === undefined ? current.name : catalog.text(req.body.name, 'Name', { required: true, max: 80 });
    db.prepare('UPDATE stores SET name = ?, radius_km = ?, active = ? WHERE id = ?').run(name, radius, active, id);
    res.json({ store: db.prepare('SELECT * FROM stores WHERE id = ?').get(id) });
  }));

  api.get('/admin/stock', wrap((req, res) => {
    adminCheck(req);
    res.json({ stock: catalog.stockTable(db, numericId(req.query.storeId)) });
  }));

  api.put('/admin/stock', wrap((req, res) => {
    adminCheck(req);
    res.json(catalog.setStoreStock(db, numericId(req.body?.storeId), numericId(req.body?.productId), req.body?.qty));
  }));

  api.get('/admin/coupons', wrap((req, res) => {
    adminCheck(req);
    res.json({ coupons: db.prepare('SELECT * FROM coupons ORDER BY code').all() });
  }));

  function couponInput(body) {
    const code = String(body?.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{3,20}$/.test(code)) throw badRequest('invalid_code', 'Code must be 3 to 20 letters or digits');
    const kind = body?.kind;
    if (!['percent', 'flat'].includes(kind)) throw badRequest('invalid_kind', 'Kind must be percent or flat');
    const value = Number(body?.value);
    if (!Number.isInteger(value) || value < 1 || (kind === 'percent' && value > 100)) {
      throw badRequest('invalid_value', 'Value must be a whole number (percent up to 100)');
    }
    const minSubtotal = Number(body?.min_subtotal ?? 0);
    if (!Number.isInteger(minSubtotal) || minSubtotal < 0) throw badRequest('invalid_min', 'Minimum order must be 0 or more');
    const maxDiscount = body?.max_discount === null || body?.max_discount === '' || body?.max_discount === undefined
      ? null : Number(body.max_discount);
    if (maxDiscount !== null && (!Number.isInteger(maxDiscount) || maxDiscount < 1)) {
      throw badRequest('invalid_max', 'Max discount must be a whole number');
    }
    const active = body?.active === false || body?.active === 0 ? 0 : 1;
    return { code, kind, value, min_subtotal: minSubtotal, max_discount: maxDiscount, active };
  }

  api.post('/admin/coupons', wrap((req, res) => {
    adminCheck(req);
    const c = couponInput(req.body);
    db.prepare(`INSERT INTO coupons (code, kind, value, min_subtotal, max_discount, active) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(c.code, c.kind, c.value, c.min_subtotal, c.max_discount, c.active);
    res.status(201).json({ ok: true });
  }));

  api.put('/admin/coupons/:id', wrap((req, res) => {
    adminCheck(req);
    const id = numericId(req.params.id);
    if (!db.prepare('SELECT id FROM coupons WHERE id = ?').get(id)) throw notFound('Coupon');
    const c = couponInput(req.body);
    db.prepare(`UPDATE coupons SET code = ?, kind = ?, value = ?, min_subtotal = ?, max_discount = ?, active = ? WHERE id = ?`)
      .run(c.code, c.kind, c.value, c.min_subtotal, c.max_discount, c.active, id);
    res.json({ ok: true });
  }));

  api.post('/admin/orders/:id/reassign', wrap((req, res) => {
    adminCheck(req);
    res.json(ops.adminReassignRider(db, numericId(req.params.id), numericId(req.body?.riderId)));
  }));

  api.post('/admin/orders/:id/refund', wrap((req, res) => {
    adminCheck(req);
    res.json(ops.adminRefund(db, numericId(req.params.id), { amount: req.body?.amount, reason: req.body?.reason }));
  }));

  api.get('/admin/riders', wrap((req, res) => {
    adminCheck(req);
    res.json({ riders: db.prepare('SELECT id, name, online FROM riders ORDER BY id').all() });
  }));

  api.get('/admin/cash', wrap((req, res) => {
    adminCheck(req);
    const day = dayParam(req.query.day);
    res.json({ day, riders: cash.balances(db, day) });
  }));

  api.post('/admin/cash/settle', wrap((req, res) => {
    adminCheck(req);
    res.json(cash.settle(db, {
      riderId: numericId(req.body?.riderId), day: req.body?.day, amount: req.body?.amount, now: Date.now(),
    }));
  }));

  api.post('/admin/refunds/settle', wrap((req, res) => {
    adminCheck(req);
    if (!gateway) throw conflict('no_gateway', 'No payment gateway is set up');
    res.json({ confirmed: ledger.settleRefunds(db, gateway, Date.now()) });
  }));

  api.post('/admin/lifecycle/sweep', wrap((req, res) => {
    adminCheck(req);
    res.json(lifecycle.sweep(db, { gateway, now: Date.now(), policy: policyFromEnv() }));
  }));

  api.get('/admin/riders/cash', wrap((req, res) => {
    adminCheck(req);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : orders.ist(Date.now());
    res.json({ day, riders: ops.riderCashReport(db, day), payPerDelivery: ops.RIDER_PAY_PER_DELIVERY });
  }));

  api.get('/admin/staff', wrap((req, res) => {
    adminCheck(req);
    res.json({ staff: ops.listStaff(db), roles: ops.STAFF_ROLES });
  }));

  api.post('/admin/staff', wrap((req, res) => {
    adminCheck(req);
    res.status(201).json({ id: ops.saveStaff(db, req.body || {}) });
  }));

  api.put('/admin/staff/:id', wrap((req, res) => {
    adminCheck(req);
    ops.saveStaff(db, req.body || {}, numericId(req.params.id));
    res.json({ ok: true });
  }));

  api.delete('/admin/products/:id', wrap((req, res) => {
    adminCheck(req);
    res.json(ops.deleteProduct(db, numericId(req.params.id)));
  }));

  api.delete('/admin/categories/:id', wrap((req, res) => {
    adminCheck(req);
    res.json(ops.deleteCategory(db, numericId(req.params.id)));
  }));

  api.delete('/admin/coupons/:id', wrap((req, res) => {
    adminCheck(req);
    res.json(ops.deleteCoupon(db, numericId(req.params.id)));
  }));

  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: { code: 'not_found', message: 'Not found' } }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', extensions: ['html'] }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details ?? null } });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'bad_json', message: 'Request could not be read' } });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'too_large', message: 'That file is too large' } });
    }
    if (/UNIQUE constraint/.test(String(err.message))) {
      return res.status(409).json({ error: { code: 'duplicate', message: 'That already exists. Use a different value.' } });
    }
    log('[error]', err.message);
    return res.status(500).json({ error: { code: 'server_error', message: 'Something went wrong. Please try again.' } });
  });

  return app;
}

module.exports = { createApp };
