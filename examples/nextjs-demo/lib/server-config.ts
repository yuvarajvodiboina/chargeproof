import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { ChargeproofConfigSchema } from "@chargeproof/core";

export interface DemoCheckoutConfig {
  clientToken: string | null;
  clientTokenError: string | null;
  checkoutPriceId: string | null;
  hasSandboxApiKey: boolean;
  configPath: string | null;
}

/**
 * Loads the monorepo root `.env` (and optional app-local `.env`) using Node's built-in
 * `process.loadEnvFile()`. Existing `process.env` keys take precedence.
 */
export function ensureRootEnvLoaded(): void {
  // Never load host .env files during offline replay mode (keeps E2E/CI hermetically isolated).
  if (process.env["CHARGEPROOF_PADDLE_API_URL"] || typeof process.loadEnvFile !== "function") {
    return;
  }

  const candidates = [
    path.resolve(process.cwd(), ".env"),
    path.resolve(process.cwd(), "../../.env"),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      try {
        process.loadEnvFile(candidate);
      } catch {
        // Ignore unreadable optional env files
      }
    }
  }
}

/**
 * Reads `PADDLE_SANDBOX_CLIENT_TOKEN` from `.env` and `checkoutPriceId` from `.chargeproof.json`.
 */
export function readDemoCheckoutConfig(): DemoCheckoutConfig {
  ensureRootEnvLoaded();

  const rawToken = process.env["PADDLE_SANDBOX_CLIENT_TOKEN"]?.trim() ?? "";
  let clientToken: string | null = null;
  let clientTokenError: string | null = null;

  if (rawToken.length > 0) {
    if (rawToken.startsWith("live_")) {
      clientTokenError =
        "Refusing live Paddle client-side token (live_...). Use a Sandbox token starting with test_ from https://sandbox-vendors.paddle.com/settings/authentication (Client-side tokens tab).";
    } else if (!rawToken.startsWith("test_")) {
      clientTokenError =
        'PADDLE_SANDBOX_CLIENT_TOKEN must start with "test_" (copy the token string, not the ctkn_... entity ID).';
    } else {
      clientToken = rawToken;
    }
  }

  const configCandidates = [
    path.resolve(process.cwd(), ".chargeproof.json"),
    path.resolve(process.cwd(), "../../.chargeproof.json"),
  ];

  let checkoutPriceId: string | null = null;
  let configPath: string | null = null;

  for (const candidate of configCandidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      const raw = JSON.parse(readFileSync(candidate, "utf8")) as unknown;
      const parsed = ChargeproofConfigSchema.parse(raw);
      configPath = candidate;
      checkoutPriceId = parsed.checkoutPriceId ?? null;
      break;
    } catch {
      // Fall through if a candidate config is incomplete
    }
  }

  const apiKey = process.env["PADDLE_SANDBOX_API_KEY"]?.trim() ?? "";
  const hasSandboxApiKey = apiKey.startsWith("pdl_sdbx_apikey_");

  return {
    clientToken,
    clientTokenError,
    checkoutPriceId,
    hasSandboxApiKey,
    configPath,
  };
}
