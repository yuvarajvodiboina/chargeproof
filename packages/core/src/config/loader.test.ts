import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig, resolveDatabaseConnection, resolveWebhookSecret } from "./loader.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-cfg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("loadConfig", () => {
  it("validates .chargeproof.json and resolves relative paths against the config directory", () => {
    const dir = createTempDir();
    const configPath = path.join(dir, ".chargeproof.json");

    writeFileSync(
      configPath,
      JSON.stringify({
        endpoint: "http://localhost:3000/api/webhooks/fixed",
        webhookSecretEnv: "STRIPE_WEBHOOK_SECRET",
        database: {
          dialect: "sqlite",
          path: "./data/demo.sqlite",
        },
        reset: {
          kind: "sql-file",
          path: "./db/reset.sql",
        },
        scenarios: {
          "duplicate-storm": {
            assertions: [
              {
                name: "one credit",
                query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
                expect: { n: 1 },
              },
            ],
          },
        },
      }),
      "utf8",
    );

    const loaded = loadConfig(configPath);
    expect(loaded.config.latencyBudgetMs).toBe(5000);
    expect(loaded.config.settleTimeoutMs).toBe(3000);
    expect(loaded.config.pollIntervalMs).toBe(100);
    expect(loaded.config.recordingsDir).toBe(path.join(dir, ".chargeproof/recordings"));
    expect(loaded.config.reset).toEqual({
      kind: "sql-file",
      path: path.join(dir, "db/reset.sql"),
    });

    const dbConn = resolveDatabaseConnection(loaded.config, loaded.baseDir);
    expect(dbConn).toEqual({
      dialect: "sqlite",
      dbPath: path.join(dir, "data/demo.sqlite"),
    });

    expect(
      resolveWebhookSecret(loaded.config, { STRIPE_WEBHOOK_SECRET: "whsec_test_abc" }),
    ).toBe("whsec_test_abc");
  });

  it("rejects raw webhook secrets accidentally pasted into webhookSecretEnv", () => {
    const dir = createTempDir();
    const configPath = path.join(dir, ".chargeproof.json");

    writeFileSync(
      configPath,
      JSON.stringify({
        endpoint: "http://localhost:3000/api/webhooks",
        webhookSecretEnv: "whsec_do_not_commit_this",
        database: { dialect: "sqlite", path: "./demo.sqlite" },
      }),
      "utf8",
    );

    expect(() => loadConfig(configPath)).toThrow(/environment variable name/i);
  });
});
