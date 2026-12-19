import { annotateIdsInValue } from "../recording/labels.js";
import { assertNoSecrets, redactValue } from "../recording/redact.js";
import type { TestSuiteResult } from "../runner/suite.js";

function escapeMarkdownCell(value: unknown): string {
  const str = typeof value === "string" ? value : String(value ?? "");
  return str.replaceAll("|", "\\|").replaceAll("\r", " ").replaceAll("\n", " ");
}

/**
 * Formats a concise, redacted Markdown summary table suitable for GitHub Actions
 * `$GITHUB_STEP_SUMMARY`.
 */
export function formatGitHubStepSummary(suite: TestSuiteResult): string {
  const safeSuite = redactValue(suite);
  const badge = safeSuite.passed ? "PASS" : "FAIL";

  const lines: string[] = [
    `## Chargeproof Webhook Chaos Report — ${badge} (${safeSuite.passedScenarios}/${safeSuite.totalScenarios})`,
    "",
    `- **Provider:** \`${safeSuite.provider}\` · **Mode:** \`${safeSuite.mode}\` · **Duration:** \`${Math.round(safeSuite.durationMs)}ms\``,
    `- **Endpoint:** \`${safeSuite.endpoint}\``,
    "",
    "| Scenario | Result | Seed | Duration | Failing Assertion |",
    "| --- | --- | --- | --- | --- |",
  ];

  for (const sc of safeSuite.scenarios) {
    const status = sc.passed ? "PASS" : "FAIL";
    const first = sc.failures[0];
    let failText = "—";
    if (first) {
      if (first.kind === "assertion") {
        const labels = first.idLabels ?? sc.idLabels;
        const expectedText = JSON.stringify(annotateIdsInValue(first.expected, labels));
        const actualText = JSON.stringify(annotateIdsInValue(first.actual, labels));
        failText = `${first.assertionName} (expected \`${expectedText}\`, actual \`${actualText}\`)`;
      } else {
        failText = `${first.label} (${first.actual})`;
      }
    }
    const syntheticSuffix = sc.delivery.attempts.some((a) => a.synthetic) ? " `[synthetic]`" : "";
    lines.push(
      `| \`${escapeMarkdownCell(sc.scenario)}\`${syntheticSuffix} | **${status}** | \`${sc.seed}\` | ${Math.round(sc.durationMs)}ms | ${escapeMarkdownCell(failText)} |`,
    );
  }

  const failed = safeSuite.scenarios.filter((s) => !s.passed);
  if (failed.length > 0) {
    lines.push("");
    lines.push("### Reproduce Locally");
    lines.push("");
    lines.push("```bash");
    for (const sc of failed) {
      lines.push(
        `chargeproof run ${sc.scenario} --seed ${sc.seed}${safeSuite.mode === "offline" ? " --offline" : ""}`,
      );
    }
    lines.push("```");
  }

  if (safeSuite.warnings.length > 0) {
    lines.push("");
    lines.push("### Warnings");
    lines.push("");
    for (const w of safeSuite.warnings) {
      lines.push(`- ${w}`);
    }
  }

  lines.push("");
  const markdown = lines.join("\n");
  assertNoSecrets(markdown);
  return markdown;
}
