import { mkdtempSync, rmSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import Stripe from "stripe";
import { afterEach, describe, expect, it } from "vitest";
import { formatFailureReport } from "../assertions/diagnostics.js";
import type { RecordingV1 } from "../recording/schema.js";
import { runScenario } from "./orchestrator.js";

const TEST_SECRET = "whsec_chargeproof_orchestrator_secret_42";

const activeServers: http.Server[] = [];
const tempDirs: string[] = [];
const pendingTimers: ReturnType<typeof setTimeout>[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-orch-"));
  tempDirs.push(dir);
  const dbPath = path.join(dir, "demo.sqlite");
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE processed_events (
      event_id TEXT PRIMARY KEY
    );
    CREATE TABLE credits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id TEXT NOT NULL,
      amount INTEGER NOT NULL
    );
  `);
  db.close();
  return dbPath;
}

function readRawBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<string> {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err: unknown) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : String(err));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  activeServers.push(server);
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/api/webhooks`;
}

afterEach(async () => {
  while (pendingTimers.length > 0) {
    clearTimeout(pendingTimers.pop()!);
  }
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeDuplicateStormRecording(): RecordingV1 {
  return {
    schemaVersion: 1,
    provider: "stripe",
    scenario: "duplicate-storm",
    recordedAt: "2026-12-16T18:00:00.000Z",
    apiVersion: "2026-11-18.endive",
    mode: "test",
    metadata: {
      recorderVersion: "0.1.0",
      synthesizedFields: [],
      testClockIds: [],
      simulationIds: [],
      objects: {
        customerId: "cus_StormTest01",
        subscriptionId: "sub_StormTest01",
      },
      expectedFinalState: {},
    },
    snapshots: {},
    events: [
      {
        id: "evt_StormInvoicePaid01",
        type: "invoice.paid",
        occurredAt: "2026-12-16T18:00:00.000Z",
        payload: {
          id: "evt_StormInvoicePaid01",
          object: "event",
          type: "invoice.paid",
          created: 1_765_908_000,
          livemode: false,
          data: {
            object: {
              id: "in_Storm01",
              customer: "cus_StormTest01",
              subscription: "sub_StormTest01",
              amount_paid: 2000,
            },
          },
        },
      },
    ],
  };
}

describe("runScenario orchestrator", () => {
  it("fails Duplicate Storm on a buggy handler and passes on an idempotent async handler after DB reset", async () => {
    const dbPath = createTempDbPath();
    const recording = makeDuplicateStormRecording();

    const buggyEndpoint = await startServer(async (req, res) => {
      const raw = await readRawBody(req);
      const sig = String(req.headers["stripe-signature"] ?? "");
      const event = Stripe.webhooks.constructEvent(raw, sig, TEST_SECRET);
      const invoice = event.data.object as { customer: string };

      const db = new Database(dbPath);
      db.pragma("busy_timeout = 5000");
      db.prepare("INSERT INTO credits (customer_id, amount) VALUES (?, ?)").run(
        invoice.customer,
        100,
      );
      db.close();

      res.statusCode = 200;
      res.end("ok");
    });

    const fixedAsyncEndpoint = await startServer(async (req, res) => {
      const raw = await readRawBody(req);
      const sig = String(req.headers["stripe-signature"] ?? "");
      const event = Stripe.webhooks.constructEvent(raw, sig, TEST_SECRET);
      const invoice = event.data.object as { customer: string };

      // Return 200 immediately and process asynchronously (simulating Next.js after() / queue).
      res.statusCode = 200;
      res.end(JSON.stringify({ queued: true }));

      const timer = setTimeout(() => {
        const db = new Database(dbPath);
        db.pragma("busy_timeout = 5000");
        const tx = db.transaction(() => {
          const inserted = db
            .prepare("INSERT OR IGNORE INTO processed_events (event_id) VALUES (?)")
            .run(event.id);
          if (inserted.changes === 1) {
            db.prepare("INSERT INTO credits (customer_id, amount) VALUES (?, ?)").run(
              invoice.customer,
              100,
            );
          }
        });
        tx();
        db.close();
      }, 60);
      pendingTimers.push(timer);
    });

    const resetHook = {
      kind: "sql" as const,
      statements: ["DELETE FROM credits", "DELETE FROM processed_events"],
    };

    const assertions = [
      {
        name: "exactly one credit grant",
        query: "SELECT count(*) AS n FROM credits WHERE customer_id = {{customer.id}}",
        expect: { n: 1 },
        mode: "eventually" as const,
      },
    ];

    // 1. Buggy handler MUST FAIL Duplicate Storm.
    const buggyResult = await runScenario({
      scenario: "duplicate-storm",
      endpoint: buggyEndpoint,
      webhookSecret: TEST_SECRET,
      recording,
      database: { dialect: "sqlite", dbPath },
      reset: resetHook,
      assertions,
      seed: 12345,
      settleTimeoutMs: 120,
      pollIntervalMs: 25,
    });

    expect(buggyResult.passed).toBe(false);
    expect(buggyResult.seed).toBe(12345);
    expect(buggyResult.failures).toHaveLength(1);
    const failureText = formatFailureReport(buggyResult.failures[0]!);
    expect(failureText).toContain("--seed 12345");
    expect(failureText).toContain("UNIQUE constraint");
    expect(failureText).toContain("{\"n\":5}");

    // 2. Fixed async handler MUST PASS Duplicate Storm (reset hook clears buggy rows first,
    //    and polling waits for the 60ms async write to land).
    const fixedResult = await runScenario({
      scenario: "duplicate-storm",
      endpoint: fixedAsyncEndpoint,
      webhookSecret: TEST_SECRET,
      recording,
      database: { dialect: "sqlite", dbPath },
      reset: resetHook,
      assertions,
      seed: 12345,
      settleTimeoutMs: 1500,
      pollIntervalMs: 25,
    });

    expect(fixedResult.passed).toBe(true);
    expect(fixedResult.seed).toBe(12345);
    expect(fixedResult.failures).toHaveLength(0);
    expect(fixedResult.assertions[0]!.attempts).toBeGreaterThan(1);
    expect(fixedResult.assertions[0]!.actual).toEqual([{ n: 1 }]);
  });
});
