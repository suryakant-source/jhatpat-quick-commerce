'use strict';

const path = require('node:path');
const { openDatabase } = require('./db');
const { seedDatabase } = require('./seed');
const { createApp } = require('./app');
const { gatewayFromEnv } = require('./domain/payments');
const { sweep } = require('./domain/lifecycle');
const { policyFromEnv } = require('./domain/policy');

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'quickkart.db');
const SWEEP_MS = 30000;
const isProduction = process.env.NODE_ENV === 'production';

const db = openDatabase(DB_FILE);
if (seedDatabase(db)) console.log('Seeded demo stores, products and staff logins.');

const gateway = gatewayFromEnv(process.env);
const app = createApp(db, { gateway, exposeDemoOtp: !isProduction });

const server = app.listen(PORT, () => {
  console.log(`Jhatpat demo running at http://localhost:${PORT}`);
  console.log('Customer app: /   Store: /store/   Rider: /rider/   Admin: /admin/');
  console.log(`Payments: ${gateway.name}`);
  if (!isProduction) console.log('Demo login OTP for customers is 123456 (fake, dev only).');
});

// Order timers (payment, store, rider) and refund retries. One sweep at a time.
const policy = policyFromEnv(process.env);
let sweeping = false;
const timer = setInterval(() => {
  if (sweeping) return;
  sweeping = true;
  try {
    sweep(db, { gateway, now: Date.now(), policy });
  } catch (err) {
    console.error('[sweep] failed:', err.message);
  } finally {
    sweeping = false;
  }
}, SWEEP_MS);
timer.unref();

function shutdown() {
  clearInterval(timer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { app, db, server };
