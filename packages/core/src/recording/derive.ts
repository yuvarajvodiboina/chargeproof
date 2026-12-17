import { existsSync } from "node:fs";
import { CHARGEPROOF_VERSION, type ScenarioName } from "../types.js";
import { redactRecording } from "./redact.js";
import type { RecordingEvent, RecordingV1 } from "./schema.js";
import { loadRecording, resolveRecordingPath } from "./store.js";

const DERIVATION_SOURCE_CANDIDATES: readonly ScenarioName[] = [
  "duplicate-storm",
  "out-of-order",
  "dunning",
  "tampered-signature",
  "replay-attack",
];

function pickPrimaryEvent(
  events: readonly RecordingEvent[],
  priorityTypes: readonly string[],
): RecordingEvent {
  for (const preferred of priorityTypes) {
    const match = events.find((e) => e.type === preferred);
    if (match) {
      return match;
    }
  }
  return events[0]!;
}

/**
 * Derives a `tampered-signature` or `replay-attack` recording from an existing real recording
 * so those scenarios don't need to create redundant provider sandbox objects.
 */
export function deriveRecordingFromExisting(
  source: RecordingV1,
  targetScenario: "tampered-signature" | "replay-attack",
  primaryEventPriority: readonly string[] = [
    "transaction.billed",
    "transaction.completed",
    "subscription.activated",
    "invoice.paid",
    "invoice.payment_succeeded",
    "customer.subscription.created",
  ],
): RecordingV1 {
  const primaryEvent = pickPrimaryEvent(source.events, primaryEventPriority);

  return redactRecording({
    schemaVersion: 1,
    provider: source.provider,
    scenario: targetScenario,
    recordedAt: new Date().toISOString(),
    apiVersion: source.apiVersion,
    mode: source.mode,
    metadata: {
      recorderVersion: CHARGEPROOF_VERSION,
      runId: source.metadata.runId,
      cleanedUp: source.metadata.cleanedUp,
      collectionMode: source.metadata.collectionMode,
      synthesizedFields: source.metadata.synthesizedFields,
      testClockIds: [],
      simulationIds: [],
      objects: source.metadata.objects,
      expectedFinalState: {},
      notes: `Derived from existing "${source.scenario}" recording (0 new provider API objects created).`,
    },
    snapshots: source.snapshots,
    events: [primaryEvent],
  });
}

export function findReusableRecording(
  recordingsDir: string,
  targetScenario: "tampered-signature" | "replay-attack",
  provider: RecordingV1["provider"],
  explicitSource?: string,
): { source: RecordingV1; label: string } | null {
  if (explicitSource) {
    const loaded = loadRecording(recordingsDir, explicitSource);
    return { source: loaded, label: explicitSource };
  }

  for (const candidate of DERIVATION_SOURCE_CANDIDATES) {
    if (candidate === targetScenario) {
      continue;
    }
    const candidatePath = resolveRecordingPath(recordingsDir, candidate);
    if (!existsSync(candidatePath)) {
      continue;
    }
    try {
      const loaded = loadRecording(recordingsDir, candidate);
      if (
        loaded.provider === provider &&
        loaded.metadata.synthetic !== true &&
        loaded.events.length > 0
      ) {
        return { source: loaded, label: candidate };
      }
    } catch {
      // Skip unreadable/invalid candidate and try next.
    }
  }

  return null;
}
