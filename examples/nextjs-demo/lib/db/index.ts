import { mkdirSync } from "node:fs";
import path from "node:path";
import { installSqliteWarningFilter } from "@chargeproof/core";
import { drizzle, type NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";

// Suppress only Node's SQLite ExperimentalWarning before importing built-in `node:sqlite`.
installSqliteWarningFilter();
const { DatabaseSync } = await import("node:sqlite");

type SqliteClient = InstanceType<typeof DatabaseSync>;

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL,
  status TEXT NOT NULL,
  price_id TEXT NOT NULL,
  has_access INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id TEXT NOT NULL,
  transaction_id TEXT NOT NULL,
  subscription_id TEXT,
  amount INTEGER NOT NULL DEFAULT 1,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_grants (
  transaction_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS processed_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'completed',
  claimed_at TEXT NOT NULL,
  processed_at TEXT NOT NULL
);
`;

interface CachedDb {
  dbPath: string;
  sqlite: SqliteClient;
  db: NodeSQLiteDatabase;
}

const globalForDb = globalThis as typeof globalThis & {
  __chargeproofDemoDb?: CachedDb;
};

export function resolveDemoDatabasePath(): string {
  const configured = process.env["DEMO_DATABASE_PATH"]?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.resolve(process.cwd(), "chargeproof-demo.sqlite");
}

export function getDemoDb(): NodeSQLiteDatabase {
  const targetPath = resolveDemoDatabasePath();

  if (globalForDb.__chargeproofDemoDb && globalForDb.__chargeproofDemoDb.dbPath === targetPath) {
    return globalForDb.__chargeproofDemoDb.db;
  }

  if (globalForDb.__chargeproofDemoDb) {
    try {
      globalForDb.__chargeproofDemoDb.sqlite.close();
    } catch {
      // Ignore close errors when swapping paths in tests
    }
    globalForDb.__chargeproofDemoDb = undefined;
  }

  mkdirSync(path.dirname(targetPath), { recursive: true });
  const sqlite = new DatabaseSync(targetPath, { timeout: 5000 });
  sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
  sqlite.exec(SCHEMA_DDL);

  const db = drizzle({ client: sqlite });
  globalForDb.__chargeproofDemoDb = { dbPath: targetPath, sqlite, db };
  return db;
}

export function closeDemoDb(): void {
  if (!globalForDb.__chargeproofDemoDb) {
    return;
  }
  try {
    globalForDb.__chargeproofDemoDb.sqlite.close();
  } finally {
    globalForDb.__chargeproofDemoDb = undefined;
  }
}

export { creditGrants, credits, processedEvents, statusToHasAccess, subscriptions } from "./schema";
