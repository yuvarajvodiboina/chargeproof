import Stripe from "stripe";
import { mutateJsonBodySingleByte } from "../../signing/tamper.js";
import type { SigningDirective } from "../../types.js";
import type { PreparedProviderDelivery, SignedWebhookHeader } from "../types.js";

export interface SignStripePayloadInput {
  rawBody: string;
  secret: string;
  timestamp?: number;
}

/**
 * @experimental Stripe adapter is not yet verified against a live Stripe sandbox.
 * Generates a real Stripe `Stripe-Signature` header (`t=<ts>,v1=<hmac-sha256>`)
 * using stripe-node's official `Stripe.webhooks.generateTestHeaderString`.
 */
export function signStripePayload(input: SignStripePayloadInput): SignedWebhookHeader {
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

  const headerValue = Stripe.webhooks.generateTestHeaderString({
    payload: input.rawBody,
    secret: input.secret,
    timestamp,
  });

  return {
    headerName: "Stripe-Signature",
    headerValue,
    rawBody: input.rawBody,
    timestamp,
  };
}

export function prepareStripeDelivery(input: {
  rawBody: string;
  secret: string;
  signing: SigningDirective;
  nowSeconds?: number;
}): PreparedProviderDelivery {
  const baseNow = Math.floor(input.nowSeconds ?? Date.now() / 1000);

  if (input.signing.kind === "valid") {
    const timestamp = baseNow + (input.signing.timestampOffsetSeconds ?? 0);
    const signed = signStripePayload({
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

  const signed = signStripePayload({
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
