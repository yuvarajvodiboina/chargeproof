import type { RecordingEvent, RecordingV1 } from "../recording/schema.js";
import type { ProviderName, ScenarioName, SigningDirective } from "../types.js";

export interface SignedWebhookHeader {
  headerName: string;
  headerValue: string;
  rawBody: string;
  timestamp: number;
}

export interface PreparedProviderDelivery {
  headerName: string;
  headerValue: string;
  bodyToSend: string;
  timestamp: number;
}

export interface ProviderEventRoles {
  /** Event types prioritized for duplicate-storm, tampered-signature, and replay-attack. */
  primaryBilling: readonly string[];
  /** Creation/activation anchor events that later updates must precede during out-of-order chaos. */
  createdAnchors: readonly string[];
  /** Later mutation events (updates/cancellations) promoted ahead of anchors during out-of-order chaos. */
  laterMutations: readonly string[];
  /** Default stale replay age in seconds (exceeds provider SDK tolerance). */
  defaultReplayAgeSeconds: number;
  /** Minimum replay age in seconds required to exceed this provider's default SDK tolerance. */
  minReplayAgeSeconds: number;
  /** Builds deterministic synthetic unknown events shaped like this provider's wire format. */
  buildSyntheticUnknownEvents(input: { seed: number; apiVersion: string }): RecordingEvent[];
}

export interface ProviderRecordOptions {
  scenario: ScenarioName;
  apiKey?: string;
  recordingsDir?: string;
  cleanup?: boolean;
  /** Optional existing recording to derive tampered-signature or replay-attack from (0 API calls). */
  sourceRecording?: RecordingV1;
  /** Optional scenario name/path in recordingsDir to derive tampered-signature or replay-attack from. */
  sourceScenario?: string;
  /** Optional existing subscription ID (e.g. Paddle sandbox checkout subscription). */
  subscriptionId?: string;
  /** Subscription A ID for two-subscription dunning (Paddle automatic checkout). */
  subscriptionAId?: string;
  /** Subscription B ID for two-subscription dunning (Paddle automatic checkout; gets canceled for real). */
  subscriptionBId?: string;
  /** Seed used when recording synthetic unknown-events. */
  seed?: number | string;
  /** Register a SIGINT handler so Ctrl+C triggers cleanup (default: true). */
  handleSigint?: boolean;
  onProgress?: (message: string) => void;
  /** Optional injectable provider client for unit tests. */
  client?: unknown;
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
  clockPollIntervalMs?: number;
  clockTimeoutMs?: number;
  quiescencePass?: boolean;
}

export interface ProviderRecordResult {
  recording: RecordingV1;
  filePath?: string;
  runId: string;
  warnings: string[];
  cleanedUp: boolean;
  derivedFrom?: string;
}

export interface ProviderAdapter {
  readonly name: ProviderName;
  readonly status: "primary" | "experimental";
  readonly statusNote?: string;
  readonly pinnedApiVersion: string;
  readonly defaultMode: "sandbox" | "test";
  readonly apiKeyEnvDefaults: readonly string[];
  readonly webhookSignatureHeader: string;
  readonly eventRoles: ProviderEventRoles;

  /** Validates key prefix and rejects live/production keys before any API call. */
  assertSafeKey(apiKey: string | undefined): string;

  /** Signs a raw webhook body using this provider's official signature scheme. */
  signPayload(input: {
    rawBody: string;
    secret: string;
    timestamp?: number;
  }): SignedWebhookHeader;

  /** Signs and optionally tampers/backdates a delivery step for HTTP dispatch. */
  prepareDelivery(input: {
    rawBody: string;
    secret: string;
    signing: SigningDirective;
    nowSeconds?: number;
  }): PreparedProviderDelivery;

  /** Records real sandbox/test-mode events and final unexpanded object snapshots for a scenario. */
  recordScenario(options: ProviderRecordOptions): Promise<ProviderRecordResult>;
}
