import { createPrng, normalizeSeed } from "../../chaos/prng.js";
import {
  deriveRecordingFromExisting,
  findReusableRecording,
} from "../../recording/derive.js";
import { redactRecording } from "../../recording/redact.js";
import type { RecordingEvent, RecordingV1 } from "../../recording/schema.js";
import { saveRecording } from "../../recording/store.js";
import { CHARGEPROOF_VERSION, type ScenarioName } from "../../types.js";
import type { ProviderRecordOptions, ProviderRecordResult } from "../types.js";
import { testClockName } from "./cleanup.js";
import {
  createTestStripeClient,
  formatStripeApiError,
  generateRunId,
  stepIdempotencyKey,
  testEmailForRun,
} from "./client.js";
import { advanceTestClockAndWait, type StripeTestClockObject } from "./clock.js";
import { PINNED_STRIPE_API_VERSION } from "./constants.js";
import { assertSafeStripeKey } from "./guard.js";
import { pollRunEvents, type StripeEventLike } from "./poller.js";
import { captureFinalSnapshots } from "./snapshots.js";

const DAY_SECONDS = 86_400;
const DUNNING_INITIAL_RENEWAL_DAYS = 32;
const DUNNING_RETRY_STEP_DAYS = [5, 7, 7, 10, 10] as const;

const STRIPE_UNKNOWN_TEMPLATES = [
  { type: "chargeproof.synthetic.unknown_v2", objectType: "chargeproof.unknown_resource", idPrefix: "cpunk" },
  { type: "billing.credit_grant.updated", objectType: "billing.credit_grant", idPrefix: "credgr" },
  { type: "climate.order.created", objectType: "climate.order", idPrefix: "climorder" },
] as const;

export function buildStripeSyntheticUnknownEvents(input: {
  seed: number;
  apiVersion: string;
}): RecordingEvent[] {
  const prng = createPrng(normalizeSeed(input.seed));
  const baseCreated = 1_765_908_000 + prng.int(0, 86_400);

  return STRIPE_UNKNOWN_TEMPLATES.map((tpl, idx) => {
    const eventId = `evt_cp_unknown_${prng.hex(8)}`;
    const objectId = `${tpl.idPrefix}_${prng.hex(8)}`;
    const created = baseCreated + idx;
    const payload: Record<string, unknown> = {
      id: eventId,
      object: "event",
      api_version: input.apiVersion,
      created,
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type: tpl.type,
      data: {
        object: {
          id: objectId,
          object: tpl.objectType,
          livemode: false,
          created,
          status: "active",
          metadata: {
            chargeproof_scenario: "unknown-events",
            chargeproof_synthetic: "true",
          },
        },
      },
    };
    return {
      id: eventId,
      type: tpl.type,
      occurredAt: new Date(created * 1000).toISOString(),
      synthetic: true,
      payload,
    };
  });
}

export interface StripeObjectBase {
  id: string;
  object: string;
  [key: string]: unknown;
}

export interface StripeSubscriptionLike extends StripeObjectBase {
  status: string;
  customer: string | { id: string };
  items?: {
    object: "list";
    data: Array<{
      id: string;
      price?: { id: string };
    }>;
  };
}

export interface StripeRecorderClient {
  products: {
    create(
      params: { name: string; metadata?: Record<string, string> },
      options?: { idempotencyKey?: string },
    ): Promise<StripeObjectBase>;
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  prices: {
    create(
      params: {
        product: string;
        unit_amount: number;
        currency: string;
        recurring?: { interval: "month" | "year" | "week" | "day" };
        metadata?: Record<string, string>;
      },
      options?: { idempotencyKey?: string },
    ): Promise<StripeObjectBase>;
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  customers: {
    create(
      params: {
        email: string;
        name?: string;
        test_clock?: string;
        metadata?: Record<string, string>;
      },
      options?: { idempotencyKey?: string },
    ): Promise<StripeObjectBase>;
    update(
      id: string,
      params: { invoice_settings?: { default_payment_method?: string } },
      options?: { idempotencyKey?: string },
    ): Promise<StripeObjectBase>;
    retrieve(id: string): Promise<Record<string, unknown>>;
    del(id: string): Promise<unknown>;
  };
  paymentMethods: {
    attach(
      id: string,
      params: { customer: string },
      options?: { idempotencyKey?: string },
    ): Promise<StripeObjectBase>;
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  subscriptions: {
    create(
      params: {
        customer: string;
        items: Array<{ price: string }>;
        default_payment_method?: string;
        metadata?: Record<string, string>;
      },
      options?: { idempotencyKey?: string },
    ): Promise<StripeSubscriptionLike>;
    update(
      id: string,
      params: {
        items?: Array<{ id?: string; price: string }>;
        default_payment_method?: string;
        metadata?: Record<string, string>;
      },
      options?: { idempotencyKey?: string },
    ): Promise<StripeSubscriptionLike>;
    retrieve(id: string): Promise<StripeSubscriptionLike>;
  };
  subscriptionItems: {
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  invoices: {
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  paymentIntents: {
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  charges: {
    retrieve(id: string): Promise<Record<string, unknown>>;
  };
  events: {
    list(params: {
      created?: { gte?: number; lte?: number };
      limit?: number;
    }): AsyncIterable<StripeEventLike>;
  };
  testHelpers: {
    testClocks: {
      create(
        params: { frozen_time: number; name?: string },
        options?: { idempotencyKey?: string },
      ): Promise<StripeTestClockObject>;
      advance(
        id: string,
        params: { frozen_time: number },
        options?: { idempotencyKey?: string },
      ): Promise<StripeTestClockObject>;
      retrieve(id: string): Promise<StripeTestClockObject>;
      del(id: string): Promise<unknown>;
    };
  };
}

export interface RecordStripeScenarioOptions extends Omit<ProviderRecordOptions, "apiKey" | "client"> {
  scenario: ScenarioName;
  stripeKey?: string;
  stripeClient?: StripeRecorderClient;
}

async function createAndAttachCard(
  stripe: StripeRecorderClient,
  customerId: string,
  testCardPm: "pm_card_visa" | "pm_card_chargeCustomerFail",
  runId: string,
  stepName: string,
): Promise<StripeObjectBase> {
  const attached = await stripe.paymentMethods.attach(
    testCardPm,
    { customer: customerId },
    { idempotencyKey: stepIdempotencyKey(runId, `attach-${stepName}`) },
  );
  await stripe.customers.update(
    customerId,
    { invoice_settings: { default_payment_method: attached.id } },
    { idempotencyKey: stepIdempotencyKey(runId, `default-pm-${stepName}`) },
  );
  return attached;
}

function firstSubscriptionItem(sub: StripeSubscriptionLike): { id: string; priceId?: string } {
  const item = sub.items?.data?.[0];
  if (!item) {
    throw new Error(`Subscription "${sub.id}" has no subscription items.`);
  }
  return { id: item.id, priceId: item.price?.id };
}

/**
 * @experimental Stripe adapter is not yet verified against a live Stripe sandbox.
 */
export async function recordStripeScenario(
  options: RecordStripeScenarioOptions,
): Promise<ProviderRecordResult> {
  const log = options.onProgress ?? (() => undefined);

  if (options.scenario === "unknown-events") {
    const runId = generateRunId();
    const seed = normalizeSeed(options.seed);
    const events = buildStripeSyntheticUnknownEvents({
      seed,
      apiVersion: PINNED_STRIPE_API_VERSION,
    });

    const recording = redactRecording({
      schemaVersion: 1,
      provider: "stripe",
      scenario: "unknown-events",
      recordedAt: new Date().toISOString(),
      apiVersion: PINNED_STRIPE_API_VERSION,
      mode: "test",
      metadata: {
        recorderVersion: CHARGEPROOF_VERSION,
        runId,
        synthetic: true,
        synthesizedFields: [],
        testClockIds: [],
        simulationIds: [],
        objects: {},
        expectedFinalState: {},
        notes:
          "Synthetic unmapped event types injected by Chargeproof (every other scenario uses real events only).",
      },
      snapshots: {},
      events,
    });

    const filePath = options.recordingsDir
      ? saveRecording(options.recordingsDir, recording)
      : undefined;

    return {
      recording,
      ...(filePath ? { filePath } : {}),
      runId,
      warnings: [],
      cleanedUp: false,
    };
  }

  if (options.scenario === "tampered-signature" || options.scenario === "replay-attack") {
    const reusable = options.sourceRecording
      ? { source: options.sourceRecording, label: options.sourceRecording.scenario }
      : options.recordingsDir
        ? findReusableRecording(options.recordingsDir, options.scenario, "stripe", options.sourceScenario)
        : null;

    if (reusable) {
      log(`Deriving "${options.scenario}" from existing "${reusable.label}" recording (0 Stripe API calls)...`);
      const recording = deriveRecordingFromExisting(reusable.source, options.scenario, [
        "invoice.paid",
        "invoice.payment_succeeded",
        "customer.subscription.created",
      ]);
      const filePath = options.recordingsDir
        ? saveRecording(options.recordingsDir, recording)
        : undefined;

      return {
        recording,
        ...(filePath ? { filePath } : {}),
        runId: recording.metadata.runId ?? generateRunId(),
        warnings: [],
        cleanedUp: false,
        derivedFrom: reusable.label,
      };
    }
  }

  const safeKey = assertSafeStripeKey(options.stripeKey);
  const stripe: StripeRecorderClient =
    options.stripeClient ?? (createTestStripeClient(safeKey) as unknown as StripeRecorderClient);

  const runId = generateRunId();
  const createdGte = Math.floor(Date.now() / 1000) - 5;
  const warnings: string[] = [];
  const trackedIds = new Set<string>();
  const testClockIds: string[] = [];
  const nonClockCustomerIds: string[] = [];
  const deletedIds = new Set<string>();
  let cleanedUp = false;
  let interrupted = false;

  const performCleanup = async (): Promise<void> => {
    if (testClockIds.length === 0 && nonClockCustomerIds.length === 0) {
      return;
    }

    log("Cleaning up Stripe test objects created during this run...");
    for (const clockId of testClockIds) {
      if (deletedIds.has(clockId)) continue;
      deletedIds.add(clockId);
      try {
        await stripe.testHelpers.testClocks.del(clockId);
      } catch (error) {
        warnings.push(`Failed to delete test clock "${clockId}": ${formatStripeApiError(error)}`);
      }
    }
    for (const customerId of nonClockCustomerIds) {
      if (deletedIds.has(customerId)) continue;
      deletedIds.add(customerId);
      try {
        await stripe.customers.del(customerId);
      } catch (error) {
        warnings.push(`Failed to delete customer "${customerId}": ${formatStripeApiError(error)}`);
      }
    }
    cleanedUp = true;
  };

  let sigintHandler: (() => void) | undefined;
  if (options.cleanup && options.handleSigint !== false) {
    sigintHandler = () => {
      if (interrupted) return;
      interrupted = true;
      log("Received SIGINT — cleaning up Stripe test objects before exiting...");
      void performCleanup().finally(() => {
        process.exit(130);
      });
    };
    process.once("SIGINT", sigintHandler);
  }

  const objectsMeta: Record<string, unknown> = {};
  const expectedFinalState: Record<string, unknown> = {};
  let expectedEventTypes: Array<string | readonly string[]> = [];
  let dunningAccountBehavior:
    | { pastDueStatus: string; terminalStatus: string; failedAttempts: number }
    | undefined;
  let notes: string | undefined;
  let events: RecordingEvent[] = [];
  let snapshots: RecordingV1["snapshots"] = {};

  try {
    try {
      if (options.scenario === "dunning") {
        log(`Creating Stripe product & price for dunning (run ${runId})...`);
        const product = await stripe.products.create(
          { name: `Chargeproof Dunning (${runId})`, metadata: { chargeproof_run_id: runId } },
          { idempotencyKey: stepIdempotencyKey(runId, "product") },
        );
        trackedIds.add(product.id);

        const price = await stripe.prices.create(
          {
            product: product.id,
            unit_amount: 2000,
            currency: "usd",
            recurring: { interval: "month" },
            metadata: { chargeproof_run_id: runId },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "price") },
        );
        trackedIds.add(price.id);

        const startFrozenTime = Math.floor(Date.now() / 1000);

        const clockA = await stripe.testHelpers.testClocks.create(
          { frozen_time: startFrozenTime, name: testClockName(runId, "past-due") },
          { idempotencyKey: stepIdempotencyKey(runId, "clock-a") },
        );
        testClockIds.push(clockA.id);
        trackedIds.add(clockA.id);

        const customerA = await stripe.customers.create(
          {
            email: testEmailForRun(runId, "pastdue"),
            name: `Chargeproof PastDue (${runId})`,
            test_clock: clockA.id,
            metadata: { chargeproof_run_id: runId, chargeproof_role: "past_due" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "customer-a") },
        );
        trackedIds.add(customerA.id);

        const visaA = await createAndAttachCard(stripe, customerA.id, "pm_card_visa", runId, "visa-a");
        trackedIds.add(visaA.id);

        const subA = await stripe.subscriptions.create(
          {
            customer: customerA.id,
            items: [{ price: price.id }],
            default_payment_method: visaA.id,
            metadata: { chargeproof_run_id: runId, chargeproof_role: "past_due" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "sub-a") },
        );
        trackedIds.add(subA.id);

        const failPmA = await createAndAttachCard(
          stripe,
          customerA.id,
          "pm_card_chargeCustomerFail",
          runId,
          "fail-a",
        );
        trackedIds.add(failPmA.id);
        await stripe.subscriptions.update(
          subA.id,
          { default_payment_method: failPmA.id },
          { idempotencyKey: stepIdempotencyKey(runId, "sub-a-swap-pm") },
        );

        const clockAState = await advanceTestClockAndWait({
          stripe,
          clockId: clockA.id,
          currentFrozenTime: clockA.frozen_time,
          targetFrozenTime: startFrozenTime + DUNNING_INITIAL_RENEWAL_DAYS * DAY_SECONDS,
          idempotencyKey: stepIdempotencyKey(runId, "clock-a-advance-1"),
          pollIntervalMs: options.clockPollIntervalMs,
          timeoutMs: options.clockTimeoutMs,
        });

        const finalSubA = await stripe.subscriptions.retrieve(subA.id);

        const clockB = await stripe.testHelpers.testClocks.create(
          { frozen_time: startFrozenTime, name: testClockName(runId, "terminal") },
          { idempotencyKey: stepIdempotencyKey(runId, "clock-b") },
        );
        testClockIds.push(clockB.id);
        trackedIds.add(clockB.id);

        const customerB = await stripe.customers.create(
          {
            email: testEmailForRun(runId, "terminal"),
            name: `Chargeproof Terminal (${runId})`,
            test_clock: clockB.id,
            metadata: { chargeproof_run_id: runId, chargeproof_role: "terminal" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "customer-b") },
        );
        trackedIds.add(customerB.id);

        const visaB = await createAndAttachCard(stripe, customerB.id, "pm_card_visa", runId, "visa-b");
        trackedIds.add(visaB.id);

        const subB = await stripe.subscriptions.create(
          {
            customer: customerB.id,
            items: [{ price: price.id }],
            default_payment_method: visaB.id,
            metadata: { chargeproof_run_id: runId, chargeproof_role: "terminal" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "sub-b") },
        );
        trackedIds.add(subB.id);

        const failPmB = await createAndAttachCard(
          stripe,
          customerB.id,
          "pm_card_chargeCustomerFail",
          runId,
          "fail-b",
        );
        trackedIds.add(failPmB.id);
        await stripe.subscriptions.update(
          subB.id,
          { default_payment_method: failPmB.id },
          { idempotencyKey: stepIdempotencyKey(runId, "sub-b-swap-pm") },
        );

        let clockBFrozen = clockB.frozen_time;
        let clockBTarget = startFrozenTime + DUNNING_INITIAL_RENEWAL_DAYS * DAY_SECONDS;
        const clockBAfterRenewal = await advanceTestClockAndWait({
          stripe,
          clockId: clockB.id,
          currentFrozenTime: clockBFrozen,
          targetFrozenTime: clockBTarget,
          idempotencyKey: stepIdempotencyKey(runId, "clock-b-advance-0"),
          pollIntervalMs: options.clockPollIntervalMs,
          timeoutMs: options.clockTimeoutMs,
        });
        clockBFrozen = clockBAfterRenewal.frozen_time;

        let finalSubB = await stripe.subscriptions.retrieve(subB.id);
        for (let stepIdx = 0; stepIdx < DUNNING_RETRY_STEP_DAYS.length; stepIdx++) {
          if (finalSubB.status === "canceled" || finalSubB.status === "unpaid") {
            break;
          }
          const deltaDays = DUNNING_RETRY_STEP_DAYS[stepIdx]!;
          clockBTarget = clockBFrozen + deltaDays * DAY_SECONDS;
          const advanced = await advanceTestClockAndWait({
            stripe,
            clockId: clockB.id,
            currentFrozenTime: clockBFrozen,
            targetFrozenTime: clockBTarget,
            idempotencyKey: stepIdempotencyKey(runId, `clock-b-advance-${stepIdx + 1}`),
            pollIntervalMs: options.clockPollIntervalMs,
            timeoutMs: options.clockTimeoutMs,
          });
          clockBFrozen = advanced.frozen_time;
          finalSubB = await stripe.subscriptions.retrieve(subB.id);
        }

        if (finalSubB.status === "past_due") {
          const msg =
            `Stripe left Subscription B ("${subB.id}") in status "past_due" after all dunning clock advances. ` +
            `Update Stripe Dashboard -> Billing -> Revenue recovery -> Retries -> "After all payment retries fail" to "Cancel subscription".`;
          warnings.push(msg);
          notes = msg;
        }

        objectsMeta["productId"] = product.id;
        objectsMeta["priceId"] = price.id;
        objectsMeta["pastDueCustomerId"] = customerA.id;
        objectsMeta["pastDueSubscriptionId"] = subA.id;
        objectsMeta["canceledCustomerId"] = customerB.id;
        objectsMeta["canceledSubscriptionId"] = subB.id;
        objectsMeta["pastDueClockFrozenTime"] = clockAState.frozen_time;

        expectedFinalState["pastDueStatus"] = finalSubA.status;
        expectedFinalState["terminalStatus"] = finalSubB.status;

        expectedEventTypes = [
          "customer.subscription.created",
          "invoice.payment_failed",
          "customer.subscription.updated",
        ];
        if (finalSubB.status === "canceled") {
          expectedEventTypes.push("customer.subscription.deleted");
        }

        dunningAccountBehavior = {
          pastDueStatus: finalSubA.status,
          terminalStatus: finalSubB.status,
          failedAttempts: 0,
        };
      } else if (options.scenario === "out-of-order") {
        const product = await stripe.products.create(
          { name: `Chargeproof Out-of-Order (${runId})`, metadata: { chargeproof_run_id: runId } },
          { idempotencyKey: stepIdempotencyKey(runId, "product") },
        );
        trackedIds.add(product.id);

        const starterPrice = await stripe.prices.create(
          {
            product: product.id,
            unit_amount: 1000,
            currency: "usd",
            recurring: { interval: "month" },
            metadata: { chargeproof_run_id: runId, tier: "starter" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "price-starter") },
        );
        trackedIds.add(starterPrice.id);

        const proPrice = await stripe.prices.create(
          {
            product: product.id,
            unit_amount: 3000,
            currency: "usd",
            recurring: { interval: "month" },
            metadata: { chargeproof_run_id: runId, tier: "pro" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "price-pro") },
        );
        trackedIds.add(proPrice.id);

        const customer = await stripe.customers.create(
          {
            email: testEmailForRun(runId),
            name: `Chargeproof OutOfOrder (${runId})`,
            metadata: { chargeproof_run_id: runId },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "customer") },
        );
        trackedIds.add(customer.id);
        nonClockCustomerIds.push(customer.id);

        const visa = await createAndAttachCard(stripe, customer.id, "pm_card_visa", runId, "visa");
        trackedIds.add(visa.id);

        const sub = await stripe.subscriptions.create(
          {
            customer: customer.id,
            items: [{ price: starterPrice.id }],
            default_payment_method: visa.id,
            metadata: { chargeproof_run_id: runId, tier: "starter" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "subscription-create") },
        );
        trackedIds.add(sub.id);

        const subItem = firstSubscriptionItem(sub);
        trackedIds.add(subItem.id);

        await stripe.subscriptions.update(
          sub.id,
          {
            items: [{ id: subItem.id, price: proPrice.id }],
            metadata: { chargeproof_run_id: runId, tier: "pro" },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "subscription-upgrade") },
        );

        const finalSub = await stripe.subscriptions.retrieve(sub.id);
        const finalItem = firstSubscriptionItem(finalSub);

        objectsMeta["productId"] = product.id;
        objectsMeta["starterPriceId"] = starterPrice.id;
        objectsMeta["proPriceId"] = proPrice.id;
        objectsMeta["priceId"] = finalItem.priceId ?? proPrice.id;
        objectsMeta["customerId"] = customer.id;
        objectsMeta["subscriptionId"] = sub.id;

        expectedFinalState["subscriptionStatus"] = finalSub.status;
        expectedFinalState["priceId"] = finalItem.priceId ?? proPrice.id;
        expectedFinalState["customerId"] = customer.id;
        expectedFinalState["subscriptionId"] = sub.id;

        expectedEventTypes = [
          "customer.subscription.created",
          ["invoice.paid", "invoice.payment_succeeded"],
          "customer.subscription.updated",
        ];
      } else {
        const product = await stripe.products.create(
          {
            name: `Chargeproof ${options.scenario} (${runId})`,
            metadata: { chargeproof_run_id: runId },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "product") },
        );
        trackedIds.add(product.id);

        const price = await stripe.prices.create(
          {
            product: product.id,
            unit_amount: 2000,
            currency: "usd",
            recurring: { interval: "month" },
            metadata: { chargeproof_run_id: runId },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "price") },
        );
        trackedIds.add(price.id);

        const customer = await stripe.customers.create(
          {
            email: testEmailForRun(runId),
            name: `Chargeproof ${options.scenario} (${runId})`,
            metadata: { chargeproof_run_id: runId },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "customer") },
        );
        trackedIds.add(customer.id);
        nonClockCustomerIds.push(customer.id);

        const visa = await createAndAttachCard(stripe, customer.id, "pm_card_visa", runId, "visa");
        trackedIds.add(visa.id);

        const sub = await stripe.subscriptions.create(
          {
            customer: customer.id,
            items: [{ price: price.id }],
            default_payment_method: visa.id,
            metadata: { chargeproof_run_id: runId },
          },
          { idempotencyKey: stepIdempotencyKey(runId, "subscription") },
        );
        trackedIds.add(sub.id);

        const finalSub = await stripe.subscriptions.retrieve(sub.id);
        objectsMeta["productId"] = product.id;
        objectsMeta["priceId"] = price.id;
        objectsMeta["customerId"] = customer.id;
        objectsMeta["subscriptionId"] = sub.id;

        expectedFinalState["subscriptionStatus"] = finalSub.status;
        expectedFinalState["priceId"] = price.id;
        expectedFinalState["customerId"] = customer.id;
        expectedFinalState["subscriptionId"] = sub.id;

        expectedEventTypes = [
          "customer.subscription.created",
          ["invoice.paid", "invoice.payment_succeeded"],
        ];
      }
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Stripe ")) {
        throw error;
      }
      throw new Error(formatStripeApiError(error));
    }

    events = await pollRunEvents({
      stripe,
      runId,
      trackedIds,
      createdGte,
      expectedEventTypes,
      pollIntervalMs: options.pollIntervalMs,
      timeoutMs: options.pollTimeoutMs,
      quiescencePass: options.quiescencePass,
    });

    if (dunningAccountBehavior) {
      dunningAccountBehavior.failedAttempts = events.filter(
        (event) => event.type === "invoice.payment_failed",
      ).length;
      expectedFinalState["failedPaymentCount"] = dunningAccountBehavior.failedAttempts;
    }

    const snapshotResult = await captureFinalSnapshots({
      stripe,
      events,
      seedIds: trackedIds,
    });
    snapshots = snapshotResult.snapshots;
    warnings.push(...snapshotResult.warnings);
  } finally {
    if (sigintHandler) {
      process.off("SIGINT", sigintHandler);
    }
    if (options.cleanup) {
      await performCleanup();
    }
  }

  const rawRecording: RecordingV1 = {
    schemaVersion: 1,
    provider: "stripe",
    scenario: options.scenario,
    recordedAt: new Date().toISOString(),
    apiVersion: PINNED_STRIPE_API_VERSION,
    mode: "test",
    metadata: {
      recorderVersion: CHARGEPROOF_VERSION,
      runId,
      cleanedUp,
      collectionMode: "automatic",
      synthesizedFields: [],
      testClockIds,
      simulationIds: [],
      objects: objectsMeta,
      expectedFinalState,
      ...(dunningAccountBehavior ? { dunningAccountBehavior } : {}),
      ...(notes ? { notes } : {}),
    },
    snapshots,
    events,
  };

  const recording = redactRecording(rawRecording);
  const filePath = options.recordingsDir
    ? saveRecording(options.recordingsDir, recording)
    : undefined;

  return {
    recording,
    ...(filePath ? { filePath } : {}),
    runId,
    warnings,
    cleanedUp,
  };
}
