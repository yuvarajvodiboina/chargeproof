import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ResolvedDatabaseConnection } from "../config/loader.js";
import type { ResetConfig } from "../config/schema.js";
import { loadBetterSqlite3, loadPg } from "./drivers.js";
import { resolveSqliteDriver } from "./sqlite.js";
import { installSqliteWarningFilter } from "./sqlite-warning.js";

const execFileAsync = promisify(execFile);

export interface RunDatabaseResetInput {
  reset: ResetConfig;
  database: ResolvedDatabaseConnection;
}

async function executeWritableSql(
  database: ResolvedDatabaseConnection,
  sql: string,
): Promise<void> {
  if (database.dialect === "sqlite") {
    mkdirSync(path.dirname(database.dbPath), { recursive: true });
    if (resolveSqliteDriver() === "better-sqlite3") {
      const Database = await loadBetterSqlite3();
      const db = new Database(database.dbPath);
      try {
        db.pragma("busy_timeout = 5000");
        db.exec(sql);
      } finally {
        if (db.open) {
          db.close();
        }
      }
      return;
    }

    installSqliteWarningFilter();
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(database.dbPath, {
      readOnly: false,
      timeout: 5000,
    });
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
    return;
  }

  const { Client } = await loadPg();
  const client = new Client({ connectionString: database.connectionString });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

async function runShellResetCommand(
  command: string,
  cwd: string | undefined,
  timeoutMs: number,
): Promise<void> {
  const isWin = process.platform === "win32";
  const shell = isWin ? "cmd.exe" : "/bin/sh";
  const args = isWin ? ["/d", "/s", "/c", command] : ["-c", command];

  try {
    await execFileAsync(shell, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    const err = error as Error & { stderr?: string; stdout?: string; code?: number | string };
    const stderr = err.stderr?.trim();
    const detail = stderr ? `\nstderr: ${stderr}` : "";
    throw new Error(
      `DB reset command failed ("${command}", exit=${String(err.code ?? "unknown")}): ${err.message}${detail}`,
    );
  }
}

function restoreSqliteSnapshot(
  snapshotPath: string,
  database: ResolvedDatabaseConnection,
): void {
  if (database.dialect !== "sqlite") {
    throw new Error(
      `Reset kind "sqlite-snapshot" is only valid for sqlite databases (configured dialect: "${database.dialect}").`,
    );
  }

  if (!existsSync(snapshotPath)) {
    throw new Error(`SQLite snapshot file does not exist: "${snapshotPath}".`);
  }

  mkdirSync(path.dirname(database.dbPath), { recursive: true });

  // Remove stale WAL/SHM files so SQLite never replays old WAL frames onto the restored snapshot.
  rmSync(`${database.dbPath}-wal`, { force: true });
  rmSync(`${database.dbPath}-shm`, { force: true });

  copyFileSync(snapshotPath, database.dbPath);
}

/**
 * Resets the target database to a clean known state before running a scenario.
 * Always runs out-of-band from the app's connection and separate from read-only assertion adapters.
 */
export async function runDatabaseReset(input: RunDatabaseResetInput): Promise<void> {
  const { reset, database } = input;

  switch (reset.kind) {
    case "sql": {
      const combined = reset.statements.join(";\n");
      await executeWritableSql(database, combined);
      return;
    }
    case "sql-file": {
      if (!existsSync(reset.path)) {
        throw new Error(`DB reset SQL file not found: "${reset.path}".`);
      }
      const sql = readFileSync(reset.path, "utf8");
      await executeWritableSql(database, sql);
      return;
    }
    case "command": {
      await runShellResetCommand(reset.command, reset.cwd, reset.timeoutMs);
      return;
    }
    case "sqlite-snapshot": {
      restoreSqliteSnapshot(reset.snapshotPath, database);
      return;
    }
  }
}
