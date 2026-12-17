import { createTestStripeClient, formatStripeApiError } from "./stripe-client.js";
import { assertSafeStripeKey } from "./stripe-guard.js";

export const CHARGEPROOF_CLOCK_PREFIX = "chargeproof-";

/**
 * Generates a standardized Chargeproof Test Clock name starting with `chargeproof-<runId>`
 * so `chargeproof cleanup --run <id>` and `--all` can always locate and delete run clocks.
 */
export function testClockName(runId: string, role?: string): string {
  return role ? `${CHARGEPROOF_CLOCK_PREFIX}${runId}-${role}` : `${CHARGEPROOF_CLOCK_PREFIX}${runId}`;
}

export interface StripeListedTestClock {
  id: string;
  name?: string | null;
  status: string;
  frozen_time?: number;
  created?: number;
}

export interface StripeCleanupClient {
  testHelpers: {
    testClocks: {
      list(params?: { limit?: number }): AsyncIterable<StripeListedTestClock>;
      del(id: string): Promise<unknown>;
    };
  };
}

export interface ChargeproofTestClockSummary {
  id: string;
  name: string;
  status: string;
  created?: number;
}

export interface ListTestClocksInput {
  stripeKey: string | undefined;
  /** When set, matches only clocks starting with `chargeproof-<runId>`. Otherwise matches all `chargeproof-*` clocks. */
  runId?: string;
  stripeClient?: StripeCleanupClient;
}

/**
 * Lists Stripe Test Clocks created by Chargeproof (filtered by `chargeproof-` or `chargeproof-<runId>`).
 */
export async function listChargeproofTestClocks(
  input: ListTestClocksInput,
): Promise<ChargeproofTestClockSummary[]> {
  const safeKey = assertSafeStripeKey(input.stripeKey);
  const stripe: StripeCleanupClient =
    input.stripeClient ?? (createTestStripeClient(safeKey) as unknown as StripeCleanupClient);

  const prefix = input.runId
    ? `${CHARGEPROOF_CLOCK_PREFIX}${input.runId}`
    : CHARGEPROOF_CLOCK_PREFIX;

  const matches: ChargeproofTestClockSummary[] = [];

  try {
    for await (const clock of stripe.testHelpers.testClocks.list({ limit: 100 })) {
      const name = clock.name ?? "";
      if (name.startsWith(prefix)) {
        matches.push({
          id: clock.id,
          name,
          status: clock.status,
          ...(clock.created !== undefined ? { created: clock.created } : {}),
        });
      }
    }
  } catch (error) {
    throw new Error(formatStripeApiError(error));
  }

  return matches.sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id));
}

export interface DeleteTestClocksInput {
  stripeKey: string | undefined;
  clockIds: readonly string[];
  stripeClient?: StripeCleanupClient;
}

export interface DeleteTestClocksResult {
  deletedIds: string[];
  errors: Array<{ id: string; message: string }>;
}

/**
 * Deletes the given Stripe Test Clocks (which also removes all customers and subscriptions attached to them).
 */
export async function deleteChargeproofTestClocks(
  input: DeleteTestClocksInput,
): Promise<DeleteTestClocksResult> {
  const safeKey = assertSafeStripeKey(input.stripeKey);
  const stripe: StripeCleanupClient =
    input.stripeClient ?? (createTestStripeClient(safeKey) as unknown as StripeCleanupClient);

  const deletedIds: string[] = [];
  const errors: Array<{ id: string; message: string }> = [];

  for (const id of input.clockIds) {
    try {
      await stripe.testHelpers.testClocks.del(id);
      deletedIds.push(id);
    } catch (error) {
      errors.push({ id, message: formatStripeApiError(error) });
    }
  }

  return { deletedIds, errors };
}
