import { DEFAULT_PROVIDER, getProviderAdapter } from "../providers/registry.js";
import {
  CHARGEPROOF_VERSION,
  type DeliveryAttemptResult,
  type DeliveryExpectation,
  type DeliveryPlan,
  type DeliveryRunResult,
  type DeliveryStep,
} from "../types.js";

export const DEFAULT_LATENCY_BUDGET_MS = 5000;
const DEFAULT_MAX_RESPONSE_BODY_CHARS = 4096;

export interface DeliverOptions {
  endpoint: string;
  secret: string;
  plan: DeliveryPlan;
  latencyBudgetMs?: number;
  requestTimeoutMs?: number;
  maxResponseBodyChars?: number;
  nowSeconds?: () => number;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

function validateEndpoint(endpoint: string): void {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch {
    throw new Error(`Invalid webhook endpoint URL: "${endpoint}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Unsupported endpoint protocol "${parsed.protocol}". Expected http: or https:.`,
    );
  }
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message && !error.message.includes(cause.message)) {
      return `${error.name}: ${error.message} (${cause.message})`;
    }
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

function truncate(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  return `${value.slice(0, maxChars)}...[truncated ${value.length - maxChars} chars]`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function evaluateExpectations(
  status: number | null,
  latencyMs: number,
  error: string | undefined,
  expect: DeliveryExpectation | undefined,
  defaultLatencyBudgetMs: number,
): string[] {
  const failures: string[] = [];

  if (error !== undefined || status === null) {
    failures.push(`Request failed before receiving an HTTP response: ${error ?? "unknown error"}`);
    return failures;
  }

  if (expect?.statusCodes && expect.statusCodes.length > 0) {
    if (!expect.statusCodes.includes(status)) {
      failures.push(
        `Expected HTTP status in [${expect.statusCodes.join(", ")}], received ${status}.`,
      );
    }
  } else {
    const [minStatus, maxStatus] = expect?.statusRange ?? [200, 299];
    if (status < minStatus || status > maxStatus) {
      failures.push(
        `Expected HTTP status in range ${minStatus}-${maxStatus}, received ${status}.`,
      );
    }
  }

  const maxLatencyMs = expect?.maxLatencyMs ?? defaultLatencyBudgetMs;
  if (latencyMs > maxLatencyMs) {
    failures.push(
      `Latency ${Math.round(latencyMs)}ms exceeded budget of ${maxLatencyMs}ms.`,
    );
  }

  return failures;
}

interface PreparedStepDispatch {
  step: DeliveryStep;
  waveId: string;
  bodyToSend: string;
  signatureHeaderName: string;
  signatureHeader: string;
  signedTimestamp: number;
}

async function dispatchStep(
  dispatch: PreparedStepDispatch,
  context: {
    endpoint: string;
    scenario: DeliveryPlan["scenario"];
    provider: NonNullable<DeliveryPlan["provider"]>;
    latencyBudgetMs: number;
    requestTimeoutMs: number;
    maxResponseBodyChars: number;
    fetchFn: typeof fetch;
    userAgent: string;
  },
): Promise<DeliveryAttemptResult> {
  const { step, waveId, bodyToSend, signatureHeaderName, signatureHeader, signedTimestamp } = dispatch;
  const bodyByteLength = Buffer.byteLength(bodyToSend, "utf8");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    [signatureHeaderName.toLowerCase()]: signatureHeader,
    "user-agent": context.userAgent,
    "x-chargeproof-provider": context.provider,
    "x-chargeproof-scenario": context.scenario,
    "x-chargeproof-step": step.stepId,
    ...(step.headers ?? {}),
  };

  const startedAtMs = Date.now();
  const perfStart = performance.now();

  let status: number | null = null;
  let responseBody = "";
  let errorMessage: string | undefined;

  try {
    const response = await context.fetchFn(context.endpoint, {
      method: "POST",
      headers,
      body: bodyToSend,
      signal: AbortSignal.timeout(context.requestTimeoutMs),
    });

    status = response.status;
    const rawText = await response.text();
    responseBody = truncate(rawText, context.maxResponseBodyChars);
  } catch (error) {
    errorMessage = formatError(error);
  }

  const latencyMs = Number((performance.now() - perfStart).toFixed(2));
  const finishedAtMs = Date.now();

  const failureReasons = evaluateExpectations(
    status,
    latencyMs,
    errorMessage,
    step.expect,
    context.latencyBudgetMs,
  );

  return {
    stepId: step.stepId,
    waveId,
    label: step.label,
    eventId: step.eventId,
    eventType: step.eventType,
    ...(step.synthetic ? { synthetic: true } : {}),
    startedAtMs,
    finishedAtMs,
    latencyMs,
    status,
    responseBody,
    signatureHeaderName,
    signatureHeader,
    signedTimestamp,
    bodyByteLength,
    passedExpectations: failureReasons.length === 0,
    failureReasons,
    ...(errorMessage !== undefined ? { error: errorMessage } : {}),
  };
}

/**
 * Executes a provider-neutral DeliveryPlan against a target HTTP webhook endpoint,
 * delegating signature header formatting to the plan's ProviderAdapter.
 * Parallel waves dispatch concurrently via Promise.all; sequential waves sign each
 * request immediately before sending (critical for Paddle's 5-second tolerance).
 */
export async function executeDeliveryPlan(
  options: DeliverOptions,
): Promise<DeliveryRunResult> {
  validateEndpoint(options.endpoint);

  if (!options.secret || options.secret.trim().length === 0) {
    throw new Error("Webhook signing secret must be a non-empty string.");
  }

  const provider = options.plan.provider ?? DEFAULT_PROVIDER;
  const adapter = getProviderAdapter(provider);

  const latencyBudgetMs = options.latencyBudgetMs ?? DEFAULT_LATENCY_BUDGET_MS;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? Math.max(latencyBudgetMs * 2, 10_000);
  const maxResponseBodyChars =
    options.maxResponseBodyChars ?? DEFAULT_MAX_RESPONSE_BODY_CHARS;
  const nowSecondsFn = options.nowSeconds ?? (() => Math.floor(Date.now() / 1000));
  const fetchFn = options.fetchImpl ?? fetch;

  const startedAt = new Date().toISOString();
  const runPerfStart = performance.now();
  const attempts: DeliveryAttemptResult[] = [];

  const dispatchContext = {
    endpoint: options.endpoint,
    scenario: options.plan.scenario,
    provider,
    latencyBudgetMs,
    requestTimeoutMs,
    maxResponseBodyChars,
    fetchFn,
    userAgent: options.userAgent ?? `chargeproof/${CHARGEPROOF_VERSION}`,
  };

  for (const wave of options.plan.waves) {
    if (wave.delayBeforeMs && wave.delayBeforeMs > 0) {
      await sleep(wave.delayBeforeMs);
    }

    if (wave.mode === "parallel") {
      const nowSeconds = nowSecondsFn();
      const prepared: PreparedStepDispatch[] = wave.steps.map((step) => {
        const signed = adapter.prepareDelivery({
          rawBody: step.rawBody,
          secret: options.secret,
          signing: step.signing,
          nowSeconds,
        });
        return {
          step,
          waveId: wave.waveId,
          bodyToSend: signed.bodyToSend,
          signatureHeaderName: signed.headerName,
          signatureHeader: signed.headerValue,
          signedTimestamp: signed.timestamp,
        };
      });

      const waveResults = await Promise.all(
        prepared.map((item) => dispatchStep(item, dispatchContext)),
      );
      attempts.push(...waveResults);
    } else {
      for (const step of wave.steps) {
        if (step.delayBeforeMs && step.delayBeforeMs > 0) {
          await sleep(step.delayBeforeMs);
        }
        // Sign each sequential request immediately before dispatch so long sequences
        // stay within Paddle's 5s and Stripe's 300s signature tolerances.
        const signed = adapter.prepareDelivery({
          rawBody: step.rawBody,
          secret: options.secret,
          signing: step.signing,
          nowSeconds: nowSecondsFn(),
        });
        const result = await dispatchStep(
          {
            step,
            waveId: wave.waveId,
            bodyToSend: signed.bodyToSend,
            signatureHeaderName: signed.headerName,
            signatureHeader: signed.headerValue,
            signedTimestamp: signed.timestamp,
          },
          dispatchContext,
        );
        attempts.push(result);
      }
    }
  }

  const totalDurationMs = Number((performance.now() - runPerfStart).toFixed(2));
  const finishedAt = new Date().toISOString();

  return {
    provider,
    endpoint: options.endpoint,
    scenario: options.plan.scenario,
    ...(options.plan.seed !== undefined ? { seed: options.plan.seed } : {}),
    startedAt,
    finishedAt,
    totalDurationMs,
    attempts,
    passed: attempts.every((attempt) => attempt.passedExpectations),
  };
}
