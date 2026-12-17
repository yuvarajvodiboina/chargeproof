export class UnsafeStripeKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeStripeKeyError";
  }
}

function redactKeyPrefix(raw: string): string {
  const trimmed = raw.trim();
  const match = /^([a-z]{2}_(?:live|test)_)/i.exec(trimmed);
  if (match) {
    return `${match[1]}***`;
  }
  if (trimmed.length <= 6) {
    return "***";
  }
  return `${trimmed.slice(0, 6)}***`;
}

/**
 * Enforces that Chargeproof ONLY ever talks to Stripe with a test-mode secret
 * (`sk_test_...`) or test-mode restricted key (`rk_test_...`).
 * Runs before constructing any Stripe client or issuing any API call.
 */
export function assertSafeStripeKey(apiKey: string | undefined): string {
  if (!apiKey || apiKey.trim().length === 0) {
    throw new UnsafeStripeKeyError(
      "Missing Stripe test API key. Set STRIPE_TEST_KEY (or STRIPE_SECRET_KEY) to a test-mode key starting with sk_test_ or rk_test_.",
    );
  }

  const trimmed = apiKey.trim();

  if (trimmed.startsWith("sk_live_") || trimmed.startsWith("rk_live_")) {
    throw new UnsafeStripeKeyError(
      `Refusing to run with a live-mode Stripe key (${redactKeyPrefix(trimmed)}). Chargeproof only accepts test-mode keys starting with sk_test_ or rk_test_.`,
    );
  }

  const isAllowedPrefix = trimmed.startsWith("sk_test_") || trimmed.startsWith("rk_test_");
  const suffix = isAllowedPrefix ? trimmed.slice("sk_test_".length) : "";

  if (!isAllowedPrefix || suffix.length === 0) {
    throw new UnsafeStripeKeyError(
      `Invalid Stripe API key (${redactKeyPrefix(trimmed)}). Chargeproof requires a test-mode secret key (sk_test_...) or restricted test key (rk_test_...).`,
    );
  }

  return trimmed;
}
