import { paddleClientOptions } from "@chargeproof/core";
import { Environment, Paddle } from "@paddle/paddle-node-sdk";
import { ensureRootEnvLoaded } from "./server-config";

/**
 * Returns a configured Paddle Billing SDK client.
 *
 * Uses Chargeproof's `paddleClientOptions()` helper so requests route to Paddle's
 * local offline snapshot mock ONLY when `CHARGEPROOF_PADDLE_API_URL` is set
 * (and throws immediately if paired with a live key or `NODE_ENV=production`).
 */
export function getPaddleClient(): Paddle {
  ensureRootEnvLoaded();

  const apiKey =
    process.env["PADDLE_SANDBOX_API_KEY"]?.trim() ||
    process.env["PADDLE_API_KEY"]?.trim() ||
    "pdl_sdbx_apikey_unconfigured_verifier_only";

  return new Paddle(
    apiKey,
    paddleClientOptions({
      apiKey,
      environment: Environment.sandbox,
    }),
  );
}

export function getWebhookSecret(): string {
  ensureRootEnvLoaded();
  const secret = process.env["PADDLE_WEBHOOK_SECRET"]?.trim();
  if (!secret) {
    throw new Error(
      "PADDLE_WEBHOOK_SECRET is not set. Set it in .env or pass it via the environment.",
    );
  }
  return secret;
}
