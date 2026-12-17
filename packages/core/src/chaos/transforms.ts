import { PINNED_STRIPE_API_VERSION } from "../recording/constants.js";
import type { RecordingEvent, RecordingV1 } from "../recording/schema.js";
import type { DeliveryStep, SeededDeliveryPlan } from "../types.js";
import { createPrng, normalizeSeed, type SeededPrng } from "./prng.js";
import type { ChaosTransformOptions } from "./types.js";

const DEFAULT_DUPLICATE_CONCURRENCY = 5;
const DEFAULT_REPLAY_AGE_SECONDS = 600;
const PRIMARY_BILLING_EVENT_PRIORITY = [
  "invoice.paid",
  "invoice.payment_succeeded",
  "customer.subscription.created",
  "customer.subscription.updated",
] as const;

const UNKNOWN_EVENT_TEMPLATES: readonly {
  type: string;
  objectType: string;
  idPrefix: string;
}[] = [
  {
    type: "chargeproof.synthetic.unknown_v2",
    objectType: "chargeproof.unknown_resource",
    idPrefix: "cpunk",
  },
  {
    type: "billing.credit_grant.updated",
    objectType: "billing.credit_grant",
    idPrefix: "credgr",
  },
  {
    type: "climate.order.created",
    objectType: "climate.order",
    idPrefix: "climorder",
  },
];

function requireRecording(
  recording: RecordingV1 | null,
  scenario: string,
): RecordingV1 {
  if (!recording || recording.events.length === 0) {
    throw new Error(
      `Scenario "${scenario}" requires a recording with at least one real Stripe event.`,
    );
  }
  return recording;
}

function selectPrimaryEvent(
  events: readonly RecordingEvent[],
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

  for (const preferredType of PRIMARY_BILLING_EVENT_PRIORITY) {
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
    .sort((a, b) => a.event.created - b.event.created || a.index - b.index)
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

function isAdversariallyOutOfOrder(
  candidate: readonly RecordingEvent[],
  baseline: readonly RecordingEvent[],
): boolean {
  if (baseline.length <= 1) {
    return true;
  }

  if (sameEventOrder(candidate, baseline)) {
    return false;
  }

  // If the recording has both an initial creation/checkout event and a later
  // subscription update/deletion, require at least one update/delete to arrive BEFORE creation.
  const anchorIndex = candidate.findIndex(
    (e) =>
      e.type === "customer.subscription.created" ||
      e.type === "checkout.session.completed",
  );
  const hasLaterMutation = baseline.some(
    (e) =>
      e.type === "customer.subscription.updated" ||
      e.type === "customer.subscription.deleted",
  );

  if (anchorIndex !== -1 && hasLaterMutation) {
    const firstMutationIndex = candidate.findIndex(
      (e) =>
        e.type === "customer.subscription.updated" ||
        e.type === "customer.subscription.deleted",
    );
    return firstMutationIndex !== -1 && firstMutationIndex < anchorIndex;
  }

  return true;
}

/**
 * Duplicate Storm: fires N identical deliveries (same event.id) concurrently via Promise.all.
 */
export function duplicateStormTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "duplicate-storm");
  const seed = normalizeSeed(options.seed);
  const concurrency = options.concurrency ?? DEFAULT_DUPLICATE_CONCURRENCY;

  if (!Number.isInteger(concurrency) || concurrency < 2) {
    throw new Error(`Duplicate storm concurrency must be an integer >= 2, got ${concurrency}.`);
  }

  const target = selectPrimaryEvent(rec.events, options.targetEventType);
  const rawBody = JSON.stringify(target);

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
 * Out-of-Order: shuffles strictly REAL recorded events (e.g. customer.subscription.created,
 * customer.subscription.updated, invoice.paid) using a seeded PRNG so that a later subscription
 * update/deletion arrives before creation. Never synthesizes fake checkout.session.completed events.
 */
export function outOfOrderTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "out-of-order");
  const prng = createPrng(normalizeSeed(options.seed));
  const baseline = sortChronologically(rec.events);

  let ordered: RecordingEvent[] = baseline;

  if (baseline.length >= 2) {
    let found: RecordingEvent[] | null = null;
    for (let attempt = 0; attempt < 32; attempt++) {
      const candidate = prng.shuffle(baseline);
      if (isAdversariallyOutOfOrder(candidate, baseline)) {
        found = candidate;
        break;
      }
    }

    if (found) {
      ordered = found;
    } else {
      // Deterministic fallback: promote the latest subscription update/delete to the front,
      // and shuffle the remaining events with the seeded PRNG.
      const latestMutationIdx = [...baseline]
        .reverse()
        .findIndex(
          (e) =>
            e.type === "customer.subscription.updated" ||
            e.type === "customer.subscription.deleted",
        );

      if (latestMutationIdx !== -1) {
        const realIdx = baseline.length - 1 - latestMutationIdx;
        const promoted = baseline[realIdx]!;
        const rest = baseline.filter((_, i) => i !== realIdx);
        ordered = [promoted, ...prng.shuffle(rest)];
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
      rawBody: JSON.stringify(event),
      signing: { kind: "valid" },
      ...(jitter !== undefined ? { delayBeforeMs: jitter } : {}),
      expect: { statusRange: [200, 299] },
    };
  });

  return {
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
 * Dunning: replays recorded Test-Clock dunning events in chronological order
 * (sequentially, signing each event right before sending).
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
      rawBody: JSON.stringify(event),
      signing: { kind: "valid" },
      ...(jitter !== undefined ? { delayBeforeMs: jitter } : {}),
      expect: { statusRange: [200, 299] },
    };
  });

  return {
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
  const seed = normalizeSeed(options.seed);
  const target = selectPrimaryEvent(rec.events, options.targetEventType);

  return {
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
            rawBody: JSON.stringify(target),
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
 * timestamp is older than Stripe's 5-minute tolerance window (default 600s old).
 */
export function replayAttackTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const rec = requireRecording(recording, "replay-attack");
  const seed = normalizeSeed(options.seed);
  const replayAgeSeconds = options.replayAgeSeconds ?? DEFAULT_REPLAY_AGE_SECONDS;

  if (!Number.isFinite(replayAgeSeconds) || replayAgeSeconds <= 300) {
    throw new Error(
      `replayAgeSeconds must be > 300 seconds to exceed Stripe's 5-minute tolerance, got ${replayAgeSeconds}.`,
    );
  }

  const target = selectPrimaryEvent(rec.events, options.targetEventType);

  return {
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
            rawBody: JSON.stringify(target),
            signing: { kind: "valid", timestampOffsetSeconds: -replayAgeSeconds },
            expect: { statusCodes: [400, 401] },
          },
        ],
      },
    ],
  };
}

/**
 * Generates deterministic seeded synthetic unmapped Stripe-shaped events for `unknown-events`.
 * Clearly tagged with `synthetic: true` (every other scenario uses real Stripe events only).
 */
export function createSyntheticUnknownEvents(options: {
  seed?: number | string;
  apiVersion?: string;
} = {}): { seed: number; events: RecordingEvent[] } {
  const prng = createPrng(normalizeSeed(options.seed));
  const apiVersion = options.apiVersion ?? PINNED_STRIPE_API_VERSION;
  const baseCreated = 1_765_908_000 + prng.int(0, 86_400);

  const events: RecordingEvent[] = UNKNOWN_EVENT_TEMPLATES.map((tpl, idx) => {
    const eventId = `evt_cp_unknown_${prng.hex(8)}`;
    const objectId = `${tpl.idPrefix}_${prng.hex(8)}`;
    return {
      id: eventId,
      object: "event",
      api_version: apiVersion,
      created: baseCreated + idx,
      livemode: false,
      synthetic: true,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type: tpl.type,
      data: {
        object: {
          id: objectId,
          object: tpl.objectType,
          livemode: false,
          created: baseCreated + idx,
          status: "active",
          metadata: {
            chargeproof_scenario: "unknown-events",
            chargeproof_synthetic: "true",
          },
        },
      },
    };
  });

  return { seed: prng.seed, events };
}

/**
 * Unknown Events: injects 3 validly signed synthetic unmapped event types using deterministic seeded IDs
 * (or replays a recorded synthetic unknown-events file). Every step is explicitly marked `synthetic: true`.
 */
export function unknownEventsTransform(
  recording: RecordingV1 | null,
  options: ChaosTransformOptions = {},
): SeededDeliveryPlan {
  const prng = createPrng(normalizeSeed(options.seed));

  const useRecordedSynthetic =
    recording !== null &&
    recording.events.length > 0 &&
    (recording.metadata.synthetic === true ||
      recording.events.every((event) => event.synthetic === true));

  const events = useRecordedSynthetic
    ? recording.events
    : createSyntheticUnknownEvents({
        seed: prng.seed,
        apiVersion: recording?.stripeApiVersion ?? PINNED_STRIPE_API_VERSION,
      }).events;

  const steps: DeliveryStep[] = events.map((event, idx) => {
    // Strip Chargeproof's `synthetic` recording marker from the wire JSON payload while keeping metadata tag.
    const { synthetic: _marker, ...wireEvent } = event;
    const jitter = idx > 0 ? computeJitter(prng, options.jitterMaxMs) : undefined;
    return {
      stepId: `unknown-${idx + 1}`,
      label: `Unknown event #${idx + 1}/${events.length} (${event.type})`,
      eventId: event.id,
      eventType: event.type,
      rawBody: JSON.stringify(wireEvent),
      signing: { kind: "valid" },
      synthetic: true,
      ...(jitter !== undefined ? { delayBeforeMs: jitter } : {}),
      expect: { statusRange: [200, 299] },
    };
  });

  return {
    scenario: "unknown-events",
    seed: prng.seed,
    waves: [
      {
        waveId: "unknown-events-wave",
        label: `Deliver ${steps.length} synthetic unmapped Stripe event types`,
        mode: "sequential",
        steps,
      },
    ],
  };
}
