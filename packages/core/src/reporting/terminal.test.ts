import { describe, expect, it } from "vitest";
import type { ScenarioRunResult } from "../assertions/types.js";
import { formatTerminalReport } from "./terminal.js";

describe("formatTerminalReport", () => {
  it("renders pass/fail per assertion, delivery latencies, seed, warnings, and failure diagnostics", () => {
    const failedResult: ScenarioRunResult = {
      provider: "paddle",
      scenario: "duplicate-storm",
      seed: 424242,
      endpoint: "http://localhost:3000/api/webhooks/buggy",
      synthesizedFields: ["notification_id"],
      startedAt: "2026-12-17T10:00:00.000Z",
      finishedAt: "2026-12-17T10:00:01.000Z",
      durationMs: 215.4,
      passed: false,
      delivery: {
        provider: "paddle",
        endpoint: "http://localhost:3000/api/webhooks/buggy",
        scenario: "duplicate-storm",
        seed: 424242,
        startedAt: "2026-12-17T10:00:00.000Z",
        finishedAt: "2026-12-17T10:00:00.200Z",
        totalDurationMs: 120,
        passed: true,
        attempts: [
          {
            stepId: "dup-1",
            waveId: "w1",
            label: "Duplicate #1/5 (transaction.billed)",
            eventId: "evt_123",
            eventType: "transaction.billed",
            startedAtMs: 0,
            finishedAtMs: 25,
            latencyMs: 25,
            status: 200,
            responseBody: "ok",
            signatureHeaderName: "Paddle-Signature",
            signatureHeader: "ts=1;h1=abc",
            signedTimestamp: 1,
            bodyByteLength: 100,
            passedExpectations: true,
            failureReasons: [],
          },
        ],
      },
      assertions: [
        {
          name: "exactly one credit grant",
          query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
          compiledSql: "SELECT count(*) AS n FROM credits WHERE customer_id = ?",
          boundParams: ["cus_123"],
          expected: { n: 1 },
          actual: [{ n: 5 }],
          passed: false,
          attempts: 4,
          elapsedMs: 95,
          mode: "eventually",
          failure: {
            kind: "assertion",
            scenario: "duplicate-storm",
            assertionName: "exactly one credit grant",
            seed: 424242,
            query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
            boundParams: ["cus_123"],
            expected: { n: 1 },
            actual: [{ n: 5 }],
            attempts: 4,
            elapsedMs: 95,
            reason: "First row did not match expected values.",
            suggestedFix: "Add a UNIQUE constraint on processed_events(event_id).",
          },
        },
      ],
      failures: [
        {
          kind: "assertion",
          scenario: "duplicate-storm",
          assertionName: "exactly one credit grant",
          seed: 424242,
          query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
          boundParams: ["cus_123"],
          expected: { n: 1 },
          actual: [{ n: 5 }],
          attempts: 4,
          elapsedMs: 95,
          reason: "First row did not match expected values.",
          suggestedFix: "Add a UNIQUE constraint on processed_events(event_id).",
        },
      ],
    };

    const output = formatTerminalReport(failedResult, {
      color: false,
      warnings: ["Stripe API version mismatch: recording used 2026-11-18.endive"],
    });

    expect(output).toContain("FAIL Duplicate Storm (duplicate-storm)");
    expect(output).toContain("Provider: paddle");
    expect(output).toContain("synthesized field(s): notification_id");
    expect(output).toContain("Seed:     424242");
    expect(output).toContain("--seed 424242");
    expect(output).toContain("WARN Stripe API version mismatch");
    expect(output).toContain("HTTP 200 in 25ms");
    expect(output).toContain("✗ exactly one credit grant (4 polls, 95ms)");
    expect(output).toContain("Expected: {\"n\":1}");
    expect(output).toContain("Actual:   [{\"n\":5}]");
    expect(output).toContain("UNIQUE constraint");
    expect(output).not.toContain("[synthetic]");
  });

  it("labels synthetic unknown-events clearly in the terminal report", () => {
    const syntheticResult: ScenarioRunResult = {
      provider: "paddle",
      scenario: "unknown-events",
      seed: 99,
      endpoint: "http://localhost:3000/api/webhooks/fixed",
      synthesizedFields: [],
      startedAt: "2026-12-17T10:00:00.000Z",
      finishedAt: "2026-12-17T10:00:00.100Z",
      durationMs: 42,
      passed: true,
      delivery: {
        provider: "paddle",
        endpoint: "http://localhost:3000/api/webhooks/fixed",
        scenario: "unknown-events",
        seed: 99,
        startedAt: "2026-12-17T10:00:00.000Z",
        finishedAt: "2026-12-17T10:00:00.100Z",
        totalDurationMs: 40,
        passed: true,
        attempts: [
          {
            stepId: "unknown-1",
            waveId: "w1",
            label: "Unknown event #1/3 (chargeproof.synthetic.unknown_v2)",
            eventId: "evt_cp_unknown_1",
            eventType: "chargeproof.synthetic.unknown_v2",
            synthetic: true,
            startedAtMs: 0,
            finishedAtMs: 12,
            latencyMs: 12,
            status: 200,
            responseBody: "ok",
            signatureHeaderName: "Paddle-Signature",
            signatureHeader: "ts=1;h1=abc",
            signedTimestamp: 1,
            bodyByteLength: 100,
            passedExpectations: true,
            failureReasons: [],
          },
        ],
      },
      assertions: [],
      failures: [],
    };

    const output = formatTerminalReport(syntheticResult, { color: false });
    expect(output).toContain("[synthetic]");
    expect(output).toContain("synthetic unmapped event types");
  });
});
