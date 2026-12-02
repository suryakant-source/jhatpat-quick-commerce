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

- `npm test` runs the 44 tests (pricing, catalog and CSV import, orders).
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

## What is fake or missing

- No payment gateway. Only cash on delivery. No refunds are moved.
- The customer login code is always 123456. The login response includes it as a dev aid. There is no SMS.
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
