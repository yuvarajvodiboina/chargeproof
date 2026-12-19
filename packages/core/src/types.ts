export const CHARGEPROOF_VERSION = "0.1.0" as const;

export const PROVIDER_NAMES = ["paddle", "stripe"] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];

export const SCENARIO_NAMES = [
  "duplicate-storm",
  "out-of-order",
  "dunning",
  "tampered-signature",
  "replay-attack",
  "unknown-events",
] as const;

export type ScenarioName = (typeof SCENARIO_NAMES)[number];

export type SigningDirective =
  | {
      kind: "valid";
      /** Offset in seconds added to the current Unix timestamp (e.g. -600 for replay attacks). */
      timestampOffsetSeconds?: number;
    }
  | {
      kind: "tampered";
    };

export interface DeliveryExpectation {
  /** Exact HTTP status codes considered passing (e.g. [400, 401]). */
  statusCodes?: number[];
  /** Inclusive HTTP status range [min, max] considered passing (defaults to [200, 299]). */
  statusRange?: [number, number];
  /** Override max acceptable latency in milliseconds for this step. */
  maxLatencyMs?: number;
}

export interface DeliveryStep {
  stepId: string;
  label: string;
  eventId: string;
  eventType: string;
  rawBody: string;
  signing: SigningDirective;
  /** True when the event payload is Chargeproof-generated synthetic data (unknown-events only). */
  synthetic?: boolean;
  /** Optional delay in milliseconds before signing and sending this step (sequential waves). */
  delayBeforeMs?: number;
  expect?: DeliveryExpectation;
  headers?: Record<string, string>;
}

export interface DeliveryWave {
  waveId: string;
  label: string;
  mode: "parallel" | "sequential";
  delayBeforeMs?: number;
  steps: DeliveryStep[];
}

export interface DeliveryPlan {
  provider?: ProviderName;
  scenario: ScenarioName;
  seed?: number;
  waves: DeliveryWave[];
}

export interface SeededDeliveryPlan extends DeliveryPlan {
  provider: ProviderName;
  seed: number;
}

export interface DeliveryAttemptResult {
  stepId: string;
  waveId: string;
  label: string;
  eventId: string;
  eventType: string;
  synthetic?: boolean;
  startedAtMs: number;
  finishedAtMs: number;
  latencyMs: number;
  status: number | null;
  responseBody: string;
  signatureHeaderName: string;
  signatureHeader: string;
  signedTimestamp: number;
  bodyByteLength: number;
  passedExpectations: boolean;
  failureReasons: string[];
  error?: string;
}

export interface DeliveryRunResult {
  provider: ProviderName;
  endpoint: string;
  scenario: ScenarioName;
  seed?: number;
  startedAt: string;
  finishedAt: string;
  totalDurationMs: number;
  attempts: DeliveryAttemptResult[];
  passed: boolean;
}
