'use strict';

const crypto = require('node:crypto');
const { signBody, verifyWebhook } = require('./webhook');

// Demo gateway: no network and no money moves. It has the same shape as a real adapter
// (see ARCHITECTURE.md), so the rest of the app does not change when a real one is added.
class MockGateway {
  constructor({ webhookSecret } = {}) {
    this.name = 'mock';
    // Random per process when not set, so a demo never signs with a known secret.
    this.webhookSecret = webhookSecret || crypto.randomBytes(32).toString('hex');
    this.intents = new Map();
    this.refunds = new Map();
  }

  createIntent({ reference, amount }) {
    const gatewayRef = `mock_${crypto.randomBytes(10).toString('hex')}`;
    this.intents.set(gatewayRef, { reference, amount });
    return { gatewayRef };
  }

  // Same idempotency key always gives back the same refund, never a second one.
  refund({ gatewayRef, amount, idempotencyKey }) {
    // No check on gatewayRef: refunds must still settle after a restart, when intents are gone.
    if (!this.refunds.has(idempotencyKey)) {
      this.refunds.set(idempotencyKey, {
        id: `mockrf_${crypto.randomBytes(8).toString('hex')}`,
        gatewayRef,
        amount,
        status: 'processed',
      });
    }
    const r = this.refunds.get(idempotencyKey);
    return { id: r.id, status: r.status };
  }

  sign(rawBody, timestampSec) {
    return signBody(this.webhookSecret, rawBody, timestampSec);
  }

  verifyWebhook(rawBody, header, nowMs) {
    return verifyWebhook(this.webhookSecret, rawBody, header, nowMs);
  }
}

module.exports = { MockGateway };
