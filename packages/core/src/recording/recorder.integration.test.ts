import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PINNED_STRIPE_API_VERSION } from "./constants.js";
import { recordScenario } from "./recorder.js";

const STRIPE_TEST_KEY = process.env["STRIPE_TEST_KEY"];

describe.skipIf(!STRIPE_TEST_KEY)("Stripe live test-mode recording integration (STRIPE_TEST_KEY)", () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-stripe-live-"));

  afterAll(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it(
    "records real out-of-order events and unexpanded snapshots from Stripe test mode and cleans up",
    async () => {
      const result = await recordScenario({
        scenario: "out-of-order",
        stripeKey: STRIPE_TEST_KEY,
        recordingsDir: tmpDir,
        cleanup: true,
      });

      expect(result.recording.mode).toBe("test");
      expect(result.recording.stripeApiVersion).toBe(PINNED_STRIPE_API_VERSION);
      expect(result.cleanedUp).toBe(true);
      expect(result.recording.events.length).toBeGreaterThanOrEqual(3);

      const types = new Set(result.recording.events.map((e) => e.type));
      expect(types.has("customer.subscription.created")).toBe(true);
      expect(types.has("customer.subscription.updated")).toBe(true);
      expect(types.has("invoice.paid") || types.has("invoice.payment_succeeded")).toBe(true);

      const snapshotCount = Object.keys(result.recording.snapshots).length;
      expect(snapshotCount).toBeGreaterThanOrEqual(4);
    },
    60_000,
  );
});
