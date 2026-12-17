import { loadBetterSqlite3, type BetterSqlite3Constructor } from "./drivers.js";
import type { ReadOnlyDbAdapter } from "./types.js";

/**
 * Opens a SQLite database strictly in engine-enforced read-only mode (`SQLITE_OPEN_READONLY`).
 * Dynamically loads optional peer dependency `better-sqlite3` only when SQLite is used.
 */
export async function createSqliteReadOnlyAdapter(
  dbPath: string,
  driverLoader: () => Promise<BetterSqlite3Constructor> = () => loadBetterSqlite3(),
): Promise<ReadOnlyDbAdapter> {
  const Database = await driverLoader();
  const db = new Database(dbPath, {
    readonly: true,
    fileMustExist: true,
  });

  // Prevent SQLITE_BUSY when reading alongside an active app writing in WAL mode.
  db.pragma("busy_timeout = 5000");

  return {
    dialect: "sqlite",
    isReadOnly: true,
    async query(sql: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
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
