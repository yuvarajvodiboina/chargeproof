import { formatFailureReport } from "../assertions/diagnostics.js";
import { annotateIdsInValue } from "../recording/labels.js";
import { assertNoSecrets, redactValue } from "../recording/redact.js";
import type { TestSuiteResult } from "../runner/suite.js";

function escapeXml(value: unknown): string {
  const str = typeof value === "string" ? value : String(value ?? "");
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/**
 * Generates a redacted JUnit XML report with one `<testcase>` per scenario so
 * CI test summary panels display per-scenario pass/fail status and diagnostics.
 */
export function formatJunitXml(suite: TestSuiteResult): string {
  const safeSuite = redactValue(suite);
  const suiteSeconds = (safeSuite.durationMs / 1000).toFixed(3);
  const classname = `chargeproof.${safeSuite.provider}`;

  const testCases = safeSuite.scenarios
    .map((sc) => {
      const seconds = (sc.durationMs / 1000).toFixed(3);
      if (sc.passed) {
        return `    <testcase classname="${escapeXml(classname)}" name="${escapeXml(sc.scenario)}" time="${seconds}" />`;
      }

      const first = sc.failures[0];
      let summaryMessage = `Scenario ${sc.scenario} failed`;
      if (first) {
        if (first.kind === "assertion") {
          const labels = first.idLabels ?? sc.idLabels;
          const expectedText = JSON.stringify(annotateIdsInValue(first.expected, labels));
          const actualText = JSON.stringify(annotateIdsInValue(first.actual, labels));
          summaryMessage = `${first.assertionName}: expected ${expectedText}, actual ${actualText}`;
        } else {
          summaryMessage = `${first.label}: ${first.actual}`;
        }
      }
      const body = sc.failures.map(formatFailureReport).join("\n\n");

      return [
        `    <testcase classname="${escapeXml(classname)}" name="${escapeXml(sc.scenario)}" time="${seconds}">`,
        `      <failure message="${escapeXml(summaryMessage)}" type="${escapeXml(first?.kind ?? "failure")}">${escapeXml(body)}</failure>`,
        `    </testcase>`,
      ].join("\n");
    })
    .join("\n");

  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<testsuites name="chargeproof" tests="${safeSuite.totalScenarios}" failures="${safeSuite.failedScenarios}" time="${suiteSeconds}">`,
    `  <testsuite name="chargeproof (${escapeXml(safeSuite.provider)}, ${escapeXml(safeSuite.mode)})" tests="${safeSuite.totalScenarios}" failures="${safeSuite.failedScenarios}" errors="0" timestamp="${escapeXml(safeSuite.startedAt)}" time="${suiteSeconds}">`,
    testCases,
    `  </testsuite>`,
    `</testsuites>`,
    "",
  ].join("\n");

  assertNoSecrets(xml);
  return xml;
}
