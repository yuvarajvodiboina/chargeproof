import { describe, expect, it } from "vitest";
import {
  assertNoSecrets,
  REDACTED_PLACEHOLDER,
  redactRecording,
  SecretLeakError,
} from "./redact.js";
import { parseRecording, type RecordingV1 } from "./schema.js";

function makeBaseRecording(): RecordingV1 {
  return {
    schemaVersion: 1,
    scenario: "duplicate-storm",
    recordedAt: "2026-12-16T18:00:00.000Z",
    stripeApiVersion: "2025-02-24.acacia",
    mode: "test",
    metadata: {
      recorderVersion: "0.1.0",
      testClockIds: ["clock_1QTestClock01"],
      objects: {
        customerId: "cus_TestCust01",
        subscriptionId: "sub_1QTestSub01",
        productId: "prod_TestProd01",
        priceId: "price_1QTestPrice01",
        paymentMethodId: "pm_1QTestPm01",
        invoiceId: "in_1QTestInv01",
      },
      expectedFinalState: {
        status: "active",
      },
    },
    snapshots: {
      subscriptions: {
        sub_1QTestSub01: {
          id: "sub_1QTestSub01",
          customer: "cus_TestCust01",
          status: "active",
          latest_invoice: {
            id: "in_1QTestInv01",
            payment_intent: {
              id: "pi_1QTestPi01",
              client_secret: "pi_1QTestPi01_secret_superSecretValue999",
            },
          },
        },
      },
      customers: {
        cus_TestCust01: {
          id: "cus_TestCust01",
          tax_id: "12-3456789",
          bank_account: {
            routing_number: "110000000",
            account_number: "000123456789",
          },
        },
      },
    },
    events: [
      {
        id: "evt_1QTestEvt01",
        object: "event",
        type: "invoice.paid",
        api_version: "2025-02-24.acacia",
        created: 1765908001,
        livemode: false,
        pending_webhooks: 1,
        request: { id: "req_TestReq01", idempotency_key: null },
        data: {
          object: {
            id: "in_1QTestInv01",
            customer: "cus_TestCust01",
            subscription: "sub_1QTestSub01",
            authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload",
            metadata: {
              leaked_live_key: "sk_live_51AbcDefGhiJklMnoPqr123",
              leaked_test_key: "sk_test_51AbcDefGhiJklMnoPqr456",
              leaked_webhook_secret: "whsec_abcdef1234567890",
              leaked_inline_client_secret: "seti_12345_secret_xyz987",
            },
          },
        },
      },
    ],
  };
}

describe("redactRecording", () => {
  it("redacts secret keys, tokens, and sensitive fields while preserving Stripe object IDs", () => {
    const redacted = redactRecording(makeBaseRecording());
    const serialized = JSON.stringify(redacted);

    // No secret values may survive.
    expect(serialized).not.toContain("sk_live_");
    expect(serialized).not.toContain("sk_test_");
    expect(serialized).not.toContain("whsec_");
    expect(serialized).not.toContain("superSecretValue999");
    expect(serialized).not.toContain("xyz987");
    expect(serialized).not.toContain("eyJhbGci");
    expect(serialized).not.toContain("110000000");
    expect(serialized).not.toContain("12-3456789");

    // Sensitive keys replaced cleanly.
    const eventObj = redacted.events[0]!.data.object;
    expect(eventObj["authorization"]).toBe(REDACTED_PLACEHOLDER);

    const customerSnap = redacted.snapshots.customers["cus_TestCust01"]!;
    expect(customerSnap["tax_id"]).toBe(REDACTED_PLACEHOLDER);
    expect(customerSnap["bank_account"]).toBe(REDACTED_PLACEHOLDER);

    const subSnap = redacted.snapshots.subscriptions["sub_1QTestSub01"]!;
    const latestInvoice = subSnap["latest_invoice"] as {
      payment_intent: { id: string; client_secret: string };
    };
    expect(latestInvoice.payment_intent.client_secret).toBe(REDACTED_PLACEHOLDER);
    expect(latestInvoice.payment_intent.id).toBe("pi_1QTestPi01");

    // All safe Stripe IDs are preserved so re-fetching handlers get real IDs.
    expect(redacted.metadata.testClockIds).toEqual(["clock_1QTestClock01"]);
    expect(redacted.metadata.objects["customerId"]).toBe("cus_TestCust01");
    expect(redacted.metadata.objects["subscriptionId"]).toBe("sub_1QTestSub01");
    expect(redacted.metadata.objects["productId"]).toBe("prod_TestProd01");
    expect(redacted.metadata.objects["priceId"]).toBe("price_1QTestPrice01");
    expect(redacted.metadata.objects["paymentMethodId"]).toBe("pm_1QTestPm01");
    expect(redacted.metadata.objects["invoiceId"]).toBe("in_1QTestInv01");
    expect(redacted.events[0]!.id).toBe("evt_1QTestEvt01");
  });
});

describe("assertNoSecrets", () => {
  it("throws SecretLeakError if any secret token pattern is present", () => {
    expect(() =>
      assertNoSecrets('{"key": "sk_test_51NotRedacted999"}'),
    ).toThrow(SecretLeakError);

    expect(() =>
      assertNoSecrets('{"hook": "whsec_leaked123456"}'),
    ).toThrow(SecretLeakError);

    expect(() =>
      assertNoSecrets('{"cs": "pi_abc123_secret_def456"}'),
    ).toThrow(SecretLeakError);
  });

  it("allows safe Stripe object IDs", () => {
    expect(() =>
      assertNoSecrets(
        JSON.stringify({
          id: "evt_123",
          customer: "cus_123",
          subscription: "sub_123",
          invoice: "in_123",
          price: "price_123",
          product: "prod_123",
          payment_method: "pm_123",
        }),
      ),
    ).not.toThrow();
  });
});

describe("parseRecording", () => {
  it("rejects live-mode recordings and livemode: true events", () => {
    const liveModeRecording = {
      ...makeBaseRecording(),
      mode: "live",
    };
    expect(() => parseRecording(liveModeRecording)).toThrow();

    const base = makeBaseRecording();
    const liveEventRecording = {
      ...base,
      events: [
        {
          ...base.events[0]!,
          livemode: true,
        },
      ],
    };
    expect(() => parseRecording(liveEventRecording)).toThrow();
  });
});
