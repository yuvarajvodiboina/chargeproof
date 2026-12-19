import { formatFailureReport } from "../assertions/diagnostics.js";
import type { ScenarioRunResult } from "../assertions/types.js";
import { getScenarioDefinition } from "../chaos/registry.js";
import { getProviderAdapter } from "../providers/registry.js";
import { annotateIdsInValue } from "../recording/labels.js";
import type { TestSuiteResult } from "../runner/suite.js";

export interface TerminalReportOptions {
  warnings?: readonly string[];
  color?: boolean;
}

function shouldUseColor(explicit?: boolean): boolean {
  if (explicit !== undefined) {
    return explicit;
  }
  if (process.env["NO_COLOR"] !== undefined) {
    return false;
  }
  const forceColor = process.env["FORCE_COLOR"];
  if (forceColor !== undefined && forceColor !== "0" && forceColor.toLowerCase() !== "false") {
    return true;
  }
  if (process.env["CI"] === "true") {
    return false;
  }
  return Boolean(process.stdout.isTTY);
}

interface Palette {
  bold: (s: string) => string;
  dim: (s: string) => string;
  green: (s: string) => string;
  red: (s: string) => string;
  yellow: (s: string) => string;
  cyan: (s: string) => string;
}

function makePalette(useColor: boolean): Palette {
  if (!useColor) {
    const id = (s: string) => s;
    return { bold: id, dim: id, green: id, red: id, yellow: id, cyan: id };
  }
  const wrap = (code: number) => (s: string) => `\x1b[${code}m${s}\x1b[0m`;
  return {
    bold: wrap(1),
    dim: wrap(2),
    green: wrap(32),
    red: wrap(31),
    yellow: wrap(33),
    cyan: wrap(36),
  };
}

/**
 * Formats a ScenarioRunResult into a crisp terminal report showing seed, delivery
 * status & latency per request, DB assertion pass/fail + poll count, warnings,
 * and actionable failure diagnostics.
 */
export function formatTerminalReport(
  result: ScenarioRunResult,
  options: TerminalReportOptions = {},
): string {
  const c = makePalette(shouldUseColor(options.color));
  const def = getScenarioDefinition(result.scenario);
  const adapter = getProviderAdapter(result.provider);
  const badge = result.passed ? c.green("PASS") : c.red("FAIL");
  const providerTag =
    adapter.status === "experimental"
      ? `${result.provider} [experimental]`
      : result.provider;

  const lines: string[] = [];
  lines.push(
    `${badge} ${c.bold(def.title)} ${c.dim(`(${result.scenario})`)} — ${Math.round(result.durationMs)}ms`,
  );
  lines.push(`  Provider: ${providerTag}`);
  lines.push(`  Endpoint: ${result.endpoint}`);
  lines.push(
    `  Seed:     ${c.cyan(String(result.seed))} ${c.dim(`(reproduce: chargeproof run ${result.scenario} --seed ${result.seed})`)}`,
  );

  if (result.synthesizedFields.length > 0) {
    lines.push(
      `  ${c.dim("Data:")}     Real ${result.provider} event data with synthesized field(s): ${result.synthesizedFields.join(", ")}`,
    );
  }

  if (options.warnings && options.warnings.length > 0) {
    lines.push("");
    for (const warning of options.warnings) {
      lines.push(`  ${c.yellow("WARN")} ${warning}`);
    }
  }

  const hasSynthetic = result.delivery.attempts.some((attempt) => attempt.synthetic === true);
  if (hasSynthetic) {
    const modeLabel = result.provider === "paddle" ? "Paddle Sandbox" : "Stripe test-mode";
    lines.push(
      `  ${c.yellow("NOTE")} This scenario uses synthetic unmapped event types (all other scenarios use real ${modeLabel} events only).`,
    );
  }

  lines.push("");
  lines.push(c.bold("  Webhook Deliveries:"));
  for (const attempt of result.delivery.attempts) {
    const mark = attempt.passedExpectations ? c.green("✓") : c.red("✗");
    const statusText =
      attempt.status !== null
        ? `HTTP ${attempt.status}`
        : `ERR (${attempt.error ?? "request failed"})`;
    const syntheticBadge = attempt.synthetic ? ` ${c.yellow("[synthetic]")}` : "";
    lines.push(
      `    ${mark} ${attempt.label}${syntheticBadge} ${c.dim(`[${attempt.eventId}]`)} -> ${statusText} in ${Math.round(attempt.latencyMs)}ms`,
    );
  }

  if (result.assertions.length > 0) {
    lines.push("");
    lines.push(c.bold("  Database Assertions:"));
    for (const assertion of result.assertions) {
      const mark = assertion.passed ? c.green("✓") : c.red("✗");
      const meta = c.dim(
        `(${assertion.attempts} poll${assertion.attempts === 1 ? "" : "s"}, ${Math.round(assertion.elapsedMs)}ms)`,
      );
      lines.push(`    ${mark} ${assertion.name} ${meta}`);
    }
  }

  if (result.failures.length > 0) {
    lines.push("");
    lines.push(c.bold(c.red("  Failures:")));
    for (const failure of result.failures) {
      const formatted = formatFailureReport(failure)
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n");
      lines.push(formatted);
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Formats a compact per-scenario suite summary table with colorized PASS/FAIL badges,
 * human-labeled expected vs actual failure diffs, and suggested fixes.
 */
export function formatTerminalSuiteSummary(
  suite: TestSuiteResult,
  options: TerminalReportOptions = {},
): string {
  const c = makePalette(shouldUseColor(options.color));
  const lines: string[] = [];

  lines.push(
    c.bold(
      `Suite Summary (${suite.provider} · ${suite.mode} · ${Math.round(suite.durationMs)}ms)`,
    ),
  );

  for (const sc of suite.scenarios) {
    const mark = sc.passed ? c.green("✓") : c.red("✗");
    const badge = sc.passed ? c.green("PASS") : c.red("FAIL");
    const nameCol = sc.scenario.padEnd(19);
    const msCol = `${Math.round(sc.durationMs)}ms`.padStart(6);
    const isSynthetic = sc.delivery.attempts.some((a) => a.synthetic === true);
    const synthTag = isSynthetic ? ` ${c.yellow("[synthetic]")}` : "";

    if (sc.passed) {
      const passedCount = sc.assertions.filter((a) => a.passed).length;
      const totalCount = sc.assertions.length;
      const detail =
        totalCount > 0
          ? c.dim(`${passedCount}/${totalCount} assertion${totalCount === 1 ? "" : "s"}`)
          : c.dim(`${sc.delivery.attempts.length} deliveries`);
      lines.push(`  ${mark} ${nameCol} ${badge}  ${c.dim(msCol)}  ${detail}${synthTag}`);
    } else {
      const first = sc.failures[0];
      let detail = "failed";
      let fix: string | null = null;
      if (first) {
        if (first.kind === "assertion") {
          const labels = first.idLabels ?? sc.idLabels;
          const expectedText = JSON.stringify(annotateIdsInValue(first.expected, labels));
          const actualText = JSON.stringify(annotateIdsInValue(first.actual, labels));
          detail = `expected ${expectedText}, actual ${actualText}`;
        } else {
          detail = `${first.label}: ${first.actual}`;
        }
        fix = first.suggestedFix;
      }
      lines.push(`  ${mark} ${c.bold(nameCol)} ${badge}  ${c.dim(msCol)}  ${c.red(detail)}${synthTag}`);
      if (fix) {
        lines.push(`      ${c.dim(`Fix: ${fix}`)}`);
      }
    }
  }

  return `${lines.join("\n")}\n`;
}
