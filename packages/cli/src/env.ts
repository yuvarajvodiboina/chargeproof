import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Loads `.env` using Node's built-in `process.loadEnvFile()` (Node >= 22.16).
 * No-ops cleanly if `.env` does not exist.
 */
export function loadLocalEnv(cwd: string = process.cwd()): void {
  const envPath = path.resolve(cwd, ".env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}
