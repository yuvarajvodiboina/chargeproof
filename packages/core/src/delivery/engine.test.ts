import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import Stripe from "stripe";
import { afterEach, describe, expect, it } from "vitest";
import type { DeliveryPlan } from "../types.js";
import { executeDeliveryPlan } from "./engine.js";

const TEST_SECRET = "whsec_chargeproof_delivery_test_secret_987654321";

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

function makeEventRawBody(id: string, type = "invoice.paid"): string {
  return JSON.stringify({
    id,
    object: "event",
    api_version: "2025-02-24.acacia",
    created: 1765908000,
    livemode: false,
    type,
    data: {
      object: {
        id: "in_1QDeliveryTest01",
        customer: "cus_DeliveryTest01",
      },
    },
  });
}

const activeServers: http.Server[] = [];

async function startTestServer(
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

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  activeServers.push(server);
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}/api/webhooks`;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("executeDeliveryPlan", () => {
  it("dispatches parallel waves with genuine HTTP concurrency (5-request barrier)", async () => {
    const REQUIRED_CONCURRENCY = 5;
    let inFlight = 0;
    let maxConcurrentObserved = 0;
    const waitingResolvers: Array<() => void> = [];

    const endpoint = await startTestServer(async (req, res) => {
      await readRawBody(req);
      inFlight++;
      maxConcurrentObserved = Math.max(maxConcurrentObserved, inFlight);

      // Hold every request until all 5 requests are simultaneously in-flight.
      // A sequential loop would never reach 5 and would fail the barrier timeout.
      if (inFlight < REQUIRED_CONCURRENCY) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`Barrier timed out with only ${inFlight} in-flight`)),
            1500,
          );
          waitingResolvers.push(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      } else {
        while (waitingResolvers.length > 0) {
          waitingResolvers.shift()!();
        }
      }

      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true }));
    });

    const rawBody = makeEventRawBody("evt_parallel_storm_1");
    const plan: DeliveryPlan = {
      provider: "stripe",
      scenario: "duplicate-storm",
      waves: [
        {
          waveId: "storm",
          label: "5x concurrent duplicates",
          mode: "parallel",
          steps: Array.from({ length: REQUIRED_CONCURRENCY }, (_, idx) => ({
            stepId: `dup-${idx + 1}`,
            label: `Duplicate #${idx + 1}`,
            eventId: "evt_parallel_storm_1",
            eventType: "invoice.paid",
            rawBody,
            signing: { kind: "valid" },
          })),
        },
      ],
    };

    const result = await executeDeliveryPlan({
      endpoint,
      secret: TEST_SECRET,
      plan,
    });

    expect(maxConcurrentObserved).toBe(REQUIRED_CONCURRENCY);
    expect(result.passed).toBe(true);
    expect(result.attempts).toHaveLength(REQUIRED_CONCURRENCY);
    expect(result.attempts.every((a) => a.status === 200)).toBe(true);
  });

  it("verifies raw-body Stripe signatures end-to-end for valid, tampered, and replay deliveries", async () => {
    const verifiedEventIds: string[] = [];

    const endpoint = await startTestServer(async (req, res) => {
      const rawBuf = await readRawBody(req);
      const sig = req.headers["stripe-signature"];

      if (typeof sig !== "string") {
        res.statusCode = 400;
        res.end("Missing stripe-signature header");
        return;
      }

      try {
        const event = Stripe.webhooks.constructEvent(rawBuf, sig, TEST_SECRET);
        verifiedEventIds.push(event.id);
        res.statusCode = 200;
        res.end(JSON.stringify({ received: event.id }));
      } catch (err) {
        res.statusCode = 400;
        res.end(err instanceof Error ? err.message : "Invalid signature");
      }
    });

    const plan: DeliveryPlan = {
      provider: "stripe",
      scenario: "tampered-signature",
      waves: [
        {
          waveId: "sig-checks",
          label: "Signature checks",
          mode: "sequential",
          steps: [
            {
              stepId: "valid-1",
              label: "Valid delivery",
              eventId: "evt_valid_1",
              eventType: "invoice.paid",
              rawBody: makeEventRawBody("evt_valid_1"),
              signing: { kind: "valid" },
              expect: { statusRange: [200, 299] },
            },
            {
              stepId: "tampered-1",
              label: "Tampered 1-byte delivery",
              eventId: "evt_tampered_1",
              eventType: "invoice.paid",
              rawBody: makeEventRawBody("evt_tampered_1"),
              signing: { kind: "tampered" },
              expect: { statusCodes: [400, 401] },
            },
            {
              stepId: "replay-1",
              label: "Replay attack (>5m old)",
              eventId: "evt_replay_1",
              eventType: "invoice.paid",
              rawBody: makeEventRawBody("evt_replay_1"),
              signing: { kind: "valid", timestampOffsetSeconds: -600 },
              expect: { statusCodes: [400, 401] },
            },
          ],
        },
      ],
    };

    const result = await executeDeliveryPlan({
      endpoint,
      secret: TEST_SECRET,
      plan,
    });

    expect(result.passed).toBe(true);
    expect(verifiedEventIds).toEqual(["evt_valid_1"]);
    expect(result.attempts[0]!.status).toBe(200);
    expect(result.attempts[1]!.status).toBe(400);
    expect(result.attempts[2]!.status).toBe(400);
  });

  it("executes sequential waves strictly in order (step 2 starts after step 1 finishes)", async () => {
    const timeline: string[] = [];

    const endpoint = await startTestServer(async (req, res) => {
      await readRawBody(req);
      const step = String(req.headers["x-chargeproof-step"] ?? "");
      timeline.push(`start:${step}`);
      await new Promise((r) => setTimeout(r, 30));
      timeline.push(`end:${step}`);
      res.statusCode = 200;
      res.end("ok");
    });

    const plan: DeliveryPlan = {
      provider: "stripe",
      scenario: "out-of-order",
      waves: [
        {
          waveId: "seq-wave",
          label: "Ordered sequence",
          mode: "sequential",
          steps: [
            {
              stepId: "step-1",
              label: "First",
              eventId: "evt_1",
              eventType: "customer.subscription.updated",
              rawBody: makeEventRawBody("evt_1", "customer.subscription.updated"),
              signing: { kind: "valid" },
            },
            {
              stepId: "step-2",
              label: "Second",
              eventId: "evt_2",
              eventType: "customer.subscription.created",
              rawBody: makeEventRawBody("evt_2", "customer.subscription.created"),
              signing: { kind: "valid" },
            },
          ],
        },
      ],
    };

    const result = await executeDeliveryPlan({
      endpoint,
      secret: TEST_SECRET,
      plan,
    });

    expect(result.passed).toBe(true);
    expect(timeline).toEqual([
      "start:step-1",
      "end:step-1",
      "start:step-2",
      "end:step-2",
    ]);
  });

  it("signs each sequential step immediately before sending rather than all upfront", async () => {
    const observedTimestamps: number[] = [];
    let simulatedClock = 1_765_908_000;

    const endpoint = await startTestServer(async (req, res) => {
      await readRawBody(req);
      const sig = String(req.headers["stripe-signature"] ?? "");
      const match = /^t=(\d+),/.exec(sig);
      observedTimestamps.push(Number(match?.[1] ?? 0));
      // Simulate time passing during handler execution between sequential deliveries.
      simulatedClock += 120;
      res.statusCode = 200;
      res.end("ok");
    });

    const plan: DeliveryPlan = {
      provider: "stripe",
      scenario: "dunning",
      waves: [
        {
          waveId: "dunning-seq",
          label: "Multi-step dunning sequence",
          mode: "sequential",
          steps: [
            {
              stepId: "step-1",
              label: "Attempt 1",
              eventId: "evt_d1",
              eventType: "invoice.payment_failed",
              rawBody: makeEventRawBody("evt_d1", "invoice.payment_failed"),
              signing: { kind: "valid" },
            },
            {
              stepId: "step-2",
              label: "Attempt 2",
              eventId: "evt_d2",
              eventType: "invoice.payment_failed",
              rawBody: makeEventRawBody("evt_d2", "invoice.payment_failed"),
              signing: { kind: "valid" },
              delayBeforeMs: 15,
            },
            {
              stepId: "step-3",
              label: "Cancellation",
              eventId: "evt_d3",
              eventType: "customer.subscription.deleted",
              rawBody: makeEventRawBody("evt_d3", "customer.subscription.deleted"),
              signing: { kind: "valid" },
            },
          ],
        },
      ],
    };

    const result = await executeDeliveryPlan({
      endpoint,
      secret: TEST_SECRET,
      plan,
      nowSeconds: () => simulatedClock,
    });

    expect(result.passed).toBe(true);
    expect(observedTimestamps).toEqual([1_765_908_000, 1_765_908_120, 1_765_908_240]);
  });

  it("flags latency budget violations and catches hard request timeouts cleanly", async () => {
    const endpoint = await startTestServer(async (req, res) => {
      await readRawBody(req);
      const step = req.headers["x-chargeproof-step"];
      if (step === "slow-step") {
        await new Promise((r) => setTimeout(r, 80));
        res.statusCode = 200;
        res.end("slow ok");
        return;
      }
      // Hung step: do not respond within timeout window.
      await new Promise((r) => setTimeout(r, 2000));
      if (!res.writableEnded) {
        res.statusCode = 200;
        res.end("late");
      }
    });

    const plan: DeliveryPlan = {
      provider: "stripe",
      scenario: "unknown-events",
      waves: [
        {
          waveId: "latency-wave",
          label: "Slow and hung steps",
          mode: "sequential",
          steps: [
            {
              stepId: "slow-step",
              label: "Exceeds latency budget",
              eventId: "evt_slow",
              eventType: "unknown.slow",
              rawBody: makeEventRawBody("evt_slow", "unknown.slow"),
              signing: { kind: "valid" },
            },
            {
              stepId: "hung-step",
              label: "Times out completely",
              eventId: "evt_hung",
              eventType: "unknown.hung",
              rawBody: makeEventRawBody("evt_hung", "unknown.hung"),
              signing: { kind: "valid" },
            },
          ],
        },
      ],
    };

    const result = await executeDeliveryPlan({
      endpoint,
      secret: TEST_SECRET,
      plan,
      latencyBudgetMs: 30,
      requestTimeoutMs: 150,
    });

    expect(result.passed).toBe(false);

    const slowAttempt = result.attempts[0]!;
    expect(slowAttempt.status).toBe(200);
    expect(slowAttempt.passedExpectations).toBe(false);
    expect(slowAttempt.failureReasons.some((r) => /exceeded budget/i.test(r))).toBe(true);

    const hungAttempt = result.attempts[1]!;
    expect(hungAttempt.status).toBeNull();
    expect(hungAttempt.passedExpectations).toBe(false);
    expect(hungAttempt.error).toBeDefined();
  });

  it("captures unreachable endpoint errors without throwing unhandled exceptions", async () => {
    // Bind and immediately close an ephemeral server to obtain a guaranteed unused port.
    const tempServer = http.createServer();
    await new Promise<void>((resolve) => tempServer.listen(0, "127.0.0.1", () => resolve()));
    const { port } = tempServer.address() as AddressInfo;
    await new Promise<void>((resolve) => tempServer.close(() => resolve()));

    const plan: DeliveryPlan = {
      provider: "stripe",
      scenario: "unknown-events",
      waves: [
        {
          waveId: "offline",
          label: "Unreachable target",
          mode: "sequential",
          steps: [
            {
              stepId: "offline-1",
              label: "Connection refused",
              eventId: "evt_offline",
              eventType: "unknown.offline",
              rawBody: makeEventRawBody("evt_offline", "unknown.offline"),
              signing: { kind: "valid" },
            },
          ],
        },
      ],
    };

    const result = await executeDeliveryPlan({
      endpoint: `http://127.0.0.1:${port}/api/webhooks`,
      secret: TEST_SECRET,
      plan,
      requestTimeoutMs: 2000,
    });

    expect(result.passed).toBe(false);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]!.status).toBeNull();
    expect(result.attempts[0]!.error).toBeTruthy();
    expect(result.attempts[0]!.failureReasons.length).toBeGreaterThan(0);
  });
});
