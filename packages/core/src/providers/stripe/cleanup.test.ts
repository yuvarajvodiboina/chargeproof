import { describe, expect, it, vi } from "vitest";
import {
  deleteChargeproofTestClocks,
  listChargeproofTestClocks,
  testClockName,
  type StripeCleanupClient,
  type StripeListedTestClock,
} from "./cleanup.js";
import { UnsafeStripeKeyError } from "./guard.js";

function asyncIterableFrom<T>(items: T[]): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) {
        yield item;
      }
    },
  };
}

describe("Stripe cleanup utilities (experimental)", () => {
  it("formats standardized clock names with chargeproof-<run_id> prefix", () => {
    expect(testClockName("cp_abc")).toBe("chargeproof-cp_abc");
    expect(testClockName("cp_abc", "past-due")).toBe("chargeproof-cp_abc-past-due");
  });

  it("lists only chargeproof-prefixed clocks (--all) or a specific run (--run) and refuses live keys", async () => {
    const sampleClocks: StripeListedTestClock[] = [
      { id: "clock_1", name: "chargeproof-cp_run1-past-due", status: "ready", created: 100 },
      { id: "clock_2", name: "chargeproof-cp_run1-terminal", status: "ready", created: 101 },
      { id: "clock_3", name: "chargeproof-cp_run2", status: "ready", created: 102 },
      { id: "clock_other", name: "manual-qa-clock", status: "ready", created: 103 },
      { id: "clock_unnamed", name: null, status: "ready", created: 104 },
    ];

    const client: StripeCleanupClient = {
      testHelpers: {
        testClocks: {
          list: vi.fn(() => asyncIterableFrom(sampleClocks)),
          del: vi.fn(async () => ({ deleted: true })),
        },
      },
    };

    await expect(
      listChargeproofTestClocks({ stripeKey: "sk_live_nope", stripeClient: client }),
    ).rejects.toThrow(UnsafeStripeKeyError);

    const allMatches = await listChargeproofTestClocks({
      stripeKey: "sk_test_ok",
      stripeClient: client,
    });
    expect(allMatches.map((c) => c.id)).toEqual(["clock_3", "clock_2", "clock_1"]);

    const run1Matches = await listChargeproofTestClocks({
      stripeKey: "sk_test_ok",
      runId: "cp_run1",
      stripeClient: client,
    });
    expect(run1Matches.map((c) => c.id)).toEqual(["clock_2", "clock_1"]);
  });

  it("deletes specified clocks and collects per-clock errors cleanly", async () => {
    const client: StripeCleanupClient = {
      testHelpers: {
        testClocks: {
          list: vi.fn(() => asyncIterableFrom([])),
          del: vi.fn(async (id: string) => {
            if (id === "clock_bad") {
              throw Object.assign(new Error("No such test_clock"), { statusCode: 404 });
            }
            return { id, deleted: true };
          }),
        },
      },
    };

    const result = await deleteChargeproofTestClocks({
      stripeKey: "sk_test_ok",
      clockIds: ["clock_ok", "clock_bad"],
      stripeClient: client,
    });

    expect(result.deletedIds).toEqual(["clock_ok"]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]!.id).toBe("clock_bad");
  });
});
