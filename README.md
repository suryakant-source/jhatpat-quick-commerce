# Jhatpat (demo)

A mobile-first grocery quick-commerce demo for Bhubaneswar: a customer app (PWA), a store picker screen, a rider screen and an admin web. The brand, logo, names and code are original. It is a demo: no real payments, no real OTP, no live map.

## Run it

Needs Node.js 22.5 or newer (the app uses the built-in `node:sqlite` module).

```bash
npm install
npm start
```

Then open http://localhost:3000 (set `PORT` to change it). The first start creates `data/quickkart.db` and seeds Bhubaneswar stores, categories, about 60 products with per-store stock, coupons, banners and demo staff logins. Delete the `data/` folder to start fresh.

Other scripts:

- `npm test` runs the 120 tests (pricing, catalog and CSV import, orders, payments and webhooks, cash ledger, cancel paths, rider dispatch, timeout sweep, HTTP security).
- `npm run lint` checks the code.
- `npm run build` copies the front end into `dist/public`.

## URLs

- Customer app: `/` (for example http://localhost:3000/)
- Store picker: `/store/`
- Rider: `/rider/`
- Admin: `/admin/`

## Demo logins

- Customer: any 10-digit mobile number, then the login code **123456** (fake, dev only).
- Admin: `admin` / `admin123`
- Store pickers: `store-saheed`, `store-patia`, `store-nayapalli` (all `store123`)
- Riders: `rider-1` (Ravi), `rider-2` (Sunita) (all `rider123`)

## What works

- Customer app: location chip and delivery estimate, search, category tiles, banners, product rows with +/- stepper, cart bar, product page, cart with bill breakdown, coupon field, tip, cash-on-delivery checkout, order tracking with pickup and delivery codes, order history and reorder.
- Store picker: accept an order, mark it packed, remove an unavailable item.
- Rider: online toggle, accept, pickup with the store's code, start the trip, delivery with the customer's code and cash collected (the amount must match the bill).
- Admin: orders board with status changes, products, CSV import, categories, per-store stock, coupons, stores and delivery radius, daily report, riders.
- Stock is per store. A customer is served by the nearest active store within its radius.

## Payments and settings

- Cash on delivery is the default. Online payment goes through a gateway adapter behind one interface (`server/domain/payments/`). Only the demo gateway (`mock`) is built. Real provider adapters are not built yet.
- The demo gateway is refused when `NODE_ENV=production` unless `ALLOW_MOCK_PAYMENTS=1` is set.
- Payment webhooks are signed (HMAC-SHA256, 5 minute tolerance) and de-duplicated by event id.
- Copy `.env.example` to `.env` for local values. Never commit real keys. `.env` is ignored by git.
- Timeouts (payment, store accept and pack, rider search and pickup, offer length) are set by the `*_MIN` and `RIDER_OFFER_SEC` variables. See `.env.example`.
- Refunds are queued on cancel and sent by the timer. Cash collected by riders is tracked per rider per day (IST) and can be settled by an admin.

## What is fake or missing

- Online payment is only a demo gateway. No real gateway is connected, and no real refund is moved.
- The customer login code is always 123456. In development the login response includes it as a dev aid (it is hidden when `NODE_ENV=production`). There is no SMS.
- No live rider map or GPS tracking. Tracking shows the order status steps only.
- Staff and customer passwords and codes are demo values. Change them before any real use.
- No push notifications and no real address search. Areas are a fixed list.
- Not tested on a real phone or on every browser. The customer screens were checked at phone size; the admin, store and rider screens were only checked to load.

## Project layout

- `server/`: Express API, SQLite database, pricing, order state machine, seed data.
- `public/`: customer app, store, rider and admin screens (plain browser JavaScript, no bundler).
- `dist/public/`: built copy of `public/` (made by `npm run build`).
- `tests/`: automated tests.
- `.github/workflows/ci.yml`: install, lint, test and build on each push and pull request.
- `.devcontainer/devcontainer.json`: opens in GitHub Codespaces with Node 22 and port 3000 forwarded.
