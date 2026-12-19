import { DEFAULT_PROVIDER, getProviderAdapter } from "../providers/registry.js";
import type { RecordingEvent, RecordingV1 } from "../recording/schema.js";
import type { DeliveryStep, ProviderName, SeededDeliveryPlan } from "../types.js";
import { createPrng, normalizeSeed, type SeededPrng } from "./prng.js";
import type { ChaosTransformOptions } from "./types.js";

const DEFAULT_DUPLICATE_CONCURRENCY = 5;

function requireRecording(
  recording: RecordingV1 | null,
  scenario: string,
): RecordingV1 {
  if (!recording || recording.events.length === 0) {
    throw new Error(
      `Scenario "${scenario}" requires a recording with at least one real provider event.`,
    );
  }
  return recording;
}

function selectPrimaryEvent(
  events: readonly RecordingEvent[],
  priorityTypes: readonly string[],
  targetEventType?: string,
): RecordingEvent {
  if (targetEventType) {
    const matched = events.find((event) => event.type === targetEventType);
    if (!matched) {
      const available = [...new Set(events.map((e) => e.type))].join(", ");
      throw new Error(
        `No event of type "${targetEventType}" found in recording. Available types: [${available}].`,
      );
    }
    return matched;
  }

  for (const preferredType of priorityTypes) {
    const matched = events.find((event) => event.type === preferredType);
    if (matched) {
      return matched;
    }
  }

  return events[0]!;
}

function sortChronologically(events: readonly RecordingEvent[]): RecordingEvent[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.occurredAt.localeCompare(b.event.occurredAt) || a.index - b.index)
    .map((entry) => entry.event);
}

function computeJitter(prng: SeededPrng, jitterMaxMs: number | undefined): number | undefined {
  if (!jitterMaxMs || jitterMaxMs <= 0) {
    return undefined;
  }
  return prng.int(0, Math.floor(jitterMaxMs));
}

function sameEventOrder(
  a: readonly RecordingEvent[],
  b: readonly RecordingEvent[],
): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return a.every((event, i) => event.id === b[i]!.id);
}

function findLastIndex<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (predicate(items[i]!)) {
      return i;
    }
  }
  return -1;
}

function isAdversariallyOutOfOrder(
  candidate: readonly RecordingEvent[],
  baseline: readonly RecordingEvent[],
  anchors: readonly string[],
  mutations: readonly string[],
): boolean {
  if (baseline.length <= 1) {
    return true;
  }

  if (sameEventOrder(candidate, baseline)) {
    return false;
  }

  const anchorSet = new Set(anchors);
  const mutationSet = new Set(mutations);

  const hasAnchor = baseline.some((e) => anchorSet.has(e.type));
  const hasLaterMutation = baseline.some((e) => mutationSet.has(e.type));

  if (hasAnchor && hasLaterMutation) {
    // Adversarial by construction: EVERY newer mutation must arrive strictly BEFORE
    // the final stale creation/activation anchor so arrival-order handlers always regress.
    const lastAnchorIndex = findLastIndex(candidate, (e) => anchorSet.has(e.type));
    const lastMutationIndex = findLastIndex(candidate, (e) => mutationSet.has(e.type));
    return lastMutationIndex !== -1 && lastAnchorIndex !== -1 && lastMutationIndex < lastAnchorIndex;
  }

  return true;
}

/**
 * Duplicate Storm: fires N identical deliveries (same event ID, same payload/notification_id)
 * concurrently via Promise.all.
 */
export function duplicateStormTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "duplicate-storm");
  const adapter = getProviderAdapter(rec.provider);
  const seed = normalizeSeed(options.seed);
  const concurrency = options.concurrency ?? DEFAULT_DUPLICATE_CONCURRENCY;

  if (!Number.isInteger(concurrency) || concurrency < 2) {
    throw new Error(`Duplicate storm concurrency must be an integer >= 2, got ${concurrency}.`);
  }

  const target = selectPrimaryEvent(
    rec.events,
    adapter.eventRoles.primaryBilling,
    options.targetEventType,
  );
  const rawBody = JSON.stringify(target.payload);

  const steps: DeliveryStep[] = Array.from({ length: concurrency }, (_, idx) => ({
    stepId: `dup-${idx + 1}`,
    label: `Duplicate #${idx + 1}/${concurrency} (${target.type})`,
    eventId: target.id,
    eventType: target.type,
    rawBody,
    signing: { kind: "valid" },
    expect: { statusRange: [200, 299] },
  }));

  return {
    provider: rec.provider,
    scenario: "duplicate-storm",
    seed,
    waves: [
      {
        waveId: "duplicate-storm-wave",
        label: `${concurrency}x concurrent deliveries of ${target.id}`,
        mode: "parallel",
        steps,
      },
    ],
  };
}

/**
 * Out-of-Order: shuffles strictly REAL recorded events using a seeded PRNG so that a later
 * subscription update/cancellation arrives before creation/activation.
 */
export function outOfOrderTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "out-of-order");
  const adapter = getProviderAdapter(rec.provider);
  const prng = createPrng(normalizeSeed(options.seed));
  const baseline = sortChronologically(rec.events);

  const { createdAnchors, laterMutations } = adapter.eventRoles;
  let ordered: RecordingEvent[] = baseline;

  if (baseline.length >= 2) {
    let found: RecordingEvent[] | null = null;
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = prng.shuffle(baseline);
      if (isAdversariallyOutOfOrder(candidate, baseline, createdAnchors, laterMutations)) {
        found = candidate;
        break;
      }
    }

    if (found) {
      ordered = found;
    } else {
      const anchorSet = new Set(createdAnchors);
      const mutationSet = new Set(laterMutations);
      const staleAnchor = baseline.find((e) => anchorSet.has(e.type));
      const hasMutation = baseline.some((e) => mutationSet.has(e.type));

      if (staleAnchor && hasMutation) {
        const rest = prng.shuffle(baseline.filter((e) => e.id !== staleAnchor.id));
        ordered = [...rest, staleAnchor];
      } else {
        ordered = [...baseline].reverse();
      }
    }
  }

  const steps: DeliveryStep[] = ordered.map((event, idx) => {
    const jitter = idx > 0 ? computeJitter(prng, options.jitterMaxMs) : undefined;
    return {
      stepId: `ooo-${idx + 1}`,
      label: `Out-of-order #${idx + 1}/${ordered.length} (${event.type})`,
      eventId: event.id,
      eventType: event.type,
      rawBody: JSON.stringify(event.payload),
      signing: { kind: "valid" },
      ...(jitter !== undefined ? { delayBeforeMs: jitter } : {}),
      expect: { statusRange: [200, 299] },
    };
  });

  return {
    provider: rec.provider,
    scenario: "out-of-order",
    seed: prng.seed,
    waves: [
      {
        waveId: "out-of-order-wave",
        label: `Seeded out-of-order delivery (${ordered.length} real events, seed=${prng.seed})`,
        mode: "sequential",
        steps,
      },
    ],
  };
}

/**
 * Dunning: replays recorded dunning events sequentially in strict chronological order,
 * signing each event right before sending.
 */
export function dunningTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "dunning");
  const prng = createPrng(normalizeSeed(options.seed));
  const chronological = sortChronologically(rec.events);

  const steps: DeliveryStep[] = chronological.map((event, idx) => {
    const jitter = idx > 0 ? computeJitter(prng, options.jitterMaxMs) : undefined;
    return {
      stepId: `dunning-${idx + 1}`,
      label: `Dunning #${idx + 1}/${chronological.length} (${event.type})`,
      eventId: event.id,
      eventType: event.type,
      rawBody: JSON.stringify(event.payload),
      signing: { kind: "valid" },
      ...(jitter !== undefined ? { delayBeforeMs: jitter } : {}),
      expect: { statusRange: [200, 299] },
    };
  });

  return {
    provider: rec.provider,
    scenario: "dunning",
    seed: prng.seed,
    waves: [
      {
        waveId: "dunning-timeline",
        label: `Chronological dunning replay (${chronological.length} events)`,
        mode: "sequential",
        steps,
      },
    ],
  };
}

/**
 * Tampered Signature: signs the raw body, then mutates 1 byte inside a JSON string value
 * (keeping valid JSON syntax). Expects HTTP 400 or 401 and zero DB mutations.
 */
export function tamperedSignatureTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "tampered-signature");
  const adapter = getProviderAdapter(rec.provider);
  const seed = normalizeSeed(options.seed);
  const target = selectPrimaryEvent(
    rec.events,
    adapter.eventRoles.primaryBilling,
    options.targetEventType,
  );

  return {
    provider: rec.provider,
    scenario: "tampered-signature",
    seed,
    waves: [
      {
        waveId: "tampered-wave",
        label: `1-byte tampered delivery of ${target.id}`,
        mode: "sequential",
        steps: [
          {
            stepId: "tampered-1",
            label: `Tampered payload (${target.type})`,
            eventId: target.id,
            eventType: target.type,
            rawBody: JSON.stringify(target.payload),
            signing: { kind: "tampered" },
            expect: { statusCodes: [400, 401] },
          },
        ],
      },
    ],
  };
}

/**
 * Replay Attack: signs the exact raw body with a valid HMAC-SHA256 signature whose
 * timestamp exceeds the provider SDK's replay tolerance window.
 */
export function replayAttackTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "replay-attack");
  const adapter = getProviderAdapter(rec.provider);
  const seed = normalizeSeed(options.seed);
  const replayAgeSeconds =
    options.replayAgeSeconds ?? adapter.eventRoles.defaultReplayAgeSeconds;

  if (
    !Number.isFinite(replayAgeSeconds) ||
    replayAgeSeconds <= adapter.eventRoles.minReplayAgeSeconds
  ) {
    throw new Error(
      `replayAgeSeconds must be > ${adapter.eventRoles.minReplayAgeSeconds}s for provider "${rec.provider}", got ${replayAgeSeconds}.`,
    );
  }

  const target = selectPrimaryEvent(
    rec.events,
    adapter.eventRoles.primaryBilling,
    options.targetEventType,
  );

  return {
    provider: rec.provider,
    scenario: "replay-attack",
    seed,
    waves: [
      {
        waveId: "replay-wave",
        label: `Stale timestamp (-${replayAgeSeconds}s) delivery of ${target.id}`,
        mode: "sequential",
        steps: [
          {
            stepId: "replay-1",
            label: `Replay attack -${replayAgeSeconds}s (${target.type})`,
            eventId: target.id,
            eventType: target.type,
            rawBody: JSON.stringify(target.payload),
            signing: { kind: "valid", timestampOffsetSeconds: -replayAgeSeconds },
            expect: { statusCodes: [400, 401] },
          },
        ],
      },
    ],
  };
}

export function createSyntheticUnknownEvents(options: {
  provider?: ProviderName;
  seed?: number | string;
  apiVersion?: string;
} = {}): { seed: number; events: RecordingEvent[] } {
  const provider = options.provider ?? DEFAULT_PROVIDER;
  const adapter = getProviderAdapter(provider);
  const seed = normalizeSeed(options.seed);
  const events = adapter.eventRoles.buildSyntheticUnknownEvents({
    seed,
    apiVersion: options.apiVersion ?? adapter.pinnedApiVersion,
  });
  return { seed, events };
}

/**
 * Unknown Events: injects 3 validly signed synthetic unmapped event types shaped for the
 * active provider (or replays a recorded synthetic unknown-events file). Every step is marked `synthetic: true`.
 */
export function unknownEventsTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const provider = recording?.provider ?? options.provider ?? DEFAULT_PROVIDER;
  const adapter = getProviderAdapter(provider);
  const prng = createPrng(normalizeSeed(options.seed));

  const useRecordedSynthetic =
    recording !== null &&
    recording.events.length > 0 &&
    (recording.metadata.synthetic === true ||
      recording.events.every((event) => event.synthetic === true));

  const events = useRecordedSynthetic
    ? recording.events
    : adapter.eventRoles.buildSyntheticUnknownEvents({
        seed: prng.seed,
        apiVersion: recording?.apiVersion ?? adapter.pinnedApiVersion,
      });

  const steps: DeliveryStep[] = events.map((event, idx) => {
    const jitter = idx > 0 ? computeJitter(prng, options.jitterMaxMs) : undefined;
    return {
      stepId: `unknown-${idx + 1}`,
      label: `Unknown event #${idx + 1}/${events.length} (${event.type})`,
      eventId: event.id,
      eventType: event.type,
      rawBody: JSON.stringify(event.payload),
      signing: { kind: "valid" },
      synthetic: true,
      ...(jitter !== undefined ? { delayBeforeMs: jitter } : {}),
      expect: { statusRange: [200, 299] },
    };
  });

  return {
    provider,
    scenario: "unknown-events",
    seed: prng.seed,
    waves: [
      {
        waveId: "unknown-events-wave",
        label: `Deliver ${steps.length} synthetic unmapped ${provider} event types`,
        mode: "sequential",
        steps,
      },
    ],
  };
}
