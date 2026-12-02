'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server/app');
const { MockGateway } = require('../server/domain/payments/mockGateway');
const { SIGNATURE_HEADER } = require('../server/domain/payments/webhook');
const orders = require('../server/domain/orders');
const { createSession } = require('../server/domain/auth');
const {
  setup, product, setStock, body, serve, call, storeLogin, riderLogin, adminToken, addCustomer, T0,
} = require('./helpers');

const SECRET = 'test-webhook-secret';

function appFor(env, options = {}) {
  return createApp(env.db, { gateway: new MockGateway({ webhookSecret: SECRET }), ...options });
}

test('API responses carry the security headers and are not cached', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'GET', '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(res.headers.get('x-powered-by'), null);
  } finally {
    await s.close();
  }
});

test('admin routes refuse anonymous requests', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'GET', '/api/admin/report');
    assert.equal(res.status, 401);
    assert.equal(res.json.error.code, 'unauthorized');
  } finally {
    await s.close();
  }
});

test('admin routes refuse store and rider logins', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    assert.equal((await call(s.base, 'GET', '/api/admin/orders', { token: storeLogin(env.db).token })).status, 403);
    assert.equal((await call(s.base, 'GET', '/api/admin/orders', { token: riderLogin(env.db).token })).status, 403);
  } finally {
    await s.close();
  }
});

test('store routes refuse customer and rider logins and accept the store login', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const customer = createSession(env.db, 'customer', env.customerId);
    assert.equal((await call(s.base, 'GET', '/api/store/orders', { token: customer })).status, 403);
    assert.equal((await call(s.base, 'GET', '/api/store/orders', { token: riderLogin(env.db).token })).status, 403);
    assert.equal((await call(s.base, 'GET', '/api/store/orders', { token: storeLogin(env.db).token })).status, 200);
  } finally {
    await s.close();
  }
});

test('rider routes refuse anonymous and store requests', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    assert.equal((await call(s.base, 'GET', '/api/rider/state')).status, 401);
    assert.equal((await call(s.base, 'GET', '/api/rider/state', { token: storeLogin(env.db).token })).status, 403);
    assert.equal((await call(s.base, 'GET', '/api/rider/state', { token: riderLogin(env.db).token })).status, 200);
  } finally {
    await s.close();
  }
});

test('customer routes refuse staff logins', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    assert.equal((await call(s.base, 'GET', '/api/orders', { token: adminToken(env.db) })).status, 403);
  } finally {
    await s.close();
  }
});

test('cash and sweep actions refuse non-admin logins', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const customer = createSession(env.db, 'customer', env.customerId);
    const settle = await call(s.base, 'POST', '/api/admin/cash/settle', {
      token: storeLogin(env.db).token, body: { riderId: env.riderId, day: '2026-12-01', amount: 10 },
    });
    assert.equal(settle.status, 403);
    assert.equal((await call(s.base, 'POST', '/api/admin/lifecycle/sweep', { token: customer })).status, 403);
  } finally {
    await s.close();
  }
});

test('a customer cannot read another customer\'s order over HTTP', async () => {
  const env = setup();
  const p = product(env.db, 'MLK-002');
  setStock(env.db, env.store.id, p.id, 10);
  const view = orders.placeOrder(env.db, env.customerId, body([{ productId: p.id, qty: 1 }]), T0);
  const stranger = addCustomer(env.db, '9000000003');
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'GET', `/api/orders/${view.id}`, { token: createSession(env.db, 'customer', stranger) });
    assert.equal(res.status, 404);
  } finally {
    await s.close();
  }
});

test('the cash day filter only accepts a date in form', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'GET', '/api/admin/cash?day=1-2-3', { token: adminToken(env.db) });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'invalid_day');
  } finally {
    await s.close();
  }
});

test('a phone number with injected SQL is refused as an invalid phone', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'POST', '/api/auth/otp', { body: { phone: "9' OR '1'='1" } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'invalid_phone');
  } finally {
    await s.close();
  }
});

test('login codes are asked for at most the allowed number of times per phone', async () => {
  const env = setup();
  const s = await serve(appFor(env, { limits: { otpPhone: { windowMs: 60000, max: 2 } } }));
  try {
    const ask = () => call(s.base, 'POST', '/api/auth/otp', { body: { phone: '9876543210' } });
    assert.equal((await ask()).status, 200);
    assert.equal((await ask()).status, 200);
    const blocked = await ask();
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.error.code, 'too_many_requests');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  } finally {
    await s.close();
  }
});

test('the demo login code is not sent back when demo mode is off', async () => {
  const env = setup();
  const off = await serve(appFor(env, { exposeDemoOtp: false, log: () => {} }));
  const on = await serve(appFor(env, { exposeDemoOtp: true, log: () => {} }));
  try {
    const hidden = await call(off.base, 'POST', '/api/auth/otp', { body: { phone: '9876543211' } });
    assert.equal(hidden.json.demoOtp, undefined);
    const shown = await call(on.base, 'POST', '/api/auth/otp', { body: { phone: '9876543212' } });
    assert.equal(shown.json.demoOtp, '123456');
  } finally {
    await off.close();
    await on.close();
  }
});

test('wrong login code tries are limited per phone number', async () => {
  const env = setup();
  const s = await serve(appFor(env, { limits: { otpVerify: { windowMs: 60000, max: 2 } } }));
  try {
    await call(s.base, 'POST', '/api/auth/otp', { body: { phone: '9876543213' } });
    const verify = () => call(s.base, 'POST', '/api/auth/verify', { body: { phone: '9876543213', otp: '000000' } });
    assert.equal((await verify()).json.error.code, 'otp_wrong');
    assert.equal((await verify()).json.error.code, 'otp_wrong');
    assert.equal((await verify()).status, 429);
  } finally {
    await s.close();
  }
});

test('staff login stops after too many wrong passwords', async () => {
  const env = setup();
  const s = await serve(appFor(env, { limits: { staffLogin: { windowMs: 60000, max: 2 } } }));
  try {
    const login = () => call(s.base, 'POST', '/api/staff/login', { body: { username: 'nobody', password: 'x' } });
    assert.equal((await login()).status, 401);
    assert.equal((await login()).status, 401);
    assert.equal((await login()).status, 429);
  } finally {
    await s.close();
  }
});

test('a request body that is a list is refused before any route reads it', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'POST', '/api/orders', { token: createSession(env.db, 'customer', env.customerId), raw: '[1,2]' });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'bad_body');
  } finally {
    await s.close();
  }
});

test('malformed JSON gets a clean error and no stack trace', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'POST', '/api/auth/otp', { raw: '{bad' });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'bad_json');
    assert.doesNotMatch(res.text, /at .*\.js/);
  } finally {
    await s.close();
  }
});

test('unknown API paths get a JSON 404', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const res = await call(s.base, 'GET', '/api/does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.json.error.code, 'not_found');
  } finally {
    await s.close();
  }
});

test('the payment webhook does not exist when no gateway is set up', async () => {
  const env = setup();
  const s = await serve(createApp(env.db, {}));
  try {
    assert.equal((await call(s.base, 'POST', '/api/webhooks/payments', { raw: '{}' })).status, 404);
  } finally {
    await s.close();
  }
});

test('the payment webhook refuses unsigned and wrongly signed requests', async () => {
  const env = setup();
  const s = await serve(appFor(env));
  try {
    const raw = JSON.stringify({ id: 'evt_http_1', type: 'payment.captured', data: {} });
    assert.equal((await call(s.base, 'POST', '/api/webhooks/payments', { raw })).status, 401);
    const other = new MockGateway({ webhookSecret: 'not-the-secret' });
    const wrong = await call(s.base, 'POST', '/api/webhooks/payments', {
      raw, headers: { [SIGNATURE_HEADER]: other.sign(raw, Math.floor(Date.now() / 1000)) },
    });
    assert.equal(wrong.status, 401);
  } finally {
    await s.close();
  }
});

test('a correctly signed payment event is accepted once over HTTP', async () => {
  const env = setup();
  const gateway = new MockGateway({ webhookSecret: SECRET });
  const s = await serve(createApp(env.db, { gateway }));
  try {
    const raw = JSON.stringify({ id: 'evt_http_2', type: 'payment.captured', data: { gatewayRef: 'mock_none', amount: 1 } });
    const headers = { [SIGNATURE_HEADER]: gateway.sign(raw, Math.floor(Date.now() / 1000)) };
    const first = await call(s.base, 'POST', '/api/webhooks/payments', { raw, headers });
    assert.equal(first.status, 200);
    assert.equal(first.json.duplicate, false);
    const again = await call(s.base, 'POST', '/api/webhooks/payments', { raw, headers });
    assert.equal(again.json.duplicate, true);
  } finally {
    await s.close();
  }
});

test('the demo pay button is not offered when the gateway is not the demo one', async () => {
  const env = setup();
  const real = { name: 'acme', createIntent: () => ({ gatewayRef: 'x' }) };
  const s = await serve(createApp(env.db, { gateway: real }));
  try {
    const res = await call(s.base, 'POST', '/api/orders/1/pay-mock', {
      token: createSession(env.db, 'customer', env.customerId), body: { outcome: 'success' },
    });
    assert.equal(res.status, 404);
  } finally {
    await s.close();
  }
});
