import type { RecordingV1 } from "../recording/schema.js";
import type { ScenarioName, SeededDeliveryPlan } from "../types.js";

export interface ChaosTransformOptions {
  /** Deterministic PRNG seed (number or string). Generated randomly if omitted. */
  seed?: number | string;
  /** Number of concurrent duplicate deliveries for duplicate-storm (default: 5). */
  concurrency?: number;
  /** Optional Stripe event type to target for duplicate-storm / tampered / replay. */
  targetEventType?: string;
  /** Age in seconds for replay-attack timestamp (default: 600). */
  replayAgeSeconds?: number;
  /** Optional seeded max jitter in ms between sequential steps (default: 0). */
  jitterMaxMs?: number;
}

export type ChaosTransformFn = (
  recording: RecordingV1 | null,
  options?: ChaosTransformOptions,
) => SeededDeliveryPlan;

export interface ScenarioDefinition {
  name: ScenarioName;
  title: string;
  description: string;
  requiresRecording: boolean;
  transform: ChaosTransformFn;
}
