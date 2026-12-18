import { z } from "zod";
import { PROVIDER_NAMES, SCENARIO_NAMES } from "../types.js";

export const ProviderNameSchema = z.enum(PROVIDER_NAMES);
export const ScenarioNameSchema = z.enum(SCENARIO_NAMES);

/**
 * Provider-neutral event wrapper storing exact provider wire webhook JSON in `payload`.
 * - Paddle wire payloads contain `{ event_id, event_type, occurred_at, notification_id, data }`.
 * - Stripe wire payloads contain `{ id, object: "event", type, created, livemode: false, data }`.
 */
export const RecordingEventSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  occurredAt: z.string().min(1),
  /** Explicitly marks synthetic unmapped events (unknown-events only; all other scenarios use real events). */
  synthetic: z.boolean().optional(),
  /** Exact provider wire webhook JSON sent to the target handler. */
  payload: z.record(z.string(), z.unknown()),
});

export const DunningAccountBehaviorSchema = z.object({
  pastDueStatus: z.string().min(1),
  terminalStatus: z.string().min(1),
  failedAttempts: z.number().int().nonnegative(),
});

export const RecordingMetadataSchema = z.object({
  recorderVersion: z.string().min(1),
  runId: z.string().min(1).optional(),
  cleanedUp: z.boolean().optional(),
  synthetic: z.boolean().optional(),
  collectionMode: z.enum(["automatic", "manual"]).optional(),
  /** Explicit list of fields synthesized when sourcing events from polling APIs (e.g. ["notification_id"] from Paddle GET /events). */
  synthesizedFields: z.array(z.string()).default([]),
  testClockIds: z.array(z.string()).default([]),
  simulationIds: z.array(z.string()).default([]),
  objects: z.record(z.string(), z.unknown()).default({}),
  expectedFinalState: z.record(z.string(), z.unknown()).default({}),
  dunningAccountBehavior: DunningAccountBehaviorSchema.optional(),
  notes: z.string().optional(),
});

/**
 * Unexpanded final provider object snapshot stored in a flat map keyed by object ID.
 * `data` holds the exact raw provider JSON without injected Chargeproof keys.
 */
export const SnapshotEntrySchema = z.object({
  resource: z.string().min(1),
  data: z.record(z.string(), z.unknown()),
});

export const RecordingSnapshotsSchema = z
  .record(z.string().min(1), SnapshotEntrySchema)
  .default({});

export const RecordingV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    provider: ProviderNameSchema,
    scenario: ScenarioNameSchema,
    recordedAt: z.string().datetime(),
    apiVersion: z.string().min(1),
    mode: z.enum(["sandbox", "test"]),
    metadata: RecordingMetadataSchema,
    snapshots: RecordingSnapshotsSchema,
    events: z.array(RecordingEventSchema).min(1),
  })
  .superRefine((recording, ctx) => {
    if (recording.provider === "stripe") {
      for (let i = 0; i < recording.events.length; i++) {
        const event = recording.events[i]!;
        if (event.payload["livemode"] === true) {
          ctx.addIssue({
            code: "custom",
            path: ["events", i, "payload", "livemode"],
            message: "Refusing Stripe event with livemode: true in a test-mode recording.",
          });
        }
      }
    }
  });

export type RecordingEvent = z.infer<typeof RecordingEventSchema>;
export type DunningAccountBehavior = z.infer<typeof DunningAccountBehaviorSchema>;
export type RecordingMetadata = z.infer<typeof RecordingMetadataSchema>;
export type SnapshotEntry = z.infer<typeof SnapshotEntrySchema>;
export type RecordingSnapshots = z.infer<typeof RecordingSnapshotsSchema>;
export type RecordingV1 = z.infer<typeof RecordingV1Schema>;

export function parseRecording(input: unknown): RecordingV1 {
  return RecordingV1Schema.parse(input);
}
