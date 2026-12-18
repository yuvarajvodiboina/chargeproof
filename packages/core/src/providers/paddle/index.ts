import type { ProviderAdapter } from "../types.js";
import { PINNED_PADDLE_API_VERSION } from "./constants.js";
import { assertSafePaddleKey } from "./guard.js";
import type { PaddleApiClient } from "./http-client.js";
import {
  buildPaddleSyntheticUnknownEvents,
  recordPaddleScenario,
} from "./recorder.js";
import { preparePaddleDelivery, signPaddlePayload } from "./signer.js";

/**
 * Primary Chargeproof provider adapter for Paddle Billing (sandbox).
 */
export const paddleProviderAdapter: ProviderAdapter = {
  name: "paddle",
  status: "primary",
  pinnedApiVersion: PINNED_PADDLE_API_VERSION,
  defaultMode: "sandbox",
  apiKeyEnvDefaults: ["PADDLE_SANDBOX_API_KEY", "PADDLE_API_KEY"],
  webhookSignatureHeader: "Paddle-Signature",
  eventRoles: {
    primaryBilling: [
      "transaction.billed",
      "transaction.completed",
      "transaction.paid",
      "subscription.activated",
      "subscription.created",
    ],
    createdAnchors: ["subscription.created", "subscription.activated"],
    laterMutations: ["subscription.updated", "subscription.canceled"],
    defaultReplayAgeSeconds: 600,
    minReplayAgeSeconds: 5,
    buildSyntheticUnknownEvents: buildPaddleSyntheticUnknownEvents,
  },
  assertSafeKey: assertSafePaddleKey,
  signPayload: signPaddlePayload,
  prepareDelivery: preparePaddleDelivery,
  recordScenario: (options) =>
    recordPaddleScenario({
      ...options,
      apiKey: options.apiKey,
      paddleClient: options.client as PaddleApiClient | undefined,
    }),
};

export * from "./cleanup.js";
export * from "./constants.js";
export * from "./guard.js";
export * from "./http-client.js";
export * from "./mock-server.js";
export * from "./notification-id.js";
export * from "./poller.js";
export * from "./recorder.js";
export * from "./signer.js";
export * from "./snapshots.js";
