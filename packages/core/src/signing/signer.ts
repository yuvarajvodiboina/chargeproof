import {
  prepareStripeDelivery,
  signStripePayload,
} from "../providers/stripe/signer.js";
import type { SigningDirective } from "../types.js";

export { mutateJsonBodySingleByte } from "./tamper.js";

export interface SignWebhookPayloadInput {
  rawBody: string;
  secret: string;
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
  nowSeconds?: number;
}

export interface PreparedDelivery {
  bodyToSend: string;
  signatureHeader: string;
  timestamp: number;
}

/**
 * Convenience wrapper for Stripe webhook signing (preserved for backward compatibility).
 * For multi-provider signing, prefer `getProviderAdapter(provider).signPayload(...)`.
 */
export function signWebhookPayload(input: SignWebhookPayloadInput): SignedPayload {
  const signed = signStripePayload(input);
  return {
    rawBody: signed.rawBody,
    signatureHeader: signed.headerValue,
    timestamp: signed.timestamp,
  };
}

export function prepareSignedDelivery(
  input: PrepareSignedDeliveryInput,
): PreparedDelivery {
  const prepared = prepareStripeDelivery(input);
  return {
    bodyToSend: prepared.bodyToSend,
    signatureHeader: prepared.headerValue,
    timestamp: prepared.timestamp,
  };
}
