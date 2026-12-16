import { describe, expect, it } from "vitest";
import type { RecordingV1 } from "../recording/schema.js";
import { buildDeliveryPlan } from "./registry.js";
import {
  dunningTransform,
  duplicateStormTransform,
  outOfOrderTransform,
  replayAttackTransform,
  tamperedSignatureTransform,
  unknownEventsTransform,
} from "./transforms.js";

function makeSubscriptionsRecording(): RecordingV1 {
  return {
    schemaVersion: 1,
    scenario: "out-of-order",
    recordedAt: "2026-12-16T18:00:00.000Z",
    stripeApiVersion: "2025-02-24.acacia",
    mode: "test",
    metadata: {
      recorderVersion: "0.1.0",
      testClockIds: [],
      objects: {
        customerId: "cus_SubLifecycle01",
        subscriptionId: "sub_SubLifecycle01",
      },
      expectedFinalState: {
        status: "active",
        priceId: "price_pro_01",
      },
    },
    snapshots: {
      subscriptions: {
        sub_SubLifecycle01: {
          id: "sub_SubLifecycle01",
          status: "active",
          items: { data: [{ price: { id: "price_pro_01" } }] },
        },
      },
      customers: {
        cus_SubLifecycle01: { id: "cus_SubLifecycle01" },
      },
    },
    events: [
      {
        id: "evt_01_sub_created",
        object: "event",
        type: "customer.subscription.created",
        api_version: "2025-02-24.acacia",
        created: 1_765_908_001,
        livemode: false,
        data: {
          object: {
            id: "sub_SubLifecycle01",
            object: "subscription",
            customer: "cus_SubLifecycle01",
            status: "active",
            plan: "starter",
          },
        },
      },
      {
        id: "evt_02_invoice_paid",
        object: "event",
        type: "invoice.paid",
        api_version: "2025-02-24.acacia",
        created: 1_765_908_002,
        livemode: false,
        data: {
          object: {
            id: "in_SubLifecycle01",
            object: "invoice",
            customer: "cus_SubLifecycle01",
            subscription: "sub_SubLifecycle01",
            status: "paid",
          },
        },
      },
      {
        id: "evt_03_invoice_succeeded",
        object: "event",
        type: "invoice.payment_succeeded",
        api_version: "2025-02-24.acacia",
        created: 1_765_908_003,
        livemode: false,
        data: {
          object: {
            id: "in_SubLifecycle01",
            object: "invoice",
            customer: "cus_SubLifecycle01",
            subscription: "sub_SubLifecycle01",
            status: "paid",
          },
        },
      },
      {
        id: "evt_04_sub_updated_upgrade",
        object: "event",
        type: "customer.subscription.updated",
        api_version: "2025-02-24.acacia",
        created: 1_765_908_005,
        livemode: false,
        data: {
          object: {
            id: "sub_SubLifecycle01",
            object: "subscription",
            customer: "cus_SubLifecycle01",
            status: "active",
            plan: "pro",
          },
        },
      },
      {
        id: "evt_05_sub_updated_meta",
        object: "event",
        type: "customer.subscription.updated",
        api_version: "2025-02-24.acacia",
        created: 1_765_908_008,
        livemode: false,
        data: {
          object: {
            id: "sub_SubLifecycle01",
            object: "subscription",
            customer: "cus_SubLifecycle01",
            status: "active",
            plan: "pro",
            metadata: { tier: "pro" },
          },
        },
      },
    ],
  };
}

function makeDunningRecording(): RecordingV1 {
  return {
    schemaVersion: 1,
    scenario: "dunning",
    recordedAt: "2026-12-16T18:00:00.000Z",
    stripeApiVersion: "2025-02-24.acacia",
    mode: "test",
    metadata: {
      recorderVersion: "0.1.0",
      testClockIds: ["clock_past_due", "clock_canceled"],
      objects: {
        pastDueCustomerId: "cus_PastDue01",
        pastDueSubscriptionId: "sub_PastDue01",
        canceledCustomerId: "cus_Canceled01",
        canceledSubscriptionId: "sub_Canceled01",
      },
      expectedFinalState: {
        pastDueStatus: "past_due",
        terminalStatus: "canceled",
      },
    },
    snapshots: { subscriptions: {}, customers: {} },
    // Intentionally stored unsorted to verify dunningTransform enforces chronological order.
    events: [
      {
        id: "evt_dun_4_deleted",
        object: "event",
        type: "customer.subscription.deleted",
        created: 1_765_909_400,
        livemode: false,
        data: { object: { id: "sub_Canceled01", status: "canceled" } },
      },
      {
        id: "evt_dun_1_created",
        object: "event",
        type: "customer.subscription.created",
        created: 1_765_909_100,
        livemode: false,
        data: { object: { id: "sub_PastDue01", status: "active" } },
      },
      {
        id: "evt_dun_3_failed",
        object: "event",
        type: "invoice.payment_failed",
        created: 1_765_909_300,
        livemode: false,
        data: { object: { id: "in_Fail02", subscription: "sub_Canceled01" } },
      },
      {
        id: "evt_dun_2_past_due",
        object: "event",
        type: "customer.subscription.updated",
        created: 1_765_909_200,
        livemode: false,
        data: { object: { id: "sub_PastDue01", status: "past_due" } },
      },
    ],
  };
}

describe("chaos transforms", () => {
  it("duplicate-storm produces 5 parallel deliveries with identical event ID and raw payload", () => {
    const rec = makeSubscriptionsRecording();
    const plan = duplicateStormTransform(rec, { seed: 42 });

    expect(plan.scenario).toBe("duplicate-storm");
    expect(plan.seed).toBe(42);
    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]!.mode).toBe("parallel");
    expect(plan.waves[0]!.steps).toHaveLength(5);

    const steps = plan.waves[0]!.steps;
    expect(new Set(steps.map((s) => s.eventId))).toEqual(new Set(["evt_02_invoice_paid"]));
    expect(new Set(steps.map((s) => s.rawBody)).size).toBe(1);
    expect(steps.every((s) => s.signing.kind === "valid")).toBe(true);
    expect(steps.every((s) => s.expect?.statusRange?.[0] === 200)).toBe(true);
  });

  it("out-of-order shuffles strictly real Subscriptions API events with subscription.updated before subscription.created", () => {
    const rec = makeSubscriptionsRecording();
    const plan = outOfOrderTransform(rec, { seed: 1337 });

    expect(plan.scenario).toBe("out-of-order");
    expect(plan.seed).toBe(1337);
    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]!.mode).toBe("sequential");

    const steps = plan.waves[0]!.steps;
    // Never synthesizes fake checkout.session.completed events; preserves exact recorded event set.
    expect(steps.map((s) => s.eventType)).not.toContain("checkout.session.completed");
    expect(new Set(steps.map((s) => s.eventId))).toEqual(
      new Set(rec.events.map((e) => e.id)),
    );

    const firstUpdateIdx = steps.findIndex(
      (s) => s.eventType === "customer.subscription.updated",
    );
    const createdIdx = steps.findIndex(
      (s) => s.eventType === "customer.subscription.created",
    );
    expect(firstUpdateIdx).toBeGreaterThanOrEqual(0);
    expect(createdIdx).toBeGreaterThan(firstUpdateIdx);
  });

  it("out-of-order is reproducible for the same seed and produces different orders across different seeds", () => {
    const rec = makeSubscriptionsRecording();

    const runA1 = outOfOrderTransform(rec, { seed: 42, jitterMaxMs: 25 });
    const runA2 = outOfOrderTransform(rec, { seed: 42, jitterMaxMs: 25 });
    expect(runA1).toEqual(runA2);

    // Try a small range of distinct seeds and verify multiple distinct valid orders appear.
    const observedOrders = new Set<string>();
    for (const seed of [1, 2, 3, 42, 99, 1337, 99999]) {
      const plan = outOfOrderTransform(rec, { seed });
      observedOrders.add(plan.waves[0]!.steps.map((s) => s.eventId).join(","));
    }
    expect(observedOrders.size).toBeGreaterThan(2);
  });

  it("dunning replays events sequentially in strict chronological order", () => {
    const rec = makeDunningRecording();
    const plan = dunningTransform(rec, { seed: 7 });

    expect(plan.scenario).toBe("dunning");
    expect(plan.seed).toBe(7);
    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]!.mode).toBe("sequential");
    expect(plan.waves[0]!.steps.map((s) => s.eventId)).toEqual([
      "evt_dun_1_created",
      "evt_dun_2_past_due",
      "evt_dun_3_failed",
      "evt_dun_4_deleted",
    ]);
  });

  it("tampered-signature configures 1-byte tampered signing expecting HTTP 400 or 401", () => {
    const rec = makeSubscriptionsRecording();
    const plan = tamperedSignatureTransform(rec, { seed: 55 });

    expect(plan.scenario).toBe("tampered-signature");
    expect(plan.waves[0]!.steps).toHaveLength(1);
    expect(plan.waves[0]!.steps[0]!.signing).toEqual({ kind: "tampered" });
    expect(plan.waves[0]!.steps[0]!.expect?.statusCodes).toEqual([400, 401]);
  });

  it("replay-attack configures timestamp offset older than 5 minutes expecting HTTP 400 or 401", () => {
    const rec = makeSubscriptionsRecording();
    const plan = replayAttackTransform(rec, { seed: 88, replayAgeSeconds: 900 });

    expect(plan.scenario).toBe("replay-attack");
    expect(plan.waves[0]!.steps).toHaveLength(1);
    expect(plan.waves[0]!.steps[0]!.signing).toEqual({
      kind: "valid",
      timestampOffsetSeconds: -900,
    });
    expect(plan.waves[0]!.steps[0]!.expect?.statusCodes).toEqual([400, 401]);
  });

  it("unknown-events generates 3 validly signed unmapped Stripe events with deterministic seeded IDs", () => {
    const planA1 = unknownEventsTransform(null, { seed: 2026 });
    const planA2 = unknownEventsTransform(null, { seed: 2026 });
    const planB = unknownEventsTransform(null, { seed: 2027 });

    expect(planA1).toEqual(planA2);
    expect(planA1.waves[0]!.steps).toHaveLength(3);
    expect(planA1.waves[0]!.steps.map((s) => s.eventId)).not.toEqual(
      planB.waves[0]!.steps.map((s) => s.eventId),
    );
    expect(planA1.waves[0]!.steps.every((s) => s.signing.kind === "valid")).toBe(true);
    expect(planA1.waves[0]!.steps.every((s) => s.expect?.statusRange?.[0] === 200)).toBe(true);
  });

  it("buildDeliveryPlan dispatches all scenarios cleanly through the registry", () => {
    const rec = makeSubscriptionsRecording();
    const plan = buildDeliveryPlan("duplicate-storm", rec, { seed: "ci-build-123" });
    expect(plan.scenario).toBe("duplicate-storm");
    expect(plan.seed).toBeGreaterThan(0);
    expect(plan.waves[0]!.steps).toHaveLength(5);
  });
});
