import type { AssertionExpect } from "../config/schema.js";
import { annotateIdsInValue } from "../recording/labels.js";
import type { ProviderName, ScenarioName } from "../types.js";
import type { ScenarioFailureDetail } from "./types.js";

function providerTips(provider: ProviderName) {
  if (provider === "stripe") {
    return {
      name: "Stripe",
      signatureHeader: "Stripe-Signature",
      verifyCall: "stripe.webhooks.constructEvent()",
      refetchCall: "stripe.subscriptions.retrieve(id) or stripe.subscriptions.list({ customer, status: 'all' })",
      toleranceWindow: "300-second",
      terminalState: "canceled/unpaid",
    };
  }
  return {
    name: "Paddle",
    signatureHeader: "Paddle-Signature",
    verifyCall: "await paddle.webhooks.unmarshal()",
    refetchCall: "paddle.subscriptions.get(id) or paddle.subscriptions.list({ customerId: [customerId] })",
    toleranceWindow: "5-second",
    terminalState: "canceled",
  };
}

function extractSingleNumericValue(
  value: AssertionExpect | Record<string, unknown>[] | null,
): number | null {
  if (!value) {
    return null;
  }
  const row = Array.isArray(value) ? value[0] : value;
  if (!row || typeof row !== "object") {
    return null;
  }
  const entries = Object.values(row);
  if (entries.length !== 1) {
    return null;
  }
  const candidate = entries[0];
  if (typeof candidate === "number" && Number.isFinite(candidate)) {
    return candidate;
  }
  if (typeof candidate === "string" && /^-?\d+$/.test(candidate.trim())) {
    return Number(candidate.trim());
  }
  return null;
}

export function suggestAssertionFix(input: {
  provider?: ProviderName;
  scenario: ScenarioName;
  expected: AssertionExpect;
  actual: Record<string, unknown>[] | null;
  customFixHint?: string;
}): string {
  if (input.customFixHint) {
    return input.customFixHint;
  }

  const tips = providerTips(input.provider ?? "paddle");
  const expectedNum = extractSingleNumericValue(input.expected);
  const actualNum = extractSingleNumericValue(input.actual);

  switch (input.scenario) {
    case "duplicate-storm":
      if (expectedNum !== null && actualNum !== null && actualNum > expectedNum) {
        return `${actualNum} rows/effects found for ${expectedNum} expected event. Add a processed_events table with a UNIQUE constraint on event_id and wrap credit/state mutations in a single DB transaction (INSERT ... ON CONFLICT DO NOTHING).`;
      }
      return "Duplicate deliveries produced an unexpected DB state. Store event_id in a processed_events table with a UNIQUE constraint inside the same transaction as your business write, and return HTTP 200 on duplicate deliveries.";

    case "out-of-order":
      return `Final DB state does not match ${tips.name}'s canonical state. Re-fetch the latest object via ${tips.refetchCall} instead of trusting webhook payload order, and use UPSERT guarded by monotonic event timestamps.`;

    case "dunning":
      return `Subscription access/status did not match the expected dunning stage. Keep access active while status is past_due (grace period) and revoke access only once ${tips.name} moves the subscription to its terminal ${tips.terminalState} state.`;

    case "tampered-signature":
      return `Database was mutated despite a tampered ${tips.signatureHeader} payload. Read the exact raw body via await request.text() and verify it with ${tips.verifyCall} before parsing JSON or writing to the database.`;

    case "replay-attack":
      return `Database was mutated despite a stale webhook timestamp. Verify signatures with ${tips.verifyCall} using ${tips.name}'s default ${tips.toleranceWindow} tolerance window.`;

    case "unknown-events":
      return `An unmapped ${tips.name} event type caused an unexpected DB mutation. Ignore unknown event types in a default branch and return HTTP 200 without modifying database state.`;
  }
}

export function suggestDeliveryFix(input: {
  provider?: ProviderName;
  scenario: ScenarioName;
  status: number | null;
  reason: string;
}): string {
  if (input.status === null) {
    return "Ensure your local Next.js server is running, reachable at the configured endpoint URL, and responds before the request timeout.";
  }

  if (/exceeded budget/i.test(input.reason)) {
    return "Webhook handler exceeded the latency budget. Return HTTP 200 quickly and offload slow downstream work (emails, analytics, external APIs) to a background job or Next.js after().";
  }

  const tips = providerTips(input.provider ?? "paddle");

  switch (input.scenario) {
    case "tampered-signature":
      return `Handler returned HTTP ${input.status} for a tampered body (expected 400/401). Verify ${tips.signatureHeader} against the raw request body (await request.text()) using ${tips.verifyCall} and return 400 on verification errors.`;

    case "replay-attack":
      return `Handler returned HTTP ${input.status} for a stale signature (expected 400/401). Use ${tips.verifyCall} with ${tips.name}'s default ${tips.toleranceWindow} timestamp tolerance and return 400 when rejected.`;

    case "unknown-events":
      return `Handler returned HTTP ${input.status} on an unmapped event type (expected 2xx). Add a default branch in your event switch that returns NextResponse.json({ received: true }, { status: 200 }).`;

    case "duplicate-storm":
      return `Handler returned HTTP ${input.status} during concurrent duplicate delivery (expected 2xx). Catch unique constraint conflicts on processed_events(event_id) and return HTTP 200 so ${tips.name} stops retrying.`;

    case "out-of-order":
    case "dunning":
      return `Handler returned HTTP ${input.status} (expected 2xx). Inspect server logs for unhandled exceptions when processing events out of order or across subscription lifecycle transitions.`;
  }
}

/**
 * Formats a failure detail into a clear multi-line report showing expected vs actual,
 * query + bound parameters, reproducible seed, and a concrete suggested fix.
 */
export function formatFailureReport(failure: ScenarioFailureDetail): string {
  if (failure.kind === "delivery") {
    return [
      `FAIL [${failure.scenario}] delivery step "${failure.label}" (${failure.stepId})`,
      `  Expected: ${failure.expected}`,
      `  Actual:   ${failure.actual}`,
      `  Seed:     ${failure.seed} (reproduce with: chargeproof run ${failure.scenario} --seed ${failure.seed})`,
      `  Fix:      ${failure.suggestedFix}`,
    ].join("\n");
  }

  const annotatedParams = annotateIdsInValue(failure.boundParams, failure.idLabels);
  const annotatedExpected = annotateIdsInValue(failure.expected, failure.idLabels);
  const annotatedActual = annotateIdsInValue(failure.actual, failure.idLabels);

  return [
    `FAIL [${failure.scenario}] assertion "${failure.assertionName}" (${failure.attempts} poll attempt(s), ${Math.round(failure.elapsedMs)}ms)`,
    `  Reason:   ${failure.reason}`,
    `  Query:    ${failure.query}`,
    `  Params:   ${JSON.stringify(annotatedParams)}`,
    `  Expected: ${JSON.stringify(annotatedExpected)}`,
    `  Actual:   ${JSON.stringify(annotatedActual)}`,
    `  Seed:     ${failure.seed} (reproduce with: chargeproof run ${failure.scenario} --seed ${failure.seed})`,
    `  Fix:      ${failure.suggestedFix}`,
  ].join("\n");
}
