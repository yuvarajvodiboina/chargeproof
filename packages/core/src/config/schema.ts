import { z } from "zod";
import { DEFAULT_OFFLINE_MOCK_PORT } from "../providers/stripe/constants.js";
import { PROVIDER_NAMES, SCENARIO_NAMES, type ScenarioName } from "../types.js";

const ENV_VAR_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SECRET_VALUE_PREFIX_REGEX = /^(?:whsec_|sk_live_|sk_test_|rk_live_|rk_test_)/;

export const ResetConfigSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sql-file"),
    path: z.string().min(1),
  }),
  z.object({
    kind: z.literal("sql"),
    statements: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    kind: z.literal("command"),
    command: z.string().min(1),
    cwd: z.string().min(1).optional(),
    timeoutMs: z.number().int().positive().default(30_000),
  }),
  z.object({
    kind: z.literal("sqlite-snapshot"),
    snapshotPath: z.string().min(1),
  }),
]);

export const SqliteDatabaseConfigSchema = z.object({
  dialect: z.literal("sqlite"),
  path: z.string().min(1).optional(),
  pathEnv: z.string().regex(ENV_VAR_NAME_REGEX, "Invalid environment variable name").optional(),
  /** Alias for `path` for convenience. */
  url: z.string().min(1).optional(),
});

export const PostgresDatabaseConfigSchema = z.object({
  dialect: z.literal("postgres"),
  url: z.string().min(1).optional(),
  urlEnv: z.string().regex(ENV_VAR_NAME_REGEX, "Invalid environment variable name").optional(),
});

export const DatabaseConfigSchema = z
  .discriminatedUnion("dialect", [
    SqliteDatabaseConfigSchema,
    PostgresDatabaseConfigSchema,
  ])
  .superRefine((cfg, ctx) => {
    if (cfg.dialect === "sqlite" && !cfg.path && !cfg.pathEnv && !cfg.url) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SQLite database config requires one of `path`, `pathEnv`, or `url`.",
      });
    }
    if (cfg.dialect === "postgres" && !cfg.url && !cfg.urlEnv) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Postgres database config requires either `url` or `urlEnv`.",
      });
    }
  });

export const AssertionExpectSchema = z.union([
  z.record(z.unknown()),
  z.array(z.record(z.unknown())),
]);

export const AssertionConfigSchema = z.object({
  name: z.string().min(1),
  query: z.string().min(1),
  params: z.array(z.unknown()).optional(),
  expect: AssertionExpectSchema,
  mode: z.enum(["eventually", "invariant"]).default("eventually"),
  settleTimeoutMs: z.number().int().positive().optional(),
  pollIntervalMs: z.number().int().positive().optional(),
  holdMs: z.number().int().nonnegative().optional(),
  fixHint: z.string().min(1).optional(),
});

export const ScenarioTransformOptionsSchema = z
  .object({
    concurrency: z.number().int().min(2).optional(),
    targetEventType: z.string().min(1).optional(),
    replayAgeSeconds: z.number().int().gt(300).optional(),
    jitterMaxMs: z.number().int().nonnegative().optional(),
  })
  .optional();

export const ScenarioConfigSchema = z.object({
  enabled: z.boolean().default(true),
  recording: z.string().min(1).optional(),
  options: ScenarioTransformOptionsSchema,
  assertions: z.array(AssertionConfigSchema).default([]),
});

const ScenariosMapShape = Object.fromEntries(
  SCENARIO_NAMES.map((name) => [name, ScenarioConfigSchema.optional()]),
) as Record<ScenarioName, z.ZodOptional<typeof ScenarioConfigSchema>>;

export const OfflineMockConfigSchema = z.object({
  port: z.number().int().min(1024).max(65535).default(DEFAULT_OFFLINE_MOCK_PORT),
});

export const AppProcessConfigSchema = z.object({
  command: z.string().min(1),
  readyUrl: z
    .string()
    .url()
    .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
      message: "app.readyUrl must use http:// or https://",
    }),
  readyTimeoutMs: z.number().int().positive().default(30_000),
  cwd: z.string().min(1).optional(),
});

export const ChargeproofConfigSchema = z.object({
  provider: z.enum(PROVIDER_NAMES).default("paddle"),
  endpoint: z
    .string()
    .url()
    .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
      message: "endpoint must use http:// or https://",
    }),
  webhookSecretEnv: z
    .string()
    .min(1)
    .refine((value) => !SECRET_VALUE_PREFIX_REGEX.test(value) && !value.startsWith("pdl_"), {
      message:
        "webhookSecretEnv must be an environment variable name (e.g. PADDLE_WEBHOOK_SECRET), never a raw secret value.",
    })
    .refine((value) => ENV_VAR_NAME_REGEX.test(value), {
      message: "webhookSecretEnv must be a valid environment variable name.",
    }),
  apiVersion: z.string().min(1).optional(),
  /** @deprecated Prefer `apiVersion`. Retained for compatibility with Stripe configs. */
  stripeApiVersion: z.string().min(1).optional(),
  /** Recurring Paddle sandbox Price ID (`pri_...`) used by the demo `/checkout` helper page. */
  checkoutPriceId: z
    .string()
    .regex(/^pri_[a-z0-9]+$/i, "checkoutPriceId must be a Paddle Price ID starting with pri_")
    .optional(),
  recordingsDir: z.string().min(1).default(".chargeproof/recordings"),
  latencyBudgetMs: z.number().int().positive().default(5000),
  settleTimeoutMs: z.number().int().positive().default(3000),
  pollIntervalMs: z.number().int().positive().default(100),
  offlineMock: OfflineMockConfigSchema.optional(),
  app: AppProcessConfigSchema.optional(),
  database: DatabaseConfigSchema,
  reset: ResetConfigSchema.optional(),
  scenarios: z.object(ScenariosMapShape).default({}),
});

export type OfflineMockConfig = z.infer<typeof OfflineMockConfigSchema>;
export type AppProcessConfig = z.infer<typeof AppProcessConfigSchema>;
export type ResetConfig = z.infer<typeof ResetConfigSchema>;
export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;
export type AssertionExpect = z.infer<typeof AssertionExpectSchema>;
export type AssertionConfig = z.infer<typeof AssertionConfigSchema>;
export type ScenarioConfig = z.infer<typeof ScenarioConfigSchema>;
export type ChargeproofConfig = z.infer<typeof ChargeproofConfigSchema>;
