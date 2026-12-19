import net from "node:net";
import { describe, expect, it } from "vitest";
import { startConfiguredAppProcess } from "./app-process.js";

async function allocateFreeLocalPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

describe("startConfiguredAppProcess secret env stripping", () => {
  it("strips named keys and any env var whose value starts with pdl_live_, sk_live_, or rk_live_ without leaking values", async () => {
    const port = await allocateFreeLocalPort();
    const readyUrl = `http://127.0.0.1:${port}/env`;

    const fakeLivePaddle = "pdl_live_apikey_DO_NOT_LEAK_111";
    const fakeLiveStripe = "sk_live_DO_NOT_LEAK_222";
    const fakeRestrictedStripe = "rk_live_DO_NOT_LEAK_333";
    const fakeLeadingSpaceLive = "  sk_live_DO_NOT_LEAK_444";
    const fakeNamedKey = "arbitrary_value_to_strip";
    const keptSandboxKey = "pdl_sdbx_apikey_safe_keep_555";

    const reported: string[][] = [];

    const script = [
      "const http = require('node:http');",
      "const srv = http.createServer((_req, res) => {",
      "  res.writeHead(200, { 'content-type': 'application/json' });",
      "  res.end(JSON.stringify(process.env));",
      "});",
      `srv.listen(${port}, '127.0.0.1');`,
    ].join(" ");

    const proc = await startConfiguredAppProcess({
      app: {
        command: `node -e ${JSON.stringify(script)}`,
        cwd: process.cwd(),
        readyUrl,
        readyTimeoutMs: 10_000,
      },
      parentEnv: {
        PATH: process.env["PATH"],
        NODE_ENV: "test",
        MY_CUSTOM_PADDLE: fakeLivePaddle,
        ARBITRARY_STRIPE: fakeLiveStripe,
        RENAMED_RESTRICTED: fakeRestrictedStripe,
        PADDED_LIVE_KEY: fakeLeadingSpaceLive,
        NAMED_STRIP_KEY: fakeNamedKey,
        SAFE_SANDBOX_KEY: keptSandboxKey,
      },
      stripEnvKeys: ["NAMED_STRIP_KEY", "ABSENT_STRIP_KEY"],
      env: {
        INJECTED_TEST_VAR: "ok",
      },
      onEnvStripped: (names) => {
        reported.push([...names]);
      },
      pollIntervalMs: 50,
    });

    try {
      const res = await fetch(readyUrl);
      expect(res.status).toBe(200);
      const childEnv = (await res.json()) as Record<string, string>;

      // Stripped vars must be completely absent in the spawned child process.
      expect(childEnv["MY_CUSTOM_PADDLE"]).toBeUndefined();
      expect(childEnv["ARBITRARY_STRIPE"]).toBeUndefined();
      expect(childEnv["RENAMED_RESTRICTED"]).toBeUndefined();
      expect(childEnv["PADDED_LIVE_KEY"]).toBeUndefined();
      expect(childEnv["NAMED_STRIP_KEY"]).toBeUndefined();

      // Safe sandbox vars and explicitly injected vars remain intact.
      expect(childEnv["SAFE_SANDBOX_KEY"]).toBe(keptSandboxKey);
      expect(childEnv["INJECTED_TEST_VAR"]).toBe("ok");

      // Reported list contains only sorted names of actually stripped vars (not absent ones).
      const expectedNames = [
        "ARBITRARY_STRIPE",
        "MY_CUSTOM_PADDLE",
        "NAMED_STRIP_KEY",
        "PADDED_LIVE_KEY",
        "RENAMED_RESTRICTED",
      ];
      expect(proc.strippedEnvVars).toEqual(expectedNames);
      expect(reported).toEqual([expectedNames]);

      // Values must never appear in callback output or logs.
      const combined = JSON.stringify({ reported, strippedEnvVars: proc.strippedEnvVars, logs: proc.getLogs() });
      expect(combined).not.toContain(fakeLivePaddle);
      expect(combined).not.toContain(fakeLiveStripe);
      expect(combined).not.toContain(fakeRestrictedStripe);
      expect(combined).not.toContain(fakeLeadingSpaceLive);
      expect(combined).not.toContain(fakeNamedKey);
    } finally {
      await proc.stop();
    }
  });
});
