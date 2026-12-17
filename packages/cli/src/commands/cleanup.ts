import { parseArgs } from "node:util";
import * as p from "@clack/prompts";
import {
  deleteChargeproofTestClocks,
  listChargeproofTestClocks,
} from "@chargeproof/core";
import { loadLocalEnv } from "../env.js";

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

export async function runCleanupCommand(argv: string[]): Promise<number> {
  loadLocalEnv();

  const { values } = parseArgs({
    args: argv,
    options: {
      run: { type: "string", short: "r" },
      all: { type: "boolean", default: false },
      yes: { type: "boolean", short: "y", default: false },
      "key-env": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: false,
    strict: true,
  });

  if (values.help) {
    process.stdout.write(
      `Usage: chargeproof cleanup (--run <id> | --all) [options]\n\n` +
        `Deletes Chargeproof Stripe Test Clocks (named chargeproof-<run_id>*) and their attached test objects.\n\n` +
        `Options:\n` +
        `  -r, --run <id>         Delete test clocks for a specific Chargeproof run ID\n` +
        `  --all                  Delete ALL test clocks prefixed with "chargeproof-"\n` +
        `  -y, --yes              Skip confirmation prompt\n` +
        `  --key-env <ENV_VAR>    Environment variable containing sk_test_ / rk_test_ key\n`,
    );
    return 0;
  }

  if ((!values.run && !values.all) || (values.run && values.all)) {
    process.stderr.write(
      `Error: specify either --run <id> or --all (not both).\nRun "chargeproof cleanup --help" for usage.\n`,
    );
    return 1;
  }

  const { key } = resolveStripeTestKey(values["key-env"]);

  try {
    const clocks = await listChargeproofTestClocks({
      stripeKey: key,
      runId: values.run,
    });

    if (clocks.length === 0) {
      process.stdout.write(
        values.run
          ? `No Chargeproof test clocks found for run "${values.run}".\n`
          : `No Chargeproof test clocks found (prefix "chargeproof-").\n`,
      );
      return 0;
    }

    process.stdout.write(`Found ${clocks.length} Chargeproof test clock(s):\n`);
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
      `Deleted ${result.deletedIds.length}/${clocks.length} test clock(s).\n`,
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
