import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_PADDLE_MOCK_PORT,
  installSqliteWarningFilter,
  loadConfig,
  loadRecording,
  runDatabaseReset,
  runScenario,
  SCENARIO_NAMES,
  signPaddlePayload,
  startConfiguredAppProcess,
  startPaddleOfflineMock,
  type ManagedAppProcess,
  type PaddleMockRequestLogEntry,
  type PaddleOfflineMockServer,
  type ScenarioName,
  type ScenarioRunResult,
} from "@chargeproof/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

installSqliteWarningFilter();
const { DatabaseSync } = await import("node:sqlite");

const DEMO_DIR = path.resolve(import.meta.dirname, "..");
const DEMO_CONFIG_PATH = path.join(DEMO_DIR, ".chargeproof.json");
const E2E_WEBHOOK_SECRET = "pdl_ntfset_e2e_hermetic_secret_2026";
const E2E_DUMMY_API_KEY = "pdl_sdbx_apikey_offline_dummy_000000";
const DETERMINISTIC_SEED = 20261219;

interface SuiteScenarioSummary {
  passed: boolean;
  stepEventIds: string[];
  stepStatuses: Array<number | null>;
  assertionResults: Array<{
    name: string;
    passed: boolean;
    actual: Record<string, unknown>[] | null;
  }>;
  mockRequests: PaddleMockRequestLogEntry[];
  result: ScenarioRunResult;
}

async function allocateFreeLocalPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

function normalizeForDeterminism(
  suite: Record<ScenarioName, SuiteScenarioSummary>,
): Record<
  ScenarioName,
  {
    passed: boolean;
    stepEventIds: string[];
    stepStatuses: Array<number | null>;
    assertionResults: Array<{
      name: string;
      passed: boolean;
      actual: Record<string, unknown>[] | null;
    }>;
    mockRequestTargets: string[];
  }
> {
  const out = {} as ReturnType<typeof normalizeForDeterminism>;
  for (const scenario of SCENARIO_NAMES) {
    const entry = suite[scenario];
    out[scenario] = {
      passed: entry.passed,
      stepEventIds: entry.stepEventIds,
      stepStatuses: entry.stepStatuses,
      assertionResults: entry.assertionResults,
      mockRequestTargets: entry.mockRequests.map((r) => `${r.method} ${r.path}${r.query} -> ${r.statusCode}`),
    };
  }
  return out;
}

describe("Chargeproof end-to-end (Next.js 16 production build + offline Paddle mock on port 14380)", () => {
  const loaded = loadConfig(DEMO_CONFIG_PATH);
  let tmpDir: string;
  let dbPath: string;
  let appPort: number;
  let mockServer: PaddleOfflineMockServer | null = null;
  let managedApp: ManagedAppProcess | null = null;

  beforeAll(async () => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), "chargeproof-e2e-"));
    dbPath = path.join(tmpDir, "chargeproof-e2e.sqlite");
    appPort = await allocateFreeLocalPort();

    // 1. Start the offline Paddle snapshot mock on fixed port 14380 (from .chargeproof.json).
    mockServer = await startPaddleOfflineMock({
      port: loaded.config.offlineMock?.port ?? DEFAULT_PADDLE_MOCK_PORT,
      env: { NODE_ENV: "test" },
    });
    expect(mockServer.port).toBe(14380);

    // 2. Start the demo app via the configured `app` command (`pnpm build && pnpm start` = `next build && next start`).
    const appCfg = loaded.config.app;
    if (!appCfg) {
      throw new Error("examples/nextjs-demo/.chargeproof.json must define `app` config.");
    }

    managedApp = await startConfiguredAppProcess({
      app: {
        ...appCfg,
        readyUrl: `http://127.0.0.1:${appPort}/checkout`,
      },
      env: {
        PORT: String(appPort),
        NODE_ENV: "test",
        CHARGEPROOF_PADDLE_API_URL: mockServer.url,
        PADDLE_SANDBOX_API_KEY: E2E_DUMMY_API_KEY,
        PADDLE_WEBHOOK_SECRET: E2E_WEBHOOK_SECRET,
        DEMO_DATABASE_PATH: dbPath,
      },
    });
  }, 120_000);

  afterAll(async () => {
    if (managedApp) {
      await managedApp.stop();
    }
    if (mockServer) {
      await mockServer.close();
    }
    if (tmpDir) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 30_000);

  async function runSuiteForHandler(
    handlerPath: "/api/webhooks/buggy" | "/api/webhooks/fixed",
    seed: number,
  ): Promise<Record<ScenarioName, SuiteScenarioSummary>> {
    const endpoint = `http://127.0.0.1:${appPort}${handlerPath}`;
    const results = {} as Record<ScenarioName, SuiteScenarioSummary>;

    for (const scenario of SCENARIO_NAMES) {
      const scenarioCfg = loaded.config.scenarios[scenario];
      const recording = loadRecording(
        loaded.config.recordingsDir,
        scenarioCfg?.recording ?? scenario,
      );

      mockServer!.setRecording(recording);
      mockServer!.clearRequestLog();

      const result = await runScenario({
        provider: "paddle",
        scenario,
        endpoint,
        webhookSecret: E2E_WEBHOOK_SECRET,
        recording,
        database: { dialect: "sqlite", dbPath },
        assertions: scenarioCfg?.assertions ?? [],
        reset: loaded.config.reset,
        transformOptions: scenarioCfg?.options,
        seed,
        latencyBudgetMs: loaded.config.latencyBudgetMs,
        settleTimeoutMs: loaded.config.settleTimeoutMs,
        pollIntervalMs: loaded.config.pollIntervalMs,
      });

      results[scenario] = {
        passed: result.passed,
        stepEventIds: result.delivery.attempts.map((a) => a.eventId),
        stepStatuses: result.delivery.attempts.map((a) => a.status),
        assertionResults: result.assertions.map((a) => ({
          name: a.name,
          passed: a.passed,
          actual: a.actual,
        })),
        mockRequests: mockServer!.getRequestLog(),
        result,
      };
    }

    return results;
  }

  it(
    "proves buggy fails duplicate-storm & out-of-order (passes other 4), fixed passes all 6 hermetically, and repeated seeded runs are identical",
    async () => {
      const buggyRun1 = await runSuiteForHandler("/api/webhooks/buggy", DETERMINISTIC_SEED);
      const buggyRun2 = await runSuiteForHandler("/api/webhooks/buggy", DETERMINISTIC_SEED);
      const fixedRun1 = await runSuiteForHandler("/api/webhooks/fixed", DETERMINISTIC_SEED);
      const fixedRun2 = await runSuiteForHandler("/api/webhooks/fixed", DETERMINISTIC_SEED);

      // --- Exact per-scenario expectations for /api/webhooks/buggy ---
      expect(buggyRun1["duplicate-storm"].passed).toBe(false);
      expect(buggyRun1["out-of-order"].passed).toBe(false);
      expect(buggyRun1["dunning"].passed).toBe(true);
      expect(buggyRun1["tampered-signature"].passed).toBe(true);
      expect(buggyRun1["replay-attack"].passed).toBe(true);
      expect(buggyRun1["unknown-events"].passed).toBe(true);

      // Verify exact buggy failure reasons (5 credits for 1 event with HTTP 200; Starter overwrote Pro).
      expect(buggyRun1["duplicate-storm"].stepStatuses).toEqual([200, 200, 200, 200, 200]);
      expect(buggyRun1["duplicate-storm"].assertionResults[0]?.actual).toEqual([{ n: 5 }]);
      const oooRecording = loadRecording(loaded.config.recordingsDir, "out-of-order");
      expect(buggyRun1["out-of-order"].assertionResults[0]?.actual?.[0]?.["price_id"]).toBe(
        oooRecording.metadata.objects["starterPriceId"],
      );

      // --- Exact per-scenario expectations for /api/webhooks/fixed ---
      expect(fixedRun1["duplicate-storm"].passed).toBe(true);
      expect(fixedRun1["out-of-order"].passed).toBe(true);
      expect(fixedRun1["dunning"].passed).toBe(true);
      expect(fixedRun1["tampered-signature"].passed).toBe(true);
      expect(fixedRun1["replay-attack"].passed).toBe(true);
      expect(fixedRun1["unknown-events"].passed).toBe(true);

      // --- Hermetic proof: every Paddle API call hit the local mock on 127.0.0.1:14380 ---
      // Buggy trusts payloads directly and never calls Paddle API.
      for (const scenario of SCENARIO_NAMES) {
        expect(buggyRun1[scenario].mockRequests).toHaveLength(0);
      }

      // Fixed re-fetches from the offline mock (dummy key would 401 loudly against real Paddle).
      const dupRecording = loadRecording(loaded.config.recordingsDir, "duplicate-storm");
      expect(
        fixedRun1["duplicate-storm"].mockRequests.map((r) => `${r.method} ${r.path} ${r.statusCode}`),
      ).toEqual([
        `GET /transactions/${String(dupRecording.metadata.objects["transactionId"])} 200`,
        `GET /subscriptions/${String(dupRecording.metadata.objects["subscriptionId"])} 200`,
      ]);

      expect(fixedRun1["out-of-order"].mockRequests.length).toBeGreaterThanOrEqual(3);
      expect(
        fixedRun1["out-of-order"].mockRequests.every(
          (r) =>
            r.method === "GET" &&
            r.statusCode === 200 &&
            (r.path === `/subscriptions/${String(oooRecording.metadata.objects["subscriptionId"])}` ||
              r.path === `/transactions/${String(oooRecording.metadata.objects["transactionId"])}`),
        ),
      ).toBe(true);

      const dunningRecording = loadRecording(loaded.config.recordingsDir, "dunning");
      const subAId = String(dunningRecording.metadata.objects["subscriptionAId"]);
      const subBId = String(dunningRecording.metadata.objects["subscriptionBId"]);
      const dunningPaths = fixedRun1["dunning"].mockRequests.map((r) => `${r.method} ${r.path}`);
      expect(dunningPaths).toContain(`GET /subscriptions/${subAId}`);
      expect(dunningPaths).toContain(`GET /subscriptions/${subBId}`);
      // Fixed handler NEVER calls GET /subscriptions (list); always keys by GET /subscriptions/{id}.
      expect(dunningPaths).not.toContain("GET /subscriptions");
      expect(fixedRun1["dunning"].mockRequests.every((r) => r.statusCode === 200)).toBe(true);

      // Rejected/ignored scenarios make zero Paddle API calls.
      expect(fixedRun1["tampered-signature"].mockRequests).toHaveLength(0);
      expect(fixedRun1["replay-attack"].mockRequests).toHaveLength(0);
      expect(fixedRun1["unknown-events"].mockRequests).toHaveLength(0);
      expect(mockServer!.getWarnings()).toEqual([]);

      // --- Determinism proof: identical seed produces byte-for-byte identical suite results ---
      expect(normalizeForDeterminism(buggyRun2)).toEqual(normalizeForDeterminism(buggyRun1));
      expect(normalizeForDeterminism(fixedRun2)).toEqual(normalizeForDeterminism(fixedRun1));
    },
    120_000,
  );

  it(
    "proves cross-process SQLite idempotency across 4 separate next start OS processes sharing one SQLite file",
    async () => {
      const extraApps: ManagedAppProcess[] = [];
      const allPorts: number[] = [appPort];

      try {
        // Spawn 3 additional independent `next start` OS processes (4 total) sharing `dbPath` & mockServer.
        const extraPorts = await Promise.all([
          allocateFreeLocalPort(),
          allocateFreeLocalPort(),
          allocateFreeLocalPort(),
        ]);

        const startedExtras = await Promise.all(
          extraPorts.map((port) =>
            startConfiguredAppProcess({
              app: {
                command: "pnpm start",
                cwd: DEMO_DIR,
                readyUrl: `http://127.0.0.1:${port}/checkout`,
                readyTimeoutMs: 30_000,
              },
              env: {
                PORT: String(port),
                NODE_ENV: "test",
                CHARGEPROOF_PADDLE_API_URL: mockServer!.url,
                PADDLE_SANDBOX_API_KEY: E2E_DUMMY_API_KEY,
                PADDLE_WEBHOOK_SECRET: E2E_WEBHOOK_SECRET,
                DEMO_DATABASE_PATH: dbPath,
              },
            }),
          ),
        );
        extraApps.push(...startedExtras);
        allPorts.push(...extraPorts);

        const dupRecording = loadRecording(loaded.config.recordingsDir, "duplicate-storm");
        mockServer!.setRecording(dupRecording);
        const billedEvent = dupRecording.events.find((e) => e.type === "transaction.billed")!;
        const rawBody = JSON.stringify(billedEvent.payload);

        const fireAcrossAll4Processes = async (
          handlerPath: "/api/webhooks/fixed" | "/api/webhooks/buggy",
        ) => {
          await runDatabaseReset({
            reset: loaded.config.reset!,
            database: { dialect: "sqlite", dbPath },
          });

          const signed = signPaddlePayload({ rawBody, secret: E2E_WEBHOOK_SECRET });
          // 2 simultaneous requests per process = 8 concurrent HTTP POSTs across 4 distinct OS processes.
          const targets = [...allPorts, ...allPorts];
          const responses = await Promise.all(
            targets.map((port) =>
              fetch(`http://127.0.0.1:${port}${handlerPath}`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  [signed.headerName]: signed.headerValue,
                },
                body: rawBody,
              }),
            ),
          );

          expect(responses.every((r) => r.status === 200)).toBe(true);

          const verifyDb = new DatabaseSync(dbPath, { readOnly: true });
          try {
            const creditsRow = verifyDb.prepare("SELECT count(*) AS n FROM credits").get() as {
              n: number;
            };
            const processedRow = verifyDb
              .prepare("SELECT count(*) AS n FROM processed_events")
              .get() as { n: number };
            return { credits: creditsRow.n, processedEvents: processedRow.n };
          } finally {
            verifyDb.close();
          }
        };

        // Fixed handler across 4 separate OS processes: MUST grant exactly 1 credit!
        const fixedCounts = await fireAcrossAll4Processes("/api/webhooks/fixed");
        expect(fixedCounts.credits).toBe(1);
        expect(fixedCounts.processedEvents).toBe(1);

        // Buggy handler across 4 separate OS processes: creates > 1 credit rows!
        const buggyCounts = await fireAcrossAll4Processes("/api/webhooks/buggy");
        expect(buggyCounts.credits).toBeGreaterThan(1);
      } finally {
        await Promise.all(extraApps.map((proc) => proc.stop()));
      }
    },
    90_000,
  );
});
