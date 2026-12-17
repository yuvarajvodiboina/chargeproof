import { describe, expect, it } from "vitest";
import { PINNED_STRIPE_API_VERSION, stripeClientOptions } from "./constants.js";
import { assertSafeStripeKey, UnsafeStripeKeyError } from "./guard.js";

describe("assertSafeStripeKey (experimental Stripe adapter)", () => {
  it("accepts sk_test_ and rk_test_ keys", () => {
    expect(assertSafeStripeKey("sk_test_51ValidTestKey123")).toBe("sk_test_51ValidTestKey123");
    expect(assertSafeStripeKey("  rk_test_51RestrictedTestKey456  ")).toBe(
      "rk_test_51RestrictedTestKey456",
    );
  });

  it("refuses sk_live_, rk_live_, pk_test_, whsec_, empty, and malformed keys without echoing secrets", () => {
    const liveKey = "sk_live_SUPER_SECRET_LIVE_VALUE_999";
    let caught: unknown;
    try {
      assertSafeStripeKey(liveKey);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UnsafeStripeKeyError);
    expect((caught as Error).message).toContain("sk_live_***");
    expect((caught as Error).message).not.toContain("SUPER_SECRET_LIVE_VALUE_999");

    expect(() => assertSafeStripeKey("rk_live_abc123")).toThrow(UnsafeStripeKeyError);
    expect(() => assertSafeStripeKey("pk_test_abc123")).toThrow(UnsafeStripeKeyError);
    expect(() => assertSafeStripeKey("whsec_abc123")).toThrow(UnsafeStripeKeyError);
    expect(() => assertSafeStripeKey("sk_test_")).toThrow(UnsafeStripeKeyError);
    expect(() => assertSafeStripeKey("")).toThrow(UnsafeStripeKeyError);
    expect(() => assertSafeStripeKey(undefined)).toThrow(UnsafeStripeKeyError);
  });
});

describe("stripeClientOptions", () => {
  it("exports pinned Stripe API version and returns {} when CHARGEPROOF_STRIPE_API_URL is unset", () => {
    expect(PINNED_STRIPE_API_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}/);
    expect(stripeClientOptions({ env: {} })).toEqual({});
  });

  it("returns host, port, and protocol when CHARGEPROOF_STRIPE_API_URL is set in test mode", () => {
    const opts = stripeClientOptions({
      apiKey: "sk_test_local_123",
      env: {
        NODE_ENV: "test",
        CHARGEPROOF_STRIPE_API_URL: "http://127.0.0.1:14380",
      },
    });
    expect(opts).toEqual({
      host: "127.0.0.1",
      port: 14380,
      protocol: "http",
    });
  });

  it("throws if CHARGEPROOF_STRIPE_API_URL is set with a live key or NODE_ENV=production", () => {
    expect(() =>
      stripeClientOptions({
        apiKey: "sk_live_abc123",
        env: {
          NODE_ENV: "development",
          CHARGEPROOF_STRIPE_API_URL: "http://127.0.0.1:14380",
        },
      }),
    ).toThrow(/live Stripe API key/i);

    expect(() =>
      stripeClientOptions({
        apiKey: "rk_live_abc123",
        env: {
          NODE_ENV: "development",
          CHARGEPROOF_STRIPE_API_URL: "http://127.0.0.1:14380",
        },
      }),
    ).toThrow(/live Stripe API key/i);

    expect(() =>
      stripeClientOptions({
        apiKey: "sk_test_abc123",
        env: {
          NODE_ENV: "production",
          CHARGEPROOF_STRIPE_API_URL: "http://127.0.0.1:14380",
        },
      }),
    ).toThrow(/production/i);
  });
});
