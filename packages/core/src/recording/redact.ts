import { parseRecording, type RecordingV1 } from "./schema.js";

export const REDACTED_PLACEHOLDER = "[REDACTED]";

export class SecretLeakError extends Error {
  readonly matchedRules: string[];

  constructor(matchedRules: string[]) {
    super(
      `Refusing to save recording: detected potential secret(s) matching rules [${matchedRules.join(", ")}].`,
    );
    this.name = "SecretLeakError";
    this.matchedRules = matchedRules;
  }
}

const SENSITIVE_KEY_PATTERNS: readonly RegExp[] = [
  /^client_secret$/i,
  /secret/i,
  /^password$/i,
  /^api_?key$/i,
  /^authorization$/i,
  /^access_?token$/i,
  /^refresh_?token$/i,
  /^bank_account$/i,
  /^routing_number$/i,
  /^account_number$/i,
  /^tax_id$/i,
  /^ssn$/i,
  /^iban$/i,
];

interface SecretValueRule {
  name: string;
  pattern: RegExp;
}

const SECRET_VALUE_RULES: readonly SecretValueRule[] = [
  // Paddle credentials & webhook secrets (note: safe notification setting IDs are `ntfset_`, NOT `pdl_ntfset_`).
  { name: "paddle_live_api_key", pattern: /\bpdl_live_apikey_[A-Za-z0-9_]+\b/g },
  { name: "paddle_sandbox_api_key", pattern: /\bpdl_sdbx_apikey_[A-Za-z0-9_]+\b/g },
  { name: "paddle_webhook_secret", pattern: /\bpdl_ntfset_[A-Za-z0-9_]+\b/g },
  // Stripe credentials & client secrets.
  { name: "stripe_secret_key", pattern: /\bsk_(?:live|test)_[A-Za-z0-9]+\b/g },
  { name: "stripe_restricted_key", pattern: /\brk_(?:live|test)_[A-Za-z0-9]+\b/g },
  { name: "stripe_webhook_secret", pattern: /\bwhsec_[A-Za-z0-9]+\b/g },
  { name: "stripe_ephemeral_key", pattern: /\bek_(?:live|test)_[A-Za-z0-9]+\b/g },
  {
    name: "stripe_client_secret",
    pattern: /\b(?:pi|seti|si|cs)_[A-Za-z0-9]+_secret_[A-Za-z0-9]+\b/g,
  },
  { name: "bearer_token", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]+\b/gi },
];

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function redactString(value: string): string {
  let result = value;
  for (const rule of SECRET_VALUE_RULES) {
    result = result.replace(rule.pattern, REDACTED_PLACEHOLDER);
  }
  return result;
}

const REDACTED_CHECKOUT_ORIGIN = "https://checkout.chargeproof.invalid";

function scrubCheckoutUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      const pathAndQuery = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
      return `${REDACTED_CHECKOUT_ORIGIN}${pathAndQuery}`;
    }
  } catch {
    // Fall through to string secret redaction if not a valid URL
  }
  return redactString(url);
}

/**
 * Recursively clones and redacts sensitive keys, provider secret patterns, and seller
 * `checkout.url` domains while preserving safe Paddle IDs (ctm_, sub_, txn_, pro_, pri_,
 * add_, biz_, dsc_, paymtd_, evt_, ntf_) and Stripe IDs (cus_, sub_, in_, evt_, price_,
 * prod_, pm_, clock_).
 */
export function redactValue<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return redactString(value) as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item)) as T;
  }

  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveKey(key)) {
        output[key] = entry === null ? null : REDACTED_PLACEHOLDER;
      } else if (
        key === "checkout" &&
        entry !== null &&
        typeof entry === "object" &&
        !Array.isArray(entry)
      ) {
        const checkoutObj = redactValue(entry as Record<string, unknown>);
        if (typeof checkoutObj["url"] === "string") {
          checkoutObj["url"] = scrubCheckoutUrl(checkoutObj["url"]);
        }
        output[key] = checkoutObj;
      } else {
        output[key] = redactValue(entry);
      }
    }
    return output as T;
  }

  return value;
}

/**
 * Final pre-write guard that scans serialized recording JSON for any surviving secret pattern.
 */
export function assertNoSecrets(serializedJson: string): void {
  const matchedRules: string[] = [];

  for (const rule of SECRET_VALUE_RULES) {
    const checkRegex = new RegExp(rule.pattern.source, rule.pattern.flags.replace("g", ""));
    if (checkRegex.test(serializedJson)) {
      matchedRules.push(rule.name);
    }
  }

  if (matchedRules.length > 0) {
    throw new SecretLeakError(matchedRules);
  }
}

/**
 * Redacts all sensitive fields from a recording, re-validates the RecordingV1 schema,
 * and asserts no secret patterns remain before disk serialization.
 */
export function redactRecording(recording: RecordingV1): RecordingV1 {
  const redacted = redactValue(recording);
  const validated = parseRecording(redacted);
  assertNoSecrets(JSON.stringify(validated));
  return validated;
}
