import path from "node:path";
import { parseArgs } from "node:util";
import * as p from "@clack/prompts";
import {
  DEFAULT_PROVIDER,
  getProviderAdapter,
  getScenarioDefinition,
  loadConfig,
  PROVIDER_NAMES,
  SCENARIO_NAMES,
  type ProviderName,
  type ScenarioName,
} from "@chargeproof/core";
import { loadLocalEnv } from "../env.js";

function isScenarioName(value: string): value is ScenarioName {
  return (SCENARIO_NAMES as readonly string[]).includes(value);
}

function isProviderName(value: string): value is ProviderName {
  return (PROVIDER_NAMES as readonly string[]).includes(value);
}

function isInteractive(): boolean {
  return Boolean(process.stdout.isTTY && process.stdin.isTTY && process.env["CI"] !== "true");
}

function resolveProviderApiKey(
  provider: ProviderName,
  keyEnvOverride?: string,
): { key: string | undefined; envName: string } {
  if (keyEnvOverride) {
    return { key: process.env[keyEnvOverride], envName: keyEnvOverride };
  }
  const adapter = getProviderAdapter(provider);
  for (const envName of adapter.apiKeyEnvDefaults) {
    if (process.env[envName]) {
      return { key: process.env[envName], envName };
    }
  }
  return {
    key: undefined,
    envName: adapter.apiKeyEnvDefaults[0] ?? "PADDLE_SANDBOX_API_KEY",
  };
}

function renderRecordHelp(): string {
  return (
    `Usage: chargeproof record <scenario> [options]\n\n` +
    `Scenarios:\n  ${SCENARIO_NAMES.join(", ")}\n\n` +
    `Providers:\n  paddle (default, primary), stripe (experimental)\n\n` +
    `Options:\n` +
    `  -p, --provider <name>        Provider adapter: paddle | stripe (default: from config or paddle)\n` +
    `  -c, --config <path>          Path to .chargeproof.json (optional)\n` +
    `  -o, --out <dir>              Output directory for recordings (default: .chargeproof/recordings)\n` +
    `  --from <scenario>            Derive tampered-signature / replay-attack from an existing recording\n` +
    `  --subscription <sub_id>      Existing Paddle subscription ID (optional for duplicate-storm)\n` +
    `  --subscription-a <sub_id>    Active automatic Paddle subscription A for dunning (reusable)\n` +
    `  --subscription-b <sub_id>    Active automatic Paddle subscription B for dunning (canceled for real)\n` +
    `  -s, --seed <seed>            Seed for synthetic unknown-events generation\n` +
    `  --cleanup                    Clean up temporary sandbox objects after capturing snapshots\n` +
    `  --key-env <ENV_VAR>          Environment variable containing sandbox/test API key\n`
  );
}

export async function runRecordCommand(argv: string[]): Promise<number> {
  loadLocalEnv();

  let values: {
    provider?: string;
    config?: string;
    out?: string;
    from?: string;
    seed?: string;
    subscription?: string;
    "subscription-a"?: string;
    "subscription-b"?: string;
    cleanup: boolean;
    "key-env"?: string;
    help: boolean;
  };
  let positionals: string[];

  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        provider: { type: "string", short: "p" },
        config: { type: "string", short: "c" },
        out: { type: "string", short: "o" },
        from: { type: "string" },
        seed: { type: "string", short: "s" },
        subscription: { type: "string" },
        "subscription-a": { type: "string" },
        "subscription-b": { type: "string" },
        cleanup: { type: "boolean", default: false },
        "key-env": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (error) {
    process.stderr.write(
      `Error: ${error instanceof Error ? error.message : String(error)}\n\n${renderRecordHelp()}`,
    );
    return 1;
  }

  if (values.help) {
    process.stdout.write(renderRecordHelp());
    return 0;
  }

  let scenarioArg = positionals[0];

  if (!scenarioArg) {
    if (!isInteractive()) {
      process.stderr.write(
        `Error: missing scenario name. Usage: chargeproof record <scenario>\n` +
          `Available scenarios: ${SCENARIO_NAMES.join(", ")}\n`,
      );
      return 1;
    }

    p.intro("Chargeproof Record");
    const picked = await p.select({
      message: "Choose a chaos scenario to record:",
      options: SCENARIO_NAMES.map((name) => {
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
  let configProvider: ProviderName | undefined;

  if (values.config) {
    try {
      const loaded = loadConfig(values.config);
      configProvider = loaded.config.provider;
      if (!values.out) recordingsDir = loaded.config.recordingsDir;
    } catch (error) {
      process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  } else {
    try {
      const loaded = loadConfig();
      configProvider = loaded.config.provider;
      if (!values.out) recordingsDir = loaded.config.recordingsDir;
    } catch {
      // No .chargeproof.json yet; fall back to defaults.
    }
  }

  const providerArg = values.provider ?? configProvider ?? DEFAULT_PROVIDER;
  if (!isProviderName(providerArg)) {
    process.stderr.write(
      `Error: unknown provider "${providerArg}". Valid providers: ${PROVIDER_NAMES.join(", ")}\n`,
    );
    return 1;
  }

  const adapter = getProviderAdapter(providerArg);
  const { key, envName } = resolveProviderApiKey(providerArg, values["key-env"]);
  const interactive = isInteractive();
  const spinner = interactive ? p.spinner() : null;

  const providerLabel =
    adapter.status === "experimental" ? `${adapter.name} [experimental]` : adapter.name;

  if (interactive) {
    spinner?.start(
      `Recording "${scenarioArg}" via ${providerLabel} (API v${adapter.pinnedApiVersion}, key env ${envName})...`,
    );
  } else {
    process.stdout.write(
      `Recording "${scenarioArg}" via ${providerLabel} (API v${adapter.pinnedApiVersion})...\n`,
    );
  }

  try {
    const result = await adapter.recordScenario({
      scenario: scenarioArg,
      apiKey: key,
      recordingsDir,
      sourceScenario: values.from,
      subscriptionId: values.subscription,
      subscriptionAId: values["subscription-a"],
      subscriptionBId: values["subscription-b"],
      seed: values.seed,
      cleanup: values.cleanup,
      onProgress: (msg) => {
        if (spinner) {
          spinner.message(msg);
        } else {
          process.stdout.write(`  ${msg}\n`);
        }
      },
    });

    spinner?.stop(`Recorded ${result.recording.events.length} event(s).`);

    const snapshotCount = Object.keys(result.recording.snapshots).length;
    const summaryLines = [
      "",
      `Saved recording: ${result.filePath ?? "(in-memory)"}`,
      `  Provider:           ${providerLabel}`,
      `  Run ID:             ${result.runId}`,
      `  API Version:        ${result.recording.apiVersion}`,
      `  Events captured:    ${result.recording.events.length}${result.recording.metadata.synthetic ? " [synthetic]" : ""}`,
      `  Object snapshots:   ${snapshotCount} (unexpanded, keyed by object ID)`,
    ];

    if (result.recording.metadata.collectionMode) {
      summaryLines.push(`  Collection mode:    ${result.recording.metadata.collectionMode}`);
    }

    if (result.recording.metadata.synthesizedFields.length > 0) {
      summaryLines.push(
        `  Synthesized fields: ${result.recording.metadata.synthesizedFields.join(", ")} (real event data with synthesized notification_id)`,
      );
    }

    if (result.derivedFrom) {
      summaryLines.push(
        `  Derived from:       ${result.derivedFrom} (0 new provider API objects created)`,
      );
    }

    process.stdout.write(`${summaryLines.join("\n")}\n`);

    if (result.cleanedUp) {
      process.stdout.write(
        `\nCleanup completed for run ${result.runId}.\n` +
          `Note: cleaned-up objects can no longer be re-fetched live, which is why Chargeproof stored final object snapshots in the recording for offline CI replay.\n`,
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
