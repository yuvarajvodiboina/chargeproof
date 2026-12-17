export {
  CHARGEPROOF_VERSION,
  SCENARIO_NAMES,
  type DeliveryAttemptResult,
  type DeliveryExpectation,
  type DeliveryPlan,
  type DeliveryRunResult,
  type DeliveryStep,
  type DeliveryWave,
  type ScenarioName,
  type SeededDeliveryPlan,
  type SigningDirective,
} from "./types.js";

export {
  mutateJsonBodySingleByte,
  prepareSignedDelivery,
  signWebhookPayload,
  type PreparedDelivery,
  type PrepareSignedDeliveryInput,
  type SignedPayload,
  type SignWebhookPayloadInput,
} from "./signing/signer.js";

export {
  DEFAULT_OFFLINE_MOCK_PORT,
  PINNED_STRIPE_API_VERSION,
  stripeClientOptions,
  type StripeClientOptionsInput,
} from "./recording/constants.js";

export {
  DunningAccountBehaviorSchema,
  parseRecording,
  RecordingEventRequestSchema,
  RecordingEventSchema,
  RecordingMetadataSchema,
  RecordingSnapshotsSchema,
  RecordingV1Schema,
  ScenarioNameSchema,
  StripeObjectSnapshotSchema,
  type DunningAccountBehavior,
  type RecordingEvent,
  type RecordingMetadata,
  type RecordingSnapshots,
  type RecordingV1,
  type StripeObjectSnapshot,
} from "./recording/schema.js";

export {
  assertNoSecrets,
  REDACTED_PLACEHOLDER,
  redactRecording,
  redactValue,
  SecretLeakError,
} from "./recording/redact.js";

export {
  loadRecording,
  resolveRecordingPath,
  saveRecording,
} from "./recording/store.js";

export {
  assertSafeStripeKey,
  UnsafeStripeKeyError,
} from "./recording/stripe-guard.js";

export {
  createTestStripeClient,
  DEFAULT_MAX_NETWORK_RETRIES,
  formatStripeApiError,
  generateRunId,
  stepIdempotencyKey,
  testEmailForRun,
} from "./recording/stripe-client.js";

export {
  advanceTestClockAndWait,
  type AdvanceTestClockInput,
  type StripeClockClient,
  type StripeTestClockObject,
} from "./recording/clock.js";

export {
  EventCaptureTimeoutError,
  pollRunEvents,
  type ExpectedEventMatcher,
  type PollRunEventsInput,
  type StripeEventLike,
  type StripeEventsClient,
} from "./recording/poller.js";

export {
  captureFinalSnapshots,
  collectStripeIdsFromValue,
  normalizeUnexpandedSnapshot,
  type CaptureFinalSnapshotsInput,
  type CaptureFinalSnapshotsResult,
  type StripeRetrieveResource,
  type StripeSnapshotClient,
} from "./recording/snapshots.js";

export {
  CHARGEPROOF_CLOCK_PREFIX,
  deleteChargeproofTestClocks,
  listChargeproofTestClocks,
  testClockName,
  type ChargeproofTestClockSummary,
  type DeleteTestClocksInput,
  type DeleteTestClocksResult,
  type ListTestClocksInput,
  type StripeCleanupClient,
  type StripeListedTestClock,
} from "./recording/cleanup.js";

export {
  deriveRecordingFromExisting,
  recordScenario,
  type RecordScenarioOptions,
  type RecordScenarioResult,
  type StripeObjectBase,
  type StripeRecorderClient,
  type StripeSubscriptionLike,
} from "./recording/recorder.js";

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
  runScenario,
  type RunScenarioOptions,
} from "./runner/orchestrator.js";

export {
  formatTerminalReport,
  type TerminalReportOptions,
} from "./reporting/terminal.js";
