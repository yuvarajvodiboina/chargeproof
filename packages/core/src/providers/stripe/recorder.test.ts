import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventCaptureTimeoutError } from "../../recording/errors.js";
import { loadRecording } from "../../recording/store.js";
import { advanceTestClockAndWait } from "./clock.js";
import { PINNED_STRIPE_API_VERSION } from "./constants.js";
import { UnsafeStripeKeyError } from "./guard.js";
import { pollRunEvents, type StripeEventLike } from "./poller.js";
import {
  recordStripeScenario,
  type StripeRecorderClient,
  type StripeSubscriptionLike,
} from "./recorder.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-stripe-rec-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function asyncIterableFromPages<T>(pages: T[][]): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const page of pages) {
        for (const item of page) {
          yield item;
        }
      }
    },
  };
}

interface MockStripeState {
  client: StripeRecorderClient;
  createdIdempotencyKeys: string[];
  createdMetadataTags: Array<Record<string, string> | undefined>;
  createdEmails: string[];
  attachedTestCards: string[];
  deletedClocks: string[];
  clockRetrieveCounts: Record<string, number>;
}

function createMockStripe(options: {
  dunningTerminalStatus?: "canceled" | "unpaid" | "past_due";
  eventLagPolls?: number;
} = {}): MockStripeState {
  const terminalStatus = options.dunningTerminalStatus ?? "canceled";
  const eventLagPolls = options.eventLagPolls ?? 0;

  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_mock${++seq}`;

  const createdIdempotencyKeys: string[] = [];
  const createdMetadataTags: Array<Record<string, string> | undefined> = [];
  const createdEmails: string[] = [];
  const attachedTestCards: string[] = [];
  const deletedClocks: string[] = [];
  const clockRetrieveCounts: Record<string, number> = {};

  const objects = new Map<string, Record<string, unknown>>();
  const clocks = new Map<string, { id: string; frozen_time: number; status: string; advances: number }>();
  const events: StripeEventLike[] = [];
  let eventListCalls = 0;

  const pushEvent = (type: string, obj: Record<string, unknown>, createdOffset = 0) => {
    events.push({
      id: nextId("evt"),
      object: "event",
      type,
      api_version: PINNED_STRIPE_API_VERSION,
      created: Math.floor(Date.now() / 1000) + createdOffset,
      livemode: false,
      data: { object: JSON.parse(JSON.stringify(obj)) as Record<string, unknown> },
    });
  };

  const client: StripeRecorderClient = {
    products: {
      create: vi.fn(async (params, opts) => {
        if (opts?.idempotencyKey) createdIdempotencyKeys.push(opts.idempotencyKey);
        createdMetadataTags.push(params.metadata);
        const obj = { id: nextId("prod"), object: "product", name: params.name, metadata: params.metadata ?? {} };
        objects.set(obj.id, obj);
        return obj;
      }),
      retrieve: vi.fn(async (id) => objects.get(id)!),
    },
    prices: {
      create: vi.fn(async (params, opts) => {
        if (opts?.idempotencyKey) createdIdempotencyKeys.push(opts.idempotencyKey);
        createdMetadataTags.push(params.metadata);
        const obj = {
          id: nextId("price"),
          object: "price",
          product: params.product,
          unit_amount: params.unit_amount,
          currency: params.currency,
          recurring: params.recurring,
          metadata: params.metadata ?? {},
        };
        objects.set(obj.id, obj);
        return obj;
      }),
      retrieve: vi.fn(async (id) => objects.get(id)!),
    },
    customers: {
      create: vi.fn(async (params, opts) => {
        if (opts?.idempotencyKey) createdIdempotencyKeys.push(opts.idempotencyKey);
        createdMetadataTags.push(params.metadata);
        createdEmails.push(params.email);
        const obj = {
          id: nextId("cus"),
          object: "customer",
          email: params.email,
          name: params.name,
          test_clock: params.test_clock ?? null,
          metadata: params.metadata ?? {},
        };
        objects.set(obj.id, obj);
        return obj;
      }),
      update: vi.fn(async (id, params) => {
        const obj = objects.get(id)!;
        obj["invoice_settings"] = params.invoice_settings;
        return obj as { id: string; object: string };
      }),
      retrieve: vi.fn(async (id) => objects.get(id)!),
      del: vi.fn(async (id) => {
        objects.delete(id);
        return { id, deleted: true };
      }),
    },
    paymentMethods: {
      attach: vi.fn(async (pmToken, params, opts) => {
        if (opts?.idempotencyKey) createdIdempotencyKeys.push(opts.idempotencyKey);
        attachedTestCards.push(pmToken);
        const obj = {
          id: nextId("pm"),
          object: "payment_method",
          customer: params.customer,
          type: "card",
        };
        objects.set(obj.id, obj);
        return obj;
      }),
      retrieve: vi.fn(async (id) => objects.get(id)!),
    },
    subscriptions: {
      create: vi.fn(async (params, opts) => {
        if (opts?.idempotencyKey) createdIdempotencyKeys.push(opts.idempotencyKey);
        createdMetadataTags.push(params.metadata);

        const priceId = params.items[0]!.price;
        const siId = nextId("si");
        const chargeId = nextId("ch");
        const piId = nextId("pi");
        const invId = nextId("in");
        const subId = nextId("sub");

        objects.set(siId, { id: siId, object: "subscription_item", subscription: subId, price: { id: priceId, object: "price" } });
        objects.set(chargeId, { id: chargeId, object: "charge", customer: params.customer, payment_intent: piId, status: "succeeded" });
        objects.set(piId, {
          id: piId,
          object: "payment_intent",
          customer: params.customer,
          latest_charge: chargeId,
          client_secret: `${piId}_secret_mustBeRedacted`,
          status: "succeeded",
        });
        const invObj = {
          id: invId,
          object: "invoice",
          customer: params.customer,
          subscription: subId,
          payment_intent: piId,
          charge: chargeId,
          status: "paid",
        };
        objects.set(invId, invObj);

        const subObj: StripeSubscriptionLike = {
          id: subId,
          object: "subscription",
          customer: params.customer,
          status: "active",
          latest_invoice: invId,
          default_payment_method: params.default_payment_method ?? null,
          items: { object: "list", data: [{ id: siId, price: { id: priceId } }] },
          metadata: params.metadata ?? {},
        };
        objects.set(subId, subObj);

        pushEvent("customer.subscription.created", subObj, 1);
        pushEvent("invoice.paid", invObj, 2);
        return subObj;
      }),
      update: vi.fn(async (id, params) => {
        const sub = objects.get(id) as StripeSubscriptionLike;
        if (params.items?.[0]) {
          const currentItem = sub.items!.data[0]!;
          currentItem.price = { id: params.items[0].price };
        }
        if (params.default_payment_method) {
          sub["default_payment_method"] = params.default_payment_method;
        }
        if (params.metadata) {
          sub["metadata"] = { ...(sub["metadata"] as Record<string, string>), ...params.metadata };
        }
        pushEvent("customer.subscription.updated", sub, 3);
        return sub;
      }),
      retrieve: vi.fn(async (id) => objects.get(id) as StripeSubscriptionLike),
    },
    subscriptionItems: { retrieve: vi.fn(async (id) => objects.get(id)!) },
    invoices: { retrieve: vi.fn(async (id) => objects.get(id)!) },
    paymentIntents: { retrieve: vi.fn(async (id) => objects.get(id)!) },
    charges: { retrieve: vi.fn(async (id) => objects.get(id)!) },
    events: {
      list: vi.fn(() => {
        eventListCalls++;
        const noiseEvent: StripeEventLike = {
          id: "evt_unrelated_account_noise",
          object: "event",
          type: "customer.subscription.deleted",
          api_version: PINNED_STRIPE_API_VERSION,
          created: Math.floor(Date.now() / 1000),
          livemode: false,
          data: { object: { id: "sub_other_team_999", customer: "cus_other_team_999" } },
        };

        if (eventListCalls <= eventLagPolls) {
          return asyncIterableFromPages([[noiseEvent]]);
        }

        const mid = Math.ceil(events.length / 2);
        return asyncIterableFromPages([
          [noiseEvent, ...events.slice(0, mid)],
          events.slice(mid),
        ]);
      }),
    },
    testHelpers: {
      testClocks: {
        create: vi.fn(async (params, opts) => {
          if (opts?.idempotencyKey) createdIdempotencyKeys.push(opts.idempotencyKey);
          const id = nextId("clock");
          const clock = { id, frozen_time: params.frozen_time, status: "ready", advances: 0 };
          clocks.set(id, clock);
          clockRetrieveCounts[id] = 0;
          return { id, frozen_time: clock.frozen_time, status: clock.status };
        }),
        advance: vi.fn(async (id, params) => {
          const clock = clocks.get(id)!;
          clock.frozen_time = params.frozen_time;
          clock.advances++;
          clock.status = "advancing";

          const customer = [...objects.values()].find(
            (o) => o["object"] === "customer" && o["test_clock"] === id,
          );
          const sub = customer
            ? ([...objects.values()].find(
                (o) => o["object"] === "subscription" && o["customer"] === customer["id"],
              ) as StripeSubscriptionLike | undefined)
            : undefined;

          if (sub && customer) {
            const role = (customer["metadata"] as Record<string, string>)["chargeproof_role"];
            const failedInvId = nextId("in");
            const failedInv = {
              id: failedInvId,
              object: "invoice",
              customer: customer["id"],
              subscription: sub.id,
              status: "open",
            };
            objects.set(failedInvId, failedInv);
            pushEvent("invoice.payment_failed", failedInv, 10 + clock.advances);

            if (role === "past_due") {
              sub.status = "past_due";
              pushEvent("customer.subscription.updated", sub, 11 + clock.advances);
            } else if (role === "terminal") {
              if (clock.advances < 3) {
                sub.status = "past_due";
                pushEvent("customer.subscription.updated", sub, 11 + clock.advances);
              } else {
                sub.status = terminalStatus;
                if (terminalStatus === "canceled") {
                  pushEvent("customer.subscription.deleted", sub, 12 + clock.advances);
                } else {
                  pushEvent("customer.subscription.updated", sub, 12 + clock.advances);
                }
              }
            }
          }

          return { id, frozen_time: clock.frozen_time, status: "advancing" };
        }),
        retrieve: vi.fn(async (id) => {
          const clock = clocks.get(id)!;
          clockRetrieveCounts[id] = (clockRetrieveCounts[id] ?? 0) + 1;
          clock.status = "ready";
          return { id, frozen_time: clock.frozen_time, status: clock.status };
        }),
        del: vi.fn(async (id) => {
          deletedClocks.push(id);
          clocks.delete(id);
          return { id, deleted: true };
        }),
      },
    },
  };

  return {
    client,
    createdIdempotencyKeys,
    createdMetadataTags,
    createdEmails,
    attachedTestCards,
    deletedClocks,
    clockRetrieveCounts,
  };
}

describe("recordStripeScenario (experimental mocked Stripe client)", () => {
  it("refuses sk_live_ keys BEFORE making any Stripe API call", async () => {
    const mock = createMockStripe();
    await expect(
      recordStripeScenario({
        scenario: "duplicate-storm",
        stripeKey: "sk_live_should_never_call_stripe",
        stripeClient: mock.client,
      }),
    ).rejects.toThrow(UnsafeStripeKeyError);

    expect(mock.client.products.create).not.toHaveBeenCalled();
  });

  it("records out-of-order with flat snapshots, redaction, run tags, and idempotency keys", async () => {
    const dir = createTempDir();
    const mock = createMockStripe({ eventLagPolls: 1 });

    const result = await recordStripeScenario({
      scenario: "out-of-order",
      stripeKey: "sk_test_mock_123",
      recordingsDir: dir,
      stripeClient: mock.client,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      quiescencePass: false,
    });

    expect(result.recording.provider).toBe("stripe");
    expect(result.recording.apiVersion).toBe(PINNED_STRIPE_API_VERSION);
    expect(mock.createdEmails).toEqual([`chargeproof+${result.runId}@example.com`]);
    expect(mock.createdIdempotencyKeys.length).toBeGreaterThanOrEqual(6);

    const resources = new Set(Object.values(result.recording.snapshots).map((s) => s.resource));
    expect(resources).toEqual(
      new Set([
        "product",
        "price",
        "customer",
        "payment_method",
        "subscription",
        "subscription_item",
        "invoice",
        "payment_intent",
        "charge",
      ]),
    );

    const piSnap = Object.values(result.recording.snapshots).find(
      (s) => s.resource === "payment_intent",
    )!;
    expect(piSnap.data["client_secret"]).toBe("[REDACTED]");

    const reloaded = loadRecording(dir, "out-of-order");
    expect(reloaded.metadata.expectedFinalState["priceId"]).toBe(
      reloaded.metadata.objects["proPriceId"],
    );
  });

  it("runs --cleanup in finally on dunning success and mid-run failure", async () => {
    const okMock = createMockStripe({ dunningTerminalStatus: "canceled" });
    const okRes = await recordStripeScenario({
      scenario: "dunning",
      stripeKey: "rk_test_restricted_123",
      stripeClient: okMock.client,
      cleanup: true,
      handleSigint: false,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      clockPollIntervalMs: 5,
      clockTimeoutMs: 500,
      quiescencePass: false,
    });
    expect(okRes.cleanedUp).toBe(true);
    expect(okMock.deletedClocks).toHaveLength(2);

    const failMock = createMockStripe({ eventLagPolls: 999 });
    await expect(
      recordStripeScenario({
        scenario: "dunning",
        stripeKey: "sk_test_cleanup_on_failure",
        stripeClient: failMock.client,
        cleanup: true,
        handleSigint: false,
        pollIntervalMs: 5,
        pollTimeoutMs: 25,
        clockPollIntervalMs: 5,
        clockTimeoutMs: 500,
        quiescencePass: false,
      }),
    ).rejects.toThrow(EventCaptureTimeoutError);
    expect(failMock.deletedClocks).toHaveLength(2);
  });

  it("derives tampered-signature/replay-attack and records synthetic unknown-events with 0 API calls", async () => {
    const dir = createTempDir();
    const mock = createMockStripe();
    await recordStripeScenario({
      scenario: "duplicate-storm",
      stripeKey: "sk_test_base_record",
      recordingsDir: dir,
      stripeClient: mock.client,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      quiescencePass: false,
    });
    vi.clearAllMocks();

    const tampered = await recordStripeScenario({
      scenario: "tampered-signature",
      recordingsDir: dir,
      stripeClient: mock.client,
    });
    const unknown = await recordStripeScenario({
      scenario: "unknown-events",
      recordingsDir: dir,
      seed: 2026,
      stripeClient: mock.client,
    });

    expect(tampered.derivedFrom).toBe("duplicate-storm");
    expect(unknown.recording.metadata.synthetic).toBe(true);
    expect(mock.client.products.create).not.toHaveBeenCalled();
  });

  it("formats Test Clock limit errors clearly and reports missing events on poll timeout", async () => {
    await expect(
      pollRunEvents({
        stripe: { events: { list: () => asyncIterableFromPages<StripeEventLike>([[]]) } },
        runId: "cp_timeout_1",
        trackedIds: new Set(["sub_123"]),
        createdGte: 1_765_908_000,
        expectedEventTypes: ["customer.subscription.created"],
        pollIntervalMs: 10,
        timeoutMs: 30,
      }),
    ).rejects.toThrow(EventCaptureTimeoutError);

    await expect(
      advanceTestClockAndWait({
        stripe: {
          testHelpers: {
            testClocks: {
              advance: async () => {
                throw Object.assign(
                  new Error("Advancing a test clock by more than two billing intervals is not supported"),
                  { statusCode: 400 },
                );
              },
              retrieve: async () => ({ id: "clock_1", frozen_time: 0, status: "ready" }),
            },
          },
        },
        clockId: "clock_1",
        targetFrozenTime: 1_765_908_000,
      }),
    ).rejects.toThrow(/two billing intervals/i);
  });
});
