import { createHash } from "node:crypto";

const CROCKFORD_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/**
 * Generates a deterministic Paddle-shaped `ntf_01...` notification ID from
 * `(seedOrRunId, eventId)` so events sourced from `GET /events` carry a valid
 * `notification_id` that stays identical across duplicate deliveries (matching Paddle retries).
 */
export function synthesizePaddleNotificationId(
  eventId: string,
  seedOrRunId: string | number = "chargeproof",
): string {
  const digest = createHash("sha256")
    .update(`${String(seedOrRunId)}:${eventId}`, "utf8")
    .digest();

  let suffix = "01";
  for (let i = 0; i < 24; i++) {
    const byte = digest[i % digest.length]!;
    suffix += CROCKFORD_ALPHABET[byte % CROCKFORD_ALPHABET.length]!;
  }
  return `ntf_${suffix}`;
}

/**
 * Ensures a Paddle webhook event payload contains `notification_id`.
 * - Simulation-run payloads already include a real `notification_id` -> untouched (`synthesized: false`).
 * - `GET /events` items omit `notification_id` -> attaches deterministic `ntf_...` (`synthesized: true`).
 */
export function ensurePaddleNotificationId(
  rawEvent: Record<string, unknown>,
  seedOrRunId?: string | number,
): { payload: Record<string, unknown>; synthesized: boolean } {
  const existing = rawEvent["notification_id"];
  if (typeof existing === "string" && existing.length > 0) {
    return { payload: rawEvent, synthesized: false };
  }

  const eventId = String(rawEvent["event_id"] ?? "evt_unknown");
  return {
    payload: {
      ...rawEvent,
      notification_id: synthesizePaddleNotificationId(eventId, seedOrRunId),
    },
    synthesized: true,
  };
}
