import http from "node:http";
import type { AddressInfo } from "node:net";
import { Paddle } from "@paddle/paddle-node-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { paddleClientOptions, PINNED_PADDLE_API_VERSION } from "./constants.js";
import { assertSafePaddleKey, UnsafePaddleKeyError } from "./guard.js";

const activeServers: http.Server[] = [];

afterEach(async () => {
  while (activeServers.length > 0) {
    const server = activeServers.pop()!;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("assertSafePaddleKey", () => {
  it("accepts pdl_sdbx_apikey_ sandbox keys", () => {
    expect(
      assertSafePaddleKey("  pdl_sdbx_apikey_01j8testkey000000000000000_AbCdEf1234567890123456_a1b  "),
    ).toBe("pdl_sdbx_apikey_01j8testkey000000000000000_AbCdEf1234567890123456_a1b");
  });

  it("refuses pdl_live_apikey_, pdl_ntfset_, sk_test_, empty, and malformed keys without leaking secrets", () => {
    const liveKey = "pdl_live_apikey_01SUPERSECRETVALUE9999999999_SecretPart";
    let caught: unknown;
    try {
      assertSafePaddleKey(liveKey);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(UnsafePaddleKeyError);
    expect((caught as Error).message).toContain("pdl_live_apikey_***");
    expect((caught as Error).message).not.toContain("SUPERSECRETVALUE");

    expect(() => assertSafePaddleKey("pdl_ntfset_01secret")).toThrow(UnsafePaddleKeyError);
    expect(() => assertSafePaddleKey("sk_test_12345")).toThrow(UnsafePaddleKeyError);
    expect(() => assertSafePaddleKey("pdl_sdbx_apikey_")).toThrow(UnsafePaddleKeyError);
    expect(() => assertSafePaddleKey("")).toThrow(UnsafePaddleKeyError);
    expect(() => assertSafePaddleKey(undefined)).toThrow(UnsafePaddleKeyError);
  });
});

describe("paddleClientOptions", () => {
  it("pins Paddle-Version header and throws on live key or NODE_ENV=production when CHARGEPROOF_PADDLE_API_URL is set", () => {
    expect(paddleClientOptions({ env: {} })).toEqual({
      customHeaders: { "Paddle-Version": PINNED_PADDLE_API_VERSION },
    });

    expect(() =>
      paddleClientOptions({
        apiKey: "pdl_live_apikey_123",
        env: {
          NODE_ENV: "development",
          CHARGEPROOF_PADDLE_API_URL: "http://127.0.0.1:14380",
        },
      }),
    ).toThrow(/live Paddle API key/i);

    expect(() =>
      paddleClientOptions({
        apiKey: "pdl_sdbx_apikey_123",
        env: {
          NODE_ENV: "production",
          CHARGEPROOF_PADDLE_API_URL: "http://127.0.0.1:14380",
        },
      }),
    ).toThrow(/production/i);
  });

  it("routes real @paddle/paddle-node-sdk requests to CHARGEPROOF_PADDLE_API_URL with Paddle-Version: 1", async () => {
    let observedPath = "";
    let observedVersionHeader: string | string[] | undefined;

    const server = http.createServer((req, res) => {
      observedPath = req.url ?? "";
      observedVersionHeader = req.headers["paddle-version"];
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          data: {
            id: "ctm_01h8mocktest00000000000001",
            name: "Local Offline Mock Customer",
            email: "chargeproof@example.com",
            status: "active",
            marketing_consent: false,
            locale: "en",
            created_at: "2026-12-17T18:00:00.000Z",
            updated_at: "2026-12-17T18:00:00.000Z",
          },
          meta: { request_id: "req_mock_1" },
        }),
      );
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    activeServers.push(server);
    const { port } = server.address() as AddressInfo;

    const opts = paddleClientOptions({
      apiKey: "pdl_sdbx_apikey_dummy_offline",
      env: {
        NODE_ENV: "test",
        CHARGEPROOF_PADDLE_API_URL: `http://127.0.0.1:${port}`,
      },
    });

    const paddle = new Paddle("pdl_sdbx_apikey_dummy_offline", opts);
    const customer = await paddle.customers.get("ctm_01h8mocktest00000000000001");

    expect(observedPath).toBe("/customers/ctm_01h8mocktest00000000000001");
    expect(observedVersionHeader).toBe(PINNED_PADDLE_API_VERSION);
    expect(customer.id).toBe("ctm_01h8mocktest00000000000001");
    expect(customer.email).toBe("chargeproof@example.com");
  });
});
