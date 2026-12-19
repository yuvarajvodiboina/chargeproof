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
  {
    name: "jwt_token",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
];

const SAFE_SYNTHETIC_EMAIL_RE = /^chargeproof\+[A-Za-z0-9._-]+@example\.com$/i;
const SEQUENTIAL_REDACTED_EMAIL_RE = /^customer-([1-9]\d*)@example\.invalid$/i;
const EMAIL_IN_TEXT_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

const PERSON_OR_ADDRESS_ID_RE = /^(ctm|cus|add|biz|pm|paymtd)_/;
const PERSON_OR_ADDRESS_OBJECTS = new Set([
  "customer",
  "address",
  "payment_method",
  "charge",
]);
const PERSON_OR_ADDRESS_PARENT_KEYS = new Set([
  "customer",
  "customer_details",
  "billing_details",
  "shipping",
  "shipping_details",
  "address",
  "card",
  "recipient",
]);
const ADDRESS_PARENT_KEYS = new Set([
  "address",
  "billing_details",
  "shipping",
  "shipping_details",
]);

interface EmailRedactionState {
  map: Map<string, string>;
  nextIndex: number;
}

function createEmailRedactionState(): EmailRedactionState {
  return {
    map: new Map<string, string>(),
    nextIndex: 1,
  };
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function allocateSequentialEmail(trimmed: string, state: EmailRedactionState): string {
  const key = trimmed.toLowerCase();
  const existing = state.map.get(key);
  if (existing) {
    return existing;
  }

  const usedPlaceholders = new Set(state.map.values());
  let placeholder = `customer-${state.nextIndex}@example.invalid`;
  while (usedPlaceholders.has(placeholder)) {
    state.nextIndex++;
    placeholder = `customer-${state.nextIndex}@example.invalid`;
  }
  state.nextIndex++;
  state.map.set(key, placeholder);
  return placeholder;
}

/**
 * Replaces any email address that is not a Chargeproof synthetic email
 * (`chargeproof+*@example.com`) with a non-invertible sequential RFC 2606 placeholder
 * (`customer-1@example.invalid`, `customer-2@example.invalid`, ...) assigned in order
 * of first appearance.
 */
export function redactEmailAddress(
  email: string,
  seenMap?: Map<string, string>,
): string {
  const trimmed = email.trim();
  if (SAFE_SYNTHETIC_EMAIL_RE.test(trimmed)) {
    return trimmed;
  }
  if (SEQUENTIAL_REDACTED_EMAIL_RE.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (seenMap) {
    const state: EmailRedactionState = {
      map: seenMap,
      nextIndex: seenMap.size + 1,
    };
    return allocateSequentialEmail(trimmed, state);
  }
  return allocateSequentialEmail(trimmed, createEmailRedactionState());
}

function redactString(value: string, emailState: EmailRedactionState): string {
  let result = value;
  for (const rule of SECRET_VALUE_RULES) {
    result = result.replace(rule.pattern, REDACTED_PLACEHOLDER);
  }
  result = result.replace(EMAIL_IN_TEXT_RE, (match) => {
    const trimmed = match.trim();
    if (SAFE_SYNTHETIC_EMAIL_RE.test(trimmed)) {
      return trimmed;
    }
    if (SEQUENTIAL_REDACTED_EMAIL_RE.test(trimmed)) {
      const normalized = trimmed.toLowerCase();
      if (!emailState.map.has(normalized)) {
        emailState.map.set(normalized, normalized);
      }
      return normalized;
    }
    return allocateSequentialEmail(trimmed, emailState);
  });
  return result;
}

const REDACTED_CHECKOUT_ORIGIN = "https://checkout.chargeproof.invalid";
const SENSITIVE_QUERY_PARAMS = new Set([
  "token",
  "access_token",
  "auth",
  "sig",
  "signature",
  "jwt",
  "key",
  "api_key",
]);

function setSafeProperty(obj: Record<string, unknown>, key: string, value: unknown): void {
  if (key === "__proto__") {
    Object.defineProperty(obj, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return;
  }
  obj[key] = value;
}

function scrubCheckoutUrl(url: string, emailState: EmailRedactionState): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      for (const [k, v] of [...parsed.searchParams.entries()]) {
        if (SENSITIVE_QUERY_PARAMS.has(k.toLowerCase())) {
          parsed.searchParams.set(k, "redacted");
        } else {
          parsed.searchParams.set(k, redactString(v, emailState));
        }
      }
      const pathAndQuery = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
      return `${REDACTED_CHECKOUT_ORIGIN}${pathAndQuery}`;
    }
  } catch {
    // Fall through to string secret redaction if not a valid URL
  }
  return redactString(url, emailState);
}

function scrubManagementUrl(url: string, emailState: EmailRedactionState): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      for (const [k, v] of [...parsed.searchParams.entries()]) {
        if (SENSITIVE_QUERY_PARAMS.has(k.toLowerCase())) {
          parsed.searchParams.set(k, "redacted");
        } else {
          parsed.searchParams.set(k, redactString(v, emailState));
        }
      }
      return parsed.toString();
    }
  } catch {
    // Fall through to generic redaction if not a valid URL
  }
  return redactString(url, emailState);
}

function isPersonOrAddressObject(obj: Record<string, unknown>, parentKey?: string): boolean {
  if (parentKey && PERSON_OR_ADDRESS_PARENT_KEYS.has(parentKey.toLowerCase())) {
    return true;
  }
  const id = obj["id"];
  if (typeof id === "string" && PERSON_OR_ADDRESS_ID_RE.test(id)) {
    return true;
  }
  const objectType = obj["object"];
  if (typeof objectType === "string" && PERSON_OR_ADDRESS_OBJECTS.has(objectType)) {
    return true;
  }
  return false;
}

function isAddressObject(obj: Record<string, unknown>, parentKey?: string): boolean {
  if (parentKey && ADDRESS_PARENT_KEYS.has(parentKey.toLowerCase())) {
    return true;
  }
  const id = obj["id"];
  if (typeof id === "string" && id.startsWith("add_")) {
    return true;
  }
  return obj["object"] === "address";
}

function redactFieldValue(
  key: string,
  entry: unknown,
  parentObj: Record<string, unknown>,
  emailState: EmailRedactionState,
  parentKey?: string,
): unknown {
  if (isSensitiveKey(key)) {
    return entry === null ? null : REDACTED_PLACEHOLDER;
  }

  if (
    key === "checkout" &&
    entry !== null &&
    typeof entry === "object" &&
    !Array.isArray(entry)
  ) {
    const checkoutObj = redactValueInternal(entry as Record<string, unknown>, emailState, key);
    if (typeof checkoutObj["url"] === "string") {
      checkoutObj["url"] = scrubCheckoutUrl(checkoutObj["url"], emailState);
    }
    return checkoutObj;
  }

  if (
    key === "management_urls" &&
    entry !== null &&
    typeof entry === "object" &&
    !Array.isArray(entry)
  ) {
    const urlsObj: Record<string, unknown> = {};
    for (const [urlKey, urlVal] of Object.entries(entry as Record<string, unknown>)) {
      setSafeProperty(
        urlsObj,
        urlKey,
        typeof urlVal === "string"
          ? scrubManagementUrl(urlVal, emailState)
          : redactValueInternal(urlVal, emailState, urlKey),
      );
    }
    return urlsObj;
  }

  if (typeof entry === "string" && entry.trim().length > 0) {
    const lowerKey = key.toLowerCase();

    if (lowerKey === "cardholder_name") {
      return "Chargeproof Test Cardholder";
    }
    if (lowerKey === "first_name") {
      return "Chargeproof";
    }
    if (lowerKey === "last_name") {
      return "Customer";
    }
    if (lowerKey === "phone" || lowerKey === "phone_number") {
      return "+10000000000";
    }
    if (lowerKey === "first_line" || lowerKey === "line1") {
      return "100 Redacted St";
    }
    if (lowerKey === "second_line" || lowerKey === "line2") {
      return "Suite 1";
    }
    if (lowerKey === "city") {
      return "Testville";
    }
    if (lowerKey === "postal_code" || lowerKey === "zip") {
      return "00000";
    }

    if (isAddressObject(parentObj, parentKey)) {
      if (lowerKey === "region" || lowerKey === "state") {
        return "TS";
      }
      if (lowerKey === "description" && !/^Chargeproof\b/i.test(entry)) {
        return "Chargeproof Test Address";
      }
    }

    if (isPersonOrAddressObject(parentObj, parentKey)) {
      if ((lowerKey === "name" || lowerKey === "full_name") && !/^Chargeproof\b/i.test(entry)) {
        return "Chargeproof Test Customer";
      }
    }
  }

  return redactValueInternal(entry, emailState, key);
}

function redactValueInternal<T>(
  value: T,
  emailState: EmailRedactionState,
  parentKey?: string,
): T {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return redactString(value, emailState) as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactValueInternal(item, emailState, parentKey)) as T;
  }

  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(obj)) {
      setSafeProperty(output, key, redactFieldValue(key, entry, obj, emailState, parentKey));
    }
    return output as T;
  }

  return value;
}

/**
 * Recursively clones and redacts sensitive keys, provider secret patterns, checkout PII
 * (non-synthetic emails mapped sequentially to `customer-N@example.invalid`, customer/cardholder
 * names, address fields), seller `checkout.url` domains, and signed `management_urls` tokens
 * while preserving safe Paddle IDs (ctm_, sub_, txn_, pro_, pri_, add_, biz_, dsc_, paymtd_,
 * evt_, ntf_) and Stripe IDs (cus_, sub_, in_, evt_, price_, prod_, pm_, clock_).
 */
export function redactValue<T>(value: T): T {
  return redactValueInternal(value, createEmailRedactionState());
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
 * Redacts all sensitive fields and checkout PII from a recording, re-validates the
 * RecordingV1 schema, and asserts no secret patterns remain before disk serialization.
 */
export function redactRecording(recording: RecordingV1): RecordingV1 {
  const redacted = redactValue(recording);
  const validated = parseRecording(redacted);
  assertNoSecrets(JSON.stringify(validated));
  return validated;
}
