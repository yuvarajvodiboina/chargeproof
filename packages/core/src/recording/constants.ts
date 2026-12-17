import type Stripe from "stripe";

/**
 * Single source of truth for the pinned Stripe API version used across
 * Chargeproof's recorder, offline replay mock, and documentation snippets.
 */
export const PINNED_STRIPE_API_VERSION: Stripe.LatestApiVersion = "2026-11-18.endive";

/**
 * Default port for Chargeproof's offline Stripe snapshot mock server (Phase 4).
 * Deliberately avoids 4242 and 12111 used by Stripe's own tooling.
 */
export const DEFAULT_OFFLINE_MOCK_PORT = 14380;

export interface StripeClientOptionsInput {
  /** Stripe API key being passed to `new Stripe(apiKey, stripeClientOptions(...))`. */
  apiKey?: string;
  /** Optional environment override (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Returns Stripe SDK host/port/protocol overrides when `CHARGEPROOF_STRIPE_API_URL`
 * is set for offline CI replay, or `{}` when unset (so live/test traffic goes straight
 * to `api.stripe.com`).
 *
 * Refuses to redirect if a live key (`sk_live_` / `rk_live_`) is supplied or
 * `NODE_ENV === "production"`.
 */
export function stripeClientOptions(
  input: StripeClientOptionsInput = {},
): Partial<Stripe.StripeConfig> {
  const env = input.env ?? process.env;
  const rawUrl = env["CHARGEPROOF_STRIPE_API_URL"]?.trim();
  if (!rawUrl) {
    return {};
  }

  const apiKey = input.apiKey ?? env["STRIPE_SECRET_KEY"] ?? "";
  if (apiKey.startsWith("sk_live_") || apiKey.startsWith("rk_live_")) {
    throw new Error(
      "Refusing to apply CHARGEPROOF_STRIPE_API_URL with a live Stripe API key (sk_live_/rk_live_).",
    );
  }

  if (env["NODE_ENV"] === "production") {
    throw new Error(
      'Refusing to apply CHARGEPROOF_STRIPE_API_URL when NODE_ENV is "production".',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid CHARGEPROOF_STRIPE_API_URL: "${rawUrl}".`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported CHARGEPROOF_STRIPE_API_URL protocol "${parsed.protocol}". Expected http: or https:.`,
    );
  }

  const protocol = parsed.protocol === "https:" ? "https" : "http";
  const port = parsed.port ? Number(parsed.port) : protocol === "https" ? 443 : 80;

  return {
    host: parsed.hostname,
    port,
    protocol,
  };
}
