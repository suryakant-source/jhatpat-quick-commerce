'use strict';

const path = require('node:path');
const { openDatabase } = require('./db');
const { seedDatabase } = require('./seed');
const { createApp } = require('./app');

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'quickkart.db');

const db = openDatabase(DB_FILE);
if (seedDatabase(db)) console.log('Seeded demo stores, products and staff logins.');

const app = createApp(db);
const server = app.listen(PORT, () => {
  console.log(`Jhatpat demo running at http://localhost:${PORT}`);
  console.log('Customer app: /   Store: /store/   Rider: /rider/   Admin: /admin/');
  console.log('Demo login OTP for customers is 123456 (fake, dev only).');
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { app, db, server };
