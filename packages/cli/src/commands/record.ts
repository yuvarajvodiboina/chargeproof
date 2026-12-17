import path from "node:path";
import { parseArgs } from "node:util";
import * as p from "@clack/prompts";
import { config as loadDotenv } from "dotenv";
import {
  getScenarioDefinition,
  loadConfig,
  PINNED_STRIPE_API_VERSION,
  recordScenario,
  SCENARIO_NAMES,
  type ScenarioName,
} from "@chargeproof/core";

const RECORDABLE_SCENARIOS = SCENARIO_NAMES.filter(
  (name) => getScenarioDefinition(name).requiresRecording,
);

function isScenarioName(value: string): value is ScenarioName {
  return (SCENARIO_NAMES as readonly string[]).includes(value);
}

function isInteractive(): boolean {
  return Boolean(process.stdout.isTTY && process.stdin.isTTY && process.env["CI"] !== "true");
}

function resolveStripeTestKey(keyEnvOverride?: string): { key: string | undefined; envName: string } {
  if (keyEnvOverride) {
    return { key: process.env[keyEnvOverride], envName: keyEnvOverride };
  }
  if (process.env["STRIPE_TEST_KEY"]) {
    return { key: process.env["STRIPE_TEST_KEY"], envName: "STRIPE_TEST_KEY" };
  }
  return { key: process.env["STRIPE_SECRET_KEY"], envName: "STRIPE_SECRET_KEY" };
}

export async function runRecordCommand(argv: string[]): Promise<number> {
  loadDotenv({ quiet: true });

  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      config: { type: "string", short: "c" },
      out: { type: "string", short: "o" },
      cleanup: { type: "boolean", default: false },
      "key-env": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  if (values.help) {
    process.stdout.write(
      `Usage: chargeproof record <scenario> [options]\n\n` +
        `Recordable scenarios:\n  ${RECORDABLE_SCENARIOS.join(", ")}\n\n` +
        `Options:\n` +
        `  -c, --config <path>    Path to .chargeproof.json (optional)\n` +
        `  -o, --out <dir>        Output directory for recordings (default: .chargeproof/recordings)\n` +
        `  --cleanup              Delete created Stripe test clocks/customers after capturing snapshots\n` +
        `  --key-env <ENV_VAR>    Environment variable containing sk_test_ / rk_test_ key\n`,
    );
    return 0;
  }

  let scenarioArg = positionals[0];

  if (!scenarioArg) {
    if (!isInteractive()) {
      process.stderr.write(
        `Error: missing scenario name. Usage: chargeproof record <scenario>\n` +
          `Available scenarios: ${RECORDABLE_SCENARIOS.join(", ")}\n`,
      );
      return 1;
    }

    p.intro("Chargeproof Record (Stripe Test Mode)");
    const picked = await p.select({
      message: "Choose a chaos scenario to record in Stripe test mode:",
      options: RECORDABLE_SCENARIOS.map((name) => {
        const def = getScenarioDefinition(name);
        return { value: name, label: def.title, hint: def.description };
      }),
    });

    if (p.isCancel(picked)) {
      p.cancel("Recording cancelled.");
      return 1;
    }
    scenarioArg = String(picked);
  }

  if (!isScenarioName(scenarioArg)) {
    process.stderr.write(
      `Error: unknown scenario "${scenarioArg}". Valid scenarios: ${SCENARIO_NAMES.join(", ")}\n`,
    );
    return 1;
  }

  let recordingsDir = path.resolve(values.out ?? ".chargeproof/recordings");
  if (!values.out && values.config) {
    const loaded = loadConfig(values.config);
    recordingsDir = loaded.config.recordingsDir;
  } else if (!values.out) {
    try {
      const loaded = loadConfig();
      recordingsDir = loaded.config.recordingsDir;
    } catch {
      // No .chargeproof.json yet; fall back to default .chargeproof/recordings.
    }
  }

  const { key, envName } = resolveStripeTestKey(values["key-env"]);
  const interactive = isInteractive();
  const spinner = interactive ? p.spinner() : null;

  if (interactive) {
    spinner?.start(
      `Recording "${scenarioArg}" using ${envName} (Stripe API ${PINNED_STRIPE_API_VERSION})...`,
    );
  } else {
    process.stdout.write(
      `Recording "${scenarioArg}" using ${envName} (Stripe API ${PINNED_STRIPE_API_VERSION})...\n`,
    );
  }

  try {
    const result = await recordScenario({
      scenario: scenarioArg,
      stripeKey: key,
      recordingsDir,
      cleanup: values.cleanup,
      onProgress: (msg) => {
        if (spinner) {
          spinner.message(msg);
        } else {
          process.stdout.write(`  ${msg}\n`);
        }
      },
    });

    spinner?.stop(`Recorded ${result.recording.events.length} real Stripe event(s).`);

    const snapshotCount = Object.keys(result.recording.snapshots).length;
    process.stdout.write(
      [
        "",
        `Saved recording: ${result.filePath ?? "(in-memory)"}`,
        `  Run ID:           ${result.runId}`,
        `  Stripe API:       ${result.recording.stripeApiVersion}`,
        `  Events captured:  ${result.recording.events.length}`,
        `  Object snapshots: ${snapshotCount} (unexpanded, keyed by object ID)`,
      ].join("\n") + "\n",
    );

    if (result.cleanedUp) {
      process.stdout.write(
        `\nCleanup completed: Stripe test clock(s) and customer objects created for run ${result.runId} were deleted.\n` +
          `Note: cleaned-up objects can no longer be re-fetched live from api.stripe.com, which is why Chargeproof stored final object snapshots in the recording for offline CI replay.\n`,
      );
    }

    if (result.warnings.length > 0) {
      process.stdout.write("\nWarnings:\n");
      for (const warning of result.warnings) {
        process.stdout.write(`  WARN: ${warning}\n`);
      }
    }

    return 0;
  } catch (error) {
    spinner?.stop("Recording failed.");
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
