import { describe, expect, it } from "vitest";
import type { TestSuiteResult } from "../runner/suite.js";
import { formatGitHubStepSummary } from "./github-summary.js";
import { formatJsonReport } from "./json.js";
import { formatJunitXml } from "./junit.js";

function makeSampleSuite(): TestSuiteResult {
  return {
    provider: "paddle",
    mode: "offline",
    endpoint: "http://localhost:3000/api/webhooks/buggy",
    startedAt: "2026-12-19T12:00:00.000Z",
    finishedAt: "2026-12-19T12:00:01.000Z",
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
        scenario: "duplicate-storm",
        seed: 42,
        endpoint: "http://localhost:3000/api/webhooks/buggy",
        synthesizedFields: ["notification_id"],
        startedAt: "2026-12-19T12:00:00.000Z",
        finishedAt: "2026-12-19T12:00:00.200Z",
        durationMs: 200,
        passed: false,
        delivery: {
          provider: "paddle",
          endpoint: "http://localhost:3000/api/webhooks/buggy",
          scenario: "duplicate-storm",
          seed: 42,
          startedAt: "2026-12-19T12:00:00.000Z",
          finishedAt: "2026-12-19T12:00:00.050Z",
          totalDurationMs: 50,
          passed: true,
          attempts: [],
        },
        assertions: [],
        failures: [
          {
            kind: "assertion",
            scenario: "duplicate-storm",
            assertionName: "1 credit <expected> & only 1 | no dupes",
            seed: 42,
            query: "SELECT count(*) AS n FROM credits",
            boundParams: [],
            expected: { n: 1 },
            actual: [{ n: 5, leaked: "pdl_ntfset_01secretvalue123" }],
            attempts: 2,
            elapsedMs: 120,
            reason: "Expected 1 row, got 5",
            suggestedFix: "Add UNIQUE constraint on processed_events(event_id)",
          },
        ],
      },
      {
        provider: "paddle",
        scenario: "unknown-events",
        seed: 42,
        endpoint: "http://localhost:3000/api/webhooks/buggy",
        synthesizedFields: [],
        startedAt: "2026-12-19T12:00:00.200Z",
        finishedAt: "2026-12-19T12:00:00.320Z",
        durationMs: 120,
        passed: true,
        delivery: {
          provider: "paddle",
          endpoint: "http://localhost:3000/api/webhooks/buggy",
          scenario: "unknown-events",
          seed: 42,
          startedAt: "2026-12-19T12:00:00.200Z",
          finishedAt: "2026-12-19T12:00:00.220Z",
          totalDurationMs: 20,
          passed: true,
          attempts: [
            {
              stepId: "unk-1",
              waveId: "w1",
              label: "Unknown #1/3",
              eventId: "evt_01unk",
              eventType: "chargeproof.synthetic.unknown_v2",
              synthetic: true,
              startedAtMs: 1,
              finishedAtMs: 2,
              latencyMs: 1,
              status: 200,
              responseBody: "{}",
              signatureHeaderName: "Paddle-Signature",
              signatureHeader: "ts=1;h1=abc",
              signedTimestamp: 1,
              bodyByteLength: 2,
              passedExpectations: true,
              failureReasons: [],
            },
          ],
        },
        assertions: [],
        failures: [],
      },
    ],
  };
}

describe("CI reporters (JUnit XML, GitHub Step Summary, JSON)", () => {
  it("formatJunitXml escapes XML characters, redacts secrets, and emits per-scenario testcases", () => {
    const xml = formatJunitXml(makeSampleSuite());
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<testsuites name="chargeproof" tests="2" failures="1"');
    expect(xml).toContain('name="duplicate-storm"');
    expect(xml).toContain('name="unknown-events"');
    expect(xml).toContain("&lt;expected&gt; &amp; only 1");
    expect(xml).not.toContain("pdl_ntfset_01secretvalue123");
    expect(xml).toContain("[REDACTED]");
  });

  it("formatGitHubStepSummary renders a Markdown table with escaped pipes, seed, and reproduce command", () => {
    const md = formatGitHubStepSummary(makeSampleSuite());
    expect(md).toContain("## Chargeproof Webhook Chaos Report — FAIL (1/2)");
    expect(md).toContain("| Scenario | Result | Seed | Duration | Failing Assertion |");
    expect(md).toContain("| `duplicate-storm` | **FAIL** | `42` |");
    expect(md).toContain("\\| no dupes");
    expect(md).toContain("`unknown-events` `[synthetic]`");
    expect(md).toContain("chargeproof run duplicate-storm --seed 42 --offline");
    expect(md).not.toContain("pdl_ntfset_01secretvalue123");
  });

  it("formatJsonReport outputs valid redacted JSON", () => {
    const json = formatJsonReport(makeSampleSuite());
    expect(json).not.toContain("pdl_ntfset_01secretvalue123");
    const parsed = JSON.parse(json) as TestSuiteResult;
    expect(parsed.totalScenarios).toBe(2);
    expect(parsed.failedScenarios).toBe(1);
    expect(parsed.exitCode).toBe(1);
  });
});
