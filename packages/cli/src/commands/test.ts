import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  EXIT_INFRA_ERROR,
  formatGitHubStepSummary,
  formatHtmlReport,
  formatJsonReport,
  formatJunitXml,
  formatTerminalReport,
  formatTerminalSuiteSummary,
  loadConfig,
  runTestSuite,
} from "@chargeproof/core";
import { loadLocalEnv } from "../env.js";

function renderTestHelp(): string {
  return `Usage: chargeproof test [options]

Runs every enabled scenario in .chargeproof.json in headless CI mode (offline by default).

Options:
  -c, --config <path>     Path to .chargeproof.json (default: ./.chargeproof.json)
  -e, --endpoint <url>    Override webhook endpoint URL
  -s, --seed <seed>       Deterministic PRNG seed applied across all scenarios
  --live                  Opt into live sandbox API calls instead of the offline snapshot mock
  --compact               Print concise suite summary table and failure diagnostics only
  --json                  Output machine-readable JSON report to stdout
  --html <path>           Write a self-contained static HTML report to <path>
  --junit <path>          Write a JUnit XML report to <path>
  --verbose               Print diagnostic details (e.g. stripped live-key env var names) to stderr
  -h, --help              Show help

Exit codes:
  0   All configured scenarios passed
  1   One or more assertion or delivery status/latency failures
  2   Configuration, recording, database setup, app startup, or infrastructure error

GitHub Actions:
  When GITHUB_STEP_SUMMARY is set, a Markdown summary table is appended automatically.
`;
}

function writeOutputFile(filePath: string, content: string): string {
  const resolved = path.resolve(filePath);
  mkdirSync(path.dirname(resolved), { recursive: true });
  writeFileSync(resolved, content, "utf8");
  return resolved;
}

export async function runTestCommand(argv: string[]): Promise<number> {
  loadLocalEnv();

  let values: {
    config?: string;
    endpoint?: string;
    seed?: string;
    live: boolean;
    compact: boolean;
    json: boolean;
    html?: string;
    junit?: string;
    verbose: boolean;
    help: boolean;
  };

  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        config: { type: "string", short: "c" },
        endpoint: { type: "string", short: "e" },
        seed: { type: "string", short: "s" },
        live: { type: "boolean", default: false },
        compact: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        html: { type: "string" },
        junit: { type: "string" },
        verbose: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
    values = parsed.values;
  } catch (error) {
    process.stderr.write(
      `Error: ${error instanceof Error ? error.message : String(error)}\n\n${renderTestHelp()}`,
    );
    return EXIT_INFRA_ERROR;
  }

  if (values.help) {
    process.stdout.write(renderTestHelp());
    return 0;
  }

  try {
    const loaded = loadConfig(values.config);
    const suite = await runTestSuite({
      loaded,
      endpoint: values.endpoint,
      seed: values.seed,
      live: values.live,
      onEnvStripped: values.verbose
        ? (names) => {
            process.stderr.write(
              `Stripped live/sensitive env var(s) from child app process: ${names.join(", ")}\n`,
            );
          }
        : undefined,
    });

    if (values.html) {
      writeOutputFile(values.html, formatHtmlReport(suite));
    }

    if (values.junit) {
      writeOutputFile(values.junit, formatJunitXml(suite));
    }

    const stepSummaryPath = process.env["GITHUB_STEP_SUMMARY"]?.trim();
    if (stepSummaryPath) {
      mkdirSync(path.dirname(path.resolve(stepSummaryPath)), { recursive: true });
      appendFileSync(stepSummaryPath, `${formatGitHubStepSummary(suite)}\n`, "utf8");
    }

    if (values.json) {
      process.stdout.write(formatJsonReport(suite));
    } else {
      if (!values.compact) {
        for (const sc of suite.scenarios) {
          process.stdout.write(formatTerminalReport(sc));
          process.stdout.write("\n");
        }
      }

      if (suite.warnings.length > 0) {
        for (const w of suite.warnings) {
          process.stdout.write(`WARN ${w}\n`);
        }
        process.stdout.write("\n");
      }

      process.stdout.write(formatTerminalSuiteSummary(suite));
      process.stdout.write("\n");

      const verdict = suite.passed ? "PASS" : "FAIL";
      process.stdout.write(
        `${verdict} Chargeproof CI suite (${suite.passedScenarios}/${suite.totalScenarios} passed, ${Math.round(suite.durationMs)}ms, provider=${suite.provider}, mode=${suite.mode})\n`,
      );
      if (values.html) {
        process.stdout.write(`HTML report:  ${path.resolve(values.html)}\n`);
      }
      if (values.junit) {
        process.stdout.write(`JUnit report: ${path.resolve(values.junit)}\n`);
      }
    }

    return suite.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (values.json) {
      process.stdout.write(
        `${JSON.stringify({ passed: false, exitCode: EXIT_INFRA_ERROR, error: message }, null, 2)}\n`,
      );
    } else {
      process.stderr.write(`Error (exit ${EXIT_INFRA_ERROR}): ${message}\n`);
    }
    return EXIT_INFRA_ERROR;
  }
}
