#!/usr/bin/env node
import { parseArgs } from "node:util";
import { SCENARIO_NAMES } from "@chargeproof/core";
import { getCliVersion } from "./version.js";

function renderHelp(version: string): string {
  return `chargeproof v${version}
Prove your Stripe webhooks survive production before your customers find out they don't.

Usage:
  chargeproof record <scenario>   Record real Stripe test-mode events
  chargeproof run <scenario>      Replay a scenario against localhost and assert DB state
  chargeproof test                Run all configured scenarios in headless CI mode

Scenarios:
  ${SCENARIO_NAMES.join(", ")}

Options:
  -v, --version                   Show version
  -h, --help                      Show help
`;
}

function main(): void {
  const version = getCliVersion();
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      version: { type: "boolean", short: "v", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: false,
  });

  if (values.version) {
    process.stdout.write(`${version}\n`);
    return;
  }

  process.stdout.write(renderHelp(version));
}

main();
