import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const DEMO_DIR = path.join(REPO_ROOT, "examples", "nextjs-demo");
const RECORDINGS_DIR = path.join(REPO_ROOT, ".chargeproof", "recordings");
const CLI_PKG = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "packages", "cli", "package.json"), "utf8"),
);

async function allocateFreePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function runSync(cmd, args, options = {}) {
  return execFileSync(cmd, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
}

function runAsync(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function main() {
  const packDir = fs.mkdtempSync(path.join(os.tmpdir(), "chargeproof-pack-tarball-"));
  const consumerDir = fs.mkdtempSync(path.join(os.tmpdir(), "chargeproof-pack-consumer-"));

  try {
    console.log("1. Packing chargeproof CLI tarball...");
    runSync("pnpm", ["--filter", "chargeproof", "pack", "--pack-destination", packDir], {
      cwd: REPO_ROOT,
    });

    const tarballs = fs.readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
    if (tarballs.length !== 1) {
      throw new Error(`Expected exactly 1 tarball in ${packDir}, found: ${tarballs.join(", ")}`);
    }
    const tarballPath = path.join(packDir, tarballs[0]);
    console.log(`   Packed: ${tarballs[0]}`);

    console.log(`2. Installing tarball into fresh outside-workspace directory (${consumerDir})...`);
    fs.writeFileSync(
      path.join(consumerDir, "package.json"),
      JSON.stringify({ name: "chargeproof-pack-smoke-consumer", private: true }, null, 2),
      "utf8",
    );
    runSync("npm", ["install", "--no-audit", "--no-fund", tarballPath], { cwd: consumerDir });

    const binName = process.platform === "win32" ? "chargeproof.cmd" : "chargeproof";
    const installedBin = path.join(consumerDir, "node_modules", ".bin", binName);

    console.log("3. Checking installed `chargeproof --version`...");
    const versionOut = runSync(installedBin, ["--version"], { cwd: consumerDir }).trim();
    if (versionOut !== CLI_PKG.version) {
      throw new Error(`Expected --version "${CLI_PKG.version}", got "${versionOut}"`);
    }
    console.log(`   chargeproof --version => ${versionOut}`);

    console.log("4. Running installed `chargeproof test` against demo recordings (offline)...");
    const demoConfig = JSON.parse(
      fs.readFileSync(path.join(DEMO_DIR, ".chargeproof.json"), "utf8"),
    );
    const appPort = await allocateFreePort();
    const smokeDbPath = path.join(consumerDir, "smoke.sqlite");
    const htmlPath = path.join(consumerDir, "chargeproof-report.html");
    const junitPath = path.join(consumerDir, "chargeproof-junit.xml");
    const summaryPath = path.join(consumerDir, "step-summary.md");
    const smokeCfgPath = path.join(consumerDir, ".chargeproof.json");

    fs.writeFileSync(
      smokeCfgPath,
      JSON.stringify(
        {
          ...demoConfig,
          endpoint: `http://127.0.0.1:${appPort}/api/webhooks/fixed`,
          recordingsDir: RECORDINGS_DIR,
          database: { dialect: "sqlite", path: smokeDbPath },
          app: {
            command: "pnpm start",
            cwd: DEMO_DIR,
            readyUrl: `http://127.0.0.1:${appPort}/checkout`,
            readyTimeoutMs: 30000,
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    const res = await runAsync(
      installedBin,
      [
        "test",
        "--config",
        smokeCfgPath,
        "--seed",
        "20261219",
        "--json",
        "--html",
        htmlPath,
        "--junit",
        junitPath,
      ],
      {
        cwd: consumerDir,
        env: {
          ...process.env,
          CI: "true",
          NODE_ENV: "test",
          PORT: String(appPort),
          DEMO_DATABASE_PATH: smokeDbPath,
          PADDLE_WEBHOOK_SECRET: "pdl_ntfset_pack_smoke_secret_2026",
          PADDLE_SANDBOX_API_KEY: "pdl_sdbx_apikey_chargeproof_pack_smoke_dummy",
          GITHUB_STEP_SUMMARY: summaryPath,
        },
      },
    );

    if (res.code !== 0) {
      throw new Error(
        `Installed chargeproof test failed with exit ${res.code}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
      );
    }

    const parsedJson = JSON.parse(res.stdout);
    if (!parsedJson.passed || parsedJson.passedScenarios !== 6 || parsedJson.totalScenarios !== 6) {
      throw new Error(`Unexpected JSON summary: ${JSON.stringify(parsedJson)}`);
    }

    for (const [label, artifactPath] of [
      ["HTML report", htmlPath],
      ["JUnit XML", junitPath],
      ["GitHub Step Summary", summaryPath],
    ]) {
      if (!fs.existsSync(artifactPath) || fs.statSync(artifactPath).size === 0) {
        throw new Error(`Expected non-empty ${label} at ${artifactPath}`);
      }
    }

    console.log(
      `   PASS: installed tarball ran ${parsedJson.passedScenarios}/${parsedJson.totalScenarios} scenarios in ${Math.round(parsedJson.durationMs)}ms and produced HTML, JUnit, and Step Summary artifacts.`,
    );
  } finally {
    fs.rmSync(packDir, { recursive: true, force: true });
    fs.rmSync(consumerDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
