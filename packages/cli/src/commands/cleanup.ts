import { parseArgs } from "node:util";
import * as p from "@clack/prompts";
import {
  DEFAULT_PROVIDER,
  deleteChargeproofNotificationSettings,
  deleteChargeproofTestClocks,
  getProviderAdapter,
  listChargeproofNotificationSettings,
  listChargeproofTestClocks,
  PROVIDER_NAMES,
  type ProviderName,
} from "@chargeproof/core";
import { loadLocalEnv } from "../env.js";

function isProviderName(value: string): value is ProviderName {
  return (PROVIDER_NAMES as readonly string[]).includes(value);
}

function isInteractive(): boolean {
  return Boolean(process.stdout.isTTY && process.stdin.isTTY && process.env["CI"] !== "true");
}

function resolveKey(provider: ProviderName, keyEnvOverride?: string): string | undefined {
  if (keyEnvOverride) {
    return process.env[keyEnvOverride];
  }
  const adapter = getProviderAdapter(provider);
  for (const envName of adapter.apiKeyEnvDefaults) {
    if (process.env[envName]) {
      return process.env[envName];
    }
  }
  return undefined;
}

function renderCleanupHelp(): string {
  return (
    `Usage: chargeproof cleanup (--run <id> | --all) [options]\n\n` +
    `Deletes Chargeproof temporary sandbox resources (Paddle simulation notification settings or Stripe Test Clocks).\n\n` +
    `Options:\n` +
    `  -p, --provider <name>  Provider: paddle (default) | stripe\n` +
    `  -r, --run <id>         Delete resources for a specific Chargeproof run ID\n` +
    `  --all                  Delete ALL resources prefixed with "chargeproof-"\n` +
    `  -y, --yes              Skip confirmation prompt\n` +
    `  --key-env <ENV_VAR>    Environment variable containing sandbox/test API key\n`
  );
}

export async function runCleanupCommand(argv: string[]): Promise<number> {
  loadLocalEnv();

  let values: {
    provider?: string;
    run?: string;
    all: boolean;
    yes: boolean;
    "key-env"?: string;
    help: boolean;
  };

  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        provider: { type: "string", short: "p" },
        run: { type: "string", short: "r" },
        all: { type: "boolean", default: false },
        yes: { type: "boolean", short: "y", default: false },
        "key-env": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
    values = parsed.values;
  } catch (error) {
    process.stderr.write(
      `Error: ${error instanceof Error ? error.message : String(error)}\n\n${renderCleanupHelp()}`,
    );
    return 1;
  }

  if (values.help) {
    process.stdout.write(renderCleanupHelp());
    return 0;
  }

  if ((!values.run && !values.all) || (values.run && values.all)) {
    process.stderr.write(
      `Error: specify either --run <id> or --all (not both).\nRun "chargeproof cleanup --help" for usage.\n`,
    );
    return 1;
  }

  const providerArg = values.provider ?? DEFAULT_PROVIDER;
  if (!isProviderName(providerArg)) {
    process.stderr.write(
      `Error: unknown provider "${providerArg}". Valid providers: ${PROVIDER_NAMES.join(", ")}\n`,
    );
    return 1;
  }

  const key = resolveKey(providerArg, values["key-env"]);

  try {
    if (providerArg === "paddle") {
      const settings = await listChargeproofNotificationSettings({
        apiKey: key,
        runId: values.run,
      });

      if (settings.length === 0) {
        process.stdout.write(
          values.run
            ? `No Chargeproof Paddle notification settings found for run "${values.run}".\n`
            : `No Chargeproof Paddle notification settings found (prefix "chargeproof-").\n`,
        );
        return 0;
      }

      process.stdout.write(`Found ${settings.length} Chargeproof Paddle notification setting(s):\n`);
      for (const s of settings) {
        process.stdout.write(`  - ${s.id}  ${s.description}  (${s.destination})\n`);
      }

      if (!values.yes) {
        if (!isInteractive()) {
          process.stderr.write(
            `Refusing to delete ${settings.length} notification setting(s) in non-interactive mode without --yes.\n`,
          );
          return 1;
        }
        const confirmed = await p.confirm({
          message: `Delete ${settings.length} Paddle sandbox notification setting(s)?`,
          initialValue: false,
        });
        if (p.isCancel(confirmed) || !confirmed) {
          p.cancel("Cleanup cancelled.");
          return 1;
        }
      }

      const res = await deleteChargeproofNotificationSettings({
        apiKey: key,
        settingIds: settings.map((s) => s.id),
      });
      process.stdout.write(
        `Deleted ${res.deletedIds.length}/${settings.length} Paddle notification setting(s).\n`,
      );
      if (res.errors.length > 0) {
        for (const err of res.errors) {
          process.stderr.write(`  Error deleting ${err.id}: ${err.message}\n`);
        }
        return 1;
      }
      return 0;
    }

    // Stripe cleanup (experimental)
    const clocks = await listChargeproofTestClocks({
      stripeKey: key,
      runId: values.run,
    });

    if (clocks.length === 0) {
      process.stdout.write(
        values.run
          ? `No Chargeproof Stripe test clocks found for run "${values.run}".\n`
          : `No Chargeproof Stripe test clocks found (prefix "chargeproof-").\n`,
      );
      return 0;
    }

    process.stdout.write(`Found ${clocks.length} Chargeproof Stripe test clock(s):\n`);
    for (const clock of clocks) {
      process.stdout.write(`  - ${clock.id}  ${clock.name}  (status: ${clock.status})\n`);
    }

    if (!values.yes) {
      if (!isInteractive()) {
        process.stderr.write(
          `Refusing to delete ${clocks.length} test clock(s) in non-interactive mode without --yes.\n`,
        );
        return 1;
      }

      const confirmed = await p.confirm({
        message: `Delete ${clocks.length} Stripe test clock(s) and all attached customers/subscriptions?`,
        initialValue: false,
      });

      if (p.isCancel(confirmed) || !confirmed) {
        p.cancel("Cleanup cancelled.");
        return 1;
      }
    }

    const result = await deleteChargeproofTestClocks({
      stripeKey: key,
      clockIds: clocks.map((c) => c.id),
    });

    process.stdout.write(
      `Deleted ${result.deletedIds.length}/${clocks.length} Stripe test clock(s).\n`,
    );

    if (result.errors.length > 0) {
      for (const err of result.errors) {
        process.stderr.write(`  Error deleting ${err.id}: ${err.message}\n`);
      }
      return 1;
    }

    return 0;
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
