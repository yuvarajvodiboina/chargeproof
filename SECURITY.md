# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please report security vulnerabilities privately using [GitHub Private Vulnerability Reporting](https://github.com/yuvarajvodiboina/chargeproof/security/advisories/new) on `yuvarajvodiboina/chargeproof`.

Do **not** open public GitHub issues for suspected security vulnerabilities. Include reproduction steps, affected version, and impact; you can expect an initial response within 72 hours.

## Security Boundaries & Safe Usage

1. **Sandbox / Test Accounts Only for Recordings**
   - Chargeproof recordings are designed to be committed to your repository so CI can replay them offline.
   - **Never** point `chargeproof record` at a live production billing account or commit production customer data.
   - Chargeproof enforces strict key-prefix guards before making any network request: Paddle requires `pdl_sdbx_apikey_` (refusing `pdl_live_apikey_`), and experimental Stripe requires `sk_test_` or `rk_test_` (refusing `sk_live_`, `rk_live_`, and `pk_`).
   - All recordings and reports pass through secret redaction and `assertNoSecrets()` checks before being written to disk.

2. **Offline Snapshot Mock Safety**
   - `paddleClientOptions()` and `stripeClientOptions()` refuse to route requests to a local mock when paired with a live API key or `NODE_ENV=production`.

3. **`.chargeproof.json` Reset Hooks & Database Roles**
   - A `"reset": { "kind": "command", "command": "..." }` hook executes a shell command from `.chargeproof.json` (similar to `package.json` scripts). Treat `.chargeproof.json` as trusted repository code and review changes in pull requests.
   - For PostgreSQL assertions, Chargeproof enforces session-level read-only transactions (`default_transaction_read_only=on`), and we additionally recommend connecting with a dedicated read-only database role.

4. **HTML Report XSS Defense**
   - Webhook payloads, headers, and response bodies recorded from target servers are treated as untrusted input. Static HTML reports HTML-escape all dynamic values, avoid `innerHTML`, and enforce a strict SHA-256 `Content-Security-Policy` (`default-src 'none'`).
