'use strict';

const { tx } = require('../db');
const { badRequest, conflict, notFound } = require('./errors');

// Cash on delivery ledger: one row per cash collected from a customer, and one per settlement
// when the rider hands the cash in. The balance for a rider on a day is collected minus settled.
// Days use Asia/Kolkata (IST), the same as the daily report.

function istDay(ms) {
  return new Date(ms + 19800000).toISOString().slice(0, 10);
}

function validDay(day) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(day || ''));
}

function recordCollected(db, { riderId, orderId, amount, now }) {
  if (!(amount > 0)) return;
  db.prepare(`INSERT INTO cash_ledger (rider_id, day, order_id, kind, amount, created_at)
    VALUES (?, ?, ?, 'collected', ?, ?)`).run(riderId, istDay(now), orderId, amount, now);
}

function riderBalance(db, riderId, day) {
  const row = db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN kind = 'collected' THEN amount END), 0) AS collected,
      COALESCE(SUM(CASE WHEN kind = 'settled' THEN amount END), 0) AS settled
    FROM cash_ledger WHERE rider_id = ? AND day = ?`).get(riderId, day);
  return { collected: row.collected, settled: row.settled, balance: row.collected - row.settled };
}

// Every rider with their figures for one day (used by the admin screen).
function balances(db, day) {
  return db.prepare('SELECT id FROM riders ORDER BY id').all().map((r) => ({
    riderId: r.id,
    ...riderBalance(db, r.id, day),
  })).map((row) => {
    const name = db.prepare('SELECT name FROM riders WHERE id = ?').get(row.riderId).name;
    return { ...row, name };
  });
}

function riderCash(db, riderId, day) {
  const rider = db.prepare('SELECT id, name FROM riders WHERE id = ?').get(riderId);
  if (!rider) throw notFound('Rider');
  const entries = db.prepare(`SELECT kind, amount, order_id, created_at FROM cash_ledger
    WHERE rider_id = ? AND day = ? ORDER BY id`).all(riderId, day);
  return { day, rider: { id: rider.id, name: rider.name }, ...riderBalance(db, riderId, day), entries };
}

// Records that the rider handed in cash. Cannot be more than the rider owes for that day.
function settle(db, { riderId, day, amount, now }) {
  if (!validDay(day)) throw badRequest('invalid_day', 'Day must look like 2026-12-01');
  const value = Number(amount);
  if (!Number.isInteger(value) || value <= 0) throw badRequest('invalid_amount', 'Enter a whole rupee amount above zero');
  return tx(db, () => {
    const rider = db.prepare('SELECT id FROM riders WHERE id = ?').get(riderId);
    if (!rider) throw notFound('Rider');
    const { balance } = riderBalance(db, riderId, day);
    if (value > balance) {
      throw conflict('over_settlement', `Only ₹${balance} is due from this rider for ${day}`);
    }
    db.prepare(`INSERT INTO cash_ledger (rider_id, day, order_id, kind, amount, created_at)
      VALUES (?, ?, NULL, 'settled', ?, ?)`).run(riderId, day, value, now);
    return { riderId, day, settled: value, balance: balance - value };
  });
}

module.exports = { istDay, recordCollected, balances, riderCash, riderBalance, settle };
