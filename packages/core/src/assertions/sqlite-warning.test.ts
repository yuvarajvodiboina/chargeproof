import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSqliteReadOnlyAdapter, resolveSqliteDriver } from "./sqlite.js";
import {
  installSqliteWarningFilter,
  isSqliteExperimentalWarning,
} from "./sqlite-warning.js";

const tempDirs: string[] = [];

function createTempSqliteDb(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-nodesqlite-"));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "sample.sqlite");
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    INSERT INTO items (name) VALUES ('alpha');
  `);
  db.close();
  return dbPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("SQLite ExperimentalWarning filter", () => {
  it("matches ONLY the SQLite ExperimentalWarning and ignores all other warnings", () => {
    expect(
      isSqliteExperimentalWarning(
        "SQLite is an experimental feature and might change at any time",
        "ExperimentalWarning",
      ),
    ).toBe(true);

    expect(
      isSqliteExperimentalWarning(
        "SQLite is an experimental feature and might change at any time",
        { type: "ExperimentalWarning" },
      ),
    ).toBe(true);

    // Must NOT suppress other ExperimentalWarnings or DeprecationWarnings.
    expect(
      isSqliteExperimentalWarning(
        "VM Modules is an experimental feature",
        "ExperimentalWarning",
      ),
    ).toBe(false);

    expect(
      isSqliteExperimentalWarning(
        "SQLite is an experimental feature",
        "DeprecationWarning",
      ),
    ).toBe(false);
  });

  it("suppresses only the SQLite ExperimentalWarning when installed on process.emitWarning", () => {
    installSqliteWarningFilter();

    const received: Array<{ name: string; message: string }> = [];
    const listener = (warning: Error) => {
      received.push({ name: warning.name, message: warning.message });
    };
    process.on("warning", listener);

    try {
      process.emitWarning(
        "SQLite is an experimental feature and might change at any time",
        "ExperimentalWarning",
      );
      process.emitWarning(
        "Custom feature is experimental",
        "ExperimentalWarning",
      );
      process.emitWarning("Legacy API deprecated", "DeprecationWarning");
    } finally {
      // Allow warning event listeners (emitted asynchronously on nextTick) to flush.
    }

    return new Promise<void>((resolve) => {
      setImmediate(() => {
        process.off("warning", listener);
        expect(received.some((w) => /SQLite is an experimental/i.test(w.message))).toBe(false);
        expect(received.some((w) => w.message === "Custom feature is experimental")).toBe(true);
        expect(received.some((w) => w.message === "Legacy API deprecated")).toBe(true);
        resolve();
      });
    });
  });
});

describe("node:sqlite default driver and opt-in better-sqlite3 fallback", () => {
  it("uses built-in node:sqlite by default, normalizes row prototypes, and enforces read-only", async () => {
    const dbPath = createTempSqliteDb();
    expect(resolveSqliteDriver({ env: {} })).toBe("node:sqlite");

    const adapter = await createSqliteReadOnlyAdapter(dbPath, { env: {} });
    try {
      const rows = await adapter.query("SELECT id, name FROM items WHERE name = ?", ["alpha"]);
      expect(rows).toEqual([{ id: 1, name: "alpha" }]);
      // Verify null-prototype row from node:sqlite was normalized to plain Object.prototype.
      expect(Object.getPrototypeOf(rows[0])).toBe(Object.prototype);

      await expect(
        adapter.query("INSERT INTO items (name) VALUES ('beta') RETURNING id"),
      ).rejects.toThrow(/readonly/i);
    } finally {
      await adapter.close();
    }
  });

  it("opts into better-sqlite3 ONLY when CHARGEPROOF_SQLITE_DRIVER=better-sqlite3 is set", async () => {
    const dbPath = createTempSqliteDb();
    expect(resolveSqliteDriver({ env: { CHARGEPROOF_SQLITE_DRIVER: "better-sqlite3" } })).toBe(
      "better-sqlite3",
    );

    const loaderSpy = vi.fn(async () => Database);
    const adapter = await createSqliteReadOnlyAdapter(dbPath, {
      env: { CHARGEPROOF_SQLITE_DRIVER: "better-sqlite3" },
      betterSqlite3Loader: loaderSpy,
    });
    try {
      expect(loaderSpy).toHaveBeenCalledTimes(1);
      const rows = await adapter.query("SELECT name FROM items");
      expect(rows).toEqual([{ name: "alpha" }]);
    } finally {
      await adapter.close();
    }
  });
});
