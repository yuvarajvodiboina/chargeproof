import { Environment, type PaddleOptions } from "@paddle/paddle-node-sdk";

/**
 * Single source of truth for the pinned Paddle Billing API version (`Paddle-Version` header).
 */
export const PINNED_PADDLE_API_VERSION = "1" as const;

/**
 * Fixed default port for Chargeproof's offline Paddle Billing snapshot mock server.
 * Avoids 4242 and 12111 (used by Stripe tooling) and 3000 (Next.js default).
 */
export const DEFAULT_PADDLE_MOCK_PORT = 14380;

export const PADDLE_SANDBOX_BASE_URL = "https://sandbox-api.paddle.com";

/**
 * Reserved RFC 2606 unresolvable sink URL used for Paddle webhook simulations so
 * payloads are never sent to a third-party domain while run events still record `request.body`.
 */
export const PADDLE_SIMULATION_SINK_URL = "https://chargeproof-sink.invalid/webhook";

/**
 * Official `@paddle/paddle-node-sdk` default webhook timestamp tolerance (`WebhooksValidator.MAX_VALID_TIME_DIFFERENCE`).
 */
export const PADDLE_SDK_TOLERANCE_SECONDS = 5;

export const PADDLE_DUNNING_CHECKOUT_INSTRUCTIONS = `Dunning requires two automatically-collected Paddle Sandbox subscriptions (so renewal simulations match the real entities):
  1. Open https://sandbox-vendors.paddle.com/settings/authentication -> Client-side tokens tab, click "Generate client-side token", and copy the test_... token.
     (Make sure a default payment link is set under Checkout -> Checkout settings, and checkoutPriceId in examples/nextjs-demo/.chargeproof.json is set to a recurring pri_... from Catalog -> Products.)
  2. Add PADDLE_SANDBOX_CLIENT_TOKEN=test_... to .env in the project root.
  3. Start the demo app: pnpm demo
  4. Open http://localhost:3000/checkout, click "Open Sandbox Checkout", pay with 4242 4242 4242 4242 (any future expiry, any 3-digit CVC, any postal code), and copy the resulting sub_... ID (Subscription A).
  5. Click "Open Sandbox Checkout" a second time, pay with 4242 4242 4242 4242, and copy the second sub_... ID (Subscription B).
  6. Run:
       pnpm chargeproof record dunning --subscription-a <sub_A> --subscription-b <sub_B>

WARNING: Subscription B will be CANCELED FOR REAL in Paddle Sandbox so live re-fetching matches the terminal dunning state.
Re-recording Dunning later requires one new sandbox checkout for B; Subscription A stays active and can be reused indefinitely.`;

export interface PaddleClientOptionsInput {
  /** Paddle API key passed to `new Paddle(apiKey, paddleClientOptions(...))`. */
  apiKey?: string;
  /** Default environment when `CHARGEPROOF_PADDLE_API_URL` is unset (optional). */
  environment?: Environment;
  /** Optional environment override (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
}

/**
 * Returns `@paddle/paddle-node-sdk` options with pinned `Paddle-Version: 1`, and routes
 * SDK calls to `CHARGEPROOF_PADDLE_API_URL` when set for offline CI replay.
 *
 * Refuses to redirect if a live key (`pdl_live_apikey_...`) is supplied or
 * `NODE_ENV === "production"`.
 */
export function paddleClientOptions(
  input: PaddleClientOptionsInput = {},
): PaddleOptions {
  const env = input.env ?? process.env;
  const customHeaders = {
    "Paddle-Version": PINNED_PADDLE_API_VERSION,
  };

  const rawUrl = env["CHARGEPROOF_PADDLE_API_URL"]?.trim();
  if (!rawUrl) {
    return {
      ...(input.environment ? { environment: input.environment } : {}),
      customHeaders,
    };
  }

  const apiKey =
    input.apiKey ?? env["PADDLE_API_KEY"] ?? env["PADDLE_SANDBOX_API_KEY"] ?? "";
  if (apiKey.startsWith("pdl_live_apikey_")) {
    throw new Error(
      "Refusing to apply CHARGEPROOF_PADDLE_API_URL with a live Paddle API key (pdl_live_apikey_).",
    );
  }

  if (env["NODE_ENV"] === "production") {
    throw new Error(
      'Refusing to apply CHARGEPROOF_PADDLE_API_URL when NODE_ENV is "production".',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid CHARGEPROOF_PADDLE_API_URL: "${rawUrl}".`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported CHARGEPROOF_PADDLE_API_URL protocol "${parsed.protocol}". Expected http: or https:.`,
    );
  }

  const normalizedOrigin = parsed.origin;
  return {
    // @paddle/paddle-node-sdk's Client.getBaseUrl falls back to returning `environment` directly
    // when it isn't "production" or "sandbox". Covered by unit tests against the real SDK class.
    environment: normalizedOrigin as Environment,
    customHeaders,
  };
}
