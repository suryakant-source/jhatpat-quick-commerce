'use strict';

const { badRequest } = require('./domain/errors');

// Headers every response carries. The API also says "do not cache" and forbids framing.
// A strict Content-Security-Policy is only set on API responses: the static screens use
// inline handlers, so a page-wide policy needs a separate pass with the front-end owners.
function securityHeaders(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  res.set('Permissions-Policy', 'camera=(), microphone=(), payment=()');
  if (req.path.startsWith('/api/')) {
    res.set('Cache-Control', 'no-store');
    res.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
  next();
}

// JSON bodies must be objects. Arrays and other shapes are refused before a route reads them.
function bodyShapeGuard(req, res, next) {
  if (Array.isArray(req.body)) return next(badRequest('bad_body', 'Send a JSON object'));
  return next();
}

module.exports = { securityHeaders, bodyShapeGuard };
