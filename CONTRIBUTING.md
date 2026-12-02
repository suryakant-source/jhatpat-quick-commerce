# Contributing

## Setup

Needs Node.js 22.5 or newer.

```bash
npm install
npm test
npm run lint
npm run build
```

CI runs install, lint, test and build on every push and pull request. A change is ready when all four pass locally.

## Rules

- Keep business rules in `server/domain/`. Routes in `server/app.js` only parse input and check the caller.
- Every order status change goes through `applyTransition` so stock, refunds and rider offers stay correct.
- Never put keys, tokens, passwords or login codes in code, tests, logs or commits. Use `.env` (ignored by git) and `.env.example` for placeholders.
- Use prepared statements with bound values. Only fixed column names may be built into SQL text.
- Money is whole rupees. Days for reports and cash are IST.
- Add a test for each new rule or failure path. Tests use the helpers in `tests/helpers.js` and never the seed passwords.
- Keep commits small and named by purpose. Do not rewrite pushed history.

## Pull requests

- Describe what changed and how you checked it (commands you ran and their results).
- Do not merge your own change without a review.
