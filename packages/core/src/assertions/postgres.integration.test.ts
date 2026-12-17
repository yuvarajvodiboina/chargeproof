import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadPg } from "./drivers.js";
import { evaluateAssertion } from "./evaluator.js";
import { createPostgresReadOnlyAdapter } from "./postgres.js";

const DATABASE_URL = process.env["DATABASE_URL"];

describe.skipIf(!DATABASE_URL)("Postgres real read-only integration (DATABASE_URL)", () => {
  const tableName = `chargeproof_ro_test_${process.pid}_${Date.now()}`;

  beforeAll(async () => {
    const { Client } = await loadPg();
    const client = new Client({ connectionString: DATABASE_URL! });
    await client.connect();
    try {
      await client.query(`
        CREATE TABLE "${tableName}" (
          id SERIAL PRIMARY KEY,
          customer_id TEXT NOT NULL,
          amount INTEGER NOT NULL
        );
      `);
      await client.query(
        `INSERT INTO "${tableName}" (customer_id, amount) VALUES ($1, $2)`,
        ["cus_pg_real_1", 100],
      );
    } finally {
      await client.end();
    }
  });

  afterAll(async () => {
    const { Client } = await loadPg();
    const client = new Client({ connectionString: DATABASE_URL! });
    await client.connect();
    try {
      await client.query(`DROP TABLE IF EXISTS "${tableName}"`);
    } finally {
      await client.end();
    }
  });

  it("allows parameterized SELECT assertions and rejects INSERT/DELETE at the Postgres session level", async () => {
    const adapter = await createPostgresReadOnlyAdapter(DATABASE_URL!);
    try {
      const readResult = await evaluateAssertion({
        scenario: "duplicate-storm",
        seed: 42,
        assertion: {
          name: "read seeded row from real postgres",
          query: `SELECT count(*)::int AS n FROM "${tableName}" WHERE customer_id = {{customer.id}}::text`,
          expect: { n: 1 },
          mode: "eventually",
        },
        adapter,
        variableContext: { customer: { id: "cus_pg_real_1" } },
      });

      expect(readResult.passed).toBe(true);
      expect(readResult.actual).toEqual([{ n: 1 }]);

      await expect(
        adapter.query(
          `INSERT INTO "${tableName}" (customer_id, amount) VALUES ($1, $2)`,
          ["cus_pg_write_attempt", 999],
        ),
      ).rejects.toThrow(/read-only/i);

      await expect(adapter.query(`DELETE FROM "${tableName}"`)).rejects.toThrow(/read-only/i);
    } finally {
      await adapter.close();
    }
  });
});
