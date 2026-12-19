import type { ReadOnlyDbAdapter, ScenarioRunResult } from "../assertions/types.js";
import { getScenarioDefinition } from "../chaos/registry.js";
import {
  resolveDatabaseConnection,
  resolveWebhookSecret,
  type LoadedConfig,
  type ResolvedDatabaseConnection,
} from "../config/loader.js";
import {
  DEFAULT_PADDLE_MOCK_PORT,
  startPaddleOfflineMock,
  type PaddleOfflineMockServer,
} from "../providers/paddle/mock-server.js";
import { getProviderAdapter } from "../providers/registry.js";
import type { RecordingV1 } from "../recording/schema.js";
import { loadRecording } from "../recording/store.js";
import { SCENARIO_NAMES, type ProviderName, type ScenarioName } from "../types.js";
import {
  installSignalCleanup,
  resolveAppProbeUrl,
  startConfiguredAppProcess,
  type ManagedAppProcess,
} from "./app-process.js";
import { runScenario } from "./orchestrator.js";

/** All configured scenarios passed. */
export const EXIT_PASS = 0 as const;
/** One or more scenarios failed database assertions or HTTP status/latency expectations. */
export const EXIT_ASSERTION_FAILURE = 1 as const;
/** Configuration, recording, database setup, app startup, or network infrastructure error. */
export const EXIT_INFRA_ERROR = 2 as const;

export type ChargeproofExitCode =
  | typeof EXIT_PASS
  | typeof EXIT_ASSERTION_FAILURE
  | typeof EXIT_INFRA_ERROR;

export interface TestSuiteResult {
  provider: ProviderName;
  mode: "offline" | "live";
  endpoint: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  passed: boolean;
  exitCode: ChargeproofExitCode;
  totalScenarios: number;
  passedScenarios: number;
  failedScenarios: number;
  warnings: string[];
  scenarios: ScenarioRunResult[];
}

export interface RunTestSuiteOptions {
  loaded: LoadedConfig;
  /** Override webhook endpoint URL. */
  endpoint?: string;
  /** Explicit PRNG seed applied to all scenarios in the suite. */
  seed?: number | string;
  /** Opt into live sandbox re-fetch instead of default offline snapshot mock. */
  live?: boolean;
  /** Override offline mock port (defaults to config.offlineMock.port or 14380). */
  mockPort?: number;
  /** Whether to manage `config.app` automatically if not already reachable (default: true). */
  manageApp?: boolean;
  /** Optional environment override (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Whether to install SIGINT/SIGTERM cleanup handlers (default: true). */
  handleSignals?: boolean;
  /** Optional progress callback for CLI stderr logging. */
  onScenarioComplete?: (result: ScenarioRunResult) => void;
  /** Called with the sorted names (never values) of env vars stripped from the child app env. */
  onEnvStripped?: (names: readonly string[]) => void;
  /** Optional fetch override for unit tests. */
  fetchImpl?: typeof fetch;
  /** Optional DB adapter override for unit tests. */
  createDbAdapter?: (
    database: ResolvedDatabaseConnection,
  ) => ReadOnlyDbAdapter | Promise<ReadOnlyDbAdapter>;
}

export function resolveEnabledScenarios(loaded: LoadedConfig): ScenarioName[] {
  const configuredMap = loaded.config.scenarios;
  const configuredEntries = Object.entries(configuredMap).filter(([, cfg]) => cfg !== undefined);

  if (configuredEntries.length === 0) {
    return [...SCENARIO_NAMES];
  }

  return SCENARIO_NAMES.filter((name) => {
    const cfg = configuredMap[name];
    return cfg !== undefined && cfg.enabled !== false;
  });
}

async function isUrlReachable(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1000) });
    return res.status < 500;
  } catch {
    return false;
  }
}

/**
 * Executes all enabled scenarios in `.chargeproof.json` in headless CI mode.
 * Runs offline by default (starting the local Paddle snapshot mock and configured `app`
 * process if not already listening) unless `live: true` is explicitly specified.
 */
export async function runTestSuite(options: RunTestSuiteOptions): Promise<TestSuiteResult> {
  const { loaded } = options;
  const { config, baseDir } = loaded;
  const env = options.env ?? process.env;
  const mode: "offline" | "live" = options.live ? "live" : "offline";
  const endpoint = options.endpoint ?? config.endpoint;

  const webhookSecret = resolveWebhookSecret(config, env);
  const database = resolveDatabaseConnection(config, baseDir, env);
  const enabledScenarios = resolveEnabledScenarios(loaded);

  if (enabledScenarios.length === 0) {
    throw new Error("No enabled scenarios found in .chargeproof.json.");
  }

  const warnings: string[] = [];
  const seenWarnings = new Set<string>();
  const addWarning = (w: string) => {
    if (!seenWarnings.has(w)) {
      seenWarnings.add(w);
      warnings.push(w);
    }
  };

  // Preload all required recordings before starting any servers so missing files fail fast (exit 2).
  const recordingsByScenario = new Map<ScenarioName, RecordingV1 | null>();
  const configuredApiVersion = config.apiVersion ?? config.stripeApiVersion;
  let activeProvider: ProviderName = config.provider;

  for (const scenario of enabledScenarios) {
    const scenarioCfg = config.scenarios[scenario];
    const def = getScenarioDefinition(scenario);
    const recordingRef = scenarioCfg?.recording ?? scenario;

    let recording: RecordingV1 | null = null;
    if (def.requiresRecording || scenarioCfg?.recording) {
      recording = loadRecording(config.recordingsDir, recordingRef);
      activeProvider = recording.provider;
      if (configuredApiVersion && configuredApiVersion !== recording.apiVersion) {
        addWarning(
          `API version mismatch on "${scenario}": recording used "${recording.apiVersion}", config specifies "${configuredApiVersion}".`,
        );
      }
    }
    recordingsByScenario.set(scenario, recording);
  }

  const adapter = getProviderAdapter(activeProvider);
  if (adapter.status === "experimental" && adapter.statusNote) {
    addWarning(adapter.statusNote);
  }

  const startedAt = new Date().toISOString();
  const perfStart = performance.now();

  let mockServer: PaddleOfflineMockServer | null = null;
  let managedApp: ManagedAppProcess | null = null;

  const stopResources = async () => {
    const appToStop = managedApp;
    const mockToClose = mockServer;
    managedApp = null;
    mockServer = null;
    if (appToStop) {
      await appToStop.stop();
    }
    if (mockToClose) {
      await mockToClose.close();
    }
  };

  const disposeSignals =
    options.handleSignals === false ? () => undefined : installSignalCleanup(stopResources);

  try {
    if (mode === "offline") {
      if (activeProvider !== "paddle") {
        throw new Error(
          `Offline snapshot mock is currently supported for the primary "paddle" provider (got "${activeProvider}"). Pass --live to run against a live test endpoint.`,
        );
      }
      mockServer = await startPaddleOfflineMock({
        port: options.mockPort ?? config.offlineMock?.port ?? DEFAULT_PADDLE_MOCK_PORT,
        env,
      });
    }

    if (config.app && options.manageApp !== false) {
      const probeUrl = resolveAppProbeUrl(config.app.readyUrl, options.endpoint);
      const alreadyReady = await isUrlReachable(probeUrl);
      if (!alreadyReady) {
        const appEnv: NodeJS.ProcessEnv = {
          [config.webhookSecretEnv]: webhookSecret,
        };
        let stripEnvKeys: string[] | undefined;
        if (mockServer) {
          appEnv["CHARGEPROOF_PADDLE_API_URL"] = mockServer.url;
          appEnv["PADDLE_SANDBOX_API_KEY"] = "pdl_sdbx_apikey_offline_dummy_000000";
          appEnv["PADDLE_API_KEY"] = "pdl_sdbx_apikey_offline_dummy_000000";
          stripEnvKeys = [
            "PADDLE_LIVE_API_KEY",
            "STRIPE_SECRET_KEY",
            "STRIPE_LIVE_KEY",
            "STRIPE_TEST_KEY",
          ];
        }
        managedApp = await startConfiguredAppProcess({
          app: config.app,
          parentEnv: env,
          env: appEnv,
          stripEnvKeys,
          onEnvStripped: options.onEnvStripped,
        });
      }
    }

    const scenarioResults: ScenarioRunResult[] = [];
    for (const scenario of enabledScenarios) {
      const scenarioCfg = config.scenarios[scenario];
      const recording = recordingsByScenario.get(scenario) ?? null;

      if (mockServer) {
        mockServer.setRecording(recording);
      }

      const result = await runScenario({
        provider: recording?.provider ?? activeProvider,
        scenario,
        endpoint,
        webhookSecret,
        recording,
        database,
        assertions: scenarioCfg?.assertions ?? [],
        reset: config.reset,
        transformOptions: scenarioCfg?.options,
        seed: options.seed,
        latencyBudgetMs: config.latencyBudgetMs,
        settleTimeoutMs: config.settleTimeoutMs,
        pollIntervalMs: config.pollIntervalMs,
        fetchImpl: options.fetchImpl,
        createDbAdapter: options.createDbAdapter,
      });

      scenarioResults.push(result);
      options.onScenarioComplete?.(result);
    }

    if (mockServer) {
      for (const w of mockServer.getWarnings()) {
        addWarning(w);
      }
    }

    const finishedAt = new Date().toISOString();
    const durationMs = Number((performance.now() - perfStart).toFixed(2));
    const passedScenarios = scenarioResults.filter((r) => r.passed).length;
    const failedScenarios = scenarioResults.length - passedScenarios;
    const passed = failedScenarios === 0;

    // Distinguish unreachable network infrastructure failures (status === null) -> exit 2
    // from handler HTTP / DB assertion failures -> exit 1.
    const hasNetworkInfraFailure = scenarioResults.some((r) =>
      r.delivery.attempts.some((a) => !a.passedExpectations && a.status === null),
    );
    const exitCode: ChargeproofExitCode = passed
      ? EXIT_PASS
      : hasNetworkInfraFailure
        ? EXIT_INFRA_ERROR
        : EXIT_ASSERTION_FAILURE;

    return {
      provider: activeProvider,
      mode,
      endpoint,
      startedAt,
      finishedAt,
      durationMs,
      passed,
      exitCode,
      totalScenarios: scenarioResults.length,
      passedScenarios,
      failedScenarios,
      warnings,
      scenarios: scenarioResults,
    };
  } finally {
    disposeSignals();
    await stopResources();
  }
}
