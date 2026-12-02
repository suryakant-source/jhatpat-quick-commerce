'use strict';

const crypto = require('node:crypto');
const { AppError, badRequest } = require('../errors');

// Webhook signing. The gateway sends a header like "t=<unix seconds>,v1=<hex>" where
// <hex> is HMAC-SHA256(secret, "<t>.<raw body>"). Requests older than the tolerance are refused
// so a captured request cannot be replayed later.
const TOLERANCE_SEC = 300;
const SIGNATURE_HEADER = 'x-payment-signature';

function textOf(raw) {
  return Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
}

function mac(secret, timestamp, rawBody) {
  return crypto.createHmac('sha256', secret).update(`${timestamp}.${textOf(rawBody)}`).digest('hex');
}

function signBody(secret, rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
  return `t=${timestampSec},v1=${mac(secret, timestampSec, rawBody)}`;
}

// Returns the parsed event when the signature is valid and fresh. Throws a 401 otherwise.
function verifyWebhook(secret, rawBody, header, nowMs = Date.now(), toleranceSec = TOLERANCE_SEC) {
  const match = /^t=(\d{10}),v1=([a-f0-9]{64})$/.exec(String(header || ''));
  if (!match) throw new AppError(401, 'bad_signature', 'Webhook signature is missing or malformed');
  const ts = Number(match[1]);
  if (Math.abs(Math.floor(nowMs / 1000) - ts) > toleranceSec) {
    throw new AppError(401, 'stale_signature', 'Webhook signature is too old');
  }
  const expected = Buffer.from(mac(secret, ts, rawBody), 'hex');
  const given = Buffer.from(match[2], 'hex');
  if (!crypto.timingSafeEqual(expected, given)) {
    throw new AppError(401, 'bad_signature', 'Webhook signature does not match');
  }
  try {
    return JSON.parse(textOf(rawBody));
  } catch {
    throw badRequest('bad_event', 'Webhook body is not valid JSON');
  }
}

module.exports = { signBody, verifyWebhook, SIGNATURE_HEADER, TOLERANCE_SEC };
