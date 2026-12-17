import type { PoolConfig } from "pg";
import { loadPg, type PgExports } from "./drivers.js";
import type { ReadOnlyDbAdapter } from "./types.js";

export interface PgQueryResultLike {
  rows: Record<string, unknown>[];
}

export interface PgPoolLike {
  query(text: string, values?: unknown[]): Promise<PgQueryResultLike>;
  end(): Promise<void>;
}

export type PgPoolFactory = (config: PoolConfig) => PgPoolLike;

export const POSTGRES_READ_ONLY_OPTIONS = "-c default_transaction_read_only=on";

/**
 * Opens a PostgreSQL connection pool with session-level read-only enforcement
 * (`default_transaction_read_only=on`) so assertion queries cannot mutate state.
 * Dynamically loads optional peer dependency `pg` only when Postgres is used.
 */
export async function createPostgresReadOnlyAdapter(
  connectionString: string,
  poolFactory?: PgPoolFactory,
  driverLoader: () => Promise<PgExports> = () => loadPg(),
): Promise<ReadOnlyDbAdapter> {
  const poolConfig: PoolConfig = {
    connectionString,
    options: POSTGRES_READ_ONLY_OPTIONS,
    max: 4,
  };

  let pool: PgPoolLike;
  if (poolFactory) {
    pool = poolFactory(poolConfig);
  } else {
    const { Pool } = await driverLoader();
    pool = new Pool(poolConfig);
  }

  return {
    dialect: "postgres",
    isReadOnly: true,
    async query(sql: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
      const result = await pool.query(sql, [...params]);
      return result.rows;
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}
