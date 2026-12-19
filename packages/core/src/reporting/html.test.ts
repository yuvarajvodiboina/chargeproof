import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { TestSuiteResult } from "../runner/suite.js";
import { formatHtmlReport } from "./html.js";

function makeAdversarialSuite(): TestSuiteResult {
  const xssScript = '<script>window.__chargeproof_xss = 1;</script>';
  const xssAttr = '" onerror="alert(1)" onload="evil()';
  const leakedSecret = "pdl_sdbx_apikey_01SuperSecretShouldBeRedacted999";

  return {
    provider: "paddle",
    mode: "offline",
    endpoint: `http://127.0.0.1:3000/api/webhooks/buggy?probe=${xssAttr}`,
    startedAt: "2026-12-19T12:00:00.000Z",
    finishedAt: "2026-12-19T12:00:01.000Z",
    durationMs: 412,
    passed: false,
    exitCode: 1,
    totalScenarios: 2,
    passedScenarios: 1,
    failedScenarios: 1,
    warnings: [`Untrusted warning ${xssScript} key=${leakedSecret}`],
    scenarios: [
      {
        provider: "paddle",
        scenario: "duplicate-storm",
        seed: 20261219,
        endpoint: "http://127.0.0.1:3000/api/webhooks/buggy",
        synthesizedFields: ["notification_id"],
        startedAt: "2026-12-19T12:00:00.000Z",
        finishedAt: "2026-12-19T12:00:00.500Z",
        durationMs: 250,
        passed: false,
        delivery: {
          provider: "paddle",
          endpoint: "http://127.0.0.1:3000/api/webhooks/buggy",
          scenario: "duplicate-storm",
          seed: 20261219,
          startedAt: "2026-12-19T12:00:00.000Z",
          finishedAt: "2026-12-19T12:00:00.100Z",
          totalDurationMs: 25,
          passed: true,
          attempts: [
            {
              stepId: "dup-1",
              waveId: "w1",
              label: `Duplicate #1/5 ${xssScript}`,
              eventId: `evt_01xss_${xssAttr}`,
              eventType: "transaction.billed",
              startedAtMs: 1_766_145_600_000,
              finishedAtMs: 1_766_145_600_012,
              latencyMs: 12,
              status: 200,
              responseBody: `{"msg":"${xssScript}","attr":"${xssAttr}","secret":"${leakedSecret}"}`,
              signatureHeaderName: "Paddle-Signature",
              signatureHeader: `ts=1766145600;h1=abc123;raw=${xssAttr}`,
              signedTimestamp: 1_766_145_600,
              bodyByteLength: 128,
              passedExpectations: true,
              failureReasons: [],
            },
          ],
        },
        assertions: [
          {
            name: `credit count ${xssScript}`,
            query: `SELECT count(*) AS n FROM credits WHERE note = '${xssAttr}'`,
            compiledSql: "SELECT count(*) AS n FROM credits",
            boundParams: [xssScript, leakedSecret],
            expected: { n: 1 },
            actual: [{ n: 5, echo: `${xssScript} ${xssAttr}` }],
            passed: false,
            attempts: 3,
            elapsedMs: 150,
            mode: "eventually",
            failure: {
              kind: "assertion",
              scenario: "duplicate-storm",
              assertionName: `credit count ${xssScript}`,
              seed: 20261219,
              query: "SELECT count(*) AS n FROM credits",
              boundParams: [xssScript],
              expected: { n: 1 },
              actual: [{ n: 5, echo: `${xssScript} ${xssAttr}` }],
              attempts: 3,
              elapsedMs: 150,
              reason: `Expected 1, got 5 (${xssScript})`,
              suggestedFix: `Add UNIQUE constraint on event_id (${xssAttr})`,
            },
          },
        ],
        failures: [
          {
            kind: "assertion",
            scenario: "duplicate-storm",
            assertionName: `credit count ${xssScript}`,
            seed: 20261219,
            query: "SELECT count(*) AS n FROM credits",
            boundParams: [xssScript],
            expected: { n: 1 },
            actual: [{ n: 5, echo: `${xssScript} ${xssAttr}` }],
            attempts: 3,
            elapsedMs: 150,
            reason: `Expected 1, got 5 (${xssScript})`,
            suggestedFix: `Add UNIQUE constraint on event_id (${xssAttr})`,
          },
        ],
      },
      {
        provider: "paddle",
        scenario: "unknown-events",
        seed: 20261219,
        endpoint: "http://127.0.0.1:3000/api/webhooks/buggy",
        synthesizedFields: [],
        startedAt: "2026-12-19T12:00:00.500Z",
        finishedAt: "2026-12-19T12:00:01.000Z",
        durationMs: 162,
        passed: true,
        delivery: {
          provider: "paddle",
          endpoint: "http://127.0.0.1:3000/api/webhooks/buggy",
          scenario: "unknown-events",
          seed: 20261219,
          startedAt: "2026-12-19T12:00:00.500Z",
          finishedAt: "2026-12-19T12:00:00.520Z",
          totalDurationMs: 20,
          passed: true,
          attempts: [
            {
              stepId: "unk-1",
              waveId: "w1",
              label: "Unknown event #1/3",
              eventId: "evt_01cpunk1",
              eventType: "chargeproof.synthetic.unknown_v2",
              synthetic: true,
              startedAtMs: 1_766_145_600_500,
              finishedAtMs: 1_766_145_600_505,
              latencyMs: 5,
              status: 200,
              responseBody: '{"received":true}',
              signatureHeaderName: "Paddle-Signature",
              signatureHeader: "ts=1766145600;h1=def456",
              signedTimestamp: 1_766_145_600,
              bodyByteLength: 64,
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

describe("formatHtmlReport (XSS-safe, strict CSP, redacted, self-contained)", () => {
  it("HTML-escapes <script> and \"onerror=\" payloads, redacts secrets, avoids innerHTML, and matches SHA-256 CSP hashes", () => {
    const html = formatHtmlReport(makeAdversarialSuite());

    // 1. Untrusted payloads containing <script> and "onerror=" MUST be escaped as literal text.
    expect(html).not.toContain("<script>window.__chargeproof_xss");
    expect(html).not.toContain('" onerror="alert(1)"');
    expect(html).toContain("&lt;script&gt;window.__chargeproof_xss = 1;&lt;/script&gt;");
    expect(html).toContain("&quot; onerror=&quot;alert(1)&quot;");

    // 2. Redaction applies to the HTML report too.
    expect(html).not.toContain("pdl_sdbx_apikey_01SuperSecretShouldBeRedacted999");
    expect(html).toContain("[REDACTED]");

    // 3. Never uses innerHTML anywhere in the report.
    expect(html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/i);

    // 4. Exactly one <script> block and one <style> block, both matching their SHA-256 CSP hashes.
    const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const styleMatches = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)];
    expect(scriptMatches).toHaveLength(1);
    expect(styleMatches).toHaveLength(1);

    const expectedScriptHash = createHash("sha256")
      .update(scriptMatches[0]![1]!, "utf8")
      .digest("base64");
    const expectedStyleHash = createHash("sha256")
      .update(styleMatches[0]![1]!, "utf8")
      .digest("base64");

    expect(html).toContain(
      `default-src 'none'; script-src 'sha256-${expectedScriptHash}'; style-src 'sha256-${expectedStyleHash}'; img-src data:; base-uri 'none'; form-action 'none'`,
    );

    // 5. Required report sections & provenance labels are present.
    expect(html).toContain("Scenario Pass/Fail Matrix");
    expect(html).toContain("Delivery Timeline");
    expect(html).toContain("1766145600 (2025-12-19T12:00:00.000Z)");
    expect(html).toContain("synthesized: notification_id");
    expect(html).toContain("synthetic");
    expect(html).toContain("chargeproof run duplicate-storm --seed 20261219 --offline");
    expect(html).toContain("Suggested fix:");
  });
});
