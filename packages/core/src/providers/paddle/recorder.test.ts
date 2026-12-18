import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { duplicateStormTransform } from "../../chaos/transforms.js";
import { assertNoSecrets } from "../../recording/redact.js";
import { loadRecording } from "../../recording/store.js";
import {
  PADDLE_SIMULATION_SINK_URL,
  PINNED_PADDLE_API_VERSION,
} from "./constants.js";
import { UnsafePaddleKeyError } from "./guard.js";
import type {
  PaddleApiClient,
  PaddleRawEntity,
  PaddleRawEvent,
  PaddleRawSimulationRunEvent,
} from "./http-client.js";
import { recordPaddleScenario } from "./recorder.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-paddle-rec-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function asyncIterableFrom<T>(items: T[]): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) {
        yield item;
      }
    },
  };
}

interface MockPaddleState {
  client: PaddleApiClient;
  createdSettingDestinations: string[];
  deletedSettingIds: string[];
  canceledSubscriptionIds: string[];
  simulationConfigs: Array<Record<string, unknown>>;
  seedSubscription: (sub: PaddleRawEntity, customer?: PaddleRawEntity) => void;
}

function createMockPaddle(options: { failSimulationRun?: boolean } = {}): MockPaddleState {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_01mock${String(++seq).padStart(10, "0")}`;

  const entities = new Map<string, PaddleRawEntity>();
  const events: PaddleRawEvent[] = [];
  const simRunEvents = new Map<string, PaddleRawSimulationRunEvent[]>();
  const createdSettingDestinations: string[] = [];
  const deletedSettingIds: string[] = [];
  const canceledSubscriptionIds: string[] = [];
  const simulationConfigs: Array<Record<string, unknown>> = [];

  const pushEvent = (eventType: string, data: Record<string, unknown>) => {
    const id = nextId("evt");
    // Real Paddle GET /events items do NOT include notification_id!
    events.push({
      event_id: id,
      event_type: eventType,
      occurred_at: new Date(1_765_908_000_000 + seq * 1000).toISOString(),
      data: JSON.parse(JSON.stringify(data)) as Record<string, unknown>,
    });
  };

  const client: PaddleApiClient = {
    createProduct: vi.fn(async (body) => {
      const obj: PaddleRawEntity = { id: nextId("pro"), ...body };
      entities.set(obj.id, obj);
      return obj;
    }),
    createPrice: vi.fn(async (body) => {
      const obj: PaddleRawEntity = { id: nextId("pri"), ...body };
      entities.set(obj.id, obj);
      return obj;
    }),
    createCustomer: vi.fn(async (body) => {
      const obj: PaddleRawEntity = { id: nextId("ctm"), status: "active", ...body };
      entities.set(obj.id, obj);
      return obj;
    }),
    createAddress: vi.fn(async (customerId, body) => {
      const obj: PaddleRawEntity = { id: nextId("add"), customer_id: customerId, ...body };
      entities.set(obj.id, obj);
      return obj;
    }),
    createTransaction: vi.fn(async (body) => {
      const obj: PaddleRawEntity = { id: nextId("txn"), status: "ready", ...body };
      entities.set(obj.id, obj);
      pushEvent("transaction.created", obj);
      return obj;
    }),
    updateTransaction: vi.fn(async (txnId, body) => {
      const txn = entities.get(txnId)!;
      Object.assign(txn, body);

      // Billing a manual recurring transaction automatically creates a real active subscription in Paddle.
      if (body["status"] === "billed" && !txn["subscription_id"]) {
        const items = (txn["items"] as Array<{ price_id: string; quantity: number }>) ?? [];
        const subId = nextId("sub");
        const sub: PaddleRawEntity = {
          id: subId,
          status: "active",
          customer_id: txn["customer_id"],
          address_id: txn["address_id"],
          collection_mode: txn["collection_mode"] ?? "manual",
          items: items.map((i) => ({
            status: "active",
            quantity: i.quantity,
            price: { id: i.price_id },
          })),
          custom_data: txn["custom_data"] ?? {},
        };
        entities.set(subId, sub);
        txn["subscription_id"] = subId;

        pushEvent("transaction.billed", txn);
        pushEvent("subscription.created", sub);
        pushEvent("subscription.activated", sub);
      }

      return txn;
    }),
    getSubscription: vi.fn(async (id) => {
      const obj = entities.get(id);
      if (!obj) throw new Error(`Subscription ${id} not found`);
      return obj;
    }),
    listSubscriptions: vi.fn(async (params) => {
      return [...entities.values()].filter(
        (e) =>
          e.id.startsWith("sub_") &&
          (!params?.customer_id || e["customer_id"] === params.customer_id),
      );
    }),
    updateSubscription: vi.fn(async (id, body) => {
      const sub = entities.get(id)!;
      if (Array.isArray(body["items"])) {
        sub["items"] = (body["items"] as Array<{ price_id: string; quantity: number }>).map(
          (i) => ({ status: "active", quantity: i.quantity, price: { id: i.price_id } }),
        );
      }
      if (body["custom_data"]) {
        sub["custom_data"] = body["custom_data"];
      }
      pushEvent("subscription.updated", sub);
      return sub;
    }),
    cancelSubscription: vi.fn(async (id) => {
      canceledSubscriptionIds.push(id);
      const sub = entities.get(id)!;
      sub["status"] = "canceled";
      return sub;
    }),
    getTransaction: vi.fn(async (id) => entities.get(id)!),
    getCustomer: vi.fn(async (id) => entities.get(id)!),
    getAddress: vi.fn(async (_c, id) => entities.get(id)!),
    getProduct: vi.fn(async (id) => entities.get(id)!),
    getPrice: vi.fn(async (id) => entities.get(id)!),
    getDiscount: vi.fn(async (id) => entities.get(id)!),
    listEvents: vi.fn(() => {
      const unrelatedNoise: PaddleRawEvent = {
        event_id: "evt_01unrelated00000000000000",
        event_type: "subscription.canceled",
        occurred_at: new Date(1_765_908_000_000).toISOString(),
        data: { id: "sub_01unrelated00000000000000", customer_id: "ctm_01unrelated00000000000000" },
      };
      return asyncIterableFrom([unrelatedNoise, ...events]);
    }),
    createNotificationSetting: vi.fn(async (body) => {
      createdSettingDestinations.push(String(body["destination"] ?? ""));
      const obj: PaddleRawEntity = {
        id: nextId("ntfset"),
        endpoint_secret_key: "pdl_ntfset_mustBeRedactedIfEverPresent",
        ...body,
      };
      entities.set(obj.id, obj);
      return obj;
    }),
    deleteNotificationSetting: vi.fn(async (id) => {
      deletedSettingIds.push(id);
      entities.delete(id);
    }),
    listNotificationSettings: vi.fn(async () =>
      [...entities.values()].filter((e) => e.id.startsWith("ntfset_")),
    ),
    createSimulation: vi.fn(async (body) => {
      if (typeof body["name"] === "string" && body["name"].length > 50) {
        throw new Error(
          `Paddle API error (HTTP 400) [invalid_field]: name must not be greater than 50 characters (got ${body["name"].length}).`,
        );
      }
      simulationConfigs.push(body);
      const obj: PaddleRawEntity = { id: nextId("ntfsim"), ...body };
      entities.set(obj.id, obj);
      return obj;
    }),
    createSimulationRun: vi.fn(async (simId) => {
      if (options.failSimulationRun) {
        throw new Error("Simulated network failure during run creation");
      }
      const sim = entities.get(simId)!;
      const runId = nextId("ntfsimrun");
      const cfg = (sim["config"] as Record<string, Record<string, unknown>>) ?? {};
      const renewal = cfg["subscription_renewal"] ?? {};
      const subId = String((renewal["entities"] as Record<string, unknown>)?.["subscription_id"] ?? "");
      const outcome = String((renewal["options"] as Record<string, unknown>)?.["payment_outcome"] ?? "");
      const sub = entities.get(subId)!;

      const makeSimEvt = (eventType: string, statusOverride: string): PaddleRawSimulationRunEvent => {
        const evtId = nextId("ntfsimevt");
        const ntfId = nextId("ntfsimntf"); // Real Paddle simulation payloads use ntfsimevt_ and ntfsimntf_ IDs.
        const occurredAt = new Date(1_765_909_000_000 + seq * 1000).toISOString();
        const wireBody = JSON.stringify({
          event_id: evtId,
          event_type: eventType,
          occurred_at: occurredAt,
          notification_id: ntfId,
          data: {
            ...sub,
            status: statusOverride,
          },
        });
        return {
          id: evtId,
          status: "failed", // Even when delivery to chargeproof-sink.invalid fails, request.body is populated!
          event_type: eventType,
          request: { body: wireBody },
          response: null,
          created_at: occurredAt,
        };
      };

      if (outcome === "recovered_existing_payment_method") {
        simRunEvents.set(runId, [
          makeSimEvt("transaction.payment_failed", "past_due"),
          makeSimEvt("subscription.past_due", "past_due"),
          makeSimEvt("subscription.updated", "active"),
        ]);
      } else {
        simRunEvents.set(runId, [
          makeSimEvt("transaction.payment_failed", "past_due"),
          makeSimEvt("subscription.past_due", "past_due"),
          makeSimEvt("subscription.canceled", "canceled"),
        ]);
      }

      const runObj: PaddleRawEntity = { id: runId, status: "completed", simulation_id: simId };
      entities.set(runId, runObj);
      return runObj;
    }),
    getSimulationRun: vi.fn(async (_simId, runId) => entities.get(runId)!),
    listSimulationRunEvents: vi.fn(async (_simId, runId) => simRunEvents.get(runId) ?? []),
  };

  return {
    client,
    createdSettingDestinations,
    deletedSettingIds,
    canceledSubscriptionIds,
    simulationConfigs,
    seedSubscription: (sub, customer) => {
      entities.set(sub.id, sub);
      if (customer) {
        entities.set(customer.id, customer);
      }
    },
  };
}

describe("recordPaddleScenario (mocked Paddle Sandbox API)", () => {
  it("refuses pdl_live_apikey_ BEFORE making any Paddle API call", async () => {
    const mock = createMockPaddle();
    await expect(
      recordPaddleScenario({
        scenario: "duplicate-storm",
        apiKey: "pdl_live_apikey_01shouldneverbecalled",
        paddleClient: mock.client,
      }),
    ).rejects.toThrow(UnsafePaddleKeyError);

    expect(mock.client.createProduct).not.toHaveBeenCalled();
  });

  it("records duplicate-storm & out-of-order via manual billed transactions, synthesizes deterministic notification_id, and captures flat snapshots", async () => {
    const dir = createTempDir();
    const mock = createMockPaddle();

    const dup = await recordPaddleScenario({
      scenario: "duplicate-storm",
      apiKey: "pdl_sdbx_apikey_mock123",
      recordingsDir: dir,
      paddleClient: mock.client,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      quiescencePass: false,
    });

    expect(dup.recording.provider).toBe("paddle");
    expect(dup.recording.apiVersion).toBe(PINNED_PADDLE_API_VERSION);
    expect(dup.recording.mode).toBe("sandbox");
    expect(dup.recording.metadata.collectionMode).toBe("manual");
    expect(dup.recording.metadata.synthesizedFields).toEqual(["notification_id"]);

    // Every captured event from GET /events has a deterministic ntf_ notification_id,
    // and duplicate-storm deliveries share the exact same notification_id (like real Paddle retries).
    const plan = duplicateStormTransform(dup.recording, { seed: 42 });
    const parsedNtfIds = new Set(
      plan.waves[0]!.steps.map((s) => (JSON.parse(s.rawBody) as { notification_id: string }).notification_id),
    );
    expect(parsedNtfIds.size).toBe(1);
    expect([...parsedNtfIds][0]).toMatch(/^ntf_01[0-9a-hjkmnp-tv-z]{24}$/);

    // Out-of-order upgrades starter -> pro and records canonical final priceId.
    const ooo = await recordPaddleScenario({
      scenario: "out-of-order",
      apiKey: "pdl_sdbx_apikey_mock123",
      recordingsDir: dir,
      paddleClient: mock.client,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      quiescencePass: false,
    });
    expect(ooo.recording.events.map((e) => e.type)).toContain("subscription.updated");
    expect(ooo.recording.metadata.expectedFinalState["priceId"]).toBe(
      ooo.recording.metadata.objects["proPriceId"],
    );

    const resources = new Set(Object.values(ooo.recording.snapshots).map((s) => s.resource));
    expect(resources).toEqual(
      new Set(["product", "price", "customer", "address", "transaction", "subscription"]),
    );

    // Derived tampered-signature and replay-attack make 0 new Paddle API calls.
    vi.clearAllMocks();
    const tampered = await recordPaddleScenario({
      scenario: "tampered-signature",
      recordingsDir: dir,
      paddleClient: mock.client,
    });
    const replay = await recordPaddleScenario({
      scenario: "replay-attack",
      recordingsDir: dir,
      paddleClient: mock.client,
    });
    expect(tampered.derivedFrom).toBe("duplicate-storm");
    expect(replay.derivedFrom).toBe("duplicate-storm");
    expect(mock.client.createProduct).not.toHaveBeenCalled();

    // Synthetic unknown-events labels every event synthetic: true with 0 API calls.
    const unknown = await recordPaddleScenario({
      scenario: "unknown-events",
      recordingsDir: dir,
      seed: 2026,
      paddleClient: mock.client,
    });
    expect(unknown.recording.metadata.synthetic).toBe(true);
    expect(unknown.recording.events.every((e) => e.synthetic === true)).toBe(true);

    // All saved recordings pass secret scan and reload cleanly.
    for (const name of [
      "duplicate-storm",
      "out-of-order",
      "tampered-signature",
      "replay-attack",
      "unknown-events",
    ]) {
      const reloaded = loadRecording(dir, name);
      expect(() => assertNoSecrets(JSON.stringify(reloaded))).not.toThrow();
    }
  });

  it("enforces automatic subscriptions for dunning, prints checkout instructions when missing, uses chargeproof-sink.invalid, cancels Sub B, and cleans up notification setting on failure", async () => {
    const mock = createMockPaddle();

    // Missing IDs -> error includes checkout instructions.
    await expect(
      recordPaddleScenario({
        scenario: "dunning",
        apiKey: "pdl_sdbx_apikey_mock123",
        paddleClient: mock.client,
      }),
    ).rejects.toThrow(/4242 4242 4242 4242/);

    // Manual collection_mode subscription -> refused with clear message.
    mock.seedSubscription({
      id: "sub_01manual00000000000000001",
      status: "active",
      collection_mode: "manual",
      customer_id: "ctm_01manual00000000000000001",
    });
    mock.seedSubscription({
      id: "sub_01auto0000000000000000002",
      status: "active",
      collection_mode: "automatic",
      customer_id: "ctm_01auto0000000000000000002",
    });

    await expect(
      recordPaddleScenario({
        scenario: "dunning",
        apiKey: "pdl_sdbx_apikey_mock123",
        subscriptionAId: "sub_01manual00000000000000001",
        subscriptionBId: "sub_01auto0000000000000000002",
        paddleClient: mock.client,
      }),
    ).rejects.toThrow(/collection_mode "manual"/i);

    // Valid automatic Sub A & Sub B -> Sub A recovered (active), Sub B failed + real cancel!
    mock.seedSubscription(
      {
        id: "sub_01autoA000000000000000001",
        status: "active",
        collection_mode: "automatic",
        customer_id: "ctm_01autoA000000000000000001",
      },
      { id: "ctm_01autoA000000000000000001", email: "a@example.com", status: "active" },
    );
    mock.seedSubscription(
      {
        id: "sub_01autoB000000000000000002",
        status: "active",
        collection_mode: "automatic",
        customer_id: "ctm_01autoB000000000000000002",
      },
      { id: "ctm_01autoB000000000000000002", email: "b@example.com", status: "active" },
    );

    const dunning = await recordPaddleScenario({
      scenario: "dunning",
      apiKey: "pdl_sdbx_apikey_mock123",
      subscriptionAId: "sub_01autoA000000000000000001",
      subscriptionBId: "sub_01autoB000000000000000002",
      paddleClient: mock.client,
      handleSigint: false,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
    });

    // Uses reserved RFC 2606 .invalid sink URL (never example.com).
    expect(mock.createdSettingDestinations).toEqual([PADDLE_SIMULATION_SINK_URL]);
    // Temporary simulation notification setting was deleted in finally.
    expect(mock.deletedSettingIds).toHaveLength(1);
    // Sub B was canceled for real while Sub A stays active!
    expect(mock.canceledSubscriptionIds).toEqual(["sub_01autoB000000000000000002"]);
    expect(dunning.recording.metadata.collectionMode).toBe("automatic");
    // Simulation run payloads already carry real notification_id -> synthesizedFields is empty!
    expect(dunning.recording.metadata.synthesizedFields).toEqual([]);
    expect(dunning.recording.metadata.expectedFinalState).toEqual({
      subscriptionAStatus: "active",
      subscriptionBStatus: "canceled",
    });

    // Verify cleanup also runs in finally if simulation fails mid-run.
    const failingMock = createMockPaddle({ failSimulationRun: true });
    failingMock.seedSubscription({
      id: "sub_01failA000000000000000001",
      status: "active",
      collection_mode: "automatic",
      customer_id: "ctm_01failA000000000000000001",
    });
    failingMock.seedSubscription({
      id: "sub_01failB000000000000000002",
      status: "active",
      collection_mode: "automatic",
      customer_id: "ctm_01failB000000000000000002",
    });

    await expect(
      recordPaddleScenario({
        scenario: "dunning",
        apiKey: "pdl_sdbx_apikey_mock123",
        subscriptionAId: "sub_01failA000000000000000001",
        subscriptionBId: "sub_01failB000000000000000002",
        paddleClient: failingMock.client,
        handleSigint: false,
      }),
    ).rejects.toThrow(/Simulated network failure/);

    expect(failingMock.deletedSettingIds).toHaveLength(1);
  });
});
