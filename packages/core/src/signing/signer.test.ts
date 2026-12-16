import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import {
  mutateJsonBodySingleByte,
  prepareSignedDelivery,
  signWebhookPayload,
} from "./signer.js";

const TEST_SECRET = "whsec_chargeproof_unit_test_secret_0123456789";

function makeSampleEventPayload(): string {
  return JSON.stringify({
    id: "evt_1QTestEvent0001",
    object: "event",
    api_version: "2025-02-24.acacia",
    created: 1765908000,
    livemode: false,
    type: "customer.subscription.created",
    data: {
      object: {
        id: "sub_1QTestSub0001",
        object: "subscription",
        customer: "cus_TestCust0001",
        status: "active",
      },
    },
  });
}

describe("signWebhookPayload", () => {
  it("produces a Stripe-Signature header verified by Stripe.webhooks.constructEvent", () => {
    const rawBody = makeSampleEventPayload();
    const signed = signWebhookPayload({
      rawBody,
      secret: TEST_SECRET,
    });

    expect(signed.signatureHeader).toMatch(/^t=\d+,v1=[a-f0-9]{64}$/);

    const event = Stripe.webhooks.constructEvent(
      signed.rawBody,
      signed.signatureHeader,
      TEST_SECRET,
    );

    expect(event.id).toBe("evt_1QTestEvent0001");
    expect(event.type).toBe("customer.subscription.created");
    expect((event.data.object as { id: string }).id).toBe("sub_1QTestSub0001");
  });

  it("preserves exact UTF-8 raw bytes and fails verification if body is re-serialized", () => {
    // Pretty-printed JSON with multi-byte UTF-8 characters (€ and em-dash).
    const prettyRawBody = JSON.stringify(
      {
        id: "evt_1QUnicodeEvent01",
        object: "event",
        type: "invoice.paid",
        livemode: false,
        created: 1765908001,
        data: {
          object: {
            id: "in_1QUnicode01",
            description: "Pro Plan — €49/mo",
          },
        },
      },
      null,
      2,
    );

    const signed = signWebhookPayload({
      rawBody: prettyRawBody,
      secret: TEST_SECRET,
    });

    // Exact raw bytes pass constructEvent.
    const verified = Stripe.webhooks.constructEvent(
      prettyRawBody,
      signed.signatureHeader,
      TEST_SECRET,
    );
    expect(verified.id).toBe("evt_1QUnicodeEvent01");

    // Re-serializing parsed JSON changes whitespace bytes and breaks signature verification.
    const reserialized = JSON.stringify(JSON.parse(prettyRawBody));
    expect(reserialized).not.toBe(prettyRawBody);
    expect(() =>
      Stripe.webhooks.constructEvent(reserialized, signed.signatureHeader, TEST_SECRET),
    ).toThrow(/signature/i);
  });

  it("rejects an empty signing secret", () => {
    expect(() =>
      signWebhookPayload({
        rawBody: makeSampleEventPayload(),
        secret: "   ",
      }),
    ).toThrow(/secret/i);
  });
});

describe("mutateJsonBodySingleByte", () => {
  it("mutates exactly 1 UTF-8 byte while keeping JSON syntactically valid", () => {
    const rawBody = makeSampleEventPayload();
    const mutated = mutateJsonBodySingleByte(rawBody);

    expect(mutated).not.toBe(rawBody);
    expect(Buffer.byteLength(mutated, "utf8")).toBe(Buffer.byteLength(rawBody, "utf8"));

    // Verify exact 1-byte difference.
    const origBuf = Buffer.from(rawBody, "utf8");
    const mutBuf = Buffer.from(mutated, "utf8");
    let diffBytes = 0;
    for (let i = 0; i < origBuf.length; i++) {
      if (origBuf[i] !== mutBuf[i]) {
        diffBytes++;
      }
    }
    expect(diffBytes).toBe(1);

    // Must remain valid JSON so handlers fail on signature check, not JSON.parse().
    expect(() => JSON.parse(mutated)).not.toThrow();
  });

  it("handles escaped quotes and unicode escapes safely", () => {
    const rawBody = JSON.stringify({
      key_only_bool: true,
      escaped: 'quote "here" \\u0041 ok',
    });
    const mutated = mutateJsonBodySingleByte(rawBody);
    expect(mutated).not.toBe(rawBody);
    expect(() => JSON.parse(mutated)).not.toThrow();
  });
});

describe("prepareSignedDelivery", () => {
  it("produces tampered delivery with valid JSON that fails constructEvent", () => {
    const rawBody = makeSampleEventPayload();
    const prepared = prepareSignedDelivery({
      rawBody,
      secret: TEST_SECRET,
      signing: { kind: "tampered" },
    });

    expect(prepared.bodyToSend).not.toBe(rawBody);
    expect(() => JSON.parse(prepared.bodyToSend)).not.toThrow();

    // Original untampered body WOULD pass with the same header.
    expect(() =>
      Stripe.webhooks.constructEvent(rawBody, prepared.signatureHeader, TEST_SECRET),
    ).not.toThrow();

    // Tampered 1-byte body MUST fail constructEvent.
    expect(() =>
      Stripe.webhooks.constructEvent(
        prepared.bodyToSend,
        prepared.signatureHeader,
        TEST_SECRET,
      ),
    ).toThrow(/signature/i);
  });

  it("produces replay-attack delivery with valid HMAC that fails Stripe 300s tolerance", () => {
    const rawBody = makeSampleEventPayload();
    const nowSeconds = Math.floor(Date.now() / 1000);
    const prepared = prepareSignedDelivery({
      rawBody,
      secret: TEST_SECRET,
      signing: { kind: "valid", timestampOffsetSeconds: -600 },
      nowSeconds,
    });

    expect(prepared.timestamp).toBe(nowSeconds - 600);

    // Default tolerance (300s) MUST reject the 10-minute-old signature.
    expect(() =>
      Stripe.webhooks.constructEvent(
        prepared.bodyToSend,
        prepared.signatureHeader,
        TEST_SECRET,
      ),
    ).toThrow(/timestamp/i);

    // Wider tolerance (1000s) MUST pass, proving the HMAC signature itself is mathematically valid.
    const event = Stripe.webhooks.constructEvent(
      prepared.bodyToSend,
      prepared.signatureHeader,
      TEST_SECRET,
      1000,
    );
    expect(event.id).toBe("evt_1QTestEvent0001");
  });
});
