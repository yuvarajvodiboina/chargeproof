import { describe, expect, it } from "vitest";
import {
  assertNoSecrets,
  REDACTED_PLACEHOLDER,
  redactEmailAddress,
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

  it("sequentially redacts non-Chargeproof emails per recording while preserving chargeproof+*@example.com and entity IDs", () => {
    expect(redactEmailAddress("chargeproof+cp_run123@example.com")).toBe(
      "chargeproof+cp_run123@example.com",
    );
    expect(redactEmailAddress("customer-1@example.invalid")).toBe(
      "customer-1@example.invalid",
    );

    const sharedMap = new Map<string, string>();
    const first = redactEmailAddress("alice.buyer@example.invalid", sharedMap);
    const firstAgain = redactEmailAddress("ALICE.BUYER@example.invalid", sharedMap);
    const second = redactEmailAddress("bob@example.invalid", sharedMap);

    expect(first).toBe("customer-1@example.invalid");
    expect(firstAgain).toBe("customer-1@example.invalid");
    expect(second).toBe("customer-2@example.invalid");

    const base = makeBaseRecording();
    base.snapshots["ctm_01testcust00000000000001"]!.data = {
      id: "ctm_01testcust00000000000001",
      email: "alice.buyer@example.invalid",
      name: "Alice Personal Name",
    };
    base.snapshots["add_01testaddr00000000000001"] = {
      resource: "address",
      data: {
        id: "add_01testaddr00000000000001",
        customer_id: "ctm_01testcust00000000000001",
        description: "Alice Home",
        first_line: "100 Main St",
        second_line: "Apt 9B",
        city: "New York",
        region: "NY",
        postal_code: "10001",
        country_code: "US",
      },
    };
    base.snapshots["pro_01testprod00000000000001"] = {
      resource: "product",
      data: {
        id: "pro_01testprod00000000000001",
        name: "Chargeproof Pro Plan",
      },
    };
    base.snapshots["sub_01testsub000000000000001"]!.data["management_urls"] = {
      update_payment_method:
        "https://sandbox-customer-portal.paddle.com/cpl_01abc?action=update&subscription_id=sub_01testsub000000000000001&token=eyJhbGciOiJSUzI1NiJ9.payload.sig",
      cancel:
        "https://sandbox-customer-portal.paddle.com/cpl_01abc?action=cancel&subscription_id=sub_01testsub000000000000001&token=eyJhbGciOiJSUzI1NiJ9.payload.sig",
    };
    const firstPayloadData = base.events[0]!.payload["data"] as Record<string, unknown>;
    firstPayloadData["customer_email"] = "alice.buyer@example.invalid";
    firstPayloadData["billing_email"] = "second.person@example.invalid";
    firstPayloadData["payments"] = [
      {
        method_details: {
          card: {
            cardholder_name: "Alice Personal",
            last4: "4242",
          },
        },
      },
    ];

    const redacted = redactRecording(base);
    const serialized = JSON.stringify(redacted);

    expect(serialized).not.toContain("alice.buyer@example.invalid");
    expect(serialized).not.toContain("second.person@example.invalid");
    expect(serialized).not.toContain("Alice Personal");
    expect(serialized).not.toContain("100 Main St");
    expect(serialized).not.toContain("Apt 9B");
    expect(serialized).not.toContain("New York");
    expect(serialized).not.toContain("10001");
    expect(serialized).not.toContain("eyJhbGciOiJSUzI1NiJ9");

    // First appearance gets customer-1@example.invalid across snapshot and payload; second gets customer-2@example.invalid
    expect(redacted.snapshots["ctm_01testcust00000000000001"]!.data["email"]).toBe(
      "customer-1@example.invalid",
    );
    expect(redacted.snapshots["ctm_01testcust00000000000001"]!.data["name"]).toBe(
      "Chargeproof Test Customer",
    );
    expect(
      (redacted.events[0]!.payload["data"] as Record<string, unknown>)["customer_email"],
    ).toBe("customer-1@example.invalid");
    expect(
      (redacted.events[0]!.payload["data"] as Record<string, unknown>)["billing_email"],
    ).toBe("customer-2@example.invalid");
    expect(redacted.snapshots["add_01testaddr00000000000001"]!.data).toMatchObject({
      id: "add_01testaddr00000000000001",
      customer_id: "ctm_01testcust00000000000001",
      description: "Chargeproof Test Address",
      first_line: "100 Redacted St",
      second_line: "Suite 1",
      city: "Testville",
      region: "TS",
      postal_code: "00000",
    });

    // Re-redacting is idempotent (keeps customer-1 / customer-2 intact without shifting)
    const twice = redactRecording(redacted);
    expect(twice.snapshots["ctm_01testcust00000000000001"]!.data["email"]).toBe(
      "customer-1@example.invalid",
    );
    expect(
      (twice.events[0]!.payload["data"] as Record<string, unknown>)["billing_email"],
    ).toBe("customer-2@example.invalid");

    // Product name and all IDs remain intact
    expect(redacted.snapshots["pro_01testprod00000000000001"]!.data["name"]).toBe(
      "Chargeproof Pro Plan",
    );
    expect(redacted.snapshots["sub_01testsub000000000000001"]!.data["management_urls"]).toEqual({
      update_payment_method:
        "https://sandbox-customer-portal.paddle.com/cpl_01abc?action=update&subscription_id=sub_01testsub000000000000001&token=redacted",
      cancel:
        "https://sandbox-customer-portal.paddle.com/cpl_01abc?action=cancel&subscription_id=sub_01testsub000000000000001&token=redacted",
    });
  });

  it("redacts raw bearer-less JWTs, sensitive query params, and handles __proto__ keys without prototype mutation", () => {
    const rawJwt =
      "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturePart12345";
    const base = makeBaseRecording();
    const payloadWithProto = JSON.parse(
      `{"event_id":"evt_01testevt000000000000001","event_type":"transaction.billed","occurred_at":"2026-12-17T18:00:01.000Z","data":{"raw_jwt":"${rawJwt}","__proto__":{"polluted":true},"checkout":{"url":"https://seller.example.org/pay?_ptxn=txn_01&sig=abc123&note=${rawJwt}"},"management_urls":{"update":"https://sandbox-customer-portal.paddle.com/cpl_01?access_token=secret123&signature=sig456"}}}`,
    ) as Record<string, unknown>;
    base.events[0]!.payload = payloadWithProto;

    const redacted = redactRecording(base);
    const serialized = JSON.stringify(redacted);

    expect(serialized).not.toContain(rawJwt);
    expect(serialized).not.toContain("abc123");
    expect(serialized).not.toContain("secret123");
    expect(serialized).not.toContain("sig456");
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();

    const data = redacted.events[0]!.payload["data"] as Record<string, unknown>;
    expect(Object.hasOwn(data, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(data)).toBe(Object.prototype);
    expect(data["raw_jwt"]).toBe(REDACTED_PLACEHOLDER);
    expect(data["checkout"]).toEqual({
      url: "https://checkout.chargeproof.invalid/pay?_ptxn=txn_01&sig=redacted&note=%5BREDACTED%5D",
    });
    expect(data["management_urls"]).toEqual({
      update:
        "https://sandbox-customer-portal.paddle.com/cpl_01?access_token=redacted&signature=redacted",
    });

    expect(() => assertNoSecrets(JSON.stringify({ jwt: rawJwt }))).toThrow(SecretLeakError);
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
