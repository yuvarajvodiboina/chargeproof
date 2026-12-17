import type { SQLInputValue } from "node:sqlite";
import { loadBetterSqlite3, type BetterSqlite3Constructor } from "./drivers.js";
import { installSqliteWarningFilter } from "./sqlite-warning.js";
import type { ReadOnlyDbAdapter } from "./types.js";

export type SqliteDriverChoice = "node:sqlite" | "better-sqlite3";

export interface SqliteAdapterOptions {
  driver?: SqliteDriverChoice;
  env?: NodeJS.ProcessEnv;
  betterSqlite3Loader?: () => Promise<BetterSqlite3Constructor>;
}

export function resolveSqliteDriver(
  options?: Pick<SqliteAdapterOptions, "driver" | "env">,
): SqliteDriverChoice {
  if (options?.driver) {
    return options.driver;
  }
  const env = options?.env ?? process.env;
  if (env["CHARGEPROOF_SQLITE_DRIVER"] === "better-sqlite3") {
    return "better-sqlite3";
  }
  return "node:sqlite";
}

/**
 * Opens a SQLite database strictly in engine-enforced read-only mode.
 * Uses Node's built-in `node:sqlite` by default (zero native installs, Node >= 22.16).
 * Opt into optional peer dependency `better-sqlite3` via `CHARGEPROOF_SQLITE_DRIVER=better-sqlite3`.
 */
export async function createSqliteReadOnlyAdapter(
  dbPath: string,
  options?: SqliteAdapterOptions,
): Promise<ReadOnlyDbAdapter> {
  const driver = resolveSqliteDriver(options);

  if (driver === "better-sqlite3") {
    const Database = await (options?.betterSqlite3Loader ?? loadBetterSqlite3)();
    const db = new Database(dbPath, {
      readonly: true,
      fileMustExist: true,
    });
    db.pragma("busy_timeout = 5000");

    return {
      dialect: "sqlite",
      isReadOnly: true,
      async query(
        sql: string,
        params: readonly unknown[] = [],
      ): Promise<Record<string, unknown>[]> {
        const stmt = db.prepare(sql);
        const rows = stmt.all(...params);
        return rows as Record<string, unknown>[];
      },
      async close(): Promise<void> {
        if (db.open) {
          db.close();
        }
      },
    };
  }

  installSqliteWarningFilter();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath, {
    readOnly: true,
    timeout: 5000,
  });

  let closed = false;

  return {
    dialect: "sqlite",
    isReadOnly: true,
    async query(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<Record<string, unknown>[]> {
      const stmt = db.prepare(sql);
      const rows = stmt.all(...(params as SQLInputValue[])) as Record<string, unknown>[];
      // Normalize null-prototype rows from node:sqlite into plain objects.
      return rows.map((row) => ({ ...row }));
    },
    async close(): Promise<void> {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
