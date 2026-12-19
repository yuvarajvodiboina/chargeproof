import { describe, expect, it } from "vitest";
import type { ScenarioRunResult } from "../assertions/types.js";
import type { TestSuiteResult } from "../runner/suite.js";
import { formatTerminalReport, formatTerminalSuiteSummary } from "./terminal.js";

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

  it("formats a compact suite summary with human-labeled IDs and synthetic badges", () => {
    const suite: TestSuiteResult = {
      provider: "paddle",
      mode: "offline",
      endpoint: "http://localhost:3000/api/webhooks/buggy",
      startedAt: "2026-12-19T00:00:00.000Z",
      finishedAt: "2026-12-19T00:00:01.000Z",
      durationMs: 320,
      passed: false,
      exitCode: 1,
      totalScenarios: 2,
      passedScenarios: 1,
      failedScenarios: 1,
      warnings: [],
      scenarios: [
        {
          provider: "paddle",
          scenario: "out-of-order",
          seed: 20261219,
          endpoint: "http://localhost:3000/api/webhooks/buggy",
          synthesizedFields: ["notification_id"],
          idLabels: { pri_pro: "pro", pri_starter: "starter" },
          startedAt: "2026-12-19T00:00:00.000Z",
          finishedAt: "2026-12-19T00:00:00.200Z",
          durationMs: 200,
          passed: false,
          delivery: {
            provider: "paddle",
            endpoint: "http://localhost:3000/api/webhooks/buggy",
            scenario: "out-of-order",
            seed: 20261219,
            startedAt: "2026-12-19T00:00:00.000Z",
            finishedAt: "2026-12-19T00:00:00.050Z",
            totalDurationMs: 50,
            passed: true,
            attempts: [],
          },
          assertions: [],
          failures: [
            {
              kind: "assertion",
              scenario: "out-of-order",
              assertionName: "canonical price",
              seed: 20261219,
              query: "SELECT price_id FROM subscriptions",
              boundParams: [],
              expected: { price_id: "pri_pro" },
              actual: [{ price_id: "pri_starter" }],
              attempts: 3,
              elapsedMs: 150,
              reason: "mismatch",
              suggestedFix: "Re-fetch canonical state via paddle.subscriptions.get(id).",
              idLabels: { pri_pro: "pro", pri_starter: "starter" },
            },
          ],
        },
        {
          provider: "paddle",
          scenario: "unknown-events",
          seed: 20261219,
          endpoint: "http://localhost:3000/api/webhooks/buggy",
          synthesizedFields: [],
          startedAt: "2026-12-19T00:00:00.200Z",
          finishedAt: "2026-12-19T00:00:00.320Z",
          durationMs: 120,
          passed: true,
          delivery: {
            provider: "paddle",
            endpoint: "http://localhost:3000/api/webhooks/buggy",
            scenario: "unknown-events",
            seed: 20261219,
            startedAt: "2026-12-19T00:00:00.200Z",
            finishedAt: "2026-12-19T00:00:00.250Z",
            totalDurationMs: 50,
            passed: true,
            attempts: [
              {
                stepId: "u1",
                waveId: "w1",
                label: "Unknown #1",
                eventId: "evt_u1",
                eventType: "chargeproof.synthetic.unknown_v2",
                synthetic: true,
                startedAtMs: 0,
                finishedAtMs: 5,
                latencyMs: 5,
                status: 200,
                responseBody: "ok",
                signatureHeaderName: "Paddle-Signature",
                signatureHeader: "ts=1;h1=abc",
                signedTimestamp: 1,
                bodyByteLength: 50,
                passedExpectations: true,
                failureReasons: [],
              },
            ],
          },
          assertions: [
            {
              name: "db untouched",
              query: "SELECT 0 AS n",
              compiledSql: "SELECT 0 AS n",
              boundParams: [],
              expected: { n: 0 },
              actual: [{ n: 0 }],
              passed: true,
              attempts: 1,
              elapsedMs: 1,
              mode: "invariant",
            },
          ],
          failures: [],
        },
      ],
    };

    const summary = formatTerminalSuiteSummary(suite, { color: false });
    expect(summary).toContain("Suite Summary (paddle · offline · 320ms)");
    expect(summary).toContain("pro (pri_pro)");
    expect(summary).toContain("starter (pri_starter)");
    expect(summary).toContain("Fix: Re-fetch canonical state");
    expect(summary).toContain("unknown-events");
    expect(summary).toContain("[synthetic]");
  });
});
