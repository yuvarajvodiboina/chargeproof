# Chargeproof Next.js Demo

Minimal Next.js 16 App Router demo application backed by Drizzle ORM and SQLite, showcasing two Paddle Billing webhook handlers side by side:

- **`/api/webhooks/buggy`** — Verifies `Paddle-Signature` properly on the raw body, but has **no idempotency** (double-credits on duplicate delivery) and **trusts event payload arrival order** (corrupts subscription tier on out-of-order delivery).
- **`/api/webhooks/fixed`** — Atomically inserts into `processed_events` (`ON CONFLICT DO NOTHING`) and grants credits inside the **same** synchronous SQLite transaction, then re-syncs canonical subscription state via `GET /subscriptions/{id}` keyed strictly by subscription ID so one customer can hold multiple subscriptions in independent states.
- **`/checkout`** — Local-only sandbox Paddle.js overlay checkout helper for creating automatically-collected subscriptions (`Subscription A` and `Subscription B`) for `chargeproof record dunning`. Do not deploy this demo app publicly with a sandbox API key in `.env`.

> **Note:** This demo pins `drizzle-orm@1.0.0-rc.6` for official built-in `node:sqlite` (`drizzle-orm/node-sqlite`) support with zero native addons; switch `"drizzle-orm"` to `"^1.0.0"` once Drizzle 1.0 is stable.
