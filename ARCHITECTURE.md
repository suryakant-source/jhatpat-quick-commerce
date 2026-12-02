# Architecture

## Shape

- `server/app.js` builds the Express API. `server/index.js` opens the database, picks the payment gateway, starts the HTTP server and runs the timeout sweep every `SWEEP_MS`.
- `server/db.js` opens SQLite through the built-in `node:sqlite` module. Schema changes for existing databases are added by `migrate()` (checks columns, then `ALTER TABLE`).
- `server/domain/` holds the business rules. Routes only parse input and check who is calling.

## Orders

- Statuses: placed, packing, packed, rider_assigned, picked_up, on_the_way, delivered, cancelled. The allowed moves and who may make each are in `server/domain/stateMachine.js`. Every move goes through `applyTransition` in `orders.js`, which also handles stock, refunds and rider offers.
- Stock is per store. Placing reserves stock; a cancel before packing releases it; a cancel after packing puts the picked items back.
- Cancel reasons include customer, store, payment_failed, store_timeout and no_rider_found.

## Payments

- `server/domain/payments/` has the gateway contract (`createIntent`, `refund`, `sign`, `verifyWebhook`). `index.js` picks the adapter from `PAYMENT_PROVIDER`. Only `mock` exists.
- Webhooks: `webhook.js` checks the `x-payment-signature` header (timestamp plus HMAC-SHA256 over the raw body, 5 minute tolerance, constant-time compare). `paymentEvents.js` applies the event once, keyed by event id.
- Refunds: `ledger.js` queues a refund with an idempotency key, capped at the amount paid. `settleRefunds` sends pending refunds; a gateway error leaves them pending for the next sweep.
- Cash on delivery: `cash.js` records each rider's collection per IST day and settles it. An admin can settle, but not above what the rider owes.

## Dispatch and timers

- `dispatch.js` offers a packed order to one free online rider at a time, for `RIDER_OFFER_SEC`. Riders who let an offer lapse are not asked again until everyone free has been asked.
- `lifecycle.js` `sweep()` runs separate steps: payment timeout, store accept and pack timeouts, pickup timeout (reassign), rider search timeout (cancel and restock), and refund settlement. A failure in one step does not stop the others.
- `policy.js` reads the timer values from the environment.

## Security

- `middleware.js` sets security headers on every response and refuses JSON bodies that are arrays.
- `rateLimit.js` is an in-memory fixed-window limiter used for OTP requests and verification and for staff login.
- `auth.js` checks the Bearer session and the role on every customer, store, rider and admin route. Sessions expire after 30 days.
- All SQL uses prepared statements with bound values.

## Limits

- The rate limiter and sessions live in process memory and in the database respectively; the limiter resets on restart and does not work across several server processes.
- Only one server process should run the timer against a given database.
- No real gateway adapter, no SMS provider and no real map yet.
