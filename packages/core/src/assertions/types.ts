import type { AssertionExpect } from "../config/schema.js";
import type { DeliveryRunResult, ProviderName, ScenarioName } from "../types.js";

export type SqlDialect = "sqlite" | "postgres";

export interface ReadOnlyDbAdapter {
  readonly dialect: SqlDialect;
  readonly isReadOnly: true;
  query(sql: string, params?: readonly unknown[]): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

export interface AssertionFailureDetail {
  kind: "assertion";
  scenario: ScenarioName;
  assertionName: string;
  seed: number;
  query: string;
  boundParams: unknown[];
  expected: AssertionExpect;
  actual: Record<string, unknown>[] | null;
  attempts: number;
  elapsedMs: number;
  reason: string;
  suggestedFix: string;
  /** Optional map of provider ID -> human label from recording metadata/snapshots. */
  idLabels?: Record<string, string>;
}

export interface DeliveryFailureDetail {
  kind: "delivery";
  scenario: ScenarioName;
  stepId: string;
  label: string;
  seed: number;
  expected: string;
  actual: string;
  reason: string;
  suggestedFix: string;
  /** Optional map of provider ID -> human label from recording metadata/snapshots. */
  idLabels?: Record<string, string>;
}

export type ScenarioFailureDetail = AssertionFailureDetail | DeliveryFailureDetail;

export interface AssertionResult {
  name: string;
  query: string;
  compiledSql: string;
  boundParams: unknown[];
  expected: AssertionExpect;
  actual: Record<string, unknown>[] | null;
  passed: boolean;
  attempts: number;
  elapsedMs: number;
  mode: "eventually" | "invariant";
  failure?: AssertionFailureDetail;
}

export interface ScenarioRunResult {
  provider: ProviderName;
  scenario: ScenarioName;
  seed: number;
  endpoint: string;
  synthesizedFields: string[];
  /** Optional map of provider ID -> human label from recording metadata/snapshots. */
  idLabels?: Record<string, string>;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  delivery: DeliveryRunResult;
  assertions: AssertionResult[];
  failures: ScenarioFailureDetail[];
  passed: boolean;
}
