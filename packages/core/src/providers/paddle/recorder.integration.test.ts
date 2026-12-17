import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertNoSecrets } from "../../recording/redact.js";
import { PINNED_PADDLE_API_VERSION } from "./constants.js";
import { recordPaddleScenario } from "./recorder.js";

const PADDLE_SANDBOX_API_KEY = process.env["PADDLE_SANDBOX_API_KEY"];

describe.skipIf(!PADDLE_SANDBOX_API_KEY)(
  "Paddle live sandbox recording integration (PADDLE_SANDBOX_API_KEY)",
  () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-paddle-live-"));

    afterAll(() => {
      rmSync(tmpDir, { recursive: true, force: true });
    });

    it(
      "records real duplicate-storm and out-of-order events + unexpanded snapshots from Paddle Sandbox",
      async () => {
        const dup = await recordPaddleScenario({
          scenario: "duplicate-storm",
          apiKey: PADDLE_SANDBOX_API_KEY,
          recordingsDir: tmpDir,
        });

        expect(dup.recording.provider).toBe("paddle");
        expect(dup.recording.mode).toBe("sandbox");
        expect(dup.recording.apiVersion).toBe(PINNED_PADDLE_API_VERSION);
        expect(dup.recording.events.length).toBeGreaterThanOrEqual(2);
        expect(Object.keys(dup.recording.snapshots).length).toBeGreaterThanOrEqual(4);
        expect(() => assertNoSecrets(JSON.stringify(dup.recording))).not.toThrow();

        const ooo = await recordPaddleScenario({
          scenario: "out-of-order",
          apiKey: PADDLE_SANDBOX_API_KEY,
          recordingsDir: tmpDir,
        });

        expect(ooo.recording.events.map((e) => e.type)).toContain("subscription.updated");
        expect(Object.keys(ooo.recording.snapshots).length).toBeGreaterThanOrEqual(5);
        expect(() => assertNoSecrets(JSON.stringify(ooo.recording))).not.toThrow();
      },
      90_000,
    );
  },
);
