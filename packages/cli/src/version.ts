import { readFileSync } from "node:fs";

interface PackageJsonShape {
  version?: unknown;
}

/**
 * Reads the CLI version dynamically from packages/cli/package.json at runtime
 * so --version never drifts from the published package manifest.
 */
export function getCliVersion(): string {
  const candidates = [
    new URL("../package.json", import.meta.url),
    new URL("../../package.json", import.meta.url),
  ];

  for (const url of candidates) {
    try {
      const raw = readFileSync(url, "utf8");
      const parsed = JSON.parse(raw) as PackageJsonShape;
      if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate path.
    }
  }

  throw new Error("Unable to resolve CLI version from package.json.");
}
