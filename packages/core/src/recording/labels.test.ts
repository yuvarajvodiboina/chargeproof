import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ScenarioRunResult } from "../assertions/types.js";
import { formatGitHubStepSummary } from "../reporting/github-summary.js";
import { formatHtmlReport } from "../reporting/html.js";
import { formatTerminalReport } from "../reporting/terminal.js";
import type { TestSuiteResult } from "../runner/suite.js";
import { annotateIdsInValue, buildRecordingIdLabels } from "./labels.js";
import { loadRecording } from "./store.js";

const RECORDINGS_DIR = path.resolve(import.meta.dirname, "../../../../.chargeproof/recordings");

describe("recording ID labels", () => {
  it("extracts concise human labels from real out-of-order and dunning recordings", () => {
    const ooo = loadRecording(RECORDINGS_DIR, "out-of-order");
    const oooLabels = buildRecordingIdLabels(ooo);

    expect(oooLabels["pri_01ma53f7g8p5g64w5zs6j4r1yy"]).toBe("pro");
    expect(oooLabels["pri_01ma53f765kedhvn2y3an3aa54"]).toBe("starter");
    expect(oooLabels["sub_01ma53f9mczy3y5agnd4gtyfgv"]).toBe("subscription");
    expect(oooLabels["ctm_01ma53f7tdc67n28d1y92rectc"]).toBe("customer");

    const dunning = loadRecording(RECORDINGS_DIR, "dunning");
    const dunningLabels = buildRecordingIdLabels(dunning);

    expect(dunningLabels["sub_01ma5efymc5tstmyxw7fcdgd2p"]).toBe("subscriptionA");
    expect(dunningLabels["sub_01ma5ehgvwkws7egjewarhqqmv"]).toBe("subscriptionB");
    expect(dunningLabels["ctm_01ma5effnsmtgmh4f70bs5gp8b"]).toBe("customerA");
  });

  it("recursively annotates matching IDs while leaving unlabeled values untouched", () => {
    const labels = {
      pri_pro_123: "pro",
      pri_starter_456: "starter",
    };

    const annotated = annotateIdsInValue(
      [{ status: "active", price_id: "pri_starter_456", has_access: 1, extra: "unchanged" }],
      labels,
    );

    expect(annotated).toEqual([
      {
        status: "active",
        price_id: "starter (pri_starter_456)",
        has_access: 1,
        extra: "unchanged",
      },
    ]);
    expect(annotateIdsInValue({ price_id: "pri_pro_123" }, undefined)).toEqual({
      price_id: "pri_pro_123",
    });
    expect(
      annotateIdsInValue({ a: "toString", b: "constructor", c: "valueOf" }, labels),
    ).toEqual({
      a: "toString",
      b: "constructor",
      c: "valueOf",
    });
  });

  it("renders human-readable Paddle ID labels across terminal, GitHub Step Summary, and HTML reports", () => {
    const ooo = loadRecording(RECORDINGS_DIR, "out-of-order");
    const idLabels = buildRecordingIdLabels(ooo);
    const proId = String(ooo.metadata.objects["proPriceId"]);
    const starterId = String(ooo.metadata.objects["starterPriceId"]);
    const subId = String(ooo.metadata.objects["subscriptionId"]);

    const failure = {
      kind: "assertion" as const,
      scenario: "out-of-order" as const,
      assertionName: "final subscription matches canonical upgraded Pro price",
      seed: 20261219,
      query: "SELECT status, price_id, has_access FROM subscriptions WHERE id = {{subscription.id}}",
      boundParams: [subId],
      expected: { status: "active", price_id: proId, has_access: 1 },
      actual: [{ status: "active", price_id: starterId, has_access: 1 }],
      attempts: 3,
      elapsedMs: 120,
      reason: "First row did not match expected values.",
      suggestedFix: "Re-fetch canonical state via paddle.subscriptions.get(id).",
      idLabels,
    };

    const scenario: ScenarioRunResult = {
      provider: "paddle",
      scenario: "out-of-order",
      seed: 20261219,
      endpoint: "http://localhost:3000/api/webhooks/buggy",
      synthesizedFields: ["notification_id"],
      idLabels,
      startedAt: "2026-12-19T00:00:00.000Z",
      finishedAt: "2026-12-19T00:00:01.000Z",
      durationMs: 140,
      passed: false,
      delivery: {
        provider: "paddle",
        endpoint: "http://localhost:3000/api/webhooks/buggy",
        scenario: "out-of-order",
        seed: 20261219,
        startedAt: "2026-12-19T00:00:00.000Z",
        finishedAt: "2026-12-19T00:00:00.050Z",
        totalDurationMs: 20,
        passed: true,
        attempts: [],
      },
      assertions: [
        {
          name: failure.assertionName,
          query: failure.query,
          compiledSql: "SELECT status, price_id, has_access FROM subscriptions WHERE id = ?",
          boundParams: [subId],
          expected: failure.expected,
          actual: failure.actual,
          passed: false,
          attempts: 3,
          elapsedMs: 120,
          mode: "eventually",
          failure,
        },
      ],
      failures: [failure],
    };

    const suite: TestSuiteResult = {
      provider: "paddle",
      mode: "offline",
      endpoint: scenario.endpoint,
      startedAt: scenario.startedAt,
      finishedAt: scenario.finishedAt,
      durationMs: 140,
      passed: false,
      exitCode: 1,
      totalScenarios: 1,
      passedScenarios: 0,
      failedScenarios: 1,
      warnings: [],
      scenarios: [scenario],
    };

    const expectedPro = `pro (${proId})`;
    const expectedStarter = `starter (${starterId})`;
    const expectedSub = `subscription (${subId})`;

    const terminal = formatTerminalReport(scenario, { color: false });
    expect(terminal).toContain(expectedPro);
    expect(terminal).toContain(expectedStarter);
    expect(terminal).toContain(expectedSub);

    const summary = formatGitHubStepSummary(suite);
    expect(summary).toContain(expectedPro);
    expect(summary).toContain(expectedStarter);

    const html = formatHtmlReport(suite);
    expect(html).toContain(expectedPro);
    expect(html).toContain(expectedStarter);
    expect(html).toContain(expectedSub);
  });
});
