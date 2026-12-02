'use strict';

// Timers for the order lifecycle. Each value can be changed with an environment variable
// of the same name (a positive number). Anything else falls back to the default.
const DEFAULTS = {
  PAYMENT_TIMEOUT_MIN: 15, // an online order not paid this long after placing is cancelled
  STORE_ACCEPT_MIN: 10, // a placed order the store has not accepted this long is cancelled
  STORE_PACK_MIN: 30, // an accepted order not packed this long is cancelled
  RIDER_OFFER_SEC: 60, // a rider has this long to accept an offer before the next rider is asked
  RIDER_SEARCH_MIN: 20, // a packed order with no rider this long is cancelled
  PICKUP_MIN: 15, // a rider who accepted but has not picked up this long is replaced
};

function policyFromEnv(env = process.env) {
  const out = {};
  for (const [name, fallback] of Object.entries(DEFAULTS)) {
    const n = Number(env[name]);
    out[name] = Number.isFinite(n) && n > 0 ? n : fallback;
  }
  return Object.freeze(out);
}

module.exports = { DEFAULTS, policyFromEnv };
