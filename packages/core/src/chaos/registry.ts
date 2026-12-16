import type { RecordingV1 } from "../recording/schema.js";
import type { ScenarioName, SeededDeliveryPlan } from "../types.js";
import {
  dunningTransform,
  duplicateStormTransform,
  outOfOrderTransform,
  replayAttackTransform,
  tamperedSignatureTransform,
  unknownEventsTransform,
} from "./transforms.js";
import type { ChaosTransformOptions, ScenarioDefinition } from "./types.js";

export const SCENARIO_REGISTRY: Readonly<Record<ScenarioName, ScenarioDefinition>> = {
  "duplicate-storm": {
    name: "duplicate-storm",
    title: "Duplicate Storm",
    description: "Delivers the same real Stripe event 5x concurrently to expose missing idempotency constraints.",
    requiresRecording: true,
    transform: duplicateStormTransform,
  },
  "out-of-order": {
    name: "out-of-order",
    title: "Out-of-Order",
    description: "Shuffles real Subscriptions API events (created, updated, invoice.paid) with a seeded PRNG so later updates arrive before creation.",
    requiresRecording: true,
    transform: outOfOrderTransform,
  },
  dunning: {
    name: "dunning",
    title: "Dunning",
    description: "Replays Test-Clock renewal failures across two subscriptions (one frozen at past_due, one terminal) to prove no early revocation.",
    requiresRecording: true,
    transform: dunningTransform,
  },
  "tampered-signature": {
    name: "tampered-signature",
    title: "Tampered Signature",
    description: "Mutates 1 byte inside a JSON string value after signing while preserving valid JSON syntax.",
    requiresRecording: true,
    transform: tamperedSignatureTransform,
  },
  "replay-attack": {
    name: "replay-attack",
    title: "Replay Attack",
    description: "Delivers a validly signed event whose timestamp is older than Stripe's 5-minute tolerance window.",
    requiresRecording: true,
    transform: replayAttackTransform,
  },
  "unknown-events": {
    name: "unknown-events",
    title: "Unknown Events",
    description: "Injects validly signed unmapped event types to verify handlers return 2xx quickly without throwing.",
    requiresRecording: false,
    transform: unknownEventsTransform,
  },
};

export function getScenarioDefinition(scenario: ScenarioName): ScenarioDefinition {
  return SCENARIO_REGISTRY[scenario];
}

export function buildDeliveryPlan(
  scenario: ScenarioName,
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const definition = SCENARIO_REGISTRY[scenario];
  return definition.transform(recording, options);
}
