import type { AssertionConfig, AssertionExpect } from "../config/schema.js";
import type { ProviderName, ScenarioName } from "../types.js";
import { suggestAssertionFix } from "./diagnostics.js";
import { compileParameterizedQuery, resolveExpectValue } from "./params.js";
import type { AssertionResult, ReadOnlyDbAdapter } from "./types.js";

export const DEFAULT_SETTLE_TIMEOUT_MS = 3000;
export const DEFAULT_POLL_INTERVAL_MS = 100;
export const DEFAULT_INVARIANT_HOLD_MS = 300;

const NUMERIC_STRING_REGEX = /^-?\d+(?:\.\d+)?$/;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function valuesEqual(actual: unknown, expected: unknown): boolean {
  if (actual === expected) {
    return true;
  }

  // Normalize Postgres BIGINT/COUNT(*) stringified numbers (e.g. "1") and bigint values against expected numbers.
  if (typeof expected === "number" && Number.isFinite(expected)) {
    if (typeof actual === "bigint") {
      return Number(actual) === expected;
    }
    if (typeof actual === "string" && NUMERIC_STRING_REGEX.test(actual.trim())) {
      return Number(actual.trim()) === expected;
    }
  }

  if (typeof expected === "boolean" && typeof actual === "number") {
    // SQLite stores booleans as 0/1 integers.
    return (expected ? 1 : 0) === actual;
  }

  return false;
}

function rowMatches(
  actualRow: Record<string, unknown>,
  expectedRow: Record<string, unknown>,
): boolean {
  for (const [key, expectedValue] of Object.entries(expectedRow)) {
    if (!(key in actualRow)) {
      return false;
    }
    if (!valuesEqual(actualRow[key], expectedValue)) {
      return false;
    }
  }
  return true;
}

export function matchesExpectation(
  rows: Record<string, unknown>[],
  expect: AssertionExpect,
): { matched: boolean; reason?: string } {
  if (Array.isArray(expect)) {
    if (rows.length !== expect.length) {
      return {
        matched: false,
        reason: `Expected ${expect.length} row(s), received ${rows.length}.`,
      };
    }

    for (let i = 0; i < expect.length; i++) {
      if (!rowMatches(rows[i]!, expect[i]!)) {
        return {
          matched: false,
          reason: `Row #${i + 1} did not match expected values.`,
        };
      }
    }
    return { matched: true };
  }

  if (rows.length === 0) {
    return {
      matched: false,
      reason: "Query returned 0 rows, expected at least 1 row matching expectation.",
    };
  }

  if (!rowMatches(rows[0]!, expect)) {
    return {
      matched: false,
      reason: "First row did not match expected values.",
    };
  }

  return { matched: true };
}

export interface EvaluateAssertionOptions {
  provider?: ProviderName;
  scenario: ScenarioName;
  seed: number;
  assertion: AssertionConfig;
  adapter: ReadOnlyDbAdapter;
  variableContext: Record<string, unknown>;
  defaultSettleTimeoutMs?: number;
  defaultPollIntervalMs?: number;
}

/**
 * Evaluates a single SQL assertion against a read-only DB adapter with polling support
 * for async webhook handlers (e.g. queues, Next.js after()).
 */
export async function evaluateAssertion(
  options: EvaluateAssertionOptions,
): Promise<AssertionResult> {
  const { scenario, seed, assertion, adapter, variableContext } = options;
  const mode = assertion.mode ?? "eventually";
  const settleTimeoutMs =
    assertion.settleTimeoutMs ?? options.defaultSettleTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
  const pollIntervalMs =
    assertion.pollIntervalMs ?? options.defaultPollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const holdMs = assertion.holdMs ?? DEFAULT_INVARIANT_HOLD_MS;

  const resolvedExpect = resolveExpectValue(assertion.expect, variableContext);
  const compiled = compileParameterizedQuery({
    query: assertion.query,
    params: assertion.params,
    context: variableContext,
    dialect: adapter.dialect,
  });

  const startedPerf = performance.now();
  let attempts = 0;
  let lastRows: Record<string, unknown>[] | null = null;
  let lastReason = "Assertion did not pass before settle timeout.";

  if (mode === "invariant") {
    const deadline = performance.now() + holdMs;

    while (true) {
      attempts++;
      try {
        lastRows = await adapter.query(compiled.sql, compiled.boundParams);
        const check = matchesExpectation(lastRows, resolvedExpect);
        if (!check.matched) {
          const elapsedMs = Number((performance.now() - startedPerf).toFixed(2));
          const reason = check.reason ?? "Invariant assertion was violated.";
          return {
            name: assertion.name,
            query: assertion.query,
            compiledSql: compiled.sql,
            boundParams: compiled.boundParams,
            expected: resolvedExpect,
            actual: lastRows,
            passed: false,
            attempts,
            elapsedMs,
            mode,
            failure: {
              kind: "assertion",
              scenario,
              assertionName: assertion.name,
              seed,
              query: assertion.query,
              boundParams: compiled.boundParams,
              expected: resolvedExpect,
              actual: lastRows,
              attempts,
              elapsedMs,
              reason,
              suggestedFix: suggestAssertionFix({
                provider: options.provider,
                scenario,
                expected: resolvedExpect,
                actual: lastRows,
                customFixHint: assertion.fixHint,
              }),
            },
          };
        }
      } catch (error) {
        const elapsedMs = Number((performance.now() - startedPerf).toFixed(2));
        const reason = `SQL query error: ${error instanceof Error ? error.message : String(error)}`;
        return {
          name: assertion.name,
          query: assertion.query,
          compiledSql: compiled.sql,
          boundParams: compiled.boundParams,
          expected: resolvedExpect,
          actual: null,
          passed: false,
          attempts,
          elapsedMs,
          mode,
          failure: {
            kind: "assertion",
            scenario,
            assertionName: assertion.name,
            seed,
            query: assertion.query,
            boundParams: compiled.boundParams,
            expected: resolvedExpect,
            actual: null,
            attempts,
            elapsedMs,
            reason,
            suggestedFix: suggestAssertionFix({
              provider: options.provider,
              scenario,
              expected: resolvedExpect,
              actual: null,
              customFixHint: assertion.fixHint,
            }),
          },
        };
      }

      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        const elapsedMs = Number((performance.now() - startedPerf).toFixed(2));
        return {
          name: assertion.name,
          query: assertion.query,
          compiledSql: compiled.sql,
          boundParams: compiled.boundParams,
          expected: resolvedExpect,
          actual: lastRows,
          passed: true,
          attempts,
          elapsedMs,
          mode,
        };
      }

      await sleep(Math.min(pollIntervalMs, remaining));
    }
  }

  // Default "eventually" polling mode: wait until expectation passes or settleTimeoutMs expires.
  const deadline = performance.now() + settleTimeoutMs;

  while (true) {
    attempts++;
    try {
      lastRows = await adapter.query(compiled.sql, compiled.boundParams);
      const check = matchesExpectation(lastRows, resolvedExpect);
      if (check.matched) {
        const elapsedMs = Number((performance.now() - startedPerf).toFixed(2));
        return {
          name: assertion.name,
          query: assertion.query,
          compiledSql: compiled.sql,
          boundParams: compiled.boundParams,
          expected: resolvedExpect,
          actual: lastRows,
          passed: true,
          attempts,
          elapsedMs,
          mode,
        };
      }
      lastReason = check.reason ?? lastReason;
    } catch (error) {
      lastRows = null;
      lastReason = `SQL query error: ${error instanceof Error ? error.message : String(error)}`;
    }

    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      const elapsedMs = Number((performance.now() - startedPerf).toFixed(2));
      return {
        name: assertion.name,
        query: assertion.query,
        compiledSql: compiled.sql,
        boundParams: compiled.boundParams,
        expected: resolvedExpect,
        actual: lastRows,
        passed: false,
        attempts,
        elapsedMs,
        mode,
        failure: {
          kind: "assertion",
          scenario,
          assertionName: assertion.name,
          seed,
          query: assertion.query,
          boundParams: compiled.boundParams,
          expected: resolvedExpect,
          actual: lastRows,
          attempts,
          elapsedMs,
          reason: `${lastReason} (timed out after ${settleTimeoutMs}ms)`,
          suggestedFix: suggestAssertionFix({
            provider: options.provider,
            scenario,
            expected: resolvedExpect,
            actual: lastRows,
            customFixHint: assertion.fixHint,
          }),
        },
      };
    }

    await sleep(Math.min(pollIntervalMs, remaining));
  }
}

export async function evaluateAssertions(input: {
  provider?: ProviderName;
  scenario: ScenarioName;
  seed: number;
  assertions: readonly AssertionConfig[];
  adapter: ReadOnlyDbAdapter;
  variableContext: Record<string, unknown>;
  defaultSettleTimeoutMs?: number;
  defaultPollIntervalMs?: number;
}): Promise<AssertionResult[]> {
  const results: AssertionResult[] = [];
  for (const assertion of input.assertions) {
    const result = await evaluateAssertion({
      provider: input.provider,
      scenario: input.scenario,
      seed: input.seed,
      assertion,
      adapter: input.adapter,
      variableContext: input.variableContext,
      defaultSettleTimeoutMs: input.defaultSettleTimeoutMs,
      defaultPollIntervalMs: input.defaultPollIntervalMs,
    });
    results.push(result);
  }
  return results;
}
