import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import type { RecordingV1 } from "../recording/schema.js";
import {
  buildRecordingVariableContext,
  compileParameterizedQuery,
  MissingVariableError,
  resolveExpectValue,
} from "./params.js";
import { createSqliteReadOnlyAdapter } from "./sqlite.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-params-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeRecording(customerId: string): RecordingV1 {
  return {
    schemaVersion: 1,
    provider: "paddle",
    scenario: "duplicate-storm",
    recordedAt: "2026-12-17T18:00:00.000Z",
    apiVersion: "1",
    mode: "sandbox",
    metadata: {
      recorderVersion: "0.1.0",
      synthesizedFields: ["notification_id"],
      testClockIds: [],
      simulationIds: [],
      objects: {
        customerId,
        subscriptionId: "sub_ParamTest01",
      },
      expectedFinalState: {
        subscriptionStatus: "active",
        priceId: "pri_pro_01",
      },
    },
    snapshots: {},
    events: [
      {
        id: "evt_ParamTest01",
        type: "transaction.billed",
        occurredAt: "2026-12-17T18:00:00.000Z",
        payload: {
          event_id: "evt_ParamTest01",
          event_type: "transaction.billed",
          occurred_at: "2026-12-17T18:00:00.000Z",
          data: {
            id: "txn_ParamTest01",
            customer_id: customerId,
            subscription_id: "sub_ParamTest01",
          },
        },
      },
    ],
  };
}

describe("compileParameterizedQuery", () => {
  it("binds named {{customer.id}} and {{subscription.id}} placeholders as real driver parameters", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_Real123"));

    const sqliteCompiled = compileParameterizedQuery({
      query:
        "SELECT count(*) AS n FROM subscriptions WHERE customer_id = {{customer.id}} AND stripe_sub_id = {{subscription.id}}",
      context,
      dialect: "sqlite",
    });

    expect(sqliteCompiled.sql).toBe(
      "SELECT count(*) AS n FROM subscriptions WHERE customer_id = ? AND stripe_sub_id = ?",
    );
    expect(sqliteCompiled.boundParams).toEqual(["cus_Real123", "sub_ParamTest01"]);

    const pgCompiled = compileParameterizedQuery({
      query:
        "SELECT count(*) AS n FROM subscriptions WHERE customer_id = {{customer.id}} AND stripe_sub_id = {{subscription.id}}",
      context,
      dialect: "postgres",
    });

    expect(pgCompiled.sql).toBe(
      "SELECT count(*) AS n FROM subscriptions WHERE customer_id = $1 AND stripe_sub_id = $2",
    );
    expect(pgCompiled.boundParams).toEqual(["cus_Real123", "sub_ParamTest01"]);
  });

  it("ignores {{...}} tokens inside SQL string literals and supports $1/$2 params", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_Real123"));

    const literalQuery = compileParameterizedQuery({
      query:
        "SELECT '{{customer.id}}' AS literal_marker, count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
      context,
      dialect: "sqlite",
    });
    expect(literalQuery.sql).toBe(
      "SELECT '{{customer.id}}' AS literal_marker, count(*) AS n FROM credits WHERE customer_id = ?",
    );
    expect(literalQuery.boundParams).toEqual(["cus_Real123"]);

    const positionalQuery = compileParameterizedQuery({
      query: "SELECT count(*) AS n FROM credits WHERE customer_id = $1 AND amount >= $2",
      params: ["{{customer.id}}", 100],
      context,
      dialect: "sqlite",
    });
    expect(positionalQuery.sql).toBe(
      "SELECT count(*) AS n FROM credits WHERE customer_id = ? AND amount >= ?",
    );
    expect(positionalQuery.boundParams).toEqual(["cus_Real123", 100]);
  });

  it("resolves {{expected.*}} templates inside assertion expect objects and rejects unknown variables", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_Real123"));

    expect(
      resolveExpectValue(
        { status: "{{expected.subscriptionStatus}}", price_id: "{{expected.priceId}}" },
        context,
      ),
    ).toEqual({ status: "active", price_id: "pri_pro_01" });

    expect(() =>
      compileParameterizedQuery({
        query: "SELECT * FROM credits WHERE customer_id = {{nonexistent.field}}",
        context,
        dialect: "sqlite",
      }),
    ).toThrow(MissingVariableError);
  });

  it("neutralizes a SQL injection payload inside {{customer.id}} against a real SQLite database", async () => {
    const dir = createTempDir();
    const dbPath = path.join(dir, "injection-test.sqlite");

    const seedDb = new Database(dbPath);
    seedDb.exec(`
      CREATE TABLE credits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id TEXT NOT NULL,
        amount INTEGER NOT NULL
      );
      INSERT INTO credits (customer_id, amount) VALUES ('cus_legit_1', 100);
      INSERT INTO credits (customer_id, amount) VALUES ('cus_legit_2', 200);
    `);
    seedDb.close();

    const maliciousValue = "' OR '1'='1'; DROP TABLE credits; --";
    const context = buildRecordingVariableContext(makeRecording(maliciousValue));

    const compiled = compileParameterizedQuery({
      query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
      context,
      dialect: "sqlite",
    });

    // Value must NEVER appear in the SQL text.
    expect(compiled.sql).toBe("SELECT count(*) AS n FROM credits WHERE customer_id = ?");
    expect(compiled.sql).not.toContain("DROP TABLE");
    expect(compiled.sql).not.toContain("OR '1'='1'");
    expect(compiled.boundParams).toEqual([maliciousValue]);

    const adapter = await createSqliteReadOnlyAdapter(dbPath);
    try {
      const rows = await adapter.query(compiled.sql, compiled.boundParams);
      // Injection failed to match legitimate rows.
      expect(rows).toEqual([{ n: 0 }]);

      // Table was NOT dropped and still holds both legitimate rows.
      const intactRows = await adapter.query("SELECT count(*) AS total FROM credits");
      expect(intactRows).toEqual([{ total: 2 }]);
    } finally {
      await adapter.close();
    }
  });

  it("ignores {{...}} and $1 inside Postgres dollar-quoted strings ($$...$$ and $tag$...$tag$)", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_PgDollar01"));

    const compiled = compileParameterizedQuery({
      query:
        "SELECT $$literal {{customer.id}} $1$$ AS a, $body$tagged {{subscription.id}} $$nested$$ $body$ AS b FROM credits WHERE customer_id = {{customer.id}}",
      context,
      dialect: "postgres",
    });

    expect(compiled.sql).toBe(
      "SELECT $$literal {{customer.id}} $1$$ AS a, $body$tagged {{subscription.id}} $$nested$$ $body$ AS b FROM credits WHERE customer_id = $1",
    );
    expect(compiled.boundParams).toEqual(["cus_PgDollar01"]);
  });

  it("preserves Postgres ::type casts next to named and positional parameters", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_Cast01"));

    const namedCast = compileParameterizedQuery({
      query:
        "SELECT count(*)::int AS n FROM credits WHERE customer_id = {{customer.id}}::text AND sub_id = {{subscription.id}}::varchar",
      context,
      dialect: "postgres",
    });
    expect(namedCast.sql).toBe(
      "SELECT count(*)::int AS n FROM credits WHERE customer_id = $1::text AND sub_id = $2::varchar",
    );
    expect(namedCast.boundParams).toEqual(["cus_Cast01", "sub_ParamTest01"]);

    const positionalCast = compileParameterizedQuery({
      query: "SELECT count(*)::bigint AS n FROM credits WHERE customer_id = $1::text",
      params: ["{{customer.id}}"],
      context,
      dialect: "postgres",
    });
    expect(positionalCast.sql).toBe(
      "SELECT count(*)::bigint AS n FROM credits WHERE customer_id = $1::text",
    );
    expect(positionalCast.boundParams).toEqual(["cus_Cast01"]);
  });

  it("handles Postgres E'...' escape strings with escaped quotes without treating interior {{...}} as params", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_Escape01"));

    const compiled = compileParameterizedQuery({
      query:
        "SELECT E'it\\'s still inside {{customer.id}} and \\\\' AS msg, e'also \\' {{subscription.id}}' AS msg2 FROM credits WHERE customer_id = {{customer.id}}",
      context,
      dialect: "postgres",
    });

    expect(compiled.sql).toBe(
      "SELECT E'it\\'s still inside {{customer.id}} and \\\\' AS msg, e'also \\' {{subscription.id}}' AS msg2 FROM credits WHERE customer_id = $1",
    );
    expect(compiled.boundParams).toEqual(["cus_Escape01"]);
  });

  it("ignores {{...}} inside line comments, nested block comments, single quotes, and double-quoted identifiers", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_Comment01"));

    const query = [
      "-- ignore {{customer.id}} in line comment",
      "SELECT /* outer {{subscription.id}} /* nested {{customer.id}} */ still comment */",
      '  "{{customer.id}}" AS col_name,',
      "  'literal ''{{customer.id}}'' string' AS str_val",
      "FROM credits",
      "WHERE customer_id = {{customer.id}}",
    ].join("\n");

    const compiled = compileParameterizedQuery({
      query,
      context,
      dialect: "postgres",
    });

    expect(compiled.sql).toContain("-- ignore {{customer.id}} in line comment");
    expect(compiled.sql).toContain("/* nested {{customer.id}} */");
    expect(compiled.sql).toContain('"{{customer.id}}" AS col_name');
    expect(compiled.sql).toContain("'literal ''{{customer.id}}'' string' AS str_val");
    expect(compiled.sql).toContain("WHERE customer_id = $1");
    expect(compiled.boundParams).toEqual(["cus_Comment01"]);
  });

  it("does not misparse Postgres identifiers containing $tag$ as dollar-quoted strings", () => {
    const context = buildRecordingVariableContext(makeRecording("cus_DollarIdent01"));

    const compiled = compileParameterizedQuery({
      query:
        "SELECT col$tag$name, other$tag$val FROM credits WHERE customer_id = {{customer.id}}",
      context,
      dialect: "postgres",
    });

    expect(compiled.sql).toBe(
      "SELECT col$tag$name, other$tag$val FROM credits WHERE customer_id = $1",
    );
    expect(compiled.boundParams).toEqual(["cus_DollarIdent01"]);
  });
});
