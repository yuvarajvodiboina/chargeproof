import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config/loader.js";
import {
  EXIT_ASSERTION_FAILURE,
  EXIT_INFRA_ERROR,
  EXIT_PASS,
  runTestSuite,
} from "./suite.js";

const tempDirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function startSimpleEchoServer(): Promise<string> {
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ received: true }));
    });
  });
  servers.push(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as AddressInfo;
  return `http://127.0.0.1:${addr.port}/webhook`;
}

function writeTestConfig(input: {
  dir: string;
  endpoint: string;
  expectCount: number;
}): string {
  const cfgPath = path.join(input.dir, ".chargeproof.json");
  const dbPath = path.join(input.dir, "suite.sqlite");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      provider: "paddle",
      endpoint: input.endpoint,
      webhookSecretEnv: "TEST_SUITE_SECRET",
      database: { dialect: "sqlite", path: dbPath },
      reset: {
        kind: "sql",
        statements: [
          "CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY)",
          "DELETE FROM items",
        ],
      },
      settleTimeoutMs: 120,
      pollIntervalMs: 30,
      scenarios: {
        "unknown-events": {
          enabled: true,
          assertions: [
            {
              name: "row count check",
              query: "SELECT count(*) AS n FROM items",
              expect: { n: input.expectCount },
            },
          ],
        },
      },
    }),
    "utf8",
  );
  return cfgPath;
}

describe("runTestSuite exit codes", () => {
  it("returns exit code 0 when all enabled scenarios pass", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-suite-pass-"));
    tempDirs.push(dir);
    const endpoint = await startSimpleEchoServer();
    const cfgPath = writeTestConfig({ dir, endpoint, expectCount: 0 });

    const suite = await runTestSuite({
      loaded: loadConfig(cfgPath),
      mockPort: 0,
      seed: 42,
      env: { ...process.env, NODE_ENV: "test", TEST_SUITE_SECRET: "pdl_ntfset_suite_test_123" },
    });

    expect(suite.passed).toBe(true);
    expect(suite.exitCode).toBe(EXIT_PASS);
    expect(suite.passedScenarios).toBe(1);
    expect(suite.scenarios[0]!.delivery.attempts[0]!.signedTimestamp).toBeGreaterThan(0);
  });

  it("returns exit code 1 on assertion failures", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-suite-fail-"));
    tempDirs.push(dir);
    const endpoint = await startSimpleEchoServer();
    const cfgPath = writeTestConfig({ dir, endpoint, expectCount: 99 });

    const suite = await runTestSuite({
      loaded: loadConfig(cfgPath),
      mockPort: 0,
      seed: 42,
      env: { ...process.env, NODE_ENV: "test", TEST_SUITE_SECRET: "pdl_ntfset_suite_test_123" },
    });

    expect(suite.passed).toBe(false);
    expect(suite.exitCode).toBe(EXIT_ASSERTION_FAILURE);
    expect(suite.failedScenarios).toBe(1);
  });

  it("returns exit code 2 when target endpoint is unreachable (infrastructure failure)", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-suite-infra-"));
    tempDirs.push(dir);
    // Reserve and immediately close a port so TCP connection is guaranteed refused.
    const srv = http.createServer();
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const deadPort = (srv.address() as AddressInfo).port;
    await new Promise<void>((resolve) => srv.close(() => resolve()));

    const cfgPath = writeTestConfig({
      dir,
      endpoint: `http://127.0.0.1:${deadPort}/webhook`,
      expectCount: 0,
    });

    const suite = await runTestSuite({
      loaded: loadConfig(cfgPath),
      mockPort: 0,
      seed: 42,
      env: { ...process.env, NODE_ENV: "test", TEST_SUITE_SECRET: "pdl_ntfset_suite_test_123" },
    });

    expect(suite.passed).toBe(false);
    expect(suite.exitCode).toBe(EXIT_INFRA_ERROR);
  });
});
