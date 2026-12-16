import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { runDatabaseReset } from "./reset.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-reset-"));
  tempDirs.push(dir);
  return dir;
}

function createPopulatedSqliteDb(dbPath: string): void {
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE credits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id TEXT NOT NULL
    );
    INSERT INTO credits (customer_id) VALUES ('cus_seed_1');
    INSERT INTO credits (customer_id) VALUES ('cus_seed_2');
  `);
  db.close();
}

function countCredits(dbPath: string): number {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db.prepare("SELECT count(*) AS n FROM credits").get() as { n: number };
    return row.n;
  } finally {
    db.close();
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("runDatabaseReset", () => {
  it("resets SQLite state using inline SQL statements", async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, "app.sqlite");
    createPopulatedSqliteDb(dbPath);
    expect(countCredits(dbPath)).toBe(2);

    await runDatabaseReset({
      reset: { kind: "sql", statements: ["DELETE FROM credits"] },
      database: { dialect: "sqlite", dbPath },
    });

    expect(countCredits(dbPath)).toBe(0);
  });

  it("resets SQLite state using a SQL file", async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, "app.sqlite");
    const sqlFile = path.join(dir, "reset.sql");
    createPopulatedSqliteDb(dbPath);
    writeFileSync(sqlFile, "DELETE FROM credits;\n", "utf8");

    await runDatabaseReset({
      reset: { kind: "sql-file", path: sqlFile },
      database: { dialect: "sqlite", dbPath },
    });

    expect(countCredits(dbPath)).toBe(0);
  });

  it("resets state using a custom shell command", async () => {
    const dir = createTempDir();
    const markerFile = path.join(dir, "reset-ran.txt");

    await runDatabaseReset({
      reset: {
        kind: "command",
        command: `node -e "require('node:fs').writeFileSync('reset-ran.txt', 'ok')"`,
        cwd: dir,
        timeoutMs: 5000,
      },
      database: { dialect: "sqlite", dbPath: path.join(dir, "unused.sqlite") },
    });

    expect(existsSync(markerFile)).toBe(true);
  });

  it("restores a SQLite snapshot and removes stale WAL/SHM files", async () => {
    const dir = createTempDir();
    const snapshotPath = path.join(dir, "clean-snapshot.sqlite");
    const targetPath = path.join(dir, "live.sqlite");

    // Create clean snapshot with 0 rows.
    const cleanDb = new Database(snapshotPath);
    cleanDb.exec("CREATE TABLE credits (id INTEGER PRIMARY KEY, customer_id TEXT NOT NULL);");
    cleanDb.close();

    // Copy to live DB and mutate it in WAL mode.
    copyFileSync(snapshotPath, targetPath);
    const dirtyDb = new Database(targetPath);
    dirtyDb.pragma("journal_mode = WAL");
    dirtyDb.exec("INSERT INTO credits (customer_id) VALUES ('cus_dirty_1'), ('cus_dirty_2');");
    dirtyDb.close();
    expect(countCredits(targetPath)).toBe(2);

    // Plant stale sidecar files to prove snapshot restore cleans them up.
    writeFileSync(`${targetPath}-wal`, "stale wal bytes");
    writeFileSync(`${targetPath}-shm`, "stale shm bytes");

    await runDatabaseReset({
      reset: { kind: "sqlite-snapshot", snapshotPath },
      database: { dialect: "sqlite", dbPath: targetPath },
    });

    expect(existsSync(`${targetPath}-wal`)).toBe(false);
    expect(existsSync(`${targetPath}-shm`)).toBe(false);
    expect(countCredits(targetPath)).toBe(0);
  });
});
