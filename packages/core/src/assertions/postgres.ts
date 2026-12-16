import { Pool, type PoolConfig } from "pg";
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
 */
export function createPostgresReadOnlyAdapter(
  connectionString: string,
  poolFactory?: PgPoolFactory,
): ReadOnlyDbAdapter {
  const poolConfig: PoolConfig = {
    connectionString,
    options: POSTGRES_READ_ONLY_OPTIONS,
    max: 4,
  };

  const pool: PgPoolLike = poolFactory ? poolFactory(poolConfig) : new Pool(poolConfig);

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
