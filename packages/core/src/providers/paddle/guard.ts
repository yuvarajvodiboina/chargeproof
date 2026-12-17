export const PADDLE_SANDBOX_KEY_PREFIX = "pdl_sdbx_apikey_";
export const PADDLE_LIVE_KEY_PREFIX = "pdl_live_apikey_";

export class UnsafePaddleKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafePaddleKeyError";
  }
}

function redactPaddleKeyPrefix(raw: string): string {
  const trimmed = raw.trim();
  const match = /^(pdl_(?:live|sdbx)_[a-z]+_)/i.exec(trimmed);
  if (match) {
    return `${match[1]}***`;
  }
  if (trimmed.length <= 8) {
    return "***";
  }
  return `${trimmed.slice(0, 8)}***`;
}

/**
 * Enforces that Chargeproof ONLY ever talks to Paddle with a sandbox API key
 * starting with `pdl_sdbx_apikey_`. Refuses live keys (`pdl_live_apikey_`),
 * webhook secrets (`pdl_ntfset_`), or malformed keys before making any API call.
 */
export function assertSafePaddleKey(apiKey: string | undefined): string {
  if (!apiKey || apiKey.trim().length === 0) {
    throw new UnsafePaddleKeyError(
      "Missing Paddle sandbox API key. Set PADDLE_SANDBOX_API_KEY in .env to a sandbox key starting with pdl_sdbx_apikey_.",
    );
  }

  const trimmed = apiKey.trim();

  if (trimmed.startsWith(PADDLE_LIVE_KEY_PREFIX)) {
    throw new UnsafePaddleKeyError(
      `Refusing to run with a live Paddle API key (${redactPaddleKeyPrefix(trimmed)}). Chargeproof only accepts sandbox API keys starting with pdl_sdbx_apikey_.`,
    );
  }

  if (
    !trimmed.startsWith(PADDLE_SANDBOX_KEY_PREFIX) ||
    trimmed.length <= PADDLE_SANDBOX_KEY_PREFIX.length
  ) {
    throw new UnsafePaddleKeyError(
      `Invalid Paddle API key (${redactPaddleKeyPrefix(trimmed)}). Chargeproof requires a Paddle Sandbox API key starting with pdl_sdbx_apikey_.`,
    );
  }

  return trimmed;
}
