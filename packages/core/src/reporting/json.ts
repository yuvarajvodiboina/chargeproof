import { assertNoSecrets, redactValue } from "../recording/redact.js";
import type { TestSuiteResult } from "../runner/suite.js";

/**
 * Formats a redacted, machine-readable JSON test suite report.
 */
export function formatJsonReport(suite: TestSuiteResult): string {
  const safeSuite = redactValue(suite);
  const serialized = `${JSON.stringify(safeSuite, null, 2)}\n`;
  assertNoSecrets(serialized);
  return serialized;
}
