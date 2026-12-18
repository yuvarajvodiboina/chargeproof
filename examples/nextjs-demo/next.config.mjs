import { existsSync } from "node:fs";
import path from "node:path";

const rootEnvPath = path.resolve(import.meta.dirname, "../../.env");
if (
  !process.env["CHARGEPROOF_PADDLE_API_URL"] &&
  existsSync(rootEnvPath) &&
  typeof process.loadEnvFile === "function"
) {
  try {
    process.loadEnvFile(rootEnvPath);
  } catch {
    // Ignore malformed or missing optional root .env during static analysis
  }
}

/** @type {import("next").NextConfig} */
const nextConfig = {
  serverExternalPackages: ["@chargeproof/core", "drizzle-orm", "@paddle/paddle-node-sdk"],
};

export default nextConfig;
