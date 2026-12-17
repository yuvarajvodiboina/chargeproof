import type BetterSqlite3 from "better-sqlite3";
import type PgModule from "pg";

export type OptionalDriverName = "better-sqlite3" | "pg";

export class MissingDriverError extends Error {
  readonly driver: OptionalDriverName;

  constructor(driver: OptionalDriverName, purpose: string, cause?: unknown) {
    const installCmd = `pnpm add -D ${driver}  # or: npm install -D ${driver}`;
    const detail = cause instanceof Error ? ` (${cause.message})` : "";
    super(
      `${purpose} require the optional peer dependency "${driver}", which could not be loaded${detail}.\n` +
        `Install it in your project to enable ${purpose.toLowerCase()}:\n  ${installCmd}`,
    );
    this.name = "MissingDriverError";
    this.driver = driver;
  }
}

export type BetterSqlite3Constructor = typeof BetterSqlite3;

export async function loadBetterSqlite3(
  importer: () => Promise<unknown> = () => import("better-sqlite3"),
): Promise<BetterSqlite3Constructor> {
  try {
    const mod = (await importer()) as { default?: BetterSqlite3Constructor } | BetterSqlite3Constructor;
    const ctor = typeof mod === "function" ? mod : mod.default;
    if (typeof ctor !== "function") {
      throw new Error("Loaded module did not export a Database constructor.");
    }
    return ctor;
  } catch (error) {
    throw new MissingDriverError("better-sqlite3", "SQLite assertions and SQL resets", error);
  }
}

export type PgExports = Pick<typeof PgModule, "Pool" | "Client">;

export async function loadPg(
  importer: () => Promise<unknown> = () => import("pg"),
): Promise<PgExports> {
  try {
    const mod = (await importer()) as Partial<PgExports> & { default?: Partial<PgExports> };
    const Pool = mod.Pool ?? mod.default?.Pool;
    const Client = mod.Client ?? mod.default?.Client;
    if (typeof Pool !== "function" || typeof Client !== "function") {
      throw new Error("Loaded module did not export Pool and Client constructors.");
    }
    return { Pool, Client };
  } catch (error) {
    throw new MissingDriverError("pg", "PostgreSQL assertions and SQL resets", error);
  }
}
