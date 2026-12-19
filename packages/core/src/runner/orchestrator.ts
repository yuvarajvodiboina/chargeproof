import { suggestDeliveryFix } from "../assertions/diagnostics.js";
import { evaluateAssertions } from "../assertions/evaluator.js";
import { buildRecordingVariableContext } from "../assertions/params.js";
import { createPostgresReadOnlyAdapter } from "../assertions/postgres.js";
import { runDatabaseReset } from "../assertions/reset.js";
import { createSqliteReadOnlyAdapter } from "../assertions/sqlite.js";
import type {
  AssertionResult,
  DeliveryFailureDetail,
  ReadOnlyDbAdapter,
  ScenarioFailureDetail,
  ScenarioRunResult,
} from "../assertions/types.js";
import { normalizeSeed } from "../chaos/prng.js";
import { buildDeliveryPlan } from "../chaos/registry.js";
import type { ChaosTransformOptions } from "../chaos/types.js";
import type { ResolvedDatabaseConnection } from "../config/loader.js";
import type { AssertionConfig, ResetConfig } from "../config/schema.js";
import { executeDeliveryPlan } from "../delivery/engine.js";
import { DEFAULT_PROVIDER } from "../providers/registry.js";
import { buildRecordingIdLabels } from "../recording/labels.js";
import type { RecordingV1 } from "../recording/schema.js";
import type { ProviderName, ScenarioName } from "../types.js";

export interface RunScenarioOptions {
  provider?: ProviderName;
  scenario: ScenarioName;
  endpoint: string;
  webhookSecret: string;
  recording: RecordingV1 | null;
  database: ResolvedDatabaseConnection;
  assertions: readonly AssertionConfig[];
  reset?: ResetConfig;
  transformOptions?: ChaosTransformOptions;
  seed?: number | string;
  latencyBudgetMs?: number;
  requestTimeoutMs?: number;
  settleTimeoutMs?: number;
  pollIntervalMs?: number;
  nowSeconds?: () => number;
  fetchImpl?: typeof fetch;
  /** Optional adapter factory override (useful for unit testing with mock adapters). */
  createDbAdapter?: (
    database: ResolvedDatabaseConnection,
  ) => ReadOnlyDbAdapter | Promise<ReadOnlyDbAdapter>;
}

async function defaultCreateReadOnlyAdapter(
  database: ResolvedDatabaseConnection,
): Promise<ReadOnlyDbAdapter> {
  if (database.dialect === "sqlite") {
    return createSqliteReadOnlyAdapter(database.dbPath);
  }
  return createPostgresReadOnlyAdapter(database.connectionString);
}

/**
 * End-to-end scenario runner:
 * 1. Normalizes/generates the reproducible seed.
 * 2. Resets DB state via the configured reset hook (if provided).
 * 3. Builds a deterministic DeliveryPlan via the scenario's pure chaos transform.
 * 4. Executes HTTP webhook delivery.
 * 5. Opens a read-only DB adapter and polls all assertions until they pass or time out.
 */
export async function runScenario(
  options: RunScenarioOptions,
): Promise<ScenarioRunResult> {
  const provider = options.provider ?? options.recording?.provider ?? DEFAULT_PROVIDER;
  const seed = normalizeSeed(options.seed ?? options.transformOptions?.seed);
  const startedAt = new Date().toISOString();
  const perfStart = performance.now();

  if (options.reset) {
    await runDatabaseReset({
      reset: options.reset,
      database: options.database,
    });
  }

  const plan = buildDeliveryPlan(options.scenario, options.recording, {
    ...options.transformOptions,
    provider,
    seed,
  });

  const delivery = await executeDeliveryPlan({
    endpoint: options.endpoint,
    secret: options.webhookSecret,
    plan,
    latencyBudgetMs: options.latencyBudgetMs,
    requestTimeoutMs: options.requestTimeoutMs,
    nowSeconds: options.nowSeconds,
    fetchImpl: options.fetchImpl,
  });

  const failures: ScenarioFailureDetail[] = [];

  for (const attempt of delivery.attempts) {
    if (!attempt.passedExpectations) {
      const reason = attempt.failureReasons.join(" ");
      const detail: DeliveryFailureDetail = {
        kind: "delivery",
        scenario: options.scenario,
        stepId: attempt.stepId,
        label: attempt.label,
        seed,
        expected: reason,
        actual:
          attempt.status !== null
            ? `HTTP ${attempt.status} in ${Math.round(attempt.latencyMs)}ms`
            : `Network/timeout error: ${attempt.error ?? "unknown"}`,
        reason,
        suggestedFix: suggestDeliveryFix({
          provider,
          scenario: options.scenario,
          status: attempt.status,
          reason,
        }),
      };
      failures.push(detail);
    }
  }

  const idLabels = buildRecordingIdLabels(options.recording);
  const hasIdLabels = Object.keys(idLabels).length > 0;

  let assertionResults: AssertionResult[] = [];

  if (options.assertions.length > 0) {
    const adapterFactory = options.createDbAdapter ?? defaultCreateReadOnlyAdapter;
    const adapter = await adapterFactory(options.database);
    const variableContext = buildRecordingVariableContext(options.recording);

    try {
      assertionResults = await evaluateAssertions({
        provider,
        scenario: options.scenario,
        seed,
        assertions: options.assertions,
        adapter,
        variableContext,
        defaultSettleTimeoutMs: options.settleTimeoutMs,
        defaultPollIntervalMs: options.pollIntervalMs,
      });
    } finally {
      await adapter.close();
    }

    for (const res of assertionResults) {
      if (res.failure) {
        if (hasIdLabels) {
          res.failure.idLabels = idLabels;
        }
        failures.push(res.failure);
      }
    }
  }

  const finishedAt = new Date().toISOString();
  const durationMs = Number((performance.now() - perfStart).toFixed(2));

  return {
    provider,
    scenario: options.scenario,
    seed,
    endpoint: options.endpoint,
    synthesizedFields: options.recording?.metadata.synthesizedFields ?? [],
    ...(hasIdLabels ? { idLabels } : {}),
    startedAt,
    finishedAt,
    durationMs,
    delivery,
    assertions: assertionResults,
    failures,
    passed: failures.length === 0,
  };
}
