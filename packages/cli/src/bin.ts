#!/usr/bin/env node
import { installSqliteWarningFilter, PROVIDER_NAMES, SCENARIO_NAMES } from "@chargeproof/core";
import { runCleanupCommand } from "./commands/cleanup.js";
import { runRecordCommand } from "./commands/record.js";
import { runReplayCommand } from "./commands/run.js";
import { getCliVersion } from "./version.js";

// Suppress ONLY Node's SQLite ExperimentalWarning before any SQLite usage.
installSqliteWarningFilter();

function renderHelp(version: string): string {
  return `chargeproof v${version}
Prove your billing webhooks survive production before your customers find out they don't.

Usage:
  chargeproof record <scenario>   Record real sandbox events and unexpanded snapshots
  chargeproof run <scenario>      Replay a scenario against localhost and assert DB state
  chargeproof cleanup             Delete temporary Chargeproof sandbox resources
  chargeproof test                Run all configured scenarios in headless CI mode

Providers:
  ${PROVIDER_NAMES.join(", ")} (default: paddle; stripe is experimental)

Scenarios:
  ${SCENARIO_NAMES.join(", ")}

Options:
  -v, --version                   Show version
  -h, --help                      Show help
`;
}

async function main(): Promise<void> {
  const version = getCliVersion();
  const args = process.argv.slice(2);
  const command = args[0];

  if (!command || command === "-h" || command === "--help") {
    process.stdout.write(renderHelp(version));
    return;
  }

  if (command === "-v" || command === "--version") {
    process.stdout.write(`${version}\n`);
    return;
  }

  if (command === "record") {
    process.exitCode = await runRecordCommand(args.slice(1));
    return;
  }

  if (command === "run") {
    process.exitCode = await runReplayCommand(args.slice(1));
    return;
  }

  if (command === "cleanup") {
    process.exitCode = await runCleanupCommand(args.slice(1));
    return;
  }

  if (command === "test") {
    process.stderr.write(
      `The "test" headless CI runner is scheduled for Phase 5. Use "chargeproof run <scenario>" for now.\n`,
    );
    process.exitCode = 1;
    return;
  }

  process.stderr.write(`Unknown command "${command}". Run "chargeproof --help" for usage.\n`);
  process.exitCode = 1;
}

void main();
