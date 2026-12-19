# Contributing to Chargeproof

Thanks for your interest in contributing to Chargeproof!

## Prerequisites

- **Node.js `>= 22.16`** (uses built-in `node:sqlite` and `process.loadEnvFile()`)
- **pnpm `10.x`** (pinned via `packageManager` in root `package.json`; enable with `corepack enable`)

## Local Setup

```bash
git clone https://github.com/yuvarajvodiboina/chargeproof.git
cd chargeproof
pnpm install
pnpm build
pnpm typecheck
pnpm test
pnpm test:pack
```

## Monorepo Layout

- [`packages/core`](./packages/core) — Recording schema, redaction, ID labeling, provider adapters (`providers/paddle` primary; `providers/stripe` experimental), seeded chaos transforms, concurrent delivery engine, read-only SQLite/Postgres assertion runner, offline snapshot mock, and reporters (terminal, HTML, JUnit XML, JSON, GitHub Step Summary).
- [`packages/cli`](./packages/cli) — Published `chargeproof` CLI binary (`record`, `run`, `test`, `cleanup`), bundled with `tsup`.
- [`examples/nextjs-demo`](./examples/nextjs-demo) — Next.js 16 App Router + Drizzle (`node:sqlite`) demo contrasting `/api/webhooks/buggy` and `/api/webhooks/fixed`, plus `/checkout` for sandbox checkout flows.

## Optional Integration Tests

Three integration tests are intentionally skipped unless their environment variable is provided:

| Test | Environment Variable |
| --- | --- |
| PostgreSQL read-only enforcement (`postgres.integration.test.ts`) | `DATABASE_URL` (runs automatically in GitHub Actions CI via Postgres service container) |
| Live Paddle Sandbox recorder (`providers/paddle/recorder.integration.test.ts`) | `PADDLE_SANDBOX_API_KEY` (`pdl_sdbx_apikey_...`, local-only) |
| Experimental Stripe recorder (`providers/stripe/recorder.integration.test.ts`) | `STRIPE_TEST_KEY` (`sk_test_...`, local-only) |

Never commit `.env`, API keys, or recordings captured from live accounts.

## Pull Requests

Before opening a pull request, ensure:

1. `pnpm audit`, `pnpm build`, `pnpm typecheck`, `pnpm test`, and `pnpm test:pack` all pass.
2. Any new chaos behavior or reporter output includes deterministic unit tests.
3. Changes to `packages/cli` packaging preserve a clean `(cd packages/cli && npm pack --dry-run)` file list.
