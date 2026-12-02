'use strict';

const { MockGateway } = require('./mockGateway');

// Gateway adapters by provider name. The app talks only to the interface described in
// ARCHITECTURE.md. A real provider adds one entry here and reads its keys from the environment
// (see .env.example). Keys are never written to the repository.
const ADAPTERS = {
  mock: (env) => new MockGateway({ webhookSecret: env.PAYMENT_WEBHOOK_SECRET || undefined }),
};
const KEY_VARS = ['PAYMENT_KEY_ID', 'PAYMENT_KEY_SECRET', 'PAYMENT_WEBHOOK_SECRET'];

function gatewayFromEnv(env = process.env) {
  const provider = String(env.PAYMENT_PROVIDER || 'mock').trim().toLowerCase();
  if (provider === 'mock') {
    if (env.NODE_ENV === 'production' && env.ALLOW_MOCK_PAYMENTS !== '1') {
      throw new Error('PAYMENT_PROVIDER=mock is not allowed in production. Set a real provider, or ALLOW_MOCK_PAYMENTS=1 for a demo.');
    }
    return ADAPTERS.mock(env);
  }
  const missing = KEY_VARS.filter((name) => !env[name]);
  if (missing.length) {
    throw new Error(`PAYMENT_PROVIDER=${provider} needs these variables set: ${missing.join(', ')}`);
  }
  throw new Error(`PAYMENT_PROVIDER=${provider} has no adapter in this build. Use mock, or add one under server/domain/payments/.`);
}

module.exports = { gatewayFromEnv, ADAPTERS };
