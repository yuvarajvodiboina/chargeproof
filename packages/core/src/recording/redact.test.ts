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
    provider: "paddle",
    scenario: "duplicate-storm",
    recordedAt: "2026-12-17T18:00:00.000Z",
    apiVersion: "1",
    mode: "sandbox",
    metadata: {
      recorderVersion: "0.1.0",
      synthesizedFields: ["notification_id"],
      testClockIds: [],
      simulationIds: [],
      objects: {
        customerId: "ctm_01testcust00000000000001",
        subscriptionId: "sub_01testsub000000000000001",
        productId: "pro_01testprod00000000000001",
        priceId: "pri_01testpri000000000000001",
        transactionId: "txn_01testtxn000000000000001",
      },
      expectedFinalState: {
        status: "active",
      },
    },
    snapshots: {
      sub_01testsub000000000000001: {
        resource: "subscription",
        data: {
          id: "sub_01testsub000000000000001",
          customer_id: "ctm_01testcust00000000000001",
          status: "active",
          client_secret: "pi_1QTestPi01_secret_superSecretValue999",
        },
      },
      ctm_01testcust00000000000001: {
        resource: "customer",
        data: {
          id: "ctm_01testcust00000000000001",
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
        id: "evt_01testevt000000000000001",
        type: "transaction.billed",
        occurredAt: "2026-12-17T18:00:01.000Z",
        payload: {
          event_id: "evt_01testevt000000000000001",
          event_type: "transaction.billed",
          occurred_at: "2026-12-17T18:00:01.000Z",
          notification_id: "ntf_01testntf000000000000001",
          data: {
            id: "txn_01testtxn000000000000001",
            customer_id: "ctm_01testcust00000000000001",
            subscription_id: "sub_01testsub000000000000001",
            notification_setting_id: "ntfset_01safeid00000000000001",
            authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.secretpayload",
            custom_data: {
              leaked_paddle_live: "pdl_live_apikey_01abc123_secret",
              leaked_paddle_sdbx: "pdl_sdbx_apikey_01abc123_secret",
              leaked_paddle_whsec: "pdl_ntfset_01supersecretwebhookkey",
              leaked_stripe_live: "sk_live_51AbcDefGhiJklMnoPqr123",
              leaked_stripe_test: "sk_test_51AbcDefGhiJklMnoPqr456",
              leaked_stripe_whsec: "whsec_abcdef1234567890",
              leaked_client_secret: "seti_12345_secret_xyz987",
            },
          },
        },
      },
    ],
  };
}

describe("redactRecording", () => {
  it("redacts Paddle & Stripe secret keys/tokens while preserving safe Paddle & Stripe object IDs", () => {
    const redacted = redactRecording(makeBaseRecording());
    const serialized = JSON.stringify(redacted);

    expect(serialized).not.toContain("pdl_live_apikey_");
    expect(serialized).not.toContain("pdl_sdbx_apikey_");
    expect(serialized).not.toContain("pdl_ntfset_");
    expect(serialized).not.toContain("sk_live_");
    expect(serialized).not.toContain("sk_test_");
    expect(serialized).not.toContain("whsec_");
    expect(serialized).not.toContain("superSecretValue999");
    expect(serialized).not.toContain("xyz987");
    expect(serialized).not.toContain("eyJhbGci");
    expect(serialized).not.toContain("110000000");

    // Safe Paddle IDs (including notification setting ID `ntfset_`, NOT secret `pdl_ntfset_`) are preserved!
    expect(redacted.metadata.objects["customerId"]).toBe("ctm_01testcust00000000000001");
    expect(redacted.metadata.objects["subscriptionId"]).toBe("sub_01testsub000000000000001");
    expect(serialized).toContain("ntfset_01safeid00000000000001");
    expect(serialized).toContain("ntf_01testntf000000000000001");

    const customerSnap = redacted.snapshots["ctm_01testcust00000000000001"]!;
    expect(customerSnap.data["tax_id"]).toBe(REDACTED_PLACEHOLDER);
    expect(customerSnap.data["bank_account"]).toBe(REDACTED_PLACEHOLDER);
  });

  it("scrubs seller domains from checkout.url while keeping transaction query parameters", () => {
    const base = makeBaseRecording();
    const firstPayloadData = base.events[0]!.payload["data"] as Record<string, unknown>;
    firstPayloadData["checkout"] = {
      url: "https://seller-private.example.org/pay?_ptxn=txn_01testtxn000000000000001",
    };

    const redacted = redactRecording(base);
    const serialized = JSON.stringify(redacted);
    expect(serialized).not.toContain("seller-private.example.org");
    const redactedData = redacted.events[0]!.payload["data"] as Record<string, unknown>;
    expect(redactedData["checkout"]).toEqual({
      url: "https://checkout.chargeproof.invalid/pay?_ptxn=txn_01testtxn000000000000001",
    });
  });
});

describe("assertNoSecrets", () => {
  it("throws SecretLeakError if any Paddle or Stripe secret pattern is present", () => {
    expect(() =>
      assertNoSecrets('{"key": "pdl_sdbx_apikey_01NotRedacted999"}'),
    ).toThrow(SecretLeakError);

    expect(() =>
      assertNoSecrets('{"hook": "pdl_ntfset_01leakedsecret"}'),
    ).toThrow(SecretLeakError);

    expect(() =>
      assertNoSecrets('{"key": "sk_test_51NotRedacted999"}'),
    ).toThrow(SecretLeakError);

    expect(() =>
      assertNoSecrets('{"hook": "whsec_leaked123456"}'),
    ).toThrow(SecretLeakError);
  });

  it("allows safe Paddle & Stripe object IDs", () => {
    expect(() =>
      assertNoSecrets(
        JSON.stringify({
          id: "evt_01abc",
          notification_id: "ntf_01abc",
          notification_setting_id: "ntfset_01abc",
          customer_id: "ctm_01abc",
          subscription_id: "sub_01abc",
          transaction_id: "txn_01abc",
          price_id: "pri_01abc",
          product_id: "pro_01abc",
        }),
      ),
    ).not.toThrow();
  });
});

describe("parseRecording", () => {
  it("rejects live-mode recordings and Stripe livemode: true events", () => {
    expect(() =>
      parseRecording({
        ...makeBaseRecording(),
        mode: "live",
      }),
    ).toThrow();

    expect(() =>
      parseRecording({
        ...makeBaseRecording(),
        provider: "stripe",
        mode: "test",
        events: [
          {
            id: "evt_live_1",
            type: "invoice.paid",
            occurredAt: "2026-12-17T18:00:00.000Z",
            payload: { id: "evt_live_1", object: "event", livemode: true, data: { object: {} } },
          },
        ],
      }),
    ).toThrow(/livemode/i);
  });
});
