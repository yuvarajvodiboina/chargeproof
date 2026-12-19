# Changelog

All notable changes to Chargeproof are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-19

### Added
- **Real-event recording & offline snapshot replay**:
  - `chargeproof record <scenario>` captures real Paddle Billing Sandbox events and final object snapshots (no tunnel or public webhook URL required), with automatic secret redaction and live-key refusal guards (`pdl_sdbx_apikey_` only).
  - Local offline Paddle snapshot mock (`127.0.0.1:14380`) serving `GET /subscriptions/{id}`, `GET /subscriptions`, `GET /transactions/{id}`, `GET /transactions`, and `GET /customers/{id}` with real Paddle `{ data, meta }` shapes, version-mismatch warnings, `501` for unsupported routes, and production/live-key refusal guards via `paddleClientOptions()`.
  - `chargeproof cleanup` to remove Chargeproof-tagged sandbox notification settings / test resources.
- **Six adversarial chaos scenarios** (seeded, deterministic PRNG via `--seed`):
  - `duplicate-storm`: 5x concurrent parallel deliveries of the same event.
  - `out-of-order`: guaranteed-adversarial shuffle ensuring stale `subscription.created` / `subscription.activated` lands after `subscription.updated`.
  - `dunning`: dual-subscription recovery (`Sub A` stays `active`) vs exhaustion (`Sub B` transitions to `canceled`) using Paddle Simulations + real cancellation.
  - `tampered-signature`: single-byte post-signing body mutation expecting 400/401 and untouched DB.
  - `replay-attack`: valid HMAC signature with `-600s` stale timestamp expecting 400/401 and untouched DB.
  - `unknown-events`: explicitly labeled `[synthetic]` unmapped event types expecting fast 2xx and untouched DB.
- **Database assertions & state isolation**:
  - Zero-native-dependency SQLite assertions via built-in `node:sqlite` (Node `>=22.16`, opt-in `better-sqlite3` fallback) and PostgreSQL assertions via optional peer dependency `pg` with session-level `READ ONLY` enforcement.
  - Parameterized `{{variable.path}}` query compilation (never interpolated into SQL), polling settle timeouts for async handlers, invariant hold checks, and SQL/command/SQLite-snapshot reset hooks.
  - Human-readable provider ID labels (e.g. `pro (pri_01ma...)` vs `starter (pri_01ma...)`) in terminal, GitHub Step Summary, and HTML failure reports.
- **CI mode & reporters (`chargeproof test`)**:
  - Offline by default (`--live` opt-in), documented exit codes (`0` pass, `1` failure, `2` config/infra error), `--compact`, `--json`, `--html <path>`, `--junit <path>`, and automatic `$GITHUB_STEP_SUMMARY` Markdown output.
  - Self-contained static HTML report with inline CSS/JS, strict SHA-256 `Content-Security-Policy`, zero external requests, and full XSS escaping.
  - Copy-paste GitHub Actions guide (`docs/github-actions.md`) and published-package tarball smoke test (`pnpm test:pack`).
- **Next.js 16 App Router demo (`examples/nextjs-demo`)**:
  - Contrasts `/api/webhooks/buggy` (fails `duplicate-storm` and `out-of-order`) against `/api/webhooks/fixed` (transactional `processed_events` unique constraint + `GET /subscriptions/{id}` re-sync; passes 6/6 including a 4-process SQLite concurrency E2E test).
- **Experimental Stripe adapter (`providers/stripe`)**:
  - Included under the shared `ProviderAdapter` interface with unit tests against `stripe.webhooks.constructEvent` and mocked Test Clocks (marked `@experimental` until verified against a live Stripe test sandbox).
