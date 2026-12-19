import { parseArgs } from "node:util";
import * as p from "@clack/prompts";
import {
  DEFAULT_PADDLE_MOCK_PORT,
  EXIT_ASSERTION_FAILURE,
  EXIT_INFRA_ERROR,
  EXIT_PASS,
  formatTerminalReport,
  getProviderAdapter,
  getScenarioDefinition,
  installSignalCleanup,
  loadConfig,
  loadRecording,
  resolveAppProbeUrl,
  resolveDatabaseConnection,
  resolveWebhookSecret,
  runScenario,
  SCENARIO_NAMES,
  startConfiguredAppProcess,
  startPaddleOfflineMock,
  type ManagedAppProcess,
  type PaddleOfflineMockServer,
  type RecordingV1,
  type ScenarioName,
} from "@chargeproof/core";
import { loadLocalEnv } from "../env.js";

function isScenarioName(value: string): value is ScenarioName {
  return (SCENARIO_NAMES as readonly string[]).includes(value);
}

function isInteractive(): boolean {
  return Boolean(process.stdout.isTTY && process.stdin.isTTY && process.env["CI"] !== "true");
}

function renderRunHelp(): string {
  return (
    `Usage: chargeproof run <scenario> [options]\n\n` +
    `Scenarios:\n  ${SCENARIO_NAMES.join(", ")}\n\n` +
    `Options:\n` +
    `  -c, --config <path>     Path to .chargeproof.json (default: ./.chargeproof.json)\n` +
    `  -e, --endpoint <url>    Override webhook endpoint URL\n` +
    `  -s, --seed <seed>       Deterministic PRNG seed to reproduce exact shuffle/jitter\n` +
    `  -r, --recording <path>  Override recording JSON path or name\n` +
    `  --offline               Start local snapshot mock server (and configured app if not already running)\n` +
    `  --verbose               Print diagnostic details (e.g. stripped live-key env var names) to stderr\n\n` +
    `Exit codes:\n` +
    `  0   Scenario passed\n` +
    `  1   Assertion or delivery status/latency failure\n` +
    `  2   Configuration, recording, database setup, app startup, or network error\n`
  );
}

export async function runReplayCommand(argv: string[]): Promise<number> {
  loadLocalEnv();

  let values: {
    config?: string;
    endpoint?: string;
    seed?: string;
    recording?: string;
    offline: boolean;
    verbose: boolean;
    help: boolean;
  };
  let positionals: string[];

  try {
    const parsed = parseArgs({
      args: argv,
      options: {
        config: { type: "string", short: "c" },
        endpoint: { type: "string", short: "e" },
        seed: { type: "string", short: "s" },
        recording: { type: "string", short: "r" },
        offline: { type: "boolean", default: false },
        verbose: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (error) {
    process.stderr.write(
      `Error (exit ${EXIT_INFRA_ERROR}): ${error instanceof Error ? error.message : String(error)}\n\n${renderRunHelp()}`,
    );
    return EXIT_INFRA_ERROR;
  }

  if (values.help) {
    process.stdout.write(renderRunHelp());
    return 0;
  }

  let scenarioArg = positionals[0];

  if (!scenarioArg) {
    if (!isInteractive()) {
      process.stderr.write(
        `Error: missing scenario name. Usage: chargeproof run <scenario>\n` +
          `Available scenarios: ${SCENARIO_NAMES.join(", ")}\n`,
      );
      return EXIT_INFRA_ERROR;
    }

    p.intro("Chargeproof Run");
    const picked = await p.select({
      message: "Choose a chaos scenario to replay:",
      options: SCENARIO_NAMES.map((name) => {
        const def = getScenarioDefinition(name);
        return { value: name, label: def.title, hint: def.description };
      }),
    });

    if (p.isCancel(picked)) {
      p.cancel("Run cancelled.");
      return EXIT_INFRA_ERROR;
    }
    scenarioArg = String(picked);
  }

  if (!isScenarioName(scenarioArg)) {
    process.stderr.write(
      `Error: unknown scenario "${scenarioArg}". Valid scenarios: ${SCENARIO_NAMES.join(", ")}\n`,
    );
    return EXIT_INFRA_ERROR;
  }

  try {
    const loaded = loadConfig(values.config);
    const { config, baseDir } = loaded;
    const scenarioCfg = config.scenarios[scenarioArg];
    const definition = getScenarioDefinition(scenarioArg);
    const webhookSecret = resolveWebhookSecret(config);
    const database = resolveDatabaseConnection(config, baseDir);
    const endpoint = values.endpoint ?? config.endpoint;

    let recording: RecordingV1 | null = null;
    const recordingRef = values.recording ?? scenarioCfg?.recording ?? scenarioArg;

    if (definition.requiresRecording) {
      recording = loadRecording(config.recordingsDir, recordingRef);
    } else if (values.recording || scenarioCfg?.recording) {
      recording = loadRecording(config.recordingsDir, recordingRef);
    }

    const warnings: string[] = [];
    const configuredApiVersion = config.apiVersion ?? config.stripeApiVersion;
    if (
      recording &&
      configuredApiVersion &&
      configuredApiVersion !== recording.apiVersion
    ) {
      warnings.push(
        `API version mismatch: recording used "${recording.apiVersion}", but .chargeproof.json configures "${configuredApiVersion}". Consider re-recording to match your app's API version.`,
      );
    }

    const activeProvider = recording?.provider ?? config.provider;
    const adapter = getProviderAdapter(activeProvider);
    if (adapter.status === "experimental" && adapter.statusNote) {
      warnings.push(adapter.statusNote);
    }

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

    const disposeSignals = installSignalCleanup(stopResources);

    try {
      if (values.offline) {
        if (activeProvider !== "paddle") {
          throw new Error(
            `Offline snapshot mock is currently implemented for the primary "paddle" provider (got "${activeProvider}").`,
          );
        }
        mockServer = await startPaddleOfflineMock({
          recording,
          port: config.offlineMock?.port ?? DEFAULT_PADDLE_MOCK_PORT,
        });

        if (config.app) {
          const probeUrl = resolveAppProbeUrl(config.app.readyUrl, endpoint);
          let alreadyReady = false;
          try {
            const probe = await fetch(probeUrl, {
              signal: AbortSignal.timeout(1000),
            });
            alreadyReady = probe.status < 500;
          } catch {
            alreadyReady = false;
          }

          if (!alreadyReady) {
            managedApp = await startConfiguredAppProcess({
              app: config.app,
              env: {
                CHARGEPROOF_PADDLE_API_URL: mockServer.url,
                PADDLE_SANDBOX_API_KEY: "pdl_sdbx_apikey_offline_dummy_000000",
                PADDLE_API_KEY: "pdl_sdbx_apikey_offline_dummy_000000",
                [config.webhookSecretEnv]: webhookSecret,
              },
              stripEnvKeys: [
                "PADDLE_LIVE_API_KEY",
                "STRIPE_SECRET_KEY",
                "STRIPE_LIVE_KEY",
                "STRIPE_TEST_KEY",
              ],
              onEnvStripped: values.verbose
                ? (names) => {
                    process.stderr.write(
                      `Stripped live/sensitive env var(s) from child app process: ${names.join(", ")}\n`,
                    );
                  }
                : undefined,
            });
          }
        }
      }

      const result = await runScenario({
        provider: activeProvider,
        scenario: scenarioArg,
        endpoint,
        webhookSecret,
        recording,
        database,
        assertions: scenarioCfg?.assertions ?? [],
        reset: config.reset,
        transformOptions: scenarioCfg?.options,
        seed: values.seed,
        latencyBudgetMs: config.latencyBudgetMs,
        settleTimeoutMs: config.settleTimeoutMs,
        pollIntervalMs: config.pollIntervalMs,
      });

      if (mockServer) {
        warnings.push(...mockServer.getWarnings());
      }

      process.stdout.write(formatTerminalReport(result, { warnings }));
      if (result.passed) {
        return EXIT_PASS;
      }
      const hasNetworkInfraFailure = result.delivery.attempts.some(
        (a) => !a.passedExpectations && a.status === null,
      );
      return hasNetworkInfraFailure ? EXIT_INFRA_ERROR : EXIT_ASSERTION_FAILURE;
    } finally {
      disposeSignals();
      await stopResources();
    }
  } catch (error) {
    process.stderr.write(`Error (exit ${EXIT_INFRA_ERROR}): ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT_INFRA_ERROR;
  }
}
