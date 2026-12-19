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

function makePaddleLifecycleRecording(): RecordingV1 {
  return {
    schemaVersion: 1,
    provider: "paddle",
    scenario: "out-of-order",
    recordedAt: "2026-12-17T18:00:00.000Z",
    apiVersion: "1",
    mode: "sandbox",
    metadata: {
      recorderVersion: "0.1.0",
      collectionMode: "manual",
      synthesizedFields: ["notification_id"],
      testClockIds: [],
      simulationIds: [],
      objects: {
        customerId: "ctm_01lifecycle001",
        subscriptionId: "sub_01lifecycle001",
      },
      expectedFinalState: {
        subscriptionStatus: "active",
        priceId: "pri_01pro001",
      },
    },
    snapshots: {
      sub_01lifecycle001: {
        resource: "subscription",
        data: { id: "sub_01lifecycle001", status: "active", items: [{ price: { id: "pri_01pro001" } }] },
      },
    },
    events: [
      {
        id: "evt_01_sub_created",
        type: "subscription.created",
        occurredAt: "2026-12-17T18:00:01.000Z",
        payload: {
          event_id: "evt_01_sub_created",
          event_type: "subscription.created",
          occurred_at: "2026-12-17T18:00:01.000Z",
          notification_id: "ntf_01a",
          data: { id: "sub_01lifecycle001", customer_id: "ctm_01lifecycle001", status: "active" },
        },
      },
      {
        id: "evt_02_txn_billed",
        type: "transaction.billed",
        occurredAt: "2026-12-17T18:00:02.000Z",
        payload: {
          event_id: "evt_02_txn_billed",
          event_type: "transaction.billed",
          occurred_at: "2026-12-17T18:00:02.000Z",
          notification_id: "ntf_01b",
          data: { id: "txn_01lifecycle001", customer_id: "ctm_01lifecycle001", subscription_id: "sub_01lifecycle001" },
        },
      },
      {
        id: "evt_03_sub_activated",
        type: "subscription.activated",
        occurredAt: "2026-12-17T18:00:03.000Z",
        payload: {
          event_id: "evt_03_sub_activated",
          event_type: "subscription.activated",
          occurred_at: "2026-12-17T18:00:03.000Z",
          notification_id: "ntf_01c",
          data: { id: "sub_01lifecycle001", customer_id: "ctm_01lifecycle001", status: "active" },
        },
      },
      {
        id: "evt_04_sub_updated_pro",
        type: "subscription.updated",
        occurredAt: "2026-12-17T18:00:05.000Z",
        payload: {
          event_id: "evt_04_sub_updated_pro",
          event_type: "subscription.updated",
          occurred_at: "2026-12-17T18:00:05.000Z",
          notification_id: "ntf_01d",
          data: { id: "sub_01lifecycle001", customer_id: "ctm_01lifecycle001", status: "active" },
        },
      },
      {
        id: "evt_05_sub_updated_meta",
        type: "subscription.updated",
        occurredAt: "2026-12-17T18:00:08.000Z",
        payload: {
          event_id: "evt_05_sub_updated_meta",
          event_type: "subscription.updated",
          occurred_at: "2026-12-17T18:00:08.000Z",
          notification_id: "ntf_01e",
          data: { id: "sub_01lifecycle001", customer_id: "ctm_01lifecycle001", status: "active" },
        },
      },
    ],
  };
}

function makeDunningRecording(): RecordingV1 {
  return {
    schemaVersion: 1,
    provider: "paddle",
    scenario: "dunning",
    recordedAt: "2026-12-17T18:00:00.000Z",
    apiVersion: "1",
    mode: "sandbox",
    metadata: {
      recorderVersion: "0.1.0",
      collectionMode: "automatic",
      synthesizedFields: [],
      testClockIds: [],
      simulationIds: ["ntfsim_a", "ntfsim_b"],
      objects: {
        subscriptionAId: "sub_01a",
        subscriptionBId: "sub_01b",
      },
      expectedFinalState: {
        subscriptionAStatus: "active",
        subscriptionBStatus: "canceled",
      },
    },
    snapshots: {},
    events: [
      {
        id: "evt_dun_4_canceled",
        type: "subscription.canceled",
        occurredAt: "2026-12-17T18:04:00.000Z",
        payload: { event_id: "evt_dun_4_canceled", event_type: "subscription.canceled", data: { id: "sub_01b" } },
      },
      {
        id: "evt_dun_1_failed",
        type: "transaction.payment_failed",
        occurredAt: "2026-12-17T18:01:00.000Z",
        payload: { event_id: "evt_dun_1_failed", event_type: "transaction.payment_failed", data: { id: "txn_01a" } },
      },
      {
        id: "evt_dun_3_recovered",
        type: "subscription.updated",
        occurredAt: "2026-12-17T18:03:00.000Z",
        payload: { event_id: "evt_dun_3_recovered", event_type: "subscription.updated", data: { id: "sub_01a" } },
      },
      {
        id: "evt_dun_2_past_due",
        type: "subscription.past_due",
        occurredAt: "2026-12-17T18:02:00.000Z",
        payload: { event_id: "evt_dun_2_past_due", event_type: "subscription.past_due", data: { id: "sub_01a" } },
      },
    ],
  };
}

describe("chaos transforms (provider-neutral)", () => {
  it("duplicate-storm produces 5 parallel deliveries with identical event ID and raw payload", () => {
    const rec = makePaddleLifecycleRecording();
    const plan = duplicateStormTransform(rec, { seed: 42 });

    expect(plan.provider).toBe("paddle");
    expect(plan.scenario).toBe("duplicate-storm");
    expect(plan.seed).toBe(42);
    expect(plan.waves).toHaveLength(1);
    expect(plan.waves[0]!.mode).toBe("parallel");
    expect(plan.waves[0]!.steps).toHaveLength(5);

    const steps = plan.waves[0]!.steps;
    expect(new Set(steps.map((s) => s.eventId))).toEqual(new Set(["evt_02_txn_billed"]));
    expect(new Set(steps.map((s) => s.rawBody)).size).toBe(1);
  });

  it("out-of-order is adversarial by construction across 100 seeds even with multiple subscription.updated events", () => {
    const rec = makePaddleLifecycleRecording();

    for (let seed = 1; seed <= 100; seed++) {
      const plan = outOfOrderTransform(rec, { seed });
      expect(plan.provider).toBe("paddle");
      expect(plan.waves[0]!.mode).toBe("sequential");

      const steps = plan.waves[0]!.steps;
      expect(new Set(steps.map((s) => s.eventId))).toEqual(
        new Set(rec.events.map((e) => e.id)),
      );

      let lastUpdateIdx = -1;
      let lastAnchorIdx = -1;
      for (let i = 0; i < steps.length; i++) {
        const t = steps[i]!.eventType;
        if (t === "subscription.updated") lastUpdateIdx = i;
        if (t === "subscription.created" || t === "subscription.activated") lastAnchorIdx = i;
      }

      // Every newer mutation must arrive strictly BEFORE the final stale creation/activation anchor.
      expect(lastUpdateIdx).toBeGreaterThanOrEqual(0);
      expect(lastAnchorIdx).toBeGreaterThan(lastUpdateIdx);
    }
  });

  it("out-of-order is reproducible for the same seed and produces different orders across different seeds", () => {
    const rec = makePaddleLifecycleRecording();

    const runA1 = outOfOrderTransform(rec, { seed: 42, jitterMaxMs: 25 });
    const runA2 = outOfOrderTransform(rec, { seed: 42, jitterMaxMs: 25 });
    expect(runA1).toEqual(runA2);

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

    expect(plan.waves[0]!.mode).toBe("sequential");
    expect(plan.waves[0]!.steps.map((s) => s.eventId)).toEqual([
      "evt_dun_1_failed",
      "evt_dun_2_past_due",
      "evt_dun_3_recovered",
      "evt_dun_4_canceled",
    ]);
  });

  it("tampered-signature and replay-attack configure expected signing directives and 400/401 status expectations", () => {
    const rec = makePaddleLifecycleRecording();
    const tampered = tamperedSignatureTransform(rec, { seed: 55 });
    expect(tampered.waves[0]!.steps[0]!.signing).toEqual({ kind: "tampered" });
    expect(tampered.waves[0]!.steps[0]!.expect?.statusCodes).toEqual([400, 401]);

    const replay = replayAttackTransform(rec, { seed: 88, replayAgeSeconds: 30 });
    expect(replay.waves[0]!.steps[0]!.signing).toEqual({
      kind: "valid",
      timestampOffsetSeconds: -30,
    });
    expect(replay.waves[0]!.steps[0]!.expect?.statusCodes).toEqual([400, 401]);
  });

  it("unknown-events generates 3 deterministic synthetic events labeled synthetic: true", () => {
    const planA1 = unknownEventsTransform(null, { provider: "paddle", seed: 2026 });
    const planA2 = unknownEventsTransform(null, { provider: "paddle", seed: 2026 });
    const planB = unknownEventsTransform(null, { provider: "paddle", seed: 2027 });

    expect(planA1).toEqual(planA2);
    expect(planA1.provider).toBe("paddle");
    expect(planA1.waves[0]!.steps).toHaveLength(3);
    expect(planA1.waves[0]!.steps.every((s) => s.synthetic === true)).toBe(true);
    expect(planA1.waves[0]!.steps.map((s) => s.eventId)).not.toEqual(
      planB.waves[0]!.steps.map((s) => s.eventId),
    );
  });

  it("buildDeliveryPlan dispatches cleanly through the registry", () => {
    const rec = makePaddleLifecycleRecording();
    const plan = buildDeliveryPlan("duplicate-storm", rec, { seed: "ci-build-123" });
    expect(plan.provider).toBe("paddle");
    expect(plan.scenario).toBe("duplicate-storm");
    expect(plan.waves[0]!.steps).toHaveLength(5);
  });
});
