import type { RecordingEvent } from "./schema.js";
import { formatStripeApiError } from "./stripe-client.js";

export type ExpectedEventMatcher = string | readonly string[];

export interface StripeEventLike {
  id: string;
  object: "event";
  type: string;
  api_version?: string | null;
  created: number;
  livemode: boolean;
  pending_webhooks?: number;
  request?: { id: string | null; idempotency_key: string | null } | null;
  data: {
    object: Record<string, unknown>;
    previous_attributes?: Record<string, unknown>;
  };
}

export interface StripeEventsClient {
  events: {
    list(params: {
      created?: { gte?: number; lte?: number };
      limit?: number;
    }): AsyncIterable<StripeEventLike>;
  };
}

export class EventCaptureTimeoutError extends Error {
  readonly missingEventTypes: string[];
  readonly observedEventTypes: string[];

  constructor(missingEventTypes: string[], observedEventTypes: string[], timeoutMs: number) {
    super(
      `Timed out after ${timeoutMs}ms waiting for expected Stripe events.\n` +
        `  Missing:  ${missingEventTypes.join(", ")}\n` +
        `  Observed: ${observedEventTypes.length > 0 ? observedEventTypes.join(", ") : "(none)"}`,
    );
    this.name = "EventCaptureTimeoutError";
    this.missingEventTypes = missingEventTypes;
    this.observedEventTypes = observedEventTypes;
  }
}

const REFERENCE_ID_PREFIXES = [
  "cus_",
  "sub_",
  "si_",
  "in_",
  "pi_",
  "ch_",
  "price_",
  "prod_",
  "pm_",
  "clock_",
] as const;

function isStripeRefId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    REFERENCE_ID_PREFIXES.some((prefix) => value.startsWith(prefix))
  );
}

function collectObjectRefs(value: unknown, ids: Set<string>, runIds: Set<string>): void {
  if (typeof value === "string") {
    if (isStripeRefId(value)) {
      ids.add(value);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectObjectRefs(item, ids, runIds);
    }
    return;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const metadata = record["metadata"];
    if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
      const tag = (metadata as Record<string, unknown>)["chargeproof_run_id"];
      if (typeof tag === "string" && tag.length > 0) {
        runIds.add(tag);
      }
    }
    for (const entry of Object.values(record)) {
      collectObjectRefs(entry, ids, runIds);
    }
  }
}

function normalizeEvent(event: StripeEventLike): RecordingEvent {
  if (event.livemode) {
    throw new Error(
      `Refusing to capture live-mode Stripe event "${event.id}". Chargeproof only records test-mode events.`,
    );
  }

  return {
    id: event.id,
    object: "event",
    type: event.type,
    api_version: event.api_version ?? null,
    created: event.created,
    livemode: false,
    ...(event.pending_webhooks !== undefined
      ? { pending_webhooks: event.pending_webhooks }
      : {}),
    ...(event.request !== undefined ? { request: event.request } : {}),
    data: {
      object: JSON.parse(JSON.stringify(event.data.object)) as Record<string, unknown>,
      ...(event.data.previous_attributes !== undefined
        ? {
            previous_attributes: JSON.parse(
              JSON.stringify(event.data.previous_attributes),
            ) as Record<string, unknown>,
          }
        : {}),
    },
  };
}

function matcherLabel(matcher: ExpectedEventMatcher): string {
  return typeof matcher === "string" ? matcher : matcher.join(" | ");
}

function computeMissingMatchers(
  matchers: readonly ExpectedEventMatcher[],
  observedTypes: ReadonlySet<string>,
): string[] {
  const missing: string[] = [];
  for (const matcher of matchers) {
    const satisfied =
      typeof matcher === "string"
        ? observedTypes.has(matcher)
        : matcher.some((type) => observedTypes.has(type));
    if (!satisfied) {
      missing.push(matcherLabel(matcher));
    }
  }
  return missing;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface PollRunEventsInput {
  stripe: StripeEventsClient;
  runId: string;
  trackedIds: ReadonlySet<string>;
  createdGte: number;
  expectedEventTypes: readonly ExpectedEventMatcher[];
  pollIntervalMs?: number;
  timeoutMs?: number;
  /** When true, performs one extra settling poll after expected types arrive to catch lagging sibling events. */
  quiescencePass?: boolean;
}

/**
 * Polls `stripe.events.list` using Stripe SDK auto-pagination, filtering strictly to
 * events belonging to this run's tracked objects or `metadata.chargeproof_run_id`.
 * Retries until all expected event types arrive or timeout elapses.
 */
export async function pollRunEvents(input: PollRunEventsInput): Promise<RecordingEvent[]> {
  const pollIntervalMs = input.pollIntervalMs ?? 1500;
  const timeoutMs = input.timeoutMs ?? 25_000;
  const quiescencePass = input.quiescencePass ?? true;

  const activeIds = new Set<string>(input.trackedIds);
  const captured = new Map<string, RecordingEvent>();
  const deadline = Date.now() + timeoutMs;
  let completedQuiescence = false;

  while (true) {
    const previousCount = captured.size;

    try {
      const iterable = input.stripe.events.list({
        created: { gte: input.createdGte },
        limit: 100,
      });

      const pageEvents: StripeEventLike[] = [];
      for await (const event of iterable) {
        pageEvents.push(event);
      }

      // Evaluate in chronological order so newly created child IDs (invoices, payment intents, charges)
      // discovered in earlier events immediately expand `activeIds` for subsequent events.
      pageEvents.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));

      // Repeat matching locally until fixpoint in case Stripe returns two related events out of order.
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const event of pageEvents) {
          if (captured.has(event.id)) {
            continue;
          }

          const eventIds = new Set<string>();
          const eventRunIds = new Set<string>();
          collectObjectRefs(event.data.object, eventIds, eventRunIds);

          const matchesRunTag = eventRunIds.has(input.runId);
          let matchesTrackedId = false;
          for (const id of eventIds) {
            if (activeIds.has(id)) {
              matchesTrackedId = true;
              break;
            }
          }

          if (matchesRunTag || matchesTrackedId) {
            captured.set(event.id, normalizeEvent(event));
            for (const id of eventIds) {
              if (!activeIds.has(id)) {
                activeIds.add(id);
                expanded = true;
              }
            }
          }
        }
      }
    } catch (error) {
      throw new Error(formatStripeApiError(error));
    }

    const observedTypes = new Set<string>(
      [...captured.values()].map((event) => event.type),
    );
    const missing = computeMissingMatchers(input.expectedEventTypes, observedTypes);

    if (missing.length === 0) {
      if (!quiescencePass || completedQuiescence || Date.now() >= deadline) {
        break;
      }
      // Wait one brief interval and re-poll once so lagging sibling events land cleanly.
      completedQuiescence = true;
      await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
      continue;
    }

    // Reset quiescence flag if new events are still arriving.
    if (captured.size > previousCount) {
      completedQuiescence = false;
    }

    if (Date.now() >= deadline) {
      throw new EventCaptureTimeoutError(missing, [...observedTypes].sort(), timeoutMs);
    }

    await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
  }

  return [...captured.values()].sort(
    (a, b) => a.created - b.created || a.id.localeCompare(b.id),
  );
}
