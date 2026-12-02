'use strict';

// Fixed-window counter per key (a phone number, or "ip|username" for staff login).
// Kept in memory: correct for one server process. Move it to the database before running several.
function createLimiter({ windowMs, max, now = () => Date.now() }) {
  const windows = new Map();

  return {
    hit(key) {
      const t = now();
      let w = windows.get(key);
      if (!w || t - w.start >= windowMs) {
        if (windows.size > 5000) {
          for (const [k, v] of windows) if (t - v.start >= windowMs) windows.delete(k);
        }
        w = { start: t, count: 0 };
        windows.set(key, w);
      }
      w.count += 1;
      return {
        allowed: w.count <= max,
        count: w.count,
        retryAfterSec: Math.max(1, Math.ceil((w.start + windowMs - t) / 1000)),
      };
    },
    reset(key) {
      windows.delete(key);
    },
  };
}

module.exports = { createLimiter };
