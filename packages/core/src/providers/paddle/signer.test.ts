import { EventName, Paddle } from "@paddle/paddle-node-sdk";
import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { prepareStripeDelivery } from "../stripe/signer.js";
import { preparePaddleDelivery, signPaddlePayload } from "./signer.js";

const PADDLE_SECRET = "pdl_ntfset_01chargeproof_unit_test_secret_123456";
const STRIPE_SECRET = "whsec_chargeproof_cross_provider_tolerance_test";

function makeSamplePaddleEventPayload(): string {
  return JSON.stringify({
    event_id: "evt_01h8testpaddle000000000001",
    event_type: "subscription.activated",
    occurred_at: "2026-12-17T18:00:00.000Z",
    notification_id: "ntf_01h8testpaddle000000000001",
    data: {
      id: "sub_01h8testpaddle000000000001",
      status: "active",
      customer_id: "ctm_01h8testpaddle000000000001",
      address_id: "add_01h8testpaddle000000000001",
      currency_code: "USD",
      created_at: "2026-12-17T18:00:00.000Z",
      updated_at: "2026-12-17T18:00:00.000Z",
      started_at: "2026-12-17T18:00:00.000Z",
      first_billed_at: "2026-12-17T18:00:00.000Z",
      next_billed_at: "2027-01-17T18:00:00.000Z",
      paused_at: null,
      canceled_at: null,
      collection_mode: "automatic",
      billing_cycle: { interval: "month", frequency: 1 },
      current_billing_period: {
        starts_at: "2026-12-17T18:00:00.000Z",
        ends_at: "2027-01-17T18:00:00.000Z",
      },
      items: [],
    },
  });
}

function makeSampleStripeEventPayload(): string {
  return JSON.stringify({
    id: "evt_1QCrossTolerance01",
    object: "event",
    api_version: "2026-11-18.endive",
    created: 1_765_908_000,
    livemode: false,
    type: "customer.subscription.created",
    data: {
      object: {
        id: "sub_1QCrossTolerance01",
        object: "subscription",
        status: "active",
      },
    },
  });
}

describe("Paddle webhook signing verified by @paddle/paddle-node-sdk", () => {
  it("passes official paddle.webhooks.unmarshal() with Paddle-Signature header", async () => {
    const paddle = new Paddle("pdl_sdbx_apikey_dummy_for_webhook_verification");
    const rawBody = makeSamplePaddleEventPayload();
    const signed = signPaddlePayload({
      rawBody,
      secret: PADDLE_SECRET,
    });

    expect(signed.headerName).toBe("Paddle-Signature");
    expect(signed.headerValue).toMatch(/^ts=\d+;h1=[a-f0-9]{64}$/);

    const event = await paddle.webhooks.unmarshal(rawBody, PADDLE_SECRET, signed.headerValue);
    expect(event.eventId).toBe("evt_01h8testpaddle000000000001");
    expect(event.eventType).toBe(EventName.SubscriptionActivated);
  });

  it("preserves exact UTF-8 raw bytes and fails paddle.webhooks.unmarshal() if JSON is re-serialized", async () => {
    const paddle = new Paddle("pdl_sdbx_apikey_dummy_for_webhook_verification");
    const prettyRawBody = JSON.stringify(
      {
        event_id: "evt_01h8unicode0000000000001",
        event_type: "customer.created",
        occurred_at: "2026-12-17T18:00:00.000Z",
        notification_id: "ntf_01h8unicode0000000000001",
        data: {
          id: "ctm_01h8unicode0000000000001",
          name: "Acme — €49 Plan",
          email: "chargeproof@example.com",
          status: "active",
          marketing_consent: false,
          locale: "en",
          created_at: "2026-12-17T18:00:00.000Z",
          updated_at: "2026-12-17T18:00:00.000Z",
        },
      },
      null,
      2,
    );

    const signed = signPaddlePayload({ rawBody: prettyRawBody, secret: PADDLE_SECRET });
    const verified = await paddle.webhooks.unmarshal(
      prettyRawBody,
      PADDLE_SECRET,
      signed.headerValue,
    );
    expect(verified.eventId).toBe("evt_01h8unicode0000000000001");

    const reserialized = JSON.stringify(JSON.parse(prettyRawBody));
    await expect(
      paddle.webhooks.unmarshal(reserialized, PADDLE_SECRET, signed.headerValue),
    ).rejects.toThrow(/signature verification failed/i);
  });

  it("rejects 1-byte tampered valid JSON in paddle.webhooks.unmarshal()", async () => {
    const paddle = new Paddle("pdl_sdbx_apikey_dummy_for_webhook_verification");
    const rawBody = makeSamplePaddleEventPayload();
    const prepared = preparePaddleDelivery({
      rawBody,
      secret: PADDLE_SECRET,
      signing: { kind: "tampered" },
    });

    expect(prepared.bodyToSend).not.toBe(rawBody);
    expect(() => JSON.parse(prepared.bodyToSend)).not.toThrow();

    await expect(
      paddle.webhooks.unmarshal(prepared.bodyToSend, PADDLE_SECRET, prepared.headerValue),
    ).rejects.toThrow(/signature verification failed/i);
  });

  it("enforces provider-specific replay tolerance: -30s fails Paddle (5s) while passing Stripe (300s), and -600s fails both", async () => {
    const paddle = new Paddle("pdl_sdbx_apikey_dummy_for_webhook_verification");
    const nowSeconds = Math.floor(Date.now() / 1000);

    // 1. -30 seconds: MUST FAIL Paddle SDK (5s window), MUST PASS Stripe SDK (300s window).
    const paddle30s = preparePaddleDelivery({
      rawBody: makeSamplePaddleEventPayload(),
      secret: PADDLE_SECRET,
      signing: { kind: "valid", timestampOffsetSeconds: -30 },
      nowSeconds,
    });
    await expect(
      paddle.webhooks.unmarshal(paddle30s.bodyToSend, PADDLE_SECRET, paddle30s.headerValue),
    ).rejects.toThrow(/signature verification failed/i);

    const stripe30s = prepareStripeDelivery({
      rawBody: makeSampleStripeEventPayload(),
      secret: STRIPE_SECRET,
      signing: { kind: "valid", timestampOffsetSeconds: -30 },
      nowSeconds,
    });
    const stripeEvent = Stripe.webhooks.constructEvent(
      stripe30s.bodyToSend,
      stripe30s.headerValue,
      STRIPE_SECRET,
    );
    expect(stripeEvent.id).toBe("evt_1QCrossTolerance01");

    // 2. -600 seconds: MUST FAIL BOTH Paddle and Stripe SDKs.
    const paddle600s = preparePaddleDelivery({
      rawBody: makeSamplePaddleEventPayload(),
      secret: PADDLE_SECRET,
      signing: { kind: "valid", timestampOffsetSeconds: -600 },
      nowSeconds,
    });
    await expect(
      paddle.webhooks.unmarshal(paddle600s.bodyToSend, PADDLE_SECRET, paddle600s.headerValue),
    ).rejects.toThrow(/signature verification failed/i);

    const stripe600s = prepareStripeDelivery({
      rawBody: makeSampleStripeEventPayload(),
      secret: STRIPE_SECRET,
      signing: { kind: "valid", timestampOffsetSeconds: -600 },
      nowSeconds,
    });
    expect(() =>
      Stripe.webhooks.constructEvent(
        stripe600s.bodyToSend,
        stripe600s.headerValue,
        STRIPE_SECRET,
      ),
    ).toThrow(/timestamp/i);
  });
});
