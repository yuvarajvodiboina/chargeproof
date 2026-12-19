import { createPrng, normalizeSeed } from "../../chaos/prng.js";
import {
  deriveRecordingFromExisting,
  findReusableRecording,
} from "../../recording/derive.js";
import { redactRecording } from "../../recording/redact.js";
import type { RecordingEvent, RecordingV1 } from "../../recording/schema.js";
import { saveRecording, writeValidatedRecording } from "../../recording/store.js";
import { CHARGEPROOF_VERSION, type ScenarioName } from "../../types.js";
import { generateRunId, testEmailForRun } from "../stripe/client.js";
import type { ProviderRecordOptions, ProviderRecordResult } from "../types.js";
import { paddleNotificationSettingDescription } from "./cleanup.js";
import {
  PADDLE_DUNNING_CHECKOUT_INSTRUCTIONS,
  PADDLE_SIMULATION_SINK_URL,
  PINNED_PADDLE_API_VERSION,
} from "./constants.js";
import { assertSafePaddleKey } from "./guard.js";
import {
  formatPaddleApiError,
  PaddleSandboxClient,
  type PaddleApiClient,
  type PaddleRawSimulationRunEvent,
} from "./http-client.js";
import { synthesizePaddleNotificationId } from "./notification-id.js";
import { pollPaddleEvents } from "./poller.js";
import { capturePaddleFinalSnapshots } from "./snapshots.js";

const PADDLE_UNKNOWN_TEMPLATES = [
  { eventType: "chargeproof.synthetic.unknown_v2", idPrefix: "cpunk" },
  { eventType: "adjustment.chargeproof_test", idPrefix: "adj" },
  { eventType: "payout.chargeproof_test", idPrefix: "pay" },
] as const;

export function buildPaddleSyntheticUnknownEvents(input: {
  seed: number;
  apiVersion: string;
}): RecordingEvent[] {
  const prng = createPrng(normalizeSeed(input.seed));
  const baseEpoch = 1_765_908_000 + prng.int(0, 86_400);

  return PADDLE_UNKNOWN_TEMPLATES.map((tpl, idx) => {
    const eventId = `evt_01cpunk${prng.hex(9)}`;
    const entityId = `${tpl.idPrefix}_01${prng.hex(11)}`;
    const occurredAt = new Date((baseEpoch + idx) * 1000).toISOString();
    const notificationId = synthesizePaddleNotificationId(eventId, prng.seed);

    const payload: Record<string, unknown> = {
      event_id: eventId,
      event_type: tpl.eventType,
      occurred_at: occurredAt,
      notification_id: notificationId,
      data: {
        id: entityId,
        status: "active",
        created_at: occurredAt,
        updated_at: occurredAt,
        custom_data: {
          chargeproof_scenario: "unknown-events",
          chargeproof_synthetic: "true",
        },
      },
    };

    return {
      id: eventId,
      type: tpl.eventType,
      occurredAt,
      synthetic: true,
      payload,
    };
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractFirstPriceIdFromSubscription(sub: Record<string, unknown>): string | undefined {
  const items = sub["items"];
  if (!Array.isArray(items) || items.length === 0) {
    return undefined;
  }
  const first = items[0] as Record<string, unknown> | undefined;
  const price = first?.["price"] as Record<string, unknown> | undefined;
  return typeof price?.["id"] === "string" ? price["id"] : undefined;
}

async function pollSimulationRunForEvents(input: {
  paddle: PaddleApiClient;
  simulationId: string;
  runId: string;
  pollIntervalMs: number;
  timeoutMs: number;
}): Promise<PaddleRawSimulationRunEvent[]> {
  const deadline = Date.now() + input.timeoutMs;

  while (true) {
    const run = await input.paddle.getSimulationRun(input.simulationId, input.runId);
    let events = await input.paddle.listSimulationRunEvents(input.simulationId, input.runId);

    const runFinished = run["status"] === "completed" || run["status"] === "canceled";

    if (runFinished && input.paddle.getSimulationRunEvent) {
      const hydrated: PaddleRawSimulationRunEvent[] = [];
      for (const evt of events) {
        const hasBody =
          typeof evt.request?.body === "string" && evt.request.body.trim().length > 0;
        if (!hasBody && evt.status !== "pending") {
          hydrated.push(
            await input.paddle.getSimulationRunEvent(input.simulationId, input.runId, evt.id),
          );
        } else {
          hydrated.push(evt);
        }
      }
      events = hydrated;
    }

    const readyBodies = events.filter(
      (evt) => typeof evt.request?.body === "string" && evt.request.body.trim().length > 0,
    );

    if (runFinished) {
      if (readyBodies.length > 0) {
        return readyBodies;
      }
      const statusSummary = events.map((e) => `${e.event_type}:${e.status}`).join(", ");
      throw new Error(
        `Paddle simulation run "${input.runId}" finished with status "${String(run["status"])}" and ${events.length} event(s) (${statusSummary}), but none exposed request.body.`,
      );
    }

    if (Date.now() >= deadline) {
      const allTerminal = events.length > 0 && events.every((e) => e.status !== "pending");
      if (allTerminal && readyBodies.length > 0) {
        return readyBodies;
      }
      throw new Error(
        `Timed out after ${input.timeoutMs}ms waiting for Paddle simulation run "${input.runId}" to complete (status: ${String(run["status"])}, events: ${events.length}, with request.body: ${readyBodies.length}).`,
      );
    }

    await sleep(Math.min(input.pollIntervalMs, Math.max(1, deadline - Date.now())));
  }
}

function parseSimulationRunEvents(
  rawEvents: readonly PaddleRawSimulationRunEvent[],
): RecordingEvent[] {
  const parsed: RecordingEvent[] = [];
  for (const item of rawEvents) {
    const body = item.request?.body;
    if (!body) {
      continue;
    }
    const wire = JSON.parse(body) as Record<string, unknown>;
    const id = String(wire["event_id"] ?? item.id);
    const type = String(wire["event_type"] ?? item.event_type);
    const occurredAt = String(wire["occurred_at"] ?? item.created_at ?? new Date().toISOString());
    parsed.push({
      id,
      type,
      occurredAt,
      payload: wire,
    });
  }
  return parsed;
}

export interface RecordPaddleScenarioOptions extends Omit<ProviderRecordOptions, "apiKey" | "client"> {
  scenario: ScenarioName;
  apiKey?: string;
  paddleClient?: PaddleApiClient;
}

/**
 * Records REAL Paddle Billing sandbox objects, events (`GET /events` or Simulation Run Events),
 * and unexpanded final object snapshots for a Chargeproof scenario.
 */
export async function recordPaddleScenario(
  options: RecordPaddleScenarioOptions,
): Promise<ProviderRecordResult> {
  const log = options.onProgress ?? (() => undefined);

  // 1. Synthetic unknown-events (0 API calls; explicitly labeled synthetic).
  if (options.scenario === "unknown-events") {
    const runId = generateRunId();
    const seed = normalizeSeed(options.seed);
    const events = buildPaddleSyntheticUnknownEvents({
      seed,
      apiVersion: PINNED_PADDLE_API_VERSION,
    });

    const recording = redactRecording({
      schemaVersion: 1,
      provider: "paddle",
      scenario: "unknown-events",
      recordedAt: new Date().toISOString(),
      apiVersion: PINNED_PADDLE_API_VERSION,
      mode: "sandbox",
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
          "Synthetic unmapped Paddle-shaped event types injected by Chargeproof (every other scenario uses real Paddle sandbox payloads only).",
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

  // 2. Derive tampered-signature / replay-attack from an existing real Paddle recording (0 API calls).
  if (options.scenario === "tampered-signature" || options.scenario === "replay-attack") {
    const reusable = options.sourceRecording
      ? { source: options.sourceRecording, label: options.sourceRecording.scenario }
      : options.recordingsDir
        ? findReusableRecording(
            options.recordingsDir,
            options.scenario,
            "paddle",
            options.sourceScenario,
          )
        : null;

    if (reusable) {
      log(
        `Deriving "${options.scenario}" from existing "${reusable.label}" recording (0 Paddle API calls)...`,
      );
      const recording = deriveRecordingFromExisting(reusable.source, options.scenario, [
        "transaction.billed",
        "transaction.completed",
        "subscription.activated",
        "subscription.created",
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

  // 3. Dunning preflight check BEFORE calling API if IDs are missing/identical.
  if (options.scenario === "dunning") {
    if (!options.subscriptionAId || !options.subscriptionBId) {
      throw new Error(
        `Scenario "dunning" on Paddle requires --subscription-a <sub_id> and --subscription-b <sub_id> from real sandbox checkouts.\n\n${PADDLE_DUNNING_CHECKOUT_INSTRUCTIONS}`,
      );
    }
    if (options.subscriptionAId === options.subscriptionBId) {
      throw new Error(
        `--subscription-a and --subscription-b must be two distinct active Paddle Sandbox subscriptions (received "${options.subscriptionAId}" for both).`,
      );
    }
  }

  // Enforce Paddle sandbox key safety BEFORE creating client or issuing any API call.
  const safeKey = assertSafePaddleKey(options.apiKey);
  const paddle: PaddleApiClient = options.paddleClient ?? new PaddleSandboxClient(safeKey);

  const runId = generateRunId();
  // Use a 60s cushion so minor local clock skew relative to Paddle never misses fresh events
  // (event matching still filters strictly by trackedIds and chargeproof_run_id).
  const fromIso = new Date(Date.now() - 60_000).toISOString();
  const warnings: string[] = [];
  const trackedIds = new Set<string>();
  const addressCustomerMap = new Map<string, string>();
  const simulationIds: string[] = [];
  const createdNotificationSettingIds: string[] = [];
  const deletedSettingIds = new Set<string>();
  let cleanedUp = false;
  let interrupted = false;

  const cleanupTempResources = async (): Promise<void> => {
    if (createdNotificationSettingIds.length === 0) {
      return;
    }
    log("Cleaning up temporary Paddle simulation notification setting(s)...");
    for (const id of createdNotificationSettingIds) {
      if (deletedSettingIds.has(id)) continue;
      deletedSettingIds.add(id);
      try {
        await paddle.deleteNotificationSetting(id);
      } catch (error) {
        warnings.push(
          `Failed to delete temporary notification setting "${id}": ${formatPaddleApiError(error)}`,
        );
      }
    }
    cleanedUp = true;
  };

  let sigintHandler: (() => void) | undefined;
  if (options.handleSigint !== false) {
    sigintHandler = () => {
      if (interrupted) return;
      interrupted = true;
      log("Received SIGINT — cleaning up temporary Paddle resources before exiting...");
      void cleanupTempResources().finally(() => {
        process.exit(130);
      });
    };
    process.once("SIGINT", sigintHandler);
  }

  const objectsMeta: Record<string, unknown> = {};
  const expectedFinalState: Record<string, unknown> = {};
  let collectionMode: "automatic" | "manual" = "manual";
  let synthesizedFields: string[] = [];
  let events: RecordingEvent[] = [];
  let snapshots: RecordingV1["snapshots"] = {};
  let notes: string | undefined;

  const pollIntervalMs = options.pollIntervalMs ?? 1500;
  const pollTimeoutMs = options.pollTimeoutMs ?? 30_000;
  const simulationTimeoutMs = options.pollTimeoutMs ?? 90_000;

  try {
    try {
      if (options.scenario === "dunning") {
        const subAId = options.subscriptionAId!;
        const subBId = options.subscriptionBId!;

        log(`Validating Subscription A (${subAId}) and Subscription B (${subBId})...`);
        const [subA, subB] = await Promise.all([
          paddle.getSubscription(subAId),
          paddle.getSubscription(subBId),
        ]);

        for (const [label, sub] of [
          ["Subscription A", subA],
          ["Subscription B", subB],
        ] as const) {
          if (sub["collection_mode"] === "manual") {
            throw new Error(
              `${label} ("${sub.id}") has collection_mode "manual". Paddle's subscription_renewal simulation models automatic card collection and would contradict a manual entity. Provide two automatically-collected subscriptions from real Paddle Sandbox checkouts.\n\n${PADDLE_DUNNING_CHECKOUT_INSTRUCTIONS}`,
            );
          }
          if (sub["status"] !== "active") {
            throw new Error(
              `${label} ("${sub.id}") has status "${String(sub["status"])}", expected "active". Complete a fresh Paddle Sandbox checkout for an active subscription.`,
            );
          }
        }

        collectionMode = "automatic";
        trackedIds.add(subA.id);
        trackedIds.add(subB.id);
        if (typeof subA["customer_id"] === "string") trackedIds.add(subA["customer_id"]);
        if (typeof subB["customer_id"] === "string") trackedIds.add(subB["customer_id"]);

        log(
          `Creating temporary simulation-only notification setting (${PADDLE_SIMULATION_SINK_URL})...`,
        );
        const setting = await paddle.createNotificationSetting({
          description: paddleNotificationSettingDescription(runId),
          destination: PADDLE_SIMULATION_SINK_URL,
          type: "url",
          traffic_source: "simulation",
          api_version: Number(PINNED_PADDLE_API_VERSION),
          subscribed_events: [
            "subscription.created",
            "subscription.activated",
            "subscription.updated",
            "subscription.past_due",
            "subscription.canceled",
            "transaction.created",
            "transaction.ready",
            "transaction.billed",
            "transaction.paid",
            "transaction.completed",
            "transaction.past_due",
            "transaction.payment_failed",
          ],
        });
        createdNotificationSettingIds.push(setting.id);

        // --- Sub A: renewal failure -> past_due -> recovered_existing_payment_method (matches live active Sub A) ---
        log(`Running Paddle subscription_renewal simulation (recovered) for Subscription A (${subA.id})...`);
        const simA = await paddle.createSimulation({
          notification_setting_id: setting.id,
          name: `cp-${runId.slice(-12)}-dunning-a`,
          type: "subscription_renewal",
          config: {
            subscription_renewal: {
              entities: { subscription_id: subA.id },
              options: { payment_outcome: "recovered_existing_payment_method" },
            },
          },
        });
        simulationIds.push(simA.id);
        const runA = await paddle.createSimulationRun(simA.id);
        const rawEventsA = await pollSimulationRunForEvents({
          paddle,
          simulationId: simA.id,
          runId: runA.id,
          pollIntervalMs,
          timeoutMs: simulationTimeoutMs,
        });

        // --- Sub B: renewal failure -> dunning exhausted -> subscription_canceled ---
        log(`Running Paddle subscription_renewal simulation (failed -> canceled) for Subscription B (${subB.id})...`);
        const simB = await paddle.createSimulation({
          notification_setting_id: setting.id,
          name: `cp-${runId.slice(-12)}-dunning-b`,
          type: "subscription_renewal",
          config: {
            subscription_renewal: {
              entities: { subscription_id: subB.id },
              options: {
                payment_outcome: "failed",
                dunning_exhausted_action: "subscription_canceled",
              },
            },
          },
        });
        simulationIds.push(simB.id);
        const runB = await paddle.createSimulationRun(simB.id);
        const rawEventsB = await pollSimulationRunForEvents({
          paddle,
          simulationId: simB.id,
          runId: runB.id,
          pollIntervalMs,
          timeoutMs: simulationTimeoutMs,
        });

        // Cancel Sub B FOR REAL so live GET /subscriptions/{subB} matches the simulated terminal cancellation!
        log(`Canceling Subscription B (${subB.id}) for real in Paddle Sandbox...`);
        const canceledSubB = await paddle.cancelSubscription(subB.id, {
          effective_from: "immediately",
        });

        const parsedA = parseSimulationRunEvents(rawEventsA);
        const parsedB = parseSimulationRunEvents(rawEventsB);
        events = [...parsedA, ...parsedB].sort(
          (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id),
        );

        // Simulation payloads already carry real Paddle `notification_id` values.
        synthesizedFields = [];

        objectsMeta["subscriptionAId"] = subA.id;
        objectsMeta["customerAId"] = subA["customer_id"];
        objectsMeta["subscriptionBId"] = subB.id;
        objectsMeta["customerBId"] = subB["customer_id"];
        // Aliases compatible with shared variable context.
        objectsMeta["pastDueSubscriptionId"] = subA.id;
        objectsMeta["pastDueCustomerId"] = subA["customer_id"];
        objectsMeta["canceledSubscriptionId"] = subB.id;
        objectsMeta["canceledCustomerId"] = subB["customer_id"];

        expectedFinalState["subscriptionAStatus"] = "active";
        expectedFinalState["subscriptionBStatus"] = String(canceledSubB["status"] ?? "canceled");
        notes =
          "Sub A used Paddle subscription_renewal simulation (recovered_existing_payment_method; real sub remains active). " +
          "Sub B used subscription_renewal simulation (failed -> subscription_canceled) and was canceled for real via POST /subscriptions/{id}/cancel.";
      } else if (options.scenario === "out-of-order") {
        log(`Creating Paddle Sandbox product, starter/pro prices, customer, address & subscription (run ${runId})...`);
        const product = await paddle.createProduct({
          name: `Chargeproof Out-of-Order (${runId})`,
          tax_category: "standard",
          custom_data: { chargeproof_run_id: runId },
        });
        trackedIds.add(product.id);

        const starterPrice = await paddle.createPrice({
          product_id: product.id,
          description: "Chargeproof Starter Monthly",
          billing_cycle: { interval: "month", frequency: 1 },
          unit_price: { amount: "1000", currency_code: "USD" },
          custom_data: { chargeproof_run_id: runId, tier: "starter" },
        });
        trackedIds.add(starterPrice.id);

        const proPrice = await paddle.createPrice({
          product_id: product.id,
          description: "Chargeproof Pro Monthly",
          billing_cycle: { interval: "month", frequency: 1 },
          unit_price: { amount: "3000", currency_code: "USD" },
          custom_data: { chargeproof_run_id: runId, tier: "pro" },
        });
        trackedIds.add(proPrice.id);

        const customer = await paddle.createCustomer({
          email: testEmailForRun(runId),
          name: `Chargeproof OutOfOrder (${runId})`,
          custom_data: { chargeproof_run_id: runId },
        });
        trackedIds.add(customer.id);

        const address = await paddle.createAddress(customer.id, {
          country_code: "US",
          postal_code: "10001",
          city: "New York",
          region: "NY",
          first_line: "100 Main St",
          description: `Chargeproof Address (${runId})`,
          custom_data: { chargeproof_run_id: runId },
        });
        trackedIds.add(address.id);
        addressCustomerMap.set(address.id, customer.id);

        const txn = await paddle.createTransaction({
          items: [{ price_id: starterPrice.id, quantity: 1 }],
          customer_id: customer.id,
          address_id: address.id,
          collection_mode: "manual",
          billing_details: {
            enable_checkout: false,
            payment_terms: { interval: "day", frequency: 30 },
          },
          custom_data: { chargeproof_run_id: runId },
        });
        trackedIds.add(txn.id);

        log(`Billing manual transaction ${txn.id} to provision a real active subscription...`);
        const billedTxn = await paddle.updateTransaction(txn.id, { status: "billed" });
        let subscriptionId =
          typeof billedTxn["subscription_id"] === "string" ? billedTxn["subscription_id"] : undefined;

        if (!subscriptionId) {
          // Wait briefly for Paddle to attach the generated subscription to the customer.
          const initialPoll = await pollPaddleEvents({
            paddle,
            runId,
            trackedIds,
            fromIso,
            expectedEventTypes: [["subscription.created", "subscription.activated"]],
            pollIntervalMs,
            timeoutMs: pollTimeoutMs,
            quiescencePass: false,
          });
          const subEvt = initialPoll.events.find((e) => e.type.startsWith("subscription."));
          const evtData = subEvt?.payload["data"] as Record<string, unknown> | undefined;
          if (typeof evtData?.["id"] === "string") {
            subscriptionId = evtData["id"];
          } else {
            const subs = await paddle.listSubscriptions({ customer_id: customer.id });
            subscriptionId = subs[0]?.id;
          }
        }

        if (!subscriptionId) {
          throw new Error(
            `Manual billed transaction "${txn.id}" did not produce a subscription_id for customer "${customer.id}".`,
          );
        }
        trackedIds.add(subscriptionId);

        log(`Updating subscription ${subscriptionId} from starter -> pro to emit real subscription.updated...`);
        await paddle.updateSubscription(subscriptionId, {
          items: [{ price_id: proPrice.id, quantity: 1 }],
          proration_billing_mode: "do_not_bill",
          custom_data: { chargeproof_run_id: runId, tier: "pro" },
        });

        const finalSub = await paddle.getSubscription(subscriptionId);
        const finalPriceId = extractFirstPriceIdFromSubscription(finalSub) ?? proPrice.id;
        collectionMode = finalSub["collection_mode"] === "automatic" ? "automatic" : "manual";

        log("Polling Paddle GET /events for real subscription lifecycle events...");
        const polled = await pollPaddleEvents({
          paddle,
          runId,
          trackedIds,
          fromIso,
          expectedEventTypes: [
            ["subscription.created", "subscription.activated"],
            "transaction.billed",
            "subscription.updated",
          ],
          pollIntervalMs,
          timeoutMs: pollTimeoutMs,
          quiescencePass: options.quiescencePass,
        });
        events = polled.events;
        if (polled.synthesizedNotificationId) {
          synthesizedFields = ["notification_id"];
        }

        objectsMeta["productId"] = product.id;
        objectsMeta["starterPriceId"] = starterPrice.id;
        objectsMeta["proPriceId"] = proPrice.id;
        objectsMeta["priceId"] = finalPriceId;
        objectsMeta["customerId"] = customer.id;
        objectsMeta["addressId"] = address.id;
        objectsMeta["transactionId"] = txn.id;
        objectsMeta["subscriptionId"] = subscriptionId;

        expectedFinalState["subscriptionStatus"] = String(finalSub["status"] ?? "active");
        expectedFinalState["priceId"] = finalPriceId;
        expectedFinalState["customerId"] = customer.id;
        expectedFinalState["subscriptionId"] = subscriptionId;
        notes = "Real Paddle GET /events data with a synthesized deterministic notification_id.";
      } else {
        // duplicate-storm (or tampered-signature/replay-attack fallback when no existing recording exists)
        let customerId: string;
        let subscriptionId: string;
        let priceId: string | undefined;
        let productId: string | undefined;
        let transactionId: string | undefined;

        if (options.subscriptionId) {
          log(`Inspecting existing Paddle subscription ${options.subscriptionId}...`);
          const existingSub = await paddle.getSubscription(options.subscriptionId);
          subscriptionId = existingSub.id;
          customerId = String(existingSub["customer_id"]);
          priceId = extractFirstPriceIdFromSubscription(existingSub);
          collectionMode = existingSub["collection_mode"] === "automatic" ? "automatic" : "manual";
          trackedIds.add(subscriptionId);
          trackedIds.add(customerId);
          if (priceId) trackedIds.add(priceId);
        } else {
          log(`Creating Paddle Sandbox product, price, customer, address & manual billed transaction (run ${runId})...`);
          const product = await paddle.createProduct({
            name: `Chargeproof ${options.scenario} (${runId})`,
            tax_category: "standard",
            custom_data: { chargeproof_run_id: runId },
          });
          productId = product.id;
          trackedIds.add(product.id);

          const price = await paddle.createPrice({
            product_id: product.id,
            description: "Chargeproof Pro Monthly",
            billing_cycle: { interval: "month", frequency: 1 },
            unit_price: { amount: "2000", currency_code: "USD" },
            custom_data: { chargeproof_run_id: runId },
          });
          priceId = price.id;
          trackedIds.add(price.id);

          const customer = await paddle.createCustomer({
            email: testEmailForRun(runId),
            name: `Chargeproof ${options.scenario} (${runId})`,
            custom_data: { chargeproof_run_id: runId },
          });
          customerId = customer.id;
          trackedIds.add(customer.id);

          const address = await paddle.createAddress(customer.id, {
            country_code: "US",
            postal_code: "10001",
            city: "New York",
            region: "NY",
            first_line: "100 Main St",
            description: `Chargeproof Address (${runId})`,
            custom_data: { chargeproof_run_id: runId },
          });
          trackedIds.add(address.id);
          addressCustomerMap.set(address.id, customer.id);

          const txn = await paddle.createTransaction({
            items: [{ price_id: price.id, quantity: 1 }],
            customer_id: customer.id,
            address_id: address.id,
            collection_mode: "manual",
            billing_details: {
              enable_checkout: false,
              payment_terms: { interval: "day", frequency: 30 },
            },
            custom_data: { chargeproof_run_id: runId },
          });
          transactionId = txn.id;
          trackedIds.add(txn.id);

          log(`Billing manual transaction ${txn.id} to trigger real subscription events...`);
          const billedTxn = await paddle.updateTransaction(txn.id, { status: "billed" });
          subscriptionId =
            typeof billedTxn["subscription_id"] === "string" ? billedTxn["subscription_id"] : "";
          collectionMode = "manual";
          if (subscriptionId) {
            trackedIds.add(subscriptionId);
          }
        }

        log("Polling Paddle GET /events for real billing events...");
        const polled = await pollPaddleEvents({
          paddle,
          runId,
          trackedIds,
          fromIso: options.subscriptionId
            ? new Date(Date.now() - 86_400_000 * 30).toISOString()
            : fromIso,
          expectedEventTypes: options.subscriptionId
            ? [["subscription.activated", "subscription.created", "transaction.completed"]]
            : ["transaction.billed", ["subscription.created", "subscription.activated"]],
          pollIntervalMs,
          timeoutMs: pollTimeoutMs,
          quiescencePass: options.quiescencePass,
        });
        events = polled.events;
        if (polled.synthesizedNotificationId) {
          synthesizedFields = ["notification_id"];
        }

        if (!subscriptionId) {
          const subEvt = events.find((e) => e.type.startsWith("subscription."));
          const evtData = subEvt?.payload["data"] as Record<string, unknown> | undefined;
          if (typeof evtData?.["id"] === "string") {
            subscriptionId = evtData["id"];
            trackedIds.add(subscriptionId);
          }
        }

        const finalSub = subscriptionId ? await paddle.getSubscription(subscriptionId) : null;

        if (productId) objectsMeta["productId"] = productId;
        if (priceId) objectsMeta["priceId"] = priceId;
        objectsMeta["customerId"] = customerId;
        if (transactionId) objectsMeta["transactionId"] = transactionId;
        if (subscriptionId) objectsMeta["subscriptionId"] = subscriptionId;

        if (finalSub) {
          expectedFinalState["subscriptionStatus"] = String(finalSub["status"] ?? "active");
        }
        if (priceId) expectedFinalState["priceId"] = priceId;
        expectedFinalState["customerId"] = customerId;
        if (subscriptionId) expectedFinalState["subscriptionId"] = subscriptionId;
        notes = "Real Paddle GET /events data with a synthesized deterministic notification_id.";
      }
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message.startsWith("Paddle ") ||
          error.message.includes("--subscription-a") ||
          error.message.includes("collection_mode"))
      ) {
        throw error;
      }
      throw new Error(formatPaddleApiError(error));
    }

    log("Capturing unexpanded final snapshots of all referenced Paddle entities...");
    const snapshotResult = await capturePaddleFinalSnapshots({
      paddle,
      events,
      seedIds: trackedIds,
      addressCustomerMap,
    });
    snapshots = snapshotResult.snapshots;
    warnings.push(...snapshotResult.warnings);
  } finally {
    if (sigintHandler) {
      process.off("SIGINT", sigintHandler);
    }
    // Always clean up temporary simulation notification settings (and any --cleanup targets) in finally!
    await cleanupTempResources();
  }

  const rawRecording: RecordingV1 = {
    schemaVersion: 1,
    provider: "paddle",
    scenario: options.scenario,
    recordedAt: new Date().toISOString(),
    apiVersion: PINNED_PADDLE_API_VERSION,
    mode: "sandbox",
    metadata: {
      recorderVersion: CHARGEPROOF_VERSION,
      runId,
      cleanedUp,
      collectionMode,
      synthesizedFields,
      testClockIds: [],
      simulationIds,
      objects: objectsMeta,
      expectedFinalState,
      ...(notes ? { notes } : {}),
    },
    snapshots,
    events,
  };

  const recording = redactRecording(rawRecording);
  const filePath = options.recordingsDir
    ? writeValidatedRecording(options.recordingsDir, recording)
    : undefined;

  return {
    recording,
    ...(filePath ? { filePath } : {}),
    runId,
    warnings,
    cleanedUp,
  };
}
