export {
  CHARGEPROOF_VERSION,
  PROVIDER_NAMES,
  SCENARIO_NAMES,
  type DeliveryAttemptResult,
  type DeliveryExpectation,
  type DeliveryPlan,
  type DeliveryRunResult,
  type DeliveryStep,
  type DeliveryWave,
  type ProviderName,
  type ScenarioName,
  type SeededDeliveryPlan,
  type SigningDirective,
} from "./types.js";

export { mutateJsonBodySingleByte } from "./signing/tamper.js";

export {
  prepareSignedDelivery,
  signWebhookPayload,
  type PreparedDelivery,
  type PrepareSignedDeliveryInput,
  type SignedPayload,
  type SignWebhookPayloadInput,
} from "./signing/signer.js";

export {
  type PreparedProviderDelivery,
  type ProviderAdapter,
  type ProviderEventRoles,
  type ProviderRecordOptions,
  type ProviderRecordResult,
  type SignedWebhookHeader,
} from "./providers/types.js";

export {
  DEFAULT_PROVIDER,
  getProviderAdapter,
  PROVIDER_ADAPTERS,
} from "./providers/registry.js";

// Primary provider: Paddle Billing
export {
  assertSafePaddleKey,
  buildPaddleSyntheticUnknownEvents,
  capturePaddleFinalSnapshots,
  CHARGEPROOF_PADDLE_PREFIX,
  collectPaddleIdsFromValue,
  DEFAULT_PADDLE_MOCK_PORT,
  deleteChargeproofNotificationSettings,
  ensurePaddleNotificationId,
  formatPaddleApiError,
  listChargeproofNotificationSettings,
  PADDLE_DUNNING_CHECKOUT_INSTRUCTIONS,
  PADDLE_LIVE_KEY_PREFIX,
  PADDLE_SANDBOX_BASE_URL,
  PADDLE_SANDBOX_KEY_PREFIX,
  PADDLE_SDK_TOLERANCE_SECONDS,
  PADDLE_SIMULATION_SINK_URL,
  paddleClientOptions,
  PaddleHttpError,
  paddleNotificationSettingDescription,
  paddleProviderAdapter,
  paddleResourceFromId,
  PaddleSandboxClient,
  PINNED_PADDLE_API_VERSION,
  pollPaddleEvents,
  preparePaddleDelivery,
  recordPaddleScenario,
  signPaddlePayload,
  startPaddleOfflineMock,
  synthesizePaddleNotificationId,
  UnsafePaddleKeyError,
  type CapturePaddleSnapshotsInput,
  type CapturePaddleSnapshotsResult,
  type ChargeproofPaddleSettingSummary,
  type PaddleApiClient,
  type PaddleClientOptionsInput,
  type PaddleExpectedEventMatcher,
  type PaddleMockRequestLogEntry,
  type PaddleOfflineMockServer,
  type PaddleRawEntity,
  type PaddleRawEvent,
  type PaddleRawSimulationRunEvent,
  type PollPaddleEventsInput,
  type PollPaddleEventsResult,
  type RecordPaddleScenarioOptions,
  type SignPaddlePayloadInput,
  type StartPaddleOfflineMockOptions,
} from "./providers/paddle/index.js";

// Experimental provider: Stripe (not yet verified against a live Stripe sandbox)
export {
  advanceTestClockAndWait,
  assertSafeStripeKey,
  buildStripeSyntheticUnknownEvents,
  captureFinalSnapshots,
  CHARGEPROOF_CLOCK_PREFIX,
  collectStripeIdsFromValue,
  createTestStripeClient,
  DEFAULT_MAX_NETWORK_RETRIES,
  DEFAULT_OFFLINE_MOCK_PORT,
  deleteChargeproofTestClocks,
  formatStripeApiError,
  generateRunId,
  listChargeproofTestClocks,
  normalizeUnexpandedSnapshot,
  PINNED_STRIPE_API_VERSION,
  pollRunEvents,
  prepareStripeDelivery,
  recordStripeScenario,
  recordStripeScenario as recordScenario,
  signStripePayload,
  stepIdempotencyKey,
  stripeClientOptions,
  stripeProviderAdapter,
  testClockName,
  testEmailForRun,
  UnsafeStripeKeyError,
  type AdvanceTestClockInput,
  type CaptureFinalSnapshotsInput,
  type CaptureFinalSnapshotsResult,
  type ChargeproofTestClockSummary,
  type DeleteTestClocksInput,
  type DeleteTestClocksResult,
  type ExpectedEventMatcher,
  type ListTestClocksInput,
  type PollRunEventsInput,
  type RecordStripeScenarioOptions,
  type StripeCleanupClient,
  type StripeClientOptionsInput,
  type StripeClockClient,
  type StripeEventLike,
  type StripeEventsClient,
  type StripeListedTestClock,
  type StripeObjectBase,
  type StripeRecorderClient,
  type StripeRetrieveResource,
  type StripeSnapshotClient,
  type StripeSubscriptionLike,
  type StripeTestClockObject,
} from "./providers/stripe/index.js";

export { EventCaptureTimeoutError } from "./recording/errors.js";

export {
  deriveRecordingFromExisting,
  findReusableRecording,
} from "./recording/derive.js";

export {
  DunningAccountBehaviorSchema,
  parseRecording,
  ProviderNameSchema,
  RecordingEventSchema,
  RecordingMetadataSchema,
  RecordingSnapshotsSchema,
  RecordingV1Schema,
  ScenarioNameSchema,
  SnapshotEntrySchema,
  type DunningAccountBehavior,
  type RecordingEvent,
  type RecordingMetadata,
  type RecordingSnapshots,
  type RecordingV1,
  type SnapshotEntry,
} from "./recording/schema.js";

export {
  assertNoSecrets,
  REDACTED_PLACEHOLDER,
  redactEmailAddress,
  redactRecording,
  redactValue,
  SecretLeakError,
} from "./recording/redact.js";

export {
  annotateIdsInValue,
  buildRecordingIdLabels,
} from "./recording/labels.js";

export {
  loadRecording,
  resolveRecordingPath,
  saveRecording,
  writeValidatedRecording,
} from "./recording/store.js";

export {
  DEFAULT_LATENCY_BUDGET_MS,
  executeDeliveryPlan,
  type DeliverOptions,
} from "./delivery/engine.js";

export {
  createPrng,
  normalizeSeed,
  type SeededPrng,
} from "./chaos/prng.js";

export {
  type ChaosTransformFn,
  type ChaosTransformOptions,
  type ScenarioDefinition,
} from "./chaos/types.js";

export {
  createSyntheticUnknownEvents,
  dunningTransform,
  duplicateStormTransform,
  outOfOrderTransform,
  replayAttackTransform,
  tamperedSignatureTransform,
  unknownEventsTransform,
} from "./chaos/transforms.js";

export {
  buildDeliveryPlan,
  getScenarioDefinition,
  SCENARIO_REGISTRY,
} from "./chaos/registry.js";

export {
  AppProcessConfigSchema,
  AssertionConfigSchema,
  AssertionExpectSchema,
  ChargeproofConfigSchema,
  DatabaseConfigSchema,
  OfflineMockConfigSchema,
  PostgresDatabaseConfigSchema,
  ResetConfigSchema,
  ScenarioConfigSchema,
  ScenarioTransformOptionsSchema,
  SqliteDatabaseConfigSchema,
  type AppProcessConfig,
  type AssertionConfig,
  type AssertionExpect,
  type ChargeproofConfig,
  type DatabaseConfig,
  type OfflineMockConfig,
  type ResetConfig,
  type ScenarioConfig,
} from "./config/schema.js";

export {
  loadConfig,
  parseConfig,
  resolveDatabaseConnection,
  resolveWebhookSecret,
  type LoadedConfig,
  type ResolvedDatabaseConnection,
} from "./config/loader.js";

export {
  type AssertionFailureDetail,
  type AssertionResult,
  type DeliveryFailureDetail,
  type ReadOnlyDbAdapter,
  type ScenarioFailureDetail,
  type ScenarioRunResult,
  type SqlDialect,
} from "./assertions/types.js";

export {
  buildRecordingVariableContext,
  compileParameterizedQuery,
  MissingVariableError,
  resolveExpectValue,
  resolveVariablePath,
  type CompiledQuery,
  type CompileQueryInput,
} from "./assertions/params.js";

export {
  loadBetterSqlite3,
  loadPg,
  MissingDriverError,
  type BetterSqlite3Constructor,
  type OptionalDriverName,
  type PgExports,
} from "./assertions/drivers.js";

export {
  installSqliteWarningFilter,
  isSqliteExperimentalWarning,
} from "./assertions/sqlite-warning.js";

export {
  createSqliteReadOnlyAdapter,
  resolveSqliteDriver,
  type SqliteAdapterOptions,
  type SqliteDriverChoice,
} from "./assertions/sqlite.js";

export {
  createPostgresReadOnlyAdapter,
  POSTGRES_READ_ONLY_OPTIONS,
  type PgPoolFactory,
  type PgPoolLike,
  type PgQueryResultLike,
} from "./assertions/postgres.js";

export {
  runDatabaseReset,
  type RunDatabaseResetInput,
} from "./assertions/reset.js";

export {
  formatFailureReport,
  suggestAssertionFix,
  suggestDeliveryFix,
} from "./assertions/diagnostics.js";

export {
  DEFAULT_INVARIANT_HOLD_MS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_SETTLE_TIMEOUT_MS,
  evaluateAssertion,
  evaluateAssertions,
  matchesExpectation,
  type EvaluateAssertionOptions,
} from "./assertions/evaluator.js";

export {
  installSignalCleanup,
  resolveAppProbeUrl,
  startConfiguredAppProcess,
  type ManagedAppProcess,
  type StartAppProcessOptions,
} from "./runner/app-process.js";

export {
  runScenario,
  type RunScenarioOptions,
} from "./runner/orchestrator.js";

export {
  EXIT_ASSERTION_FAILURE,
  EXIT_INFRA_ERROR,
  EXIT_PASS,
  resolveEnabledScenarios,
  runTestSuite,
  type ChargeproofExitCode,
  type RunTestSuiteOptions,
  type TestSuiteResult,
} from "./runner/suite.js";

export {
  formatTerminalReport,
  formatTerminalSuiteSummary,
  type TerminalReportOptions,
} from "./reporting/terminal.js";

export { formatHtmlReport } from "./reporting/html.js";
export { formatJunitXml } from "./reporting/junit.js";
export { formatGitHubStepSummary } from "./reporting/github-summary.js";
export { formatJsonReport } from "./reporting/json.js";
