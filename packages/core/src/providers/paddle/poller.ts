import { EventCaptureTimeoutError } from "../../recording/errors.js";
import type { RecordingEvent } from "../../recording/schema.js";
import {
  formatPaddleApiError,
  type PaddleApiClient,
  type PaddleRawEvent,
} from "./http-client.js";
import { ensurePaddleNotificationId } from "./notification-id.js";

export type PaddleExpectedEventMatcher = string | readonly string[];

const PADDLE_REF_PREFIXES = [
  "ctm_",
  "sub_",
  "txn_",
  "pro_",
  "pri_",
  "add_",
  "biz_",
  "dsc_",
  "paymtd_",
] as const;

function isPaddleRefId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    PADDLE_REF_PREFIXES.some((prefix) => value.startsWith(prefix))
  );
}

function collectPaddleEventRefs(
  value: unknown,
  ids: Set<string>,
  runIds: Set<string>,
): void {
  if (typeof value === "string") {
    if (isPaddleRefId(value)) {
      ids.add(value);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectPaddleEventRefs(item, ids, runIds);
    }
    return;
  }

  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const customData = rec["custom_data"];
    if (customData && typeof customData === "object" && !Array.isArray(customData)) {
      const tag = (customData as Record<string, unknown>)["chargeproof_run_id"];
      if (typeof tag === "string" && tag.length > 0) {
        runIds.add(tag);
      }
    }
    for (const entry of Object.values(rec)) {
      collectPaddleEventRefs(entry, ids, runIds);
    }
  }
}

function matcherLabel(matcher: PaddleExpectedEventMatcher): string {
  return typeof matcher === "string" ? matcher : matcher.join(" | ");
}

function computeMissing(
  matchers: readonly PaddleExpectedEventMatcher[],
  observed: ReadonlySet<string>,
): string[] {
  const missing: string[] = [];
  for (const matcher of matchers) {
    const ok =
      typeof matcher === "string"
        ? observed.has(matcher)
        : matcher.some((t) => observed.has(t));
    if (!ok) {
      missing.push(matcherLabel(matcher));
    }
  }
  return missing;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface PollPaddleEventsInput {
  paddle: Pick<PaddleApiClient, "listEvents">;
  runId: string;
  trackedIds: ReadonlySet<string>;
  fromIso: string;
  expectedEventTypes: readonly PaddleExpectedEventMatcher[];
  pollIntervalMs?: number;
  timeoutMs?: number;
  quiescencePass?: boolean;
}

export interface PollPaddleEventsResult {
  events: RecordingEvent[];
  synthesizedNotificationId: boolean;
}

/**
 * Polls Paddle's `GET /events` using cursor pagination, isolates events matching this run's
 * tracked entity IDs or `custom_data.chargeproof_run_id`, and attaches deterministic `ntf_...`
 * `notification_id` values when omitted by `GET /events`.
 */
export async function pollPaddleEvents(
  input: PollPaddleEventsInput,
): Promise<PollPaddleEventsResult> {
  const pollIntervalMs = input.pollIntervalMs ?? 1500;
  const timeoutMs = input.timeoutMs ?? 25_000;
  const quiescencePass = input.quiescencePass ?? true;

  const activeIds = new Set<string>(input.trackedIds);
  const captured = new Map<string, RecordingEvent>();
  let synthesizedNotificationId = false;
  const deadline = Date.now() + timeoutMs;
  let completedQuiescence = false;

  while (true) {
    const previousCount = captured.size;

    try {
      const iterable = input.paddle.listEvents({
        from: input.fromIso,
        per_page: 200,
        order_by: "id[ASC]",
      });

      const pageEvents: PaddleRawEvent[] = [];
      for await (const evt of iterable) {
        pageEvents.push(evt);
      }

      pageEvents.sort(
        (a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.event_id.localeCompare(b.event_id),
      );

      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const rawEvent of pageEvents) {
          if (captured.has(rawEvent.event_id)) {
            continue;
          }

          const eventIds = new Set<string>();
          const eventRunIds = new Set<string>();
          collectPaddleEventRefs(rawEvent.data, eventIds, eventRunIds);

          const matchesTag = eventRunIds.has(input.runId);
          let matchesId = false;
          for (const id of eventIds) {
            if (activeIds.has(id)) {
              matchesId = true;
              break;
            }
          }

          if (matchesTag || matchesId) {
            const rawClone = JSON.parse(JSON.stringify(rawEvent)) as Record<string, unknown>;
            const { payload, synthesized } = ensurePaddleNotificationId(rawClone, input.runId);
            if (synthesized) {
              synthesizedNotificationId = true;
            }
            captured.set(rawEvent.event_id, {
              id: rawEvent.event_id,
              type: rawEvent.event_type,
              occurredAt: rawEvent.occurred_at,
              payload,
            });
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
      throw new Error(formatPaddleApiError(error));
    }

    const observedTypes = new Set<string>([...captured.values()].map((e) => e.type));
    const missing = computeMissing(input.expectedEventTypes, observedTypes);

    if (missing.length === 0) {
      if (!quiescencePass || completedQuiescence || Date.now() >= deadline) {
        break;
      }
      completedQuiescence = true;
      await sleep(Math.min(pollIntervalMs, Math.max(0, deadline - Date.now())));
      continue;
    }

    if (captured.size > previousCount) {
      completedQuiescence = false;
    }

    if (Date.now() >= deadline) {
      throw new EventCaptureTimeoutError(missing, [...observedTypes].sort(), timeoutMs);
    }

    await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
  }

  const events = [...captured.values()].sort(
    (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id),
  );

  return { events, synthesizedNotificationId };
}
