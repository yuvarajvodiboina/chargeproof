import { readFileSync } from "node:fs";
import path from "node:path";
import {
  ChargeproofConfigSchema,
  type ChargeproofConfig,
  type ResetConfig,
} from "./schema.js";

export interface LoadedConfig {
  configPath: string;
  baseDir: string;
  config: ChargeproofConfig;
}

export type ResolvedDatabaseConnection =
  | { dialect: "sqlite"; dbPath: string }
  | { dialect: "postgres"; connectionString: string };

function resolveMaybeRelative(baseDir: string, target: string): string {
  if (path.isAbsolute(target)) {
    return target;
  }
  return path.resolve(baseDir, target);
}

function resolveResetPaths(
  baseDir: string,
  reset: ResetConfig | undefined,
): ResetConfig | undefined {
  if (!reset) {
    return undefined;
  }

  switch (reset.kind) {
    case "sql-file":
      return { ...reset, path: resolveMaybeRelative(baseDir, reset.path) };
    case "sqlite-snapshot":
      return {
        ...reset,
        snapshotPath: resolveMaybeRelative(baseDir, reset.snapshotPath),
      };
    case "command":
      return {
        ...reset,
        cwd: reset.cwd ? resolveMaybeRelative(baseDir, reset.cwd) : baseDir,
      };
    case "sql":
      return reset;
  }
}

export function parseConfig(raw: unknown, baseDir: string): ChargeproofConfig {
  const parsed = ChargeproofConfigSchema.parse(raw);

  const recordingsDir = resolveMaybeRelative(baseDir, parsed.recordingsDir);
  const reset = resolveResetPaths(baseDir, parsed.reset);
  const app = parsed.app
    ? {
        ...parsed.app,
        cwd: parsed.app.cwd ? resolveMaybeRelative(baseDir, parsed.app.cwd) : baseDir,
      }
    : undefined;

  const database =
    parsed.database.dialect === "sqlite"
      ? {
          ...parsed.database,
          ...(parsed.database.path
            ? { path: resolveMaybeRelative(baseDir, parsed.database.path) }
            : {}),
          ...(parsed.database.url
            ? { url: resolveMaybeRelative(baseDir, parsed.database.url) }
            : {}),
        }
      : parsed.database;

  return {
    ...parsed,
    recordingsDir,
    database,
    ...(app ? { app } : {}),
    ...(reset ? { reset } : {}),
  };
}

/**
 * Loads and validates `.chargeproof.json`, resolving relative filesystem paths
 * against the directory containing the config file.
 */
export function loadConfig(configPath?: string): LoadedConfig {
  const resolvedPath = path.resolve(configPath ?? ".chargeproof.json");
  const baseDir = path.dirname(resolvedPath);

  let rawText: string;
  try {
    rawText = readFileSync(resolvedPath, "utf8");
  } catch (error) {
    throw new Error(
      `Failed to read Chargeproof config at "${resolvedPath}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch (error) {
    throw new Error(
      `Invalid JSON in "${resolvedPath}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const config = parseConfig(rawJson, baseDir);
  return {
    configPath: resolvedPath,
    baseDir,
    config,
  };
}

export function resolveWebhookSecret(
  config: ChargeproofConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const value = env[config.webhookSecretEnv];
  if (!value || value.trim().length === 0) {
    throw new Error(
      `Webhook secret environment variable "${config.webhookSecretEnv}" is not set. Set it in your shell or .env file before running Chargeproof.`,
    );
  }
  return value.trim();
}

export function resolveDatabaseConnection(
  config: ChargeproofConfig,
  baseDir: string,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedDatabaseConnection {
  if (config.database.dialect === "sqlite") {
    const fromEnv = config.database.pathEnv ? env[config.database.pathEnv] : undefined;
    const rawPath = fromEnv ?? config.database.path ?? config.database.url;

    if (!rawPath || rawPath.trim().length === 0) {
      throw new Error(
        `SQLite database path could not be resolved (checked env "${config.database.pathEnv ?? ""}", path, and url).`,
      );
    }

    const stripped = rawPath.startsWith("file:") ? rawPath.slice("file:".length) : rawPath;
    return {
      dialect: "sqlite",
      dbPath: resolveMaybeRelative(baseDir, stripped),
    };
  }

  const fromEnv = config.database.urlEnv ? env[config.database.urlEnv] : undefined;
  const connectionString = fromEnv ?? config.database.url;
  if (!connectionString || connectionString.trim().length === 0) {
    throw new Error(
      `Postgres connection URL could not be resolved (checked env "${config.database.urlEnv ?? ""}" and url).`,
    );
  }

  return {
    dialect: "postgres",
    connectionString: connectionString.trim(),
  };
}
