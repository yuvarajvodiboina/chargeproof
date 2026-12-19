import { describe, expect, it, vi } from "vitest";
import { CHARGEPROOF_VERSION } from "../../types.js";
import { PaddleSandboxClient } from "./http-client.js";

const SAFE_TEST_KEY = "pdl_sdbx_apikey_http_client_unit_test";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("PaddleSandboxClient hardening", () => {
  it("paginates listNotificationSettings and listSubscriptions across multiple pages and sends versioned User-Agent", async () => {
    const seenUrls: string[] = [];
    const seenUserAgents: Array<string | null> = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      const headers = new Headers(init?.headers);
      seenUserAgents.push(headers.get("User-Agent"));

      if (url === "https://sandbox-api.paddle.com/notification-settings") {
        return jsonResponse({
          data: [{ id: "ntfset_1", description: "chargeproof-run1" }],
          meta: {
            pagination: {
              has_more: true,
              next: "https://sandbox-api.paddle.com/notification-settings?after=ntfset_1",
            },
          },
        });
      }
      if (url === "https://sandbox-api.paddle.com/notification-settings?after=ntfset_1") {
        return jsonResponse({
          data: [{ id: "ntfset_2", description: "chargeproof-run2" }],
          meta: { pagination: { has_more: false } },
        });
      }
      if (url === "https://sandbox-api.paddle.com/subscriptions?customer_id=ctm_1") {
        return jsonResponse({
          data: [{ id: "sub_1" }],
          meta: {
            pagination: {
              has_more: true,
              next: "https://sandbox-api.paddle.com/subscriptions?customer_id=ctm_1&after=sub_1",
            },
          },
        });
      }
      return jsonResponse({
        data: [{ id: "sub_2" }],
        meta: { pagination: { has_more: false } },
      });
    });

    const client = new PaddleSandboxClient(SAFE_TEST_KEY, { fetchImpl: fetchMock as typeof fetch });
    const settings = await client.listNotificationSettings();
    const subs = await client.listSubscriptions({ customer_id: "ctm_1" });

    expect(settings.map((s) => s.id)).toEqual(["ntfset_1", "ntfset_2"]);
    expect(subs.map((s) => s.id)).toEqual(["sub_1", "sub_2"]);
    expect(seenUrls).toHaveLength(4);
    expect(seenUserAgents.every((ua) => ua === `chargeproof-paddle-client/${CHARGEPROOF_VERSION}`)).toBe(true);
  });

  it("refuses cross-origin pagination URLs", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        data: [{ id: "ntfset_1" }],
        meta: {
          pagination: {
            has_more: true,
            next: "https://attacker.example.invalid/steal-token",
          },
        },
      }),
    );

    const client = new PaddleSandboxClient(SAFE_TEST_KEY, { fetchImpl: fetchMock as typeof fetch });
    await expect(client.listNotificationSettings()).rejects.toThrow(/cross-origin/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry non-idempotent POST requests on 5xx while retrying GET requests", async () => {
    const fetchPost = vi.fn(async () =>
      jsonResponse({ error: { code: "bad_gateway", detail: "upstream error" } }, 502),
    );
    const postClient = new PaddleSandboxClient(SAFE_TEST_KEY, { fetchImpl: fetchPost as typeof fetch });
    await expect(postClient.createSimulation({ name: "test" })).rejects.toThrow(/502/);
    expect(fetchPost).toHaveBeenCalledTimes(1);

    let getCalls = 0;
    const fetchGet = vi.fn(async () => {
      getCalls++;
      if (getCalls === 1) {
        return jsonResponse({ error: { code: "bad_gateway", detail: "transient" } }, 502);
      }
      return jsonResponse({ data: { id: "sub_ok" } }, 200);
    });
    const getClient = new PaddleSandboxClient(SAFE_TEST_KEY, { fetchImpl: fetchGet as typeof fetch });
    const sub = await getClient.getSubscription("sub_ok");
    expect(sub.id).toBe("sub_ok");
    expect(fetchGet).toHaveBeenCalledTimes(2);
  });

  it("detects and aborts looping pagination URLs", async () => {
    const fetchLoop = vi.fn(async () =>
      jsonResponse({
        data: [{ id: "ntfset_1" }],
        meta: {
          pagination: {
            has_more: true,
            next: "https://sandbox-api.paddle.com/notification-settings",
          },
        },
      }),
    );

    const client = new PaddleSandboxClient(SAFE_TEST_KEY, { fetchImpl: fetchLoop as typeof fetch });
    await expect(client.listNotificationSettings()).rejects.toThrow(/pagination loop/i);
    expect(fetchLoop).toHaveBeenCalledTimes(1);
  });
});
