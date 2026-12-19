import { ApiError, Paddle } from "@paddle/paddle-node-sdk";
import { afterEach, describe, expect, it } from "vitest";
import type { RecordingV1 } from "../../recording/schema.js";
import { paddleClientOptions, PINNED_PADDLE_API_VERSION } from "./constants.js";
import {
  startPaddleOfflineMock,
  type PaddleOfflineMockServer,
} from "./mock-server.js";

function makeSubscriptionSnapshot(input: {
  id: string;
  customerId: string;
  status: string;
  priceId: string;
  productId: string;
  collectionMode?: "automatic" | "manual";
}): Record<string, unknown> {
  return {
    id: input.id,
    status: input.status,
    customer_id: input.customerId,
    address_id: "add_01mockaddr00000000000001",
    business_id: null,
    currency_code: "USD",
    created_at: "2026-12-18T18:00:00.000Z",
    updated_at: "2026-12-18T18:05:00.000Z",
    started_at: "2026-12-18T18:00:00.000Z",
    first_billed_at: "2026-12-18T18:00:00.000Z",
    next_billed_at: input.status === "canceled" ? null : "2027-01-18T18:00:00.000Z",
    paused_at: null,
    canceled_at: input.status === "canceled" ? "2026-12-18T18:05:00.000Z" : null,
    discount: null,
    collection_mode: input.collectionMode ?? "automatic",
    billing_details: null,
    current_billing_period: {
      starts_at: "2026-12-18T18:00:00.000Z",
      ends_at: "2027-01-18T18:00:00.000Z",
    },
    billing_cycle: { interval: "month", frequency: 1 },
    scheduled_change: null,
    management_urls: null,
    custom_data: null,
    import_meta: null,
    items: [
      {
        status: input.status === "canceled" ? "inactive" : "active",
        quantity: 1,
        recurring: true,
        created_at: "2026-12-18T18:00:00.000Z",
        updated_at: "2026-12-18T18:05:00.000Z",
        previously_billed_at: "2026-12-18T18:00:00.000Z",
        next_billed_at: input.status === "canceled" ? null : "2027-01-18T18:00:00.000Z",
        trial_dates: null,
        price: {
          id: input.priceId,
          product_id: input.productId,
          type: "standard",
          name: "Pro Monthly",
          description: "Pro Monthly",
          billing_cycle: { interval: "month", frequency: 1 },
          trial_period: null,
          tax_mode: "account_setting",
          unit_price: { amount: "2000", currency_code: "USD" },
          unit_price_overrides: [],
          quantity: { minimum: 1, maximum: 100 },
          status: "active",
          custom_data: null,
          import_meta: null,
          created_at: "2026-12-18T17:00:00.000Z",
          updated_at: "2026-12-18T17:00:00.000Z",
        },
        product: {
          id: input.productId,
          name: "Chargeproof Pro",
          type: "standard",
          description: null,
          tax_category: "standard",
          image_url: null,
          custom_data: null,
          status: "active",
          import_meta: null,
          created_at: "2026-12-18T17:00:00.000Z",
          updated_at: "2026-12-18T17:00:00.000Z",
        },
      },
    ],
  };
}

function makeTransactionSnapshot(input: {
  id: string;
  customerId: string;
  subscriptionId: string;
  status: string;
}): Record<string, unknown> {
  return {
    id: input.id,
    status: input.status,
    customer_id: input.customerId,
    address_id: "add_01mockaddr00000000000001",
    business_id: null,
    custom_data: null,
    currency_code: "USD",
    origin: "subscription_recurring",
    subscription_id: input.subscriptionId,
    invoice_id: null,
    invoice_number: null,
    collection_mode: "automatic",
    discount_id: null,
    billing_details: null,
    billing_period: null,
    items: [],
    details: null,
    payments: [],
    checkout: null,
    created_at: "2026-12-18T18:00:00.000Z",
    updated_at: "2026-12-18T18:00:00.000Z",
    billed_at: "2026-12-18T18:00:00.000Z",
    revised_at: null,
  };
}

function makeFixtureRecording(): RecordingV1 {
  const customerId = "ctm_01shared00000000000001";
  const subAId = "sub_01active00000000000001";
  const subBId = "sub_01cancel00000000000002";
  const txnAId = "txn_01mocktxn0000000000001";
  const txnBId = "txn_01mocktxn0000000000002";

  return {
    schemaVersion: 1,
    provider: "paddle",
    scenario: "dunning",
    recordedAt: "2026-12-18T18:10:00.000Z",
    apiVersion: PINNED_PADDLE_API_VERSION,
    mode: "sandbox",
    metadata: {
      recorderVersion: "0.1.0",
      synthesizedFields: [],
      testClockIds: [],
      simulationIds: [],
      objects: {
        customerAId: customerId,
        customerBId: customerId,
        subscriptionAId: subAId,
        subscriptionBId: subBId,
      },
      expectedFinalState: {
        subscriptionAStatus: "active",
        subscriptionBStatus: "canceled",
      },
    },
    snapshots: {
      [customerId]: {
        resource: "customer",
        data: {
          id: customerId,
          name: "Shared Customer",
          email: "chargeproof+shared@example.com",
          marketing_consent: false,
          status: "active",
          custom_data: null,
          locale: "en",
          created_at: "2026-12-18T17:00:00.000Z",
          updated_at: "2026-12-18T17:00:00.000Z",
          import_meta: null,
        },
      },
      [subAId]: {
        resource: "subscription",
        data: makeSubscriptionSnapshot({
          id: subAId,
          customerId,
          status: "active",
          priceId: "pri_01pro00000000000000001",
          productId: "pro_01mock0000000000000001",
        }),
      },
      [subBId]: {
        resource: "subscription",
        data: makeSubscriptionSnapshot({
          id: subBId,
          customerId,
          status: "canceled",
          priceId: "pri_01starter0000000000002",
          productId: "pro_01mock0000000000000001",
        }),
      },
      [txnAId]: {
        resource: "transaction",
        data: makeTransactionSnapshot({
          id: txnAId,
          customerId,
          subscriptionId: subAId,
          status: "completed",
        }),
      },
      [txnBId]: {
        resource: "transaction",
        data: makeTransactionSnapshot({
          id: txnBId,
          customerId,
          subscriptionId: subBId,
          status: "past_due",
        }),
      },
    },
    events: [
      {
        id: "ntfsimevt_01mock0000000001",
        type: "subscription.updated",
        occurredAt: "2026-12-18T18:05:00.000Z",
        payload: {
          event_id: "ntfsimevt_01mock0000000001",
          event_type: "subscription.updated",
          occurred_at: "2026-12-18T18:05:00.000Z",
          notification_id: "ntfsimntf_01mock0000000001",
          data: { id: subAId, customer_id: customerId, status: "active" },
        },
      },
    ],
  };
}

const activeMocks: PaddleOfflineMockServer[] = [];

afterEach(async () => {
  while (activeMocks.length > 0) {
    await activeMocks.pop()!.close();
  }
});

describe("startPaddleOfflineMock", () => {
  it("serves subscriptions, transactions, and customers in official Paddle SDK shapes with filters", async () => {
    const mock = await startPaddleOfflineMock({
      recording: makeFixtureRecording(),
      port: 0,
      env: { NODE_ENV: "test" },
    });
    activeMocks.push(mock);

    const apiKey = "pdl_sdbx_apikey_offline_dummy_000000";
    const paddle = new Paddle(
      apiKey,
      paddleClientOptions({
        apiKey,
        env: { CHARGEPROOF_PADDLE_API_URL: mock.url, NODE_ENV: "test" },
      }),
    );

    // GET /subscriptions/:id
    const subA = await paddle.subscriptions.get("sub_01active00000000000001");
    expect(subA.id).toBe("sub_01active00000000000001");
    expect(subA.status).toBe("active");
    expect(subA.items[0]?.price.id).toBe("pri_01pro00000000000000001");

    const subB = await paddle.subscriptions.get("sub_01cancel00000000000002");
    expect(subB.id).toBe("sub_01cancel00000000000002");
    expect(subB.status).toBe("canceled");

    // GET /subscriptions (one customer with two subscriptions in different states)
    const allSubsForCustomer = await paddle.subscriptions
      .list({ customerId: ["ctm_01shared00000000000001"] })
      .next();
    expect(allSubsForCustomer.map((s) => s.id).sort()).toEqual([
      "sub_01active00000000000001",
      "sub_01cancel00000000000002",
    ]);

    const onlyCanceled = await paddle.subscriptions
      .list({ customerId: ["ctm_01shared00000000000001"], status: ["canceled"] })
      .next();
    expect(onlyCanceled.map((s) => s.id)).toEqual(["sub_01cancel00000000000002"]);

    // GET /transactions/:id & GET /transactions?subscription_id=...
    const txnA = await paddle.transactions.get("txn_01mocktxn0000000000001");
    expect(txnA.id).toBe("txn_01mocktxn0000000000001");
    expect(txnA.subscriptionId).toBe("sub_01active00000000000001");

    const txnsForSubB = await paddle.transactions
      .list({ subscriptionId: ["sub_01cancel00000000000002"] })
      .next();
    expect(txnsForSubB.map((t) => t.id)).toEqual(["txn_01mocktxn0000000000002"]);

    // GET /customers/:id
    const customer = await paddle.customers.get("ctm_01shared00000000000001");
    expect(customer.id).toBe("ctm_01shared00000000000001");
    expect(customer.email).toBe("chargeproof+shared@example.com");

    expect(mock.getWarnings()).toEqual([]);
    expect(mock.getRequestLog().length).toBe(7);
  });

  it("returns real-shaped 404 entity_not_found and 501 for unsupported endpoints", async () => {
    const mock = await startPaddleOfflineMock({
      recording: makeFixtureRecording(),
      port: 0,
      env: { NODE_ENV: "test" },
    });
    activeMocks.push(mock);

    const apiKey = "pdl_sdbx_apikey_offline_dummy_000000";
    const paddle = new Paddle(
      apiKey,
      paddleClientOptions({
        apiKey,
        env: { CHARGEPROOF_PADDLE_API_URL: mock.url, NODE_ENV: "test" },
      }),
    );

    // Missing subscription -> Paddle ApiError 404 entity_not_found
    let caught404: unknown;
    try {
      await paddle.subscriptions.get("sub_01doesnotexist00000001");
    } catch (error) {
      caught404 = error;
    }
    expect(caught404).toBeInstanceOf(ApiError);
    expect((caught404 as ApiError).status).toBe(404);
    expect((caught404 as ApiError).code).toBe("entity_not_found");

    // Unsupported GET /products/:id -> HTTP 501 naming exact method and path
    let caught501: unknown;
    try {
      await paddle.products.get("pro_01mock0000000000000001");
    } catch (error) {
      caught501 = error;
    }
    expect(caught501).toBeInstanceOf(ApiError);
    expect((caught501 as ApiError).status).toBe(501);
    expect((caught501 as ApiError).code).toBe("offline_endpoint_not_supported");
    expect((caught501 as ApiError).detail).toContain("GET /products/pro_01mock0000000000000001");

    // Unsupported POST /subscriptions -> HTTP 501
    const postRes = await fetch(`${mock.url}/subscriptions`, {
      method: "POST",
      headers: { Authorization: "Bearer pdl_sdbx_apikey_offline_dummy_000000" },
    });
    expect(postRes.status).toBe(501);
    const postJson = (await postRes.json()) as { error: { detail: string } };
    expect(postJson.error.detail).toContain("POST /subscriptions");
  });

  it("logs a warning on Paddle-Version mismatch while still serving the snapshot", async () => {
    const mock = await startPaddleOfflineMock({
      recording: makeFixtureRecording(),
      port: 0,
      env: { NODE_ENV: "test" },
    });
    activeMocks.push(mock);

    const res = await fetch(`${mock.url}/subscriptions/sub_01active00000000000001`, {
      headers: {
        Authorization: "Bearer pdl_sdbx_apikey_offline_dummy_000000",
        "Paddle-Version": "2",
      },
    });
    expect(res.status).toBe(200);
    expect(mock.getWarnings()).toHaveLength(1);
    expect(mock.getWarnings()[0]).toMatch(/Paddle-Version "2".*recording apiVersion "1"/);
  });

  it("refuses NODE_ENV=production on startup and rejects pdl_live_apikey_ with HTTP 403", async () => {
    await expect(
      startPaddleOfflineMock({
        recording: makeFixtureRecording(),
        port: 0,
        env: { NODE_ENV: "production" },
      }),
    ).rejects.toThrow(/NODE_ENV is "production"/);

    const mock = await startPaddleOfflineMock({
      recording: makeFixtureRecording(),
      port: 0,
      env: { NODE_ENV: "test" },
    });
    activeMocks.push(mock);

    const res = await fetch(`${mock.url}/subscriptions/sub_01active00000000000001`, {
      headers: {
        Authorization: "Bearer pdl_live_apikey_01shouldneverbeaccepted",
      },
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: { code: string; detail: string } };
    expect(json.error.code).toBe("forbidden");
    expect(json.error.detail).toMatch(/pdl_live_apikey_/);
  });

  it("returns 400 for malformed percent-encoding, 404 for prototype keys, and caps warnings", async () => {
    const mock = await startPaddleOfflineMock({
      recording: makeFixtureRecording(),
      port: 0,
      env: { NODE_ENV: "test" },
    });
    activeMocks.push(mock);

    const badEncodingRes = await fetch(`${mock.url}/subscriptions/%E0%A4%A`);
    expect(badEncodingRes.status).toBe(400);

    const protoRes = await fetch(`${mock.url}/subscriptions/toString`);
    expect(protoRes.status).toBe(404);

    for (let i = 0; i < 65; i++) {
      await fetch(`${mock.url}/subscriptions/sub_01active00000000000001`, {
        headers: { "Paddle-Version": `v-spam-${i}` },
      });
    }
    expect(mock.getWarnings().length).toBeLessThanOrEqual(51);
    expect(mock.getWarnings().some((w) => /warning limit/i.test(w))).toBe(true);
  });
});
