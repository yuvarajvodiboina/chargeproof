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

## Cutting a Release

Chargeproof publishes [`packages/cli`](./packages/cli) to npm via [`.github/workflows/release.yml`](./.github/workflows/release.yml) using **npm Trusted Publishing (OIDC)** with automatic provenance — no `NPM_TOKEN` secret is stored in GitHub.

### One-Time Setup (Before Automated Releases)

1. Make sure the GitHub repository is **public** (npm Trusted Publishing and provenance require public repositories and packages).
2. **Initial manual publish:** npmjs.com currently requires the package to exist before you can link a Trusted Publisher in package settings. Publish the very first version manually:
   ```bash
   pnpm build && pnpm test:pack
   cd packages/cli && npm pack --dry-run
   npm publish --access public
   ```
3. On `npmjs.com` → `chargeproof` → **Settings** → **Trusted Publisher** → **GitHub Actions**, configure:
   - **Organization / user:** `yuvarajvodiboina`
   - **Repository:** `chargeproof`
   - **Workflow filename:** `release.yml`
   - Complete the first automated publish within 2 days of adding the trusted publisher configuration so it does not expire.

### Release Steps

1. Bump `"version"` in `packages/cli/package.json` (and `packages/core/package.json` if keeping versions aligned) and add the matching section to [`CHANGELOG.md`](./CHANGELOG.md).
2. Commit the version bump on `main`, then create and push a matching `v*` tag:
   ```bash
   git tag v0.1.1
   git push origin main v0.1.1
   ```
3. `.github/workflows/release.yml` verifies the tag matches `packages/cli/package.json`, ensures `npm >= 11.5.1`, runs `pnpm audit`, `pnpm build`, `pnpm typecheck`, `pnpm test` (including Postgres), and `pnpm test:pack`, and runs `npm publish --provenance --access public`.
4. After the first publish succeeds, uncomment the npm version badge in [`README.md`](./README.md).
