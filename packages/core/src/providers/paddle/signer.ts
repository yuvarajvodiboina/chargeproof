import { createHmac } from "node:crypto";
import { mutateJsonBodySingleByte } from "../../signing/tamper.js";
import type { SigningDirective } from "../../types.js";
import type { PreparedProviderDelivery, SignedWebhookHeader } from "../types.js";

export interface SignPaddlePayloadInput {
  rawBody: string;
  secret: string;
  /** Unix timestamp in seconds. Defaults to Math.floor(Date.now() / 1000). */
  timestamp?: number;
}

/**
 * Signs a raw webhook body using Paddle Billing's official signature scheme:
 * `Paddle-Signature: ts=<unix_ts>;h1=<HMAC-SHA256(secret, "<ts>:<rawBody>")>`
 * Verified against `@paddle/paddle-node-sdk`'s `paddle.webhooks.unmarshal()`.
 */
export function signPaddlePayload(input: SignPaddlePayloadInput): SignedWebhookHeader {
  if (typeof input.rawBody !== "string") {
    throw new Error("rawBody must be a string.");
  }
  if (!input.secret || input.secret.trim().length === 0) {
    throw new Error("Paddle webhook signing secret must be a non-empty string.");
  }

  const timestamp =
    input.timestamp !== undefined
      ? Math.floor(input.timestamp)
      : Math.floor(Date.now() / 1000);

  if (!Number.isFinite(timestamp) || timestamp < 0) {
    throw new Error(`Invalid signing timestamp: ${String(input.timestamp)}`);
  }

  const signedMaterial = `${timestamp}:${input.rawBody}`;
  const h1 = createHmac("sha256", input.secret).update(signedMaterial, "utf8").digest("hex");

  return {
    headerName: "Paddle-Signature",
    headerValue: `ts=${timestamp};h1=${h1}`,
    rawBody: input.rawBody,
    timestamp,
  };
}

export function preparePaddleDelivery(input: {
  rawBody: string;
  secret: string;
  signing: SigningDirective;
  nowSeconds?: number;
}): PreparedProviderDelivery {
  const baseNow = Math.floor(input.nowSeconds ?? Date.now() / 1000);

  if (input.signing.kind === "valid") {
    const timestamp = baseNow + (input.signing.timestampOffsetSeconds ?? 0);
    const signed = signPaddlePayload({
      rawBody: input.rawBody,
      secret: input.secret,
      timestamp,
    });
    return {
      headerName: signed.headerName,
      headerValue: signed.headerValue,
      bodyToSend: signed.rawBody,
      timestamp: signed.timestamp,
    };
  }

  const signed = signPaddlePayload({
    rawBody: input.rawBody,
    secret: input.secret,
    timestamp: baseNow,
  });

  return {
    headerName: signed.headerName,
    headerValue: signed.headerValue,
    bodyToSend: mutateJsonBodySingleByte(signed.rawBody),
    timestamp: signed.timestamp,
  };
}
