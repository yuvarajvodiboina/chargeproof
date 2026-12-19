# Chargeproof

**Prove your billing webhooks survive production before your customers find out they don't.**

[![CI](https://github.com/yuvarajvodiboina/chargeproof/actions/workflows/ci.yml/badge.svg)](https://github.com/yuvarajvodiboina/chargeproof/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
<!-- TODO: Add npm version badge after publishing: [![npm version](https://img.shields.io/npm/v/chargeproof.svg)](https://www.npmjs.com/package/chargeproof) -->

![Chargeproof terminal demo: buggy handler failing duplicate-storm and out-of-order, then fixed handler passing 6/6](./docs/demo.gif)

<sub>Reproducibly generated from <a href="./docs/demo.tape"><code>docs/demo.tape</code></a> with <a href="https://github.com/charmbracelet/vhs">charmbracelet/vhs</a> — no screen recording.</sub>

---

## The Problem

Most webhook testers fire synthetic payloads with made-up object IDs. Well-written billing handlers ignore untrusted payload order and re-fetch canonical state from the provider (`paddle.subscriptions.get(id)` or `stripe.subscriptions.retrieve(id)`), so fake IDs return `404` and the tester falsely fails correct code. Chargeproof fixes this by recording real sandbox entities and their final snapshots, then re-signing and replaying those real events to `localhost` in adversarial orders and asserting that your database ends up in the exact right state.

### Demo Proof: `/api/webhooks/buggy` vs `/api/webhooks/fixed`

Every scenario below is executed offline in CI against [`examples/nextjs-demo`](./examples/nextjs-demo) (Next.js 16 App Router + Drizzle + SQLite) using committed real Paddle Billing Sandbox recordings:

| Scenario | Chaos Transform | `/api/webhooks/buggy` | `/api/webhooks/fixed` | What Must Hold |
| --- | --- | --- | --- | --- |
| **`duplicate-storm`** | Same real `transaction.billed` delivered **5x concurrently** | **FAIL** (5 credits granted) | **PASS** (1 credit) | Exactly one credit row & one `processed_events` row |
| **`out-of-order`** | Seeded shuffle guaranteeing stale `subscription.created` / `activated` arrives **after** `subscription.updated` | **FAIL** (reverts to `starter`) | **PASS** (stays `pro`) | Final DB subscription matches Paddle's canonical upgraded state |
| **`dunning`** | Dual-subscription renewal failures: `Sub A` recovers (`active`), `Sub B` exhausts retries (`canceled`) | **PASS** | **PASS** | `Sub A` keeps access (`1`), `Sub B` revokes access (`0`), same customer keeps 2 independent rows |
| **`tampered-signature`** | Mutate 1 byte of raw JSON body after HMAC signing | **PASS** | **PASS** | Returns `400`/`401` and DB stays completely untouched |
| **`replay-attack`** | Valid HMAC signature with `-600s` stale timestamp | **PASS** | **PASS** | Rejected (`400`/`401`) and DB stays completely untouched |
| **`unknown-events`** `[synthetic]` | Inject unmapped event types with valid signatures | **PASS** | **PASS** | Returns `2xx` within latency budget and DB stays untouched |

---

## Quickstart (< 60 Seconds)

Zero Paddle or Stripe API keys required — the demo recordings are committed in [`.chargeproof/recordings/`](./.chargeproof/recordings) and replayed hermetically offline:

```bash
git clone https://github.com/yuvarajvodiboina/chargeproof.git
cd chargeproof
pnpm install && pnpm --filter @chargeproof/core build && pnpm --filter chargeproof build

# 1. Watch the buggy handler fail duplicate-storm (5 credits) and out-of-order (starter vs pro):
#    (`chargeproof test` builds and starts examples/nextjs-demo automatically via `app.command`)
PADDLE_WEBHOOK_SECRET=pdl_ntfset_demo_secret \
  pnpm chargeproof test --compact \
  -c examples/nextjs-demo/.chargeproof.json \
  -e http://localhost:3000/api/webhooks/buggy

# 2. Watch the fixed handler pass all 6/6 scenarios and emit a self-contained HTML report:
PADDLE_WEBHOOK_SECRET=pdl_ntfset_demo_secret \
  pnpm chargeproof test --compact \
  -c examples/nextjs-demo/.chargeproof.json \
  -e http://localhost:3000/api/webhooks/fixed \
  --html chargeproof-report.html
```

### Wiring Your Own Next.js App Router Handler

1. Install Chargeproof (`Node >= 22.16`):

```bash
npm install -D chargeproof
```

2. Route Paddle SDK re-fetches to Chargeproof's local offline snapshot mock **only** when `CHARGEPROOF_PADDLE_API_URL` is set (and refuse live keys or `NODE_ENV=production`; in this monorepo, `@chargeproof/core` exports this helper as `paddleClientOptions()`):

```ts
import { Environment, Paddle, type PaddleOptions } from "@paddle/paddle-node-sdk";

const apiKey = process.env.PADDLE_API_KEY!;
const mockUrl = process.env.CHARGEPROOF_PADDLE_API_URL?.trim();

if (mockUrl && (apiKey.startsWith("pdl_live_") || process.env.NODE_ENV === "production")) {
  throw new Error("Refusing offline mock with a live key or NODE_ENV=production.");
}

const options: PaddleOptions = mockUrl
  ? { environment: mockUrl as Environment }
  : { environment: Environment.sandbox };

export const paddle = new Paddle(apiKey, options);
```

3. Add `.chargeproof.json` (validated with Zod) with your endpoint, database assertions (`{{variable.path}}` bound as real SQL parameters), reset hook, and `app` start command, then run:

```bash
npx chargeproof record duplicate-storm
npx chargeproof test --html chargeproof-report.html --junit chargeproof-junit.xml
```

---

## How It Works

**Record → Chaos → Replay → Assert**

```mermaid
flowchart LR
  subgraph Record["1. Record (Local Sandbox Only)"]
    Sandbox["Paddle Billing Sandbox API & Simulations"]
    Recorder["chargeproof record (No tunnel needed)"]
    File[".chargeproof/recordings/*.json (Events + Snapshots)"]
    Sandbox --> Recorder --> File
  end

  subgraph Replay["2. Chaos & Replay (Offline by Default)"]
    Chaos["Seeded Chaos Transforms (--seed)"]
    Engine["Just-in-Time Signer & Parallel Delivery Engine"]
    Mock["Offline Snapshot Mock (127.0.0.1:14380)"]
    App["Next.js App Router Webhook Handler"]
    File --> Chaos --> Engine
    File --> Mock
    Engine -->|"HTTP POST + Paddle-Signature"| App
    App <-->|"GET /subscriptions/{id} & /transactions/{id}"| Mock
  end

  subgraph Verify["3. Assert & Report"]
    DB[("SQLite (node:sqlite) or Postgres (pg)")]
    Assert["Read-Only Polling DB Assertions"]
    Reports["Terminal, CSP HTML, JUnit XML, GitHub Step Summary"]
    App --> DB
    DB --> Assert --> Reports
  end
```

1. **`chargeproof record <scenario>`** creates real sandbox objects via the Paddle API (and Paddle Simulations for `dunning`), captures the real events without a tunnel or public webhook URL, fetches final snapshots for every referenced entity, redacts any sensitive fields, and writes a versioned JSON recording to `.chargeproof/recordings/`.
2. **`chargeproof run <scenario>`** resets the database via your configured hook, applies the scenario's pure seeded chaos transform (`--seed`), re-signs each delivery just-in-time with your local webhook secret, fires parallel or sequential waves to `localhost`, and polls read-only SQL assertions until they pass or time out.
3. **`chargeproof test`** runs every enabled scenario headlessly in CI (offline by default; pass `--live` to opt in), starts your configured `app` if not already listening, writes `--html`, `--junit`, `--json`, and `$GITHUB_STEP_SUMMARY` reports, and exits with deterministic codes:
   - `0` — all scenarios passed
   - `1` — one or more database assertion, HTTP status, or latency failures
   - `2` — configuration, recording, database reset, app startup, or infrastructure error
4. **`chargeproof cleanup`** finds and removes Chargeproof-tagged sandbox resources created during recording.

See [`docs/github-actions.md`](./docs/github-actions.md) for a minimal copy-paste GitHub Actions workflow.

---

## Why This Is Hard

- **Cross-process idempotency (`duplicate-storm`)**: In-memory deduplication maps fail under horizontal scaling, and read-then-insert checks race across worker processes. In Node.js, synchronous `node:sqlite` hides in-process races because the event loop serializes handlers — which is why Chargeproof's E2E suite spawns **4 separate `next start` OS processes** sharing one SQLite file and hammers all 4 simultaneously. The fix is atomic: `INSERT INTO processed_events ... ON CONFLICT DO NOTHING` and the credit grant inside the **same database transaction**.
- **Out-of-order delivery (`out-of-order`)**: Webhooks have no FIFO delivery guarantee. If a customer upgrades from Starter to Pro and a delayed `subscription.activated` event lands after `subscription.updated`, handlers that trust `event.data` silently downgrade the customer back to Starter. Chargeproof's `out-of-order` transform guarantees the stale event lands after the newest mutation across every seed (verified across 25 seeds against `/api/webhooks/buggy`).
- **Raw-body HMAC verification (`tampered-signature`)**: Parsing the request with `await req.json()` and re-serializing it breaks HMAC verification because whitespace and key ordering change. Next.js App Router handlers must read `const rawBody = await req.text()` and verify it with `await paddle.webhooks.unmarshal(rawBody, secret, signature)` before touching JSON or the database.
- **Paddle's 5-second signature window (`replay-attack`)**: Unlike Stripe's 300-second tolerance, `@paddle/paddle-node-sdk` enforces a strict **5-second** timestamp tolerance on `Paddle-Signature` (`ts=...;h1=...`). Chargeproof therefore signs sequential waves right before each request instead of upfront, and tests both `-30s` (fails Paddle, passes Stripe) and `-600s` replay attacks.
- **Re-fetching by subscription ID (`dunning`)**: Re-fetching canonical state via `paddle.subscriptions.list({ customerId })` breaks as soon as a customer holds two subscriptions in different states (one `active`, one `canceled`). Always key canonical re-fetches and database upserts by subscription ID (`GET /subscriptions/{id}`), as demonstrated in [`examples/nextjs-demo/app/api/webhooks/fixed/route.ts`](./examples/nextjs-demo/app/api/webhooks/fixed/route.ts).
- **Database isolation & security model**: `"reset": { "kind": "command" }` executes shell commands defined in `.chargeproof.json` (treat `.chargeproof.json` like `package.json` scripts). Assertion queries compile `{{variable.path}}` placeholders into real bound SQL parameters (never string interpolation) and run over read-only connections — for Postgres, use a dedicated read-only database role alongside Chargeproof's session-level `default_transaction_read_only=on`.

---

## Honest Limitations

- **Provider verification status**: **Paddle Billing** (`"provider": "paddle"`) is the primary adapter, verified end-to-end against a live Paddle Sandbox across all 6 recordings. A **Stripe** adapter (`"provider": "stripe"`) is included under the same `ProviderAdapter` interface and unit-tested against `stripe.webhooks.constructEvent` and mocked Test Clocks, but is marked `@experimental` because it has not yet been verified against a live Stripe test account.
- **Paddle Simulations do not mutate real sandbox entities**: Paddle's Simulations API generates authentic signed webhook payloads without mutating the underlying subscription. For `dunning`, Chargeproof requires two real automatically-collected checkout subscriptions (`--subscription-a` and `--subscription-b`, refusing `collection_mode: "manual"`): `Sub A` simulates `recovered_existing_payment_method` (matching its real `active` snapshot), while `Sub B` simulates `subscription_canceled` followed by a real `POST /subscriptions/{id}/cancel` so its final snapshot is genuinely `canceled`.
- **Synthesized `notification_id` on `/events` recordings**: Paddle's `GET /events` endpoint omits `notification_id`, whereas live webhook deliveries include it. For `/events`-sourced recordings, Chargeproof injects a deterministic seeded `ntf_...` ID (kept identical across duplicate retries) and explicitly discloses `"synthesizedFields": ["notification_id"]` in the recording and every report. Simulation-sourced `dunning` payloads preserve Paddle's real `ntfsimntf_...` IDs; `unknown-events` is explicitly labeled `[synthetic]`.
- **`node:sqlite` experimental status**: Chargeproof uses Node `>=22.16`'s built-in `node:sqlite` by default so SQLite assertions require zero native compilation. The CLI filters only the `node:sqlite` `ExperimentalWarning` (never other warnings), and supports `CHARGEPROOF_SQLITE_DRIVER=better-sqlite3` as an opt-in fallback.
- **Demo Drizzle 1.0 RC pin**: [`examples/nextjs-demo`](./examples/nextjs-demo) pins `drizzle-orm@1.0.0-rc.6` for official built-in `drizzle-orm/node-sqlite` support (switch to `"^1.0.0"` once Drizzle 1.0 is stable). Neither `@chargeproof/core` nor the published `chargeproof` CLI depends on Drizzle.

---

## Roadmap

- **Browser Studio UI** — interactive timeline explorer and diff viewer for local debugging
- **More Billing Providers** — first-class adapters for Polar and Razorpay (plus live-verified Stripe)
- **Project Scaffolding (`chargeproof init`)** — detect Next.js App Router webhook routes and database config to generate `.chargeproof.json` automatically

---

## License

[MIT](./LICENSE) © 2026 Yuvaraj Vodiboina
