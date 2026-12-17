import type { ProviderAdapter } from "../types.js";
import { PINNED_STRIPE_API_VERSION } from "./constants.js";
import { assertSafeStripeKey } from "./guard.js";
import {
  buildStripeSyntheticUnknownEvents,
  recordStripeScenario,
  type StripeRecorderClient,
} from "./recorder.js";
import { prepareStripeDelivery, signStripePayload } from "./signer.js";

/**
 * @experimental Stripe adapter is not yet verified against a live Stripe sandbox.
 */
export const stripeProviderAdapter: ProviderAdapter = {
  name: "stripe",
  status: "experimental",
  statusNote: "Experimental: not yet verified against a live Stripe sandbox.",
  pinnedApiVersion: PINNED_STRIPE_API_VERSION,
  defaultMode: "test",
  apiKeyEnvDefaults: ["STRIPE_TEST_KEY", "STRIPE_SECRET_KEY"],
  webhookSignatureHeader: "Stripe-Signature",
  eventRoles: {
    primaryBilling: [
      "invoice.paid",
      "invoice.payment_succeeded",
      "customer.subscription.created",
      "customer.subscription.updated",
    ],
    createdAnchors: ["customer.subscription.created", "checkout.session.completed"],
    laterMutations: ["customer.subscription.updated", "customer.subscription.deleted"],
    defaultReplayAgeSeconds: 600,
    minReplayAgeSeconds: 300,
    buildSyntheticUnknownEvents: buildStripeSyntheticUnknownEvents,
  },
  assertSafeKey: assertSafeStripeKey,
  signPayload: signStripePayload,
  prepareDelivery: prepareStripeDelivery,
  recordScenario: (options) =>
    recordStripeScenario({
      ...options,
      stripeKey: options.apiKey,
      stripeClient: options.client as StripeRecorderClient | undefined,
    }),
};

export * from "./cleanup.js";
export * from "./client.js";
export * from "./clock.js";
export * from "./constants.js";
export * from "./guard.js";
export * from "./poller.js";
export * from "./recorder.js";
export * from "./signer.js";
export * from "./snapshots.js";
