import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceTestClockAndWait } from "./clock.js";
import { PINNED_STRIPE_API_VERSION } from "./constants.js";
import { EventCaptureTimeoutError, pollRunEvents, type StripeEventLike } from "./poller.js";
import {
  recordScenario,
  type StripeRecorderClient,
  type StripeSubscriptionLike,
} from "./recorder.js";
import { loadRecording } from "./store.js";
import { UnsafeStripeKeyError } from "./stripe-guard.js";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-rec-"));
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
  deletedCustomers: string[];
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
  const deletedCustomers: string[] = [];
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
      retrieve: vi.fn(async (id) => {
        const obj = objects.get(id);
        if (!obj) throw Object.assign(new Error(`No such product: ${id}`), { code: "resource_missing", statusCode: 404 });
        return obj;
      }),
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
      retrieve: vi.fn(async (id) => {
        const obj = objects.get(id);
        if (!obj) throw Object.assign(new Error(`No such price: ${id}`), { code: "resource_missing", statusCode: 404 });
        return obj;
      }),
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
      retrieve: vi.fn(async (id) => {
        const obj = objects.get(id);
        if (!obj) throw Object.assign(new Error(`No such customer: ${id}`), { code: "resource_missing", statusCode: 404 });
        return obj;
      }),
      del: vi.fn(async (id) => {
        deletedCustomers.push(id);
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
          card: { brand: "visa", last4: pmToken === "pm_card_chargeCustomerFail" ? "0341" : "4242" },
        };
        objects.set(obj.id, obj);
        return obj;
      }),
      retrieve: vi.fn(async (id) => {
        const obj = objects.get(id);
        if (!obj) throw Object.assign(new Error(`No such payment_method: ${id}`), { code: "resource_missing", statusCode: 404 });
        return obj;
      }),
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

        const siObj = { id: siId, object: "subscription_item", subscription: subId, price: { id: priceId, object: "price" } };
        const chargeObj = { id: chargeId, object: "charge", customer: params.customer, payment_intent: piId, status: "succeeded" };
        const piObj = {
          id: piId,
          object: "payment_intent",
          customer: params.customer,
          latest_charge: chargeId,
          client_secret: `${piId}_secret_mustBeRedacted`,
          status: "succeeded",
        };
        const invObj = {
          id: invId,
          object: "invoice",
          customer: params.customer,
          subscription: subId,
          payment_intent: piId,
          charge: chargeId,
          status: "paid",
        };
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

        objects.set(siId, siObj);
        objects.set(chargeId, chargeObj);
        objects.set(piId, piObj);
        objects.set(invId, invObj);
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
          const si = objects.get(currentItem.id);
          if (si) si["price"] = { id: params.items[0].price, object: "price" };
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
      retrieve: vi.fn(async (id) => {
        const obj = objects.get(id) as StripeSubscriptionLike | undefined;
        if (!obj) throw Object.assign(new Error(`No such subscription: ${id}`), { code: "resource_missing", statusCode: 404 });
        return obj;
      }),
    },
    subscriptionItems: {
      retrieve: vi.fn(async (id) => objects.get(id)!),
    },
    invoices: {
      retrieve: vi.fn(async (id) => objects.get(id)!),
    },
    paymentIntents: {
      retrieve: vi.fn(async (id) => objects.get(id)!),
    },
    charges: {
      retrieve: vi.fn(async (id) => objects.get(id)!),
    },
    events: {
      list: vi.fn(() => {
        eventListCalls++;
        // Inject an unrelated account event to prove filtering isolates this run cleanly.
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

        // Split across multiple pages to verify auto-pagination.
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

          // Locate customer & subscription attached to this test clock.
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
          // Transition advancing -> ready on poll.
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
    deletedCustomers,
    clockRetrieveCounts,
  };
}

describe("recordScenario (mocked Stripe client)", () => {
  it("refuses sk_live_ keys BEFORE making any Stripe API call", async () => {
    const mock = createMockStripe();
    await expect(
      recordScenario({
        scenario: "duplicate-storm",
        stripeKey: "sk_live_should_never_call_stripe",
        stripeClient: mock.client,
      }),
    ).rejects.toThrow(UnsafeStripeKeyError);

    expect(mock.client.products.create).not.toHaveBeenCalled();
    expect(mock.client.customers.create).not.toHaveBeenCalled();
  });

  it("records out-of-order with run metadata tags, example.com email, idempotency keys, flat unexpanded snapshots, and redaction", async () => {
    const dir = createTempDir();
    const mock = createMockStripe({ eventLagPolls: 1 });

    const result = await recordScenario({
      scenario: "out-of-order",
      stripeKey: "sk_test_mock_123",
      recordingsDir: dir,
      stripeClient: mock.client,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      quiescencePass: false,
    });

    expect(result.recording.stripeApiVersion).toBe(PINNED_STRIPE_API_VERSION);
    expect(result.recording.metadata.runId).toBe(result.runId);
    expect(result.filePath).toBe(path.join(dir, "out-of-order.json"));

    // Fake example.com email and run_id metadata on every created object.
    expect(mock.createdEmails).toEqual([`chargeproof+${result.runId}@example.com`]);
    expect(mock.createdMetadataTags.length).toBeGreaterThanOrEqual(4);
    expect(
      mock.createdMetadataTags.every((m) => m?.["chargeproof_run_id"] === result.runId),
    ).toBe(true);
    expect(mock.createdIdempotencyKeys.length).toBeGreaterThanOrEqual(6);

    // Unrelated account event was filtered out; real subscription lifecycle events captured.
    const eventTypes = result.recording.events.map((e) => e.type);
    expect(eventTypes).toContain("customer.subscription.created");
    expect(eventTypes).toContain("invoice.paid");
    expect(eventTypes).toContain("customer.subscription.updated");
    expect(result.recording.events.some((e) => e.id === "evt_unrelated_account_noise")).toBe(false);

    // Flat unexpanded snapshots map covers every referenced resource type & redacts client_secret.
    const snapObjects = Object.values(result.recording.snapshots);
    const objectTypes = new Set(snapObjects.map((o) => o.object));
    expect(objectTypes).toEqual(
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

    const piSnap = snapObjects.find((o) => o.object === "payment_intent")!;
    expect(piSnap["client_secret"]).toBe("[REDACTED]");

    // Reload from disk verifies clean Zod v1 serialization.
    const reloaded = loadRecording(dir, "out-of-order");
    expect(reloaded.metadata.expectedFinalState["priceId"]).toBe(
      reloaded.metadata.objects["proPriceId"],
    );
  });

  it("records two-subscription dunning using pm_card_chargeCustomerFail, polls clocks to ready, and handles --cleanup after snapshots", async () => {
    const mock = createMockStripe({ dunningTerminalStatus: "canceled" });

    const result = await recordScenario({
      scenario: "dunning",
      stripeKey: "rk_test_restricted_123",
      stripeClient: mock.client,
      cleanup: true,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      clockPollIntervalMs: 5,
      clockTimeoutMs: 500,
      quiescencePass: false,
    });

    // Attached pm_card_visa for initial active billing and pm_card_chargeCustomerFail for renewal failure.
    expect(mock.attachedTestCards).toContain("pm_card_visa");
    expect(mock.attachedTestCards).toContain("pm_card_chargeCustomerFail");

    // Both Test Clocks were polled until ready and deleted on --cleanup AFTER snapshot capture.
    expect(result.recording.metadata.testClockIds).toHaveLength(2);
    expect(Object.values(mock.clockRetrieveCounts).every((n) => n >= 1)).toBe(true);
    expect(mock.deletedClocks).toHaveLength(2);
    expect(result.cleanedUp).toBe(true);
    expect(result.recording.metadata.cleanedUp).toBe(true);
    expect(Object.keys(result.recording.snapshots).length).toBeGreaterThan(0);

    // Dunning expectations reflect both subscriptions honestly.
    expect(result.recording.metadata.expectedFinalState["pastDueStatus"]).toBe("past_due");
    expect(result.recording.metadata.expectedFinalState["terminalStatus"]).toBe("canceled");
    expect(result.recording.metadata.dunningAccountBehavior?.failedAttempts).toBeGreaterThanOrEqual(3);
  });

  it("warns clearly when a Stripe account leaves dunning subscriptions as past_due instead of canceling", async () => {
    const mock = createMockStripe({ dunningTerminalStatus: "past_due" });

    const result = await recordScenario({
      scenario: "dunning",
      stripeKey: "sk_test_pastdue_account",
      stripeClient: mock.client,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      clockPollIntervalMs: 5,
      clockTimeoutMs: 500,
      quiescencePass: false,
    });

    expect(result.recording.metadata.expectedFinalState["terminalStatus"]).toBe("past_due");
    expect(
      result.warnings.some((w) => /Revenue recovery/i.test(w) && /Cancel subscription/i.test(w)),
    ).toBe(true);
  });

  it("reports exact missing event types when pollRunEvents times out", async () => {
    const emptyEventsClient = {
      events: {
        list: () => asyncIterableFromPages<StripeEventLike>([[]]),
      },
    };

    await expect(
      pollRunEvents({
        stripe: emptyEventsClient,
        runId: "cp_timeout_1",
        trackedIds: new Set(["sub_123"]),
        createdGte: 1_765_908_000,
        expectedEventTypes: ["customer.subscription.created", "customer.subscription.updated"],
        pollIntervalMs: 10,
        timeoutMs: 35,
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof EventCaptureTimeoutError &&
        err.missingEventTypes.includes("customer.subscription.created") &&
        err.missingEventTypes.includes("customer.subscription.updated")
      );
    });
  });

  it("formats Stripe Test Clock limit errors clearly without raw stack traces", async () => {
    const failingClockClient = {
      testHelpers: {
        testClocks: {
          advance: async () => {
            throw Object.assign(
              new Error("Advancing a test clock by more than two billing intervals is not supported"),
              { statusCode: 400, code: "invalid_request_error" },
            );
          },
          retrieve: async () => ({ id: "clock_1", frozen_time: 0, status: "ready" }),
        },
      },
    };

    await expect(
      advanceTestClockAndWait({
        stripe: failingClockClient,
        clockId: "clock_1",
        targetFrozenTime: 1_765_908_000,
      }),
    ).rejects.toThrow(/two billing intervals/i);
  });

  it("runs --cleanup in finally even when recording fails mid-run so test clocks are never orphaned", async () => {
    const mock = createMockStripe({ eventLagPolls: 999 });

    await expect(
      recordScenario({
        scenario: "dunning",
        stripeKey: "sk_test_cleanup_on_failure",
        stripeClient: mock.client,
        cleanup: true,
        handleSigint: false,
        pollIntervalMs: 5,
        pollTimeoutMs: 25,
        clockPollIntervalMs: 5,
        clockTimeoutMs: 500,
        quiescencePass: false,
      }),
    ).rejects.toThrow(EventCaptureTimeoutError);

    // Even though event polling timed out, both created Test Clocks were deleted in finally.
    expect(mock.deletedClocks).toHaveLength(2);
  });

  it("derives tampered-signature and replay-attack from an existing recording with 0 Stripe API calls", async () => {
    const dir = createTempDir();
    const mock = createMockStripe();

    // First record duplicate-storm into `dir`.
    await recordScenario({
      scenario: "duplicate-storm",
      stripeKey: "sk_test_base_record",
      recordingsDir: dir,
      stripeClient: mock.client,
      pollIntervalMs: 5,
      pollTimeoutMs: 500,
      quiescencePass: false,
    });

    vi.clearAllMocks();

    // Derive tampered-signature and replay-attack without touching Stripe API or requiring a Stripe key.
    const tampered = await recordScenario({
      scenario: "tampered-signature",
      recordingsDir: dir,
      stripeClient: mock.client,
    });
    const replay = await recordScenario({
      scenario: "replay-attack",
      recordingsDir: dir,
      stripeClient: mock.client,
    });

    expect(tampered.derivedFrom).toBe("duplicate-storm");
    expect(replay.derivedFrom).toBe("duplicate-storm");
    expect(tampered.recording.events).toHaveLength(1);
    expect(replay.recording.events).toHaveLength(1);
    expect(mock.client.products.create).not.toHaveBeenCalled();
    expect(mock.client.customers.create).not.toHaveBeenCalled();
  });

  it("records unknown-events with explicit synthetic labels and 0 Stripe API calls", async () => {
    const dir = createTempDir();
    const mock = createMockStripe();

    const result = await recordScenario({
      scenario: "unknown-events",
      recordingsDir: dir,
      seed: 2026,
      stripeClient: mock.client,
    });

    expect(result.recording.metadata.synthetic).toBe(true);
    expect(result.recording.events).toHaveLength(3);
    expect(result.recording.events.every((e) => e.synthetic === true)).toBe(true);
    expect(mock.client.products.create).not.toHaveBeenCalled();
  });
});
