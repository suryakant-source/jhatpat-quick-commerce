'use strict';

const crypto = require('node:crypto');
const { AppError } = require('./errors');

const SESSION_DAYS = 30;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored).split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
}

function createSession(db, role, subjectId, now = Date.now()) {
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, role, subject_id, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, role, subjectId, now + SESSION_DAYS * 86400000);
  return token;
}

// Reads "Authorization: Bearer <token>" and returns the session for the wanted role.
function sessionFor(db, req, role, now = Date.now()) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+([a-f0-9]{48})$/.exec(header);
  if (!match) throw new AppError(401, 'unauthorized', 'Please log in again');
  const row = db.prepare('SELECT role, subject_id, expires_at FROM sessions WHERE token = ?').get(match[1]);
  if (!row || row.expires_at < now) throw new AppError(401, 'unauthorized', 'Please log in again');
  if (row.role !== role) {
    throw new AppError(403, 'forbidden', 'Not allowed for this login');
  }
  return { role: row.role, subjectId: row.subject_id };
}

function deleteSession(db, req) {
  const match = /^Bearer\s+([a-f0-9]{48})$/.exec(req.headers.authorization || '');
  if (match) db.prepare('DELETE FROM sessions WHERE token = ?').run(match[1]);
}

module.exports = { hashPassword, verifyPassword, createSession, sessionFor, deleteSession };
