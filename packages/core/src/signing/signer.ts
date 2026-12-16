import Stripe from "stripe";
import type { SigningDirective } from "../types.js";

export interface SignWebhookPayloadInput {
  rawBody: string;
  secret: string;
  /** Unix timestamp in seconds. Defaults to Math.floor(Date.now() / 1000). */
  timestamp?: number;
}

export interface SignedPayload {
  rawBody: string;
  signatureHeader: string;
  timestamp: number;
}

export interface PrepareSignedDeliveryInput {
  rawBody: string;
  secret: string;
  signing: SigningDirective;
  /** Injectable Unix timestamp in seconds for deterministic testing. */
  nowSeconds?: number;
}

export interface PreparedDelivery {
  bodyToSend: string;
  signatureHeader: string;
  timestamp: number;
}

/**
 * Generates a real Stripe webhook signature header (`t=<ts>,v1=<hmac-sha256>`)
 * using stripe-node's official `Stripe.webhooks.generateTestHeaderString`.
 */
export function signWebhookPayload(input: SignWebhookPayloadInput): SignedPayload {
  if (typeof input.rawBody !== "string") {
    throw new Error("rawBody must be a string.");
  }
  if (!input.secret || input.secret.trim().length === 0) {
    throw new Error("Webhook signing secret must be a non-empty string.");
  }

  const timestamp =
    input.timestamp !== undefined
      ? Math.floor(input.timestamp)
      : Math.floor(Date.now() / 1000);

  if (!Number.isFinite(timestamp) || timestamp < 0) {
    throw new Error(`Invalid signing timestamp: ${String(input.timestamp)}`);
  }

  const signatureHeader = Stripe.webhooks.generateTestHeaderString({
    payload: input.rawBody,
    secret: input.secret,
    timestamp,
  });

  return {
    rawBody: input.rawBody,
    signatureHeader,
    timestamp,
  };
}

function rotateAsciiAlnum(char: string): string | null {
  const code = char.charCodeAt(0);
  if (code >= 48 && code <= 57) {
    // '0'..'9'
    return code === 57 ? "0" : String.fromCharCode(code + 1);
  }
  if (code >= 65 && code <= 90) {
    // 'A'..'Z'
    return code === 90 ? "A" : String.fromCharCode(code + 1);
  }
  if (code >= 97 && code <= 122) {
    // 'a'..'z'
    return code === 122 ? "a" : String.fromCharCode(code + 1);
  }
  return null;
}

/**
 * Mutates exactly 1 UTF-8 byte inside a JSON string value while preserving valid JSON syntax
 * and exact byte length. This ensures a handler that skips signature verification will still
 * parse the JSON cleanly instead of accidentally returning 400 from a JSON syntax error.
 */
export function mutateJsonBodySingleByte(rawBody: string): string {
  let isValidJson = false;
  try {
    JSON.parse(rawBody);
    isValidJson = true;
  } catch {
    isValidJson = false;
  }

  let inString = false;
  let escaped = false;
  let expectValue = false;
  let skipUnicodeDigits = 0;
  let targetIndex = -1;
  let replacementChar = "";

  for (let i = 0; i < rawBody.length; i++) {
    const ch = rawBody[i]!;

    if (inString) {
      if (escaped) {
        escaped = false;
        if (ch === "u") {
          skipUnicodeDigits = 4;
        }
        continue;
      }

      if (ch === "\\") {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = false;
        continue;
      }

      if (skipUnicodeDigits > 0) {
        skipUnicodeDigits--;
        continue;
      }

      if (expectValue) {
        const rotated = rotateAsciiAlnum(ch);
        if (rotated !== null) {
          targetIndex = i;
          replacementChar = rotated;
          break;
        }
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      continue;
    }

    if (ch === ":") {
      expectValue = true;
    } else if (ch === "," || ch === "}" || ch === "]") {
      expectValue = false;
    }
  }

  if (targetIndex === -1) {
    throw new Error(
      "Could not find a safe ASCII alphanumeric byte inside a JSON string value to tamper.",
    );
  }

  const mutated =
    rawBody.slice(0, targetIndex) + replacementChar + rawBody.slice(targetIndex + 1);

  if (mutated === rawBody) {
    throw new Error("Tamper mutation did not modify the payload.");
  }

  if (Buffer.byteLength(mutated, "utf8") !== Buffer.byteLength(rawBody, "utf8")) {
    throw new Error("Tamper mutation changed UTF-8 byte length unexpectedly.");
  }

  if (isValidJson) {
    try {
      JSON.parse(mutated);
    } catch (error) {
      throw new Error(
        `Tamper mutation produced invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return mutated;
}

/**
 * Prepares the exact HTTP body and Stripe-Signature header for a delivery step,
 * applying timestamp offsets (e.g. replay attacks) or post-signing 1-byte tampering.
 */
export function prepareSignedDelivery(
  input: PrepareSignedDeliveryInput,
): PreparedDelivery {
  const baseNow = Math.floor(input.nowSeconds ?? Date.now() / 1000);

  if (input.signing.kind === "valid") {
    const timestamp = baseNow + (input.signing.timestampOffsetSeconds ?? 0);
    const signed = signWebhookPayload({
      rawBody: input.rawBody,
      secret: input.secret,
      timestamp,
    });

    return {
      bodyToSend: signed.rawBody,
      signatureHeader: signed.signatureHeader,
      timestamp: signed.timestamp,
    };
  }

  const signed = signWebhookPayload({
    rawBody: input.rawBody,
    secret: input.secret,
    timestamp: baseNow,
  });

  const bodyToSend = mutateJsonBodySingleByte(signed.rawBody);

  return {
    bodyToSend,
    signatureHeader: signed.signatureHeader,
    timestamp: signed.timestamp,
  };
}
