import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PINNED_STRIPE_API_VERSION } from "./constants.js";
import { recordStripeScenario } from "./recorder.js";

const STRIPE_TEST_KEY = process.env["STRIPE_TEST_KEY"];

describe.skipIf(!STRIPE_TEST_KEY)(
  "Stripe live test-mode recording integration (experimental, STRIPE_TEST_KEY)",
  () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-stripe-live-"));

    afterAll(() => {
      rmSync(tmpDir, { recursive: true, force: true });
    });

    it(
      "records real out-of-order events and unexpanded snapshots from Stripe test mode and cleans up",
      async () => {
        const result = await recordStripeScenario({
          scenario: "out-of-order",
          stripeKey: STRIPE_TEST_KEY,
          recordingsDir: tmpDir,
          cleanup: true,
        });

        expect(result.recording.provider).toBe("stripe");
        expect(result.recording.mode).toBe("test");
        expect(result.recording.apiVersion).toBe(PINNED_STRIPE_API_VERSION);
        expect(result.cleanedUp).toBe(true);
        expect(result.recording.events.length).toBeGreaterThanOrEqual(3);
      },
      60_000,
    );
  },
);
