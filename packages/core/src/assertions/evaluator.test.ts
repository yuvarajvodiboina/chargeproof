import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { PoolConfig } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { formatFailureReport } from "./diagnostics.js";
import { loadBetterSqlite3, loadPg, MissingDriverError } from "./drivers.js";
import { evaluateAssertion } from "./evaluator.js";
import {
  createPostgresReadOnlyAdapter,
  POSTGRES_READ_ONLY_OPTIONS,
} from "./postgres.js";
import { createSqliteReadOnlyAdapter } from "./sqlite.js";

const tempDirs: string[] = [];

function createTempDbPath(fileName = "test.sqlite"): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-eval-"));
  tempDirs.push(dir);
  const dbPath = path.join(dir, fileName);
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE credits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id TEXT NOT NULL,
      amount INTEGER NOT NULL
    );
  `);
  db.close();
  return dbPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("read-only database adapters", () => {
  it("enforces SQLite read-only mode so assertion queries cannot mutate the database", async () => {
    const dbPath = createTempDbPath();
    const adapter = await createSqliteReadOnlyAdapter(dbPath);
    try {
      expect(adapter.isReadOnly).toBe(true);
      // RETURNING forces stmt.all() to execute the statement so SQLite's SQLITE_OPEN_READONLY enforces rejection.
      await expect(
        adapter.query(
          "INSERT INTO credits (customer_id, amount) VALUES ('cus_x', 50) RETURNING id",
        ),
      ).rejects.toThrow(/readonly/i);

      const rows = await adapter.query("SELECT count(*) AS n FROM credits");
      expect(rows).toEqual([{ n: 0 }]);
    } finally {
      await adapter.close();
    }
  });

  it("configures PostgreSQL pool with default_transaction_read_only=on and normalizes BIGINT count strings", async () => {
    let capturedConfig: PoolConfig | undefined;
    let capturedSql = "";
    let capturedValues: unknown[] | undefined;

    const adapter = await createPostgresReadOnlyAdapter(
      "postgres://user:pass@localhost:5432/app",
      (config) => {
        capturedConfig = config;
        return {
          async query(text: string, values?: unknown[]) {
            capturedSql = text;
            capturedValues = values;
            // node-postgres returns BIGINT COUNT(*) as a string.
            return { rows: [{ n: "1" }] };
          },
          async end() {
            return;
          },
        };
      },
    );

    try {
      expect(capturedConfig?.options).toBe(POSTGRES_READ_ONLY_OPTIONS);

      const result = await evaluateAssertion({
        scenario: "duplicate-storm",
        seed: 42,
        assertion: {
          name: "single credit row in postgres",
          query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
          expect: { n: 1 },
          mode: "eventually",
        },
        adapter,
        variableContext: { customer: { id: "cus_pg_1" } },
      });

      expect(result.passed).toBe(true);
      expect(capturedSql).toBe("SELECT count(*) AS n FROM credits WHERE customer_id = $1");
      expect(capturedValues).toEqual(["cus_pg_1"]);
    } finally {
      await adapter.close();
    }
  });

  it("throws a clear MissingDriverError with install instructions when optional peer drivers are absent", async () => {
    await expect(
      loadBetterSqlite3(async () => {
        throw new Error("Cannot find package 'better-sqlite3'");
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof MissingDriverError &&
        err.driver === "better-sqlite3" &&
        /pnpm add -D better-sqlite3/.test(err.message)
      );
    });

    await expect(
      loadPg(async () => {
        throw new Error("Cannot find package 'pg'");
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof MissingDriverError &&
        err.driver === "pg" &&
        /pnpm add -D pg/.test(err.message)
      );
    });
  });
});

describe("evaluateAssertion polling and diagnostics", () => {
  it("polls until an async handler finishes writing to SQLite before settleTimeoutMs", async () => {
    const dbPath = createTempDbPath();
    const adapter = await createSqliteReadOnlyAdapter(dbPath);

    // Simulate an async handler (e.g. Next.js after() or queue worker) writing 120ms later.
    const writerTimer = setTimeout(() => {
      const writer = new Database(dbPath);
      writer
        .prepare("INSERT INTO credits (customer_id, amount) VALUES (?, ?)")
        .run("cus_async_1", 100);
      writer.close();
    }, 120);

    try {
      const result = await evaluateAssertion({
        scenario: "duplicate-storm",
        seed: 777,
        assertion: {
          name: "async credit arrives within settle window",
          query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
          expect: { n: 1 },
          mode: "eventually",
          settleTimeoutMs: 1500,
          pollIntervalMs: 25,
        },
        adapter,
        variableContext: { customer: { id: "cus_async_1" } },
      });

      expect(result.passed).toBe(true);
      expect(result.attempts).toBeGreaterThan(1);
      expect(result.actual).toEqual([{ n: 1 }]);
    } finally {
      clearTimeout(writerTimer);
      await adapter.close();
    }
  });

  it("times out cleanly and reports expected vs actual, query, seed, and suggested fix", async () => {
    const dbPath = createTempDbPath();

    // Seed 5 duplicate rows as a buggy handler would.
    const writer = new Database(dbPath);
    const insert = writer.prepare(
      "INSERT INTO credits (customer_id, amount) VALUES (?, ?)",
    );
    for (let i = 0; i < 5; i++) {
      insert.run("cus_buggy_1", 100);
    }
    writer.close();

    const adapter = await createSqliteReadOnlyAdapter(dbPath);
    try {
      const result = await evaluateAssertion({
        scenario: "duplicate-storm",
        seed: 9001,
        assertion: {
          name: "exactly one credit row",
          query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
          expect: { n: 1 },
          mode: "eventually",
          settleTimeoutMs: 80,
          pollIntervalMs: 20,
        },
        adapter,
        variableContext: { customer: { id: "cus_buggy_1" } },
      });

      expect(result.passed).toBe(false);
      expect(result.failure).toBeDefined();
      expect(result.failure!.seed).toBe(9001);
      expect(result.failure!.expected).toEqual({ n: 1 });
      expect(result.failure!.actual).toEqual([{ n: 5 }]);
      expect(result.failure!.query).toContain("{{customer.id}}");
      expect(result.failure!.suggestedFix).toMatch(/UNIQUE constraint/i);

      const formatted = formatFailureReport(result.failure!);
      expect(formatted).toContain("Expected: {\"n\":1}");
      expect(formatted).toContain("Actual:   [{\"n\":5}]");
      expect(formatted).toContain("Query:    SELECT count(*) AS n FROM credits");
      expect(formatted).toContain("--seed 9001");
      expect(formatted).toContain("Fix:");
    } finally {
      await adapter.close();
    }
  });

  it("detects a delayed violating write during an invariant hold window", async () => {
    const dbPath = createTempDbPath();
    const adapter = await createSqliteReadOnlyAdapter(dbPath);

    // Delayed buggy write violates the "DB untouched" invariant 50ms later.
    const timer = setTimeout(() => {
      const writer = new Database(dbPath);
      writer
        .prepare("INSERT INTO credits (customer_id, amount) VALUES (?, ?)")
        .run("cus_tampered", 500);
      writer.close();
    }, 50);

    try {
      const result = await evaluateAssertion({
        scenario: "tampered-signature",
        seed: 314,
        assertion: {
          name: "database stays untouched",
          query: "SELECT count(*) AS n FROM credits",
          expect: { n: 0 },
          mode: "invariant",
          holdMs: 250,
          pollIntervalMs: 20,
        },
        adapter,
        variableContext: {},
      });

      expect(result.passed).toBe(false);
      expect(result.failure?.actual).toEqual([{ n: 1 }]);
      expect(result.failure?.suggestedFix).toMatch(/request\.text\(\)|constructEvent/i);
    } finally {
      clearTimeout(timer);
      await adapter.close();
    }
  });
});
