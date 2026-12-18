import { existsSync } from "node:fs";
import path from "node:path";

const rootEnvPath = path.resolve(import.meta.dirname, "../../.env");
if (existsSync(rootEnvPath) && typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile(rootEnvPath);
  } catch {
    // Ignore malformed or missing optional root .env during static analysis
  }
}

/** @type {import("next").NextConfig} */
const nextConfig = {
  serverExternalPackages: ["@chargeproof/core"],
};

export default nextConfig;
