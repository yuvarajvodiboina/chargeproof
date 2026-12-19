import { spawn, type ChildProcess } from "node:child_process";
import type { AppProcessConfig } from "../config/schema.js";

export interface StartAppProcessOptions {
  app: AppProcessConfig;
  /** Additional environment variables injected into the app process (e.g. CHARGEPROOF_PADDLE_API_URL). */
  env?: NodeJS.ProcessEnv;
  /** Environment variable names stripped from the inherited parent env before merging `env`. */
  stripEnvKeys?: readonly string[];
  /** Polling interval while waiting for `app.readyUrl` (default 250ms). */
  pollIntervalMs?: number;
}

export interface ManagedAppProcess {
  readonly readyUrl: string;
  readonly command: string;
  stop(): Promise<void>;
  getLogs(): string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Computes the readiness probe URL for a configured app, honoring an overridden
 * `--endpoint` origin while keeping `readyUrl`'s pathname.
 */
export function resolveAppProbeUrl(readyUrl: string, endpoint?: string): string {
  if (!endpoint) {
    return readyUrl;
  }
  try {
    const epOrigin = new URL(endpoint).origin;
    const readyPath = new URL(readyUrl).pathname;
    return `${epOrigin}${readyPath}`;
  } catch {
    return readyUrl;
  }
}

/**
 * Registers SIGINT/SIGTERM cleanup hooks so interrupting `chargeproof test` or
 * `chargeproof run` stops managed child processes and local mock servers cleanly
 * instead of orphaning them. Returns a disposer to call inside `finally`.
 */
export function installSignalCleanup(cleanup: () => Promise<void>): () => void {
  let triggered = false;

  const makeHandler = (code: number) => () => {
    if (triggered) return;
    triggered = true;
    void cleanup().finally(() => {
      process.exit(code);
    });
  };

  const onSigint = makeHandler(130);
  const onSigterm = makeHandler(143);

  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);

  return () => {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
  };
}

function terminateChildTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) {
    return;
  }
  try {
    if (process.platform !== "win32") {
      // Negative PID signals the entire detached process group (sh -> pnpm -> next start).
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    // Process already exited
  }
}

/**
 * Starts the configured target web application (`app.command`), injects offline mock /
 * test environment variables, and waits until `app.readyUrl` responds with an HTTP
 * status < 500 or `app.readyTimeoutMs` expires.
 */
export async function startConfiguredAppProcess(
  options: StartAppProcessOptions,
): Promise<ManagedAppProcess> {
  const { app } = options;
  const pollIntervalMs = options.pollIntervalMs ?? 250;
  const isWin = process.platform === "win32";
  const shell = isWin ? "cmd.exe" : "/bin/sh";
  const shellArgs = isWin ? ["/d", "/s", "/c", app.command] : ["-c", app.command];

  const inheritedEnv: NodeJS.ProcessEnv = { ...process.env };
  if (options.stripEnvKeys) {
    for (const key of options.stripEnvKeys) {
      delete inheritedEnv[key];
    }
  }
  const mergedEnv: NodeJS.ProcessEnv = {
    ...inheritedEnv,
    ...options.env,
  };
  // Preserve explicit NODE_ENV (including "production" so safety checks still fire if caller set it),
  // otherwise default to "test" so Next.js `next start` does not implicitly flip an unset NODE_ENV to "production".
  if (!mergedEnv["NODE_ENV"]) {
    mergedEnv["NODE_ENV"] = "test";
  }

  const child = spawn(shell, shellArgs, {
    cwd: app.cwd,
    env: mergedEnv,
    detached: !isWin,
    stdio: ["ignore", "pipe", "pipe"],
  });

  const logLines: string[] = [];
  const pushChunk = (chunk: Buffer | string) => {
    const text = chunk.toString();
    for (const line of text.split(/\r?\n/)) {
      if (line.length === 0) continue;
      logLines.push(line);
      if (logLines.length > 100) {
        logLines.shift();
      }
    }
  };
  child.stdout?.on("data", pushChunk);
  child.stderr?.on("data", pushChunk);

  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  const exitPromise = new Promise<void>((resolve) => {
    child.once("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      resolve();
    });
  });

  const stop = async (): Promise<void> => {
    if (exited) {
      return;
    }
    terminateChildTree(child, "SIGTERM");
    const forceKillTimer = setTimeout(() => {
      if (!exited) {
        terminateChildTree(child, "SIGKILL");
      }
    }, 3000);
    try {
      await exitPromise;
    } finally {
      clearTimeout(forceKillTimer);
    }
  };

  const deadline = Date.now() + app.readyTimeoutMs;

  while (true) {
    if (exited) {
      const tail = logLines.slice(-40).join("\n");
      throw new Error(
        `App process "${app.command}" exited before becoming ready at ${app.readyUrl} (code=${String(exitCode)}, signal=${String(exitSignal)}).\n${tail}`,
      );
    }

    try {
      const res = await fetch(app.readyUrl, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.status < 500) {
        return {
          readyUrl: app.readyUrl,
          command: app.command,
          stop,
          getLogs: () => logLines.join("\n"),
        };
      }
    } catch {
      // Not listening yet
    }

    if (Date.now() >= deadline) {
      await stop();
      const tail = logLines.slice(-40).join("\n");
      throw new Error(
        `Timed out after ${app.readyTimeoutMs}ms waiting for app readyUrl "${app.readyUrl}" (command: "${app.command}").\n${tail}`,
      );
    }

    await sleep(Math.min(pollIntervalMs, Math.max(1, deadline - Date.now())));
  }
}
