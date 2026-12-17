import { formatStripeApiError } from "./stripe-client.js";

export interface StripeTestClockObject {
  id: string;
  frozen_time: number;
  status: "ready" | "advancing" | "internal_failure" | string;
}

export interface StripeClockClient {
  testHelpers: {
    testClocks: {
      advance(
        id: string,
        params: { frozen_time: number },
        options?: { idempotencyKey?: string },
      ): Promise<StripeTestClockObject>;
      retrieve(id: string): Promise<StripeTestClockObject>;
    };
  };
}

export interface AdvanceTestClockInput {
  stripe: StripeClockClient;
  clockId: string;
  targetFrozenTime: number;
  currentFrozenTime?: number;
  idempotencyKey?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  onPoll?: (status: string, attempt: number) => void;
}

const DEFAULT_CLOCK_POLL_INTERVAL_MS = 1000;
const DEFAULT_CLOCK_TIMEOUT_MS = 90_000;
// Stripe caps advancing a test clock to at most 2 billing intervals (for monthly, ~58 days safely).
const MAX_SINGLE_ADVANCE_SECONDS = 55 * 86_400;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Advances a Stripe Test Clock and polls `testClocks.retrieve` until `status === "ready"`.
 * Never returns while the clock is still advancing, so callers don't read incomplete events.
 */
export async function advanceTestClockAndWait(
  input: AdvanceTestClockInput,
): Promise<StripeTestClockObject> {
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_CLOCK_POLL_INTERVAL_MS;
  const timeoutMs = input.timeoutMs ?? DEFAULT_CLOCK_TIMEOUT_MS;

  if (
    input.currentFrozenTime !== undefined &&
    input.targetFrozenTime - input.currentFrozenTime > MAX_SINGLE_ADVANCE_SECONDS
  ) {
    throw new Error(
      `Refusing to advance Test Clock "${input.clockId}" by more than 55 days in a single call ` +
        `(requested ${Math.round((input.targetFrozenTime - input.currentFrozenTime) / 86_400)} days). ` +
        `Stripe rejects advances spanning more than two billing intervals; advance incrementally instead.`,
    );
  }

  let clock: StripeTestClockObject;
  try {
    clock = await input.stripe.testHelpers.testClocks.advance(
      input.clockId,
      { frozen_time: input.targetFrozenTime },
      input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : undefined,
    );
  } catch (error) {
    throw new Error(formatStripeApiError(error));
  }

  const deadline = Date.now() + timeoutMs;
  let attempt = 0;

  while (clock.status !== "ready") {
    if (clock.status === "internal_failure") {
      throw new Error(
        `Stripe Test Clock "${input.clockId}" entered "internal_failure" while advancing to ${input.targetFrozenTime}.`,
      );
    }

    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out after ${timeoutMs}ms waiting for Stripe Test Clock "${input.clockId}" to become "ready" (last status: "${clock.status}").`,
      );
    }

    attempt++;
    input.onPoll?.(clock.status, attempt);
    await sleep(pollIntervalMs);

    try {
      clock = await input.stripe.testHelpers.testClocks.retrieve(input.clockId);
    } catch (error) {
      throw new Error(formatStripeApiError(error));
    }
  }

  return clock;
}
