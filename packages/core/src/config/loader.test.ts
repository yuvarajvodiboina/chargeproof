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

  it("accepts a valid Paddle checkoutPriceId and rejects non-pri_ values", () => {
    const dir = createTempDir();
    const validPath = path.join(dir, "valid.chargeproof.json");
    writeFileSync(
      validPath,
      JSON.stringify({
        provider: "paddle",
        endpoint: "http://localhost:3000/api/webhooks/fixed",
        webhookSecretEnv: "PADDLE_WEBHOOK_SECRET",
        checkoutPriceId: "pri_01ma53exq6kftwt02bkx3a3nj5",
        database: { dialect: "sqlite", path: "./demo.sqlite" },
      }),
      "utf8",
    );
    expect(loadConfig(validPath).config.checkoutPriceId).toBe("pri_01ma53exq6kftwt02bkx3a3nj5");

    const invalidPath = path.join(dir, "invalid.chargeproof.json");
    writeFileSync(
      invalidPath,
      JSON.stringify({
        provider: "paddle",
        endpoint: "http://localhost:3000/api/webhooks/fixed",
        webhookSecretEnv: "PADDLE_WEBHOOK_SECRET",
        checkoutPriceId: "price_not_paddle",
        database: { dialect: "sqlite", path: "./demo.sqlite" },
      }),
      "utf8",
    );
    expect(() => loadConfig(invalidPath)).toThrow(/pri_/i);
  });
});
