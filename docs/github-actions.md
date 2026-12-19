# Running Chargeproof in GitHub Actions

Chargeproof replays committed webhook recordings offline by default. CI requires **zero Paddle or Stripe API keys**: Chargeproof starts its local offline snapshot mock, injects `CHARGEPROOF_PADDLE_API_URL` (or `CHARGEPROOF_STRIPE_API_URL`) into your app, runs every configured chaos scenario, checks your database assertions, and writes a Markdown summary directly to `$GITHUB_STEP_SUMMARY`.

## 1. Configure `app` in `.chargeproof.json`

Add an `app` block so Chargeproof builds/starts your Next.js app in production mode (`next build && next start`) and waits for it to be ready before replaying events:

```json
{
  "provider": "paddle",
  "endpoint": "http://localhost:3000/api/webhooks/paddle",
  "webhookSecretEnv": "PADDLE_WEBHOOK_SECRET",
  "recordingsDir": ".chargeproof/recordings",
  "app": {
    "command": "npm run build && npm run start",
    "readyUrl": "http://localhost:3000/api/health",
    "readyTimeoutMs": 60000
  },
  "database": {
    "dialect": "sqlite",
    "path": "./test.sqlite"
  }
}
```

> **Tip:** Route Paddle SDK re-fetches to Chargeproof's local offline snapshot mock **only** when `CHARGEPROOF_PADDLE_API_URL` is set (and refuse live keys or `NODE_ENV=production`). Keep `NODE_ENV=test` in the workflow step below:
>
> ```ts
> import { Environment, Paddle, type PaddleOptions } from "@paddle/paddle-node-sdk";
>
> const apiKey = process.env.PADDLE_API_KEY!;
> const mockUrl = process.env.CHARGEPROOF_PADDLE_API_URL?.trim();
> if (mockUrl && (apiKey.startsWith("pdl_live_") || process.env.NODE_ENV === "production")) {
>   throw new Error("Refusing offline mock with a live key or NODE_ENV=production.");
> }
> const options: PaddleOptions = mockUrl
>   ? { environment: mockUrl as Environment }
>   : { environment: Environment.sandbox };
> export const paddle = new Paddle(apiKey, options);
> ```

## 2. Copy-paste workflow (`.github/workflows/chargeproof.yml`)

```yaml
name: Webhook Chaos Tests

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  chargeproof:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: "22"

      - run: npm ci

      - name: Run Chargeproof webhook chaos suite
        env:
          NODE_ENV: test
          PADDLE_WEBHOOK_SECRET: pdl_ntfset_ci_local_secret
        run: >-
          npx chargeproof test
          --html chargeproof-report.html
          --junit chargeproof-junit.xml

      - name: Upload HTML report on failure
        if: failure()
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: chargeproof-report
          path: |
            chargeproof-report.html
            chargeproof-junit.xml
          if-no-files-found: ignore
```

## Exit codes

| Exit code | Meaning |
| --- | --- |
| `0` | All enabled scenarios passed delivery, latency, and database assertions. |
| `1` | One or more scenarios failed an assertion, delivery status check, or latency budget. |
| `2` | Configuration, recording, database reset, app startup, or infrastructure error. |

## Useful CI flags

- `--compact` — print only the concise per-scenario summary table and failure diagnostics instead of every individual webhook delivery line.
- `--html <path>` — write a self-contained static HTML report (inline CSS/JS, strict CSP, zero external requests) with delivery timelines, expected-vs-actual diffs, and copyable `--seed` reproduce commands.
- `--junit <path>` — write a JUnit XML report for CI test panels.
- `--json` — emit machine-readable JSON to stdout (with secrets redacted).
- `--seed <int>` — pin the PRNG seed to reproduce a specific failure order deterministically.
- `--live` — opt in to live provider re-fetches instead of the default offline snapshot mock.
