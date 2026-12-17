import { z } from "zod";
import { SCENARIO_NAMES } from "../types.js";

export const ScenarioNameSchema = z.enum(SCENARIO_NAMES);

export const RecordingEventRequestSchema = z
  .object({
    id: z.string().nullable(),
    idempotency_key: z.string().nullable(),
  })
  .nullable()
  .optional();

export const RecordingEventSchema = z.object({
  id: z.string().min(1),
  object: z.literal("event"),
  type: z.string().min(1),
  api_version: z.string().nullable().optional(),
  created: z.number().int().nonnegative(),
  livemode: z.literal(false),
  /** Explicitly marks synthetic unmapped events (unknown-events only; all other scenarios use real events). */
  synthetic: z.boolean().optional(),
  pending_webhooks: z.number().int().nonnegative().optional(),
  request: RecordingEventRequestSchema,
  data: z.object({
    object: z.record(z.unknown()),
    previous_attributes: z.record(z.unknown()).optional(),
  }),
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
  testClockIds: z.array(z.string()).default([]),
  objects: z.record(z.unknown()).default({}),
  expectedFinalState: z.record(z.unknown()).default({}),
  dunningAccountBehavior: DunningAccountBehaviorSchema.optional(),
  notes: z.string().optional(),
});

/**
 * Unexpanded final Stripe object snapshot stored in a single flat map keyed by object ID.
 * Each object retains its Stripe `"object"` discriminator (e.g. "subscription", "price", "invoice").
 */
export const StripeObjectSnapshotSchema = z
  .object({
    id: z.string().min(1),
    object: z.string().min(1),
  })
  .passthrough();

export const RecordingSnapshotsSchema = z
  .record(z.string().min(1), StripeObjectSnapshotSchema)
  .default({});

export const RecordingV1Schema = z.object({
  schemaVersion: z.literal(1),
  scenario: ScenarioNameSchema,
  recordedAt: z.string().datetime(),
  stripeApiVersion: z.string().min(1),
  mode: z.literal("test"),
  metadata: RecordingMetadataSchema,
  snapshots: RecordingSnapshotsSchema,
  events: z.array(RecordingEventSchema).min(1),
});

export type RecordingEvent = z.infer<typeof RecordingEventSchema>;
export type DunningAccountBehavior = z.infer<typeof DunningAccountBehaviorSchema>;
export type RecordingMetadata = z.infer<typeof RecordingMetadataSchema>;
export type StripeObjectSnapshot = z.infer<typeof StripeObjectSnapshotSchema>;
export type RecordingSnapshots = z.infer<typeof RecordingSnapshotsSchema>;
export type RecordingV1 = z.infer<typeof RecordingV1Schema>;

export function parseRecording(input: unknown): RecordingV1 {
  return RecordingV1Schema.parse(input);
}
