import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  installSqliteWarningFilter,
  loadRecording,
  outOfOrderTransform,
  PINNED_PADDLE_API_VERSION,
  signPaddlePayload,
  startPaddleOfflineMock,
  type PaddleOfflineMockServer,
  type RecordingV1,
} from "@chargeproof/core";
import { afterEach, describe, expect, it } from "vitest";
import { POST as buggyWebhookPost } from "../app/api/webhooks/buggy/route";
import { POST as fixedWebhookPost } from "../app/api/webhooks/fixed/route";
import { closeDemoDb } from "../lib/db";

installSqliteWarningFilter();
const { DatabaseSync } = await import("node:sqlite");

const RECORDINGS_DIR = path.resolve(import.meta.dirname, "../../../.chargeproof/recordings");
const TEST_WEBHOOK_SECRET = "pdl_ntfset_handlers_unit_test_secret_2026";
const DUMMY_SANDBOX_KEY = "pdl_sdbx_apikey_offline_dummy_000000";

const tempDirs: string[] = [];
const mocks: PaddleOfflineMockServer[] = [];
const savedEnv: Record<string, string | undefined> = {};

function setEnv(entries: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(entries)) {
    if (!(k in savedEnv)) {
      savedEnv[k] = process.env[k];
    }
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
  }
}

afterEach(async () => {
  closeDemoDb();
  while (mocks.length > 0) {
    await mocks.pop()!.close();
  }
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = v;
    }
    delete savedEnv[k];
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeSignedRequest(rawBody: string, secret: string): Request {
  const signed = signPaddlePayload({ rawBody, secret });
  return new Request("http://127.0.0.1:3000/api/webhooks/fixed", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      [signed.headerName]: signed.headerValue,
    },
    body: rawBody,
  });
}

describe("fixed webhook handler (real SQLite file, zero DB mocks)", () => {
  it("enforces atomic idempotency under 10 concurrent duplicate deliveries against a real SQLite file", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-demo-concurrent-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "concurrent.sqlite");

    const dupRecording = loadRecording(RECORDINGS_DIR, "duplicate-storm");
    const mock = await startPaddleOfflineMock({
      recording: dupRecording,
      port: 0,
      env: { NODE_ENV: "test" },
    });
    mocks.push(mock);

    setEnv({
      DEMO_DATABASE_PATH: dbPath,
      CHARGEPROOF_PADDLE_API_URL: mock.url,
      PADDLE_SANDBOX_API_KEY: DUMMY_SANDBOX_KEY,
      PADDLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      NODE_ENV: "test",
    });

    const billedEvent = dupRecording.events.find((e) => e.type === "transaction.billed")!;
    expect(billedEvent).toBeDefined();
    const rawBody = JSON.stringify(billedEvent.payload);

    // Fire 10 real concurrent requests sharing the same event_id against the real SQLite file.
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => fixedWebhookPost(makeSignedRequest(rawBody, TEST_WEBHOOK_SECRET))),
    );

    expect(responses.every((r) => r.status === 200)).toBe(true);

    // Inspect the real on-disk SQLite file directly (read-only).
    const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const creditsCount = verifyDb.prepare("SELECT count(*) AS n FROM credits").get() as { n: number };
      const processedCount = verifyDb
        .prepare("SELECT count(*) AS n FROM processed_events")
        .get() as { n: number };
      const subsCount = verifyDb
        .prepare("SELECT count(*) AS n FROM subscriptions")
        .get() as { n: number };

      expect(creditsCount.n).toBe(1);
      expect(processedCount.n).toBe(1);
      expect(subsCount.n).toBe(1);
    } finally {
      verifyDb.close();
    }

    // Only the winning delivery re-fetched from the offline mock (GET /transactions/:id + GET /subscriptions/:id).
    const paths = mock.getRequestLog().map((r) => `${r.method} ${r.path}`);
    expect(paths).toContain(`GET /transactions/${String(dupRecording.metadata.objects["transactionId"])}`);
    expect(paths).toContain(`GET /subscriptions/${String(dupRecording.metadata.objects["subscriptionId"])}`);
  });

  it("isolates one customer holding two subscriptions in different states via GET /subscriptions/{id}", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-demo-multisub-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "multisub.sqlite");

    const dunningRecording = loadRecording(RECORDINGS_DIR, "dunning");
    const subAId = String(dunningRecording.metadata.objects["subscriptionAId"]);
    const subBId = String(dunningRecording.metadata.objects["subscriptionBId"]);
    const sharedCustomerId = String(dunningRecording.metadata.objects["customerAId"]);
    expect(dunningRecording.metadata.objects["customerBId"]).toBe(sharedCustomerId);

    const recordingWithDistinctPrices: RecordingV1 = JSON.parse(
      JSON.stringify(dunningRecording),
    ) as RecordingV1;
    // Give sub A and sub B distinct prices while keeping the exact same customer_id.
    const subASnap = recordingWithDistinctPrices.snapshots[subAId]!.data;
    const subBSnap = recordingWithDistinctPrices.snapshots[subBId]!.data;
    ((subASnap["items"] as Array<{ price: { id: string } }>)[0]!).price.id =
      "pri_01proplan000000000000001";
    ((subBSnap["items"] as Array<{ price: { id: string } }>)[0]!).price.id =
      "pri_01starter000000000000002";

    const mock = await startPaddleOfflineMock({
      recording: recordingWithDistinctPrices,
      port: 0,
      env: { NODE_ENV: "test" },
    });
    mocks.push(mock);

    setEnv({
      DEMO_DATABASE_PATH: dbPath,
      CHARGEPROOF_PADDLE_API_URL: mock.url,
      PADDLE_SANDBOX_API_KEY: DUMMY_SANDBOX_KEY,
      PADDLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      NODE_ENV: "test",
    });

    const subAEvent = dunningRecording.events.find(
      (e) => e.type === "subscription.updated" && e.payload["data"] && (e.payload["data"] as { id?: string }).id === subAId,
    )!;
    const subBEvent = dunningRecording.events.find(
      (e) => e.type === "subscription.canceled" && e.payload["data"] && (e.payload["data"] as { id?: string }).id === subBId,
    )!;

    const resA = await fixedWebhookPost(
      makeSignedRequest(JSON.stringify(subAEvent.payload), TEST_WEBHOOK_SECRET),
    );
    const resB = await fixedWebhookPost(
      makeSignedRequest(JSON.stringify(subBEvent.payload), TEST_WEBHOOK_SECRET),
    );
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);

    const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = verifyDb
        .prepare(
          "SELECT id, customer_id, status, price_id, has_access FROM subscriptions WHERE customer_id = ? ORDER BY id ASC",
        )
        .all(sharedCustomerId) as Array<{
        id: string;
        customer_id: string;
        status: string;
        price_id: string;
        has_access: number;
      }>;

      expect(rows).toHaveLength(2);
      const rowA = rows.find((r) => r.id === subAId)!;
      const rowB = rows.find((r) => r.id === subBId)!;

      expect(rowA).toEqual({
        id: subAId,
        customer_id: sharedCustomerId,
        status: "active",
        price_id: "pri_01proplan000000000000001",
        has_access: 1,
      });
      expect(rowB).toEqual({
        id: subBId,
        customer_id: sharedCustomerId,
        status: "canceled",
        price_id: "pri_01starter000000000000002",
        has_access: 0,
      });
    } finally {
      verifyDb.close();
    }

    // Prove fixed handler keyed strictly by GET /subscriptions/{id} and NEVER listed customer subscriptions.
    const requestLog = mock.getRequestLog();
    expect(requestLog.map((r) => `${r.method} ${r.path}`)).toEqual([
      `GET /subscriptions/${subAId}`,
      `GET /subscriptions/${subBId}`,
    ]);
    expect(requestLog.every((r) => r.paddleVersion === PINNED_PADDLE_API_VERSION)).toBe(true);
    expect(mock.getWarnings()).toEqual([]);
  });

  it("adversarial by construction: buggy handler fails out-of-order across 25 distinct seeds", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-demo-25seeds-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "out-of-order-seeds.sqlite");

    const oooRecording = loadRecording(RECORDINGS_DIR, "out-of-order");
    const subId = String(oooRecording.metadata.objects["subscriptionId"]);
    const expectedProPriceId = String(oooRecording.metadata.expectedFinalState["priceId"]);
    const starterPriceId = String(oooRecording.metadata.objects["starterPriceId"]);

    setEnv({
      DEMO_DATABASE_PATH: dbPath,
      CHARGEPROOF_PADDLE_API_URL: "http://127.0.0.1:14380",
      PADDLE_SANDBOX_API_KEY: DUMMY_SANDBOX_KEY,
      PADDLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      NODE_ENV: "test",
    });

    for (let seed = 1; seed <= 25; seed++) {
      // Clear tables before each seed against the real SQLite file.
      const clearDb = new DatabaseSync(dbPath, { timeout: 5000 });
      try {
        clearDb.exec(
          "CREATE TABLE IF NOT EXISTS subscriptions (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, status TEXT NOT NULL, price_id TEXT NOT NULL, has_access INTEGER NOT NULL, updated_at TEXT NOT NULL); DELETE FROM subscriptions;",
        );
      } finally {
        clearDb.close();
      }

      const plan = outOfOrderTransform(oooRecording, { seed });
      for (const step of plan.waves[0]!.steps) {
        const res = await buggyWebhookPost(
          makeSignedRequest(step.rawBody, TEST_WEBHOOK_SECRET),
        );
        expect(res.status).toBe(200);
      }

      const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = verifyDb
          .prepare("SELECT price_id FROM subscriptions WHERE id = ?")
          .get(subId) as { price_id: string } | undefined;
        expect(row?.price_id).toBe(starterPriceId);
        expect(row?.price_id).not.toBe(expectedProPriceId);
      } finally {
        verifyDb.close();
      }
    }
  });

  it("rolls back processed_events + credits when Paddle re-fetch fails, so a retry succeeds cleanly", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-demo-rollback-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "rollback.sqlite");

    const dupRecording = loadRecording(RECORDINGS_DIR, "duplicate-storm");
    const billedEvent = dupRecording.events.find((e) => e.type === "transaction.billed")!;
    const rawBody = JSON.stringify(billedEvent.payload);

    // First attempt points at an empty recording (mock returns 404 on GET /transactions/:id).
    const emptyMock = await startPaddleOfflineMock({
      recording: { ...dupRecording, snapshots: {} },
      port: 0,
      env: { NODE_ENV: "test" },
    });
    mocks.push(emptyMock);

    setEnv({
      DEMO_DATABASE_PATH: dbPath,
      CHARGEPROOF_PADDLE_API_URL: emptyMock.url,
      PADDLE_SANDBOX_API_KEY: DUMMY_SANDBOX_KEY,
      PADDLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      NODE_ENV: "test",
    });

    const failedRes = await fixedWebhookPost(makeSignedRequest(rawBody, TEST_WEBHOOK_SECRET));
    expect(failedRes.status).toBe(502);

    const midDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      expect((midDb.prepare("SELECT count(*) AS n FROM credits").get() as { n: number }).n).toBe(0);
      expect(
        (midDb.prepare("SELECT count(*) AS n FROM processed_events").get() as { n: number }).n,
      ).toBe(0);
      expect(
        (midDb.prepare("SELECT count(*) AS n FROM subscriptions").get() as { n: number }).n,
      ).toBe(0);
    } finally {
      midDb.close();
    }

    // Retry with valid snapshots succeeds with exactly 1 credit, 1 processed_events row, and 1 subscription row.
    emptyMock.setRecording(dupRecording);
    const retryRes = await fixedWebhookPost(makeSignedRequest(rawBody, TEST_WEBHOOK_SECRET));
    expect(retryRes.status).toBe(200);

    const finalDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      expect((finalDb.prepare("SELECT count(*) AS n FROM credits").get() as { n: number }).n).toBe(1);
      expect(
        (finalDb.prepare("SELECT count(*) AS n FROM processed_events").get() as { n: number }).n,
      ).toBe(1);
      expect(
        (finalDb.prepare("SELECT count(*) AS n FROM subscriptions").get() as { n: number }).n,
      ).toBe(1);
    } finally {
      finalDb.close();
    }
  });

  it("enforces monotonic updated_at so a stale canonical subscription response cannot regress state", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-demo-monotonic-"));
    tempDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, "monotonic.sqlite");

    const oooRecording = loadRecording(RECORDINGS_DIR, "out-of-order");
    const subId = String(oooRecording.metadata.objects["subscriptionId"]);
    const proPriceId = String(oooRecording.metadata.objects["proPriceId"]);
    const starterPriceId = String(oooRecording.metadata.objects["starterPriceId"]);

    const subUpdatedEvt = oooRecording.events.find((e) => e.type === "subscription.updated")!;
    const subCreatedEvt = oooRecording.events.find((e) => e.type === "subscription.created")!;

    const newerRecording = JSON.parse(JSON.stringify(oooRecording)) as RecordingV1;
    newerRecording.snapshots[subId]!.data["updated_at"] = "2026-12-19T12:00:00.03999Z";
    ((newerRecording.snapshots[subId]!.data["items"] as Array<{ price: { id: string } }>)[0]!).price.id = proPriceId;

    const olderRecording = JSON.parse(JSON.stringify(oooRecording)) as RecordingV1;
    // Same millisecond, earlier microsecond (.03911Z < .03999Z): must NOT overwrite!
    olderRecording.snapshots[subId]!.data["updated_at"] = "2026-12-19T12:00:00.03911Z";
    ((olderRecording.snapshots[subId]!.data["items"] as Array<{ price: { id: string } }>)[0]!).price.id = starterPriceId;

    const mock = await startPaddleOfflineMock({
      recording: newerRecording,
      port: 0,
      env: { NODE_ENV: "test" },
    });
    mocks.push(mock);

    setEnv({
      DEMO_DATABASE_PATH: dbPath,
      CHARGEPROOF_PADDLE_API_URL: mock.url,
      PADDLE_SANDBOX_API_KEY: DUMMY_SANDBOX_KEY,
      PADDLE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
      NODE_ENV: "test",
    });

    expect((await fixedWebhookPost(makeSignedRequest(JSON.stringify(subUpdatedEvt.payload), TEST_WEBHOOK_SECRET))).status).toBe(200);
    mock.setRecording(olderRecording);
    expect((await fixedWebhookPost(makeSignedRequest(JSON.stringify(subCreatedEvt.payload), TEST_WEBHOOK_SECRET))).status).toBe(200);

    const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = verifyDb
        .prepare("SELECT price_id, updated_at FROM subscriptions WHERE id = ?")
        .get(subId) as { price_id: string; updated_at: string };
      expect(row.price_id).toBe(proPriceId);
      expect(row.updated_at).toBe("2026-12-19T12:00:00.039990000Z");
      const evtRow = verifyDb
        .prepare("SELECT status FROM processed_events WHERE event_id = ?")
        .get(subUpdatedEvt.id) as { status: string };
      expect(evtRow.status).toBe("completed");
    } finally {
      verifyDb.close();
    }
  });
});
