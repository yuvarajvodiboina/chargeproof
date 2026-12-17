import { randomBytes } from "node:crypto";
import Stripe from "stripe";
import { PINNED_STRIPE_API_VERSION } from "./constants.js";
import { assertSafeStripeKey } from "./stripe-guard.js";

export const DEFAULT_MAX_NETWORK_RETRIES = 3;

export function generateRunId(): string {
  const ts = Date.now().toString(36);
  const rand = randomBytes(4).toString("hex");
  return `cp_${ts}_${rand}`;
}

export function testEmailForRun(runId: string, suffix?: string): string {
  return suffix
    ? `chargeproof+${runId}+${suffix}@example.com`
    : `chargeproof+${runId}@example.com`;
}

export function stepIdempotencyKey(runId: string, step: string): string {
  return `chargeproof:${runId}:${step}`;
}

/**
 * Instantiates a Stripe SDK client pinned to `PINNED_STRIPE_API_VERSION` with
 * network retries enabled, after strictly enforcing test-mode key safety.
 */
export function createTestStripeClient(apiKey: string): Stripe {
  const safeKey = assertSafeStripeKey(apiKey);
  return new Stripe(safeKey, {
    apiVersion: PINNED_STRIPE_API_VERSION,
    maxNetworkRetries: DEFAULT_MAX_NETWORK_RETRIES,
    typescript: true,
  });
}

interface StripeErrorShape {
  type?: string;
  code?: string;
  statusCode?: number;
  message?: string;
  param?: string;
  requestId?: string;
}

/**
 * Translates Stripe SDK / API errors into concise, actionable explanations without stack traces.
 */
export function formatStripeApiError(error: unknown): string {
  if (!error || typeof error !== "object") {
    return String(error);
  }

  const err = error as StripeErrorShape;
  const message = typeof err.message === "string" ? err.message : String(error);
  const code = err.code ? ` [${err.code}]` : "";
  const status = err.statusCode ? ` (HTTP ${err.statusCode})` : "";

  if (/test_clock/i.test(message) && /maximum|limit|too many/i.test(message)) {
    return (
      `Stripe Test Clock limit reached${status}${code}: ${message}\n` +
      `Hint: Stripe caps active Test Clocks per test account (commonly 3 active clocks or 3 customers per clock). ` +
      `Delete old clocks in Stripe Dashboard -> Billing -> Test clocks, or re-run with --cleanup.`
    );
  }

  if (/two billing|two intervals|more than two|advance.*too far/i.test(message)) {
    return (
      `Stripe Test Clock advance limit exceeded${status}${code}: ${message}\n` +
      `Hint: Stripe only allows advancing a Test Clock by at most two billing intervals per API call.`
    );
  }

  if (err.statusCode === 401 || err.type === "StripeAuthenticationError") {
    return (
      `Stripe authentication failed${status}${code}: ${message}\n` +
      `Hint: Verify your sk_test_ / rk_test_ key is valid and active in Stripe test mode.`
    );
  }

  if (err.statusCode === 403 || err.type === "StripePermissionError") {
    return (
      `Stripe permission error${status}${code}: ${message}\n` +
      `Hint: If using a restricted key (rk_test_), grant read/write access to Customers, Products, Prices, Subscriptions, PaymentMethods, Invoices, PaymentIntents, Charges, Events, and Test Clocks.`
    );
  }

  if (err.statusCode === 429 || err.type === "StripeRateLimitError") {
    return (
      `Stripe rate limit hit${status}${code}: ${message}\n` +
      `Hint: Wait a few seconds and retry; Chargeproof already enables automatic network retries.`
    );
  }

  return `Stripe API error${status}${code}: ${message}`;
}
