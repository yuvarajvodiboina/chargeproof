import { randomBytes } from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { RecordingV1, SnapshotEntry } from "../../recording/schema.js";
import { DEFAULT_PADDLE_MOCK_PORT } from "./constants.js";
import { PADDLE_LIVE_KEY_PREFIX } from "./guard.js";

export { DEFAULT_PADDLE_MOCK_PORT };

export interface PaddleMockRequestLogEntry {
  method: string;
  path: string;
  query: string;
  paddleVersion: string | null;
  statusCode: number;
  timestamp: string;
}

export interface StartPaddleOfflineMockOptions {
  /** Initial recording whose flat `snapshots` map and `apiVersion` will be served. */
  recording?: RecordingV1 | null;
  /** Port to listen on (defaults to fixed port `14380`; pass `0` for an ephemeral test port). */
  port?: number;
  /** Bind address (defaults to `"127.0.0.1"` loopback only). */
  host?: string;
  /** Optional environment override for safety checks (defaults to `process.env`). */
  env?: NodeJS.ProcessEnv;
}

export interface PaddleOfflineMockServer {
  readonly port: number;
  readonly host: string;
  readonly url: string;
  setRecording(recording: RecordingV1 | null): void;
  getRequestLog(): PaddleMockRequestLogEntry[];
  clearRequestLog(): void;
  getWarnings(): string[];
  clearWarnings(): void;
  close(): Promise<void>;
}

function makeRequestId(): string {
  return `req_cp_mock_${randomBytes(8).toString("hex")}`;
}

function splitFilterValues(searchParams: URLSearchParams, key: string): string[] {
  const values: string[] = [];
  for (const raw of searchParams.getAll(key)) {
    for (const part of raw.split(",")) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        values.push(trimmed);
      }
    }
  }
  return values;
}

function extractBearerToken(headerValue: string | string[] | undefined): string | null {
  const raw = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!raw) {
    return null;
  }
  const match = /^\s*bearer\s+(.+?)\s*$/i.exec(raw);
  return match?.[1] ?? null;
}

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): number {
  const serialized = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(serialized, "utf8")),
  });
  res.end(serialized);
  return statusCode;
}

function sendPaddleItem(res: ServerResponse, data: Record<string, unknown>): number {
  return sendJson(res, 200, {
    data,
    meta: {
      request_id: makeRequestId(),
    },
  });
}

function sendPaddleList(
  res: ServerResponse,
  items: Record<string, unknown>[],
  baseUrl: string,
  pathname: string,
  perPage: number,
  afterCursor: string | null,
): number {
  let filtered = items;
  if (afterCursor) {
    const idx = filtered.findIndex((item) => String(item["id"] ?? "") === afterCursor);
    filtered = idx >= 0 ? filtered.slice(idx + 1) : [];
  }

  const page = filtered.slice(0, perPage);
  const hasMore = filtered.length > perPage;
  const lastId = page.length > 0 ? String(page[page.length - 1]!["id"] ?? "") : "";
  const nextUrl =
    hasMore && lastId
      ? `${baseUrl}${pathname}?after=${encodeURIComponent(lastId)}&per_page=${perPage}`
      : `${baseUrl}${pathname}`;

  return sendJson(res, 200, {
    data: page,
    meta: {
      request_id: makeRequestId(),
      pagination: {
        per_page: perPage,
        next: nextUrl,
        has_more: hasMore,
        estimated_total: items.length,
      },
    },
  });
}

const MAX_MOCK_WARNINGS = 50;

function safeDecodePathParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function sendPaddleBadRequest(res: ServerResponse, detail: string): number {
  return sendJson(res, 400, {
    error: {
      type: "request_error",
      code: "bad_request",
      detail,
      documentation_url: "https://developer.paddle.com/api-reference/overview",
    },
    meta: {
      request_id: makeRequestId(),
    },
  });
}

function sendPaddleNotFound(res: ServerResponse, resource: string, id: string): number {
  return sendJson(res, 404, {
    error: {
      type: "request_error",
      code: "entity_not_found",
      detail: `Entity ${resource} "${id}" was not found in the Chargeproof recording snapshots.`,
      documentation_url: "https://developer.paddle.com/v1/errors/shared/entity_not_found",
    },
    meta: {
      request_id: makeRequestId(),
    },
  });
}

function sendPaddleUnsupported(res: ServerResponse, method: string, pathname: string): number {
  return sendJson(res, 501, {
    error: {
      type: "request_error",
      code: "offline_endpoint_not_supported",
      detail: `Endpoint ${method} ${pathname} is not supported in Chargeproof offline mode yet.`,
      documentation_url: "https://developer.paddle.com/api-reference/overview",
    },
    meta: {
      request_id: makeRequestId(),
    },
  });
}

function subscriptionHasPriceId(sub: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const items = sub["items"];
  if (!Array.isArray(items)) {
    return false;
  }
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const price = (item as Record<string, unknown>)["price"];
    if (price && typeof price === "object") {
      const id = (price as Record<string, unknown>)["id"];
      if (typeof id === "string" && allowed.has(id)) {
        return true;
      }
    }
  }
  return false;
}

function parsePerPage(searchParams: URLSearchParams): number {
  const raw = searchParams.get("per_page");
  if (!raw) return 50;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 50;
  return Math.min(200, parsed);
}

function sortEntities(
  entities: Record<string, unknown>[],
  orderBy: string | null,
): Record<string, unknown>[] {
  const asc = orderBy?.toUpperCase() === "ID[ASC]";
  return [...entities].sort((a, b) => {
    const idA = String(a["id"] ?? "");
    const idB = String(b["id"] ?? "");
    return asc ? idA.localeCompare(idB) : idB.localeCompare(idA);
  });
}

/**
 * Starts the local Chargeproof offline Paddle Billing API mock server backed by
 * recorded unexpanded snapshots.
 *
 * Supported routes (strictly limited to routes exercised by handlers & tests):
 * - GET /subscriptions/:id
 * - GET /subscriptions (filters: id, customer_id, status, collection_mode, price_id, per_page, after, order_by)
 * - GET /transactions/:id
 * - GET /transactions (filters: id, customer_id, subscription_id, status, collection_mode, per_page, after, order_by)
 * - GET /customers/:id
 *
 * Any other route or HTTP method returns HTTP 501 with the exact method and path.
 * Refuses to start when `NODE_ENV === "production"` and rejects `pdl_live_apikey_...` with HTTP 403.
 */
export async function startPaddleOfflineMock(
  options: StartPaddleOfflineMockOptions = {},
): Promise<PaddleOfflineMockServer> {
  const env = options.env ?? process.env;
  if (env["NODE_ENV"] === "production") {
    throw new Error(
      'Refusing to start Chargeproof offline Paddle mock when NODE_ENV is "production".',
    );
  }

  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? DEFAULT_PADDLE_MOCK_PORT;

  let activeRecording: RecordingV1 | null = options.recording ?? null;
  const requestLog: PaddleMockRequestLogEntry[] = [];
  const warnings: string[] = [];
  const seenWarnings = new Set<string>();

  const addWarning = (msg: string) => {
    if (seenWarnings.has(msg)) {
      return;
    }
    if (warnings.length >= MAX_MOCK_WARNINGS) {
      const overflowMsg = `Offline Paddle mock warning limit (${MAX_MOCK_WARNINGS}) reached; suppressing further distinct warnings.`;
      if (!seenWarnings.has(overflowMsg)) {
        seenWarnings.add(overflowMsg);
        warnings.push(overflowMsg);
      }
      return;
    }
    seenWarnings.add(msg);
    warnings.push(msg);
  };

  let boundPort = requestedPort;
  let boundUrl = `http://${host}:${requestedPort}`;

  const handleRequest = (req: IncomingMessage, res: ServerResponse): void => {
    const method = (req.method ?? "GET").toUpperCase();
    const parsedUrl = new URL(req.url ?? "/", boundUrl);
    const pathname = parsedUrl.pathname.replace(/\/+$/, "") || "/";
    const query = parsedUrl.search;
    const rawVersionHeader = req.headers["paddle-version"];
    const paddleVersion = Array.isArray(rawVersionHeader)
      ? (rawVersionHeader[0] ?? null)
      : (rawVersionHeader ?? null);

    let statusCode = 500;

    const recordAttempt = (code: number) => {
      statusCode = code;
      requestLog.push({
        method,
        path: pathname,
        query,
        paddleVersion,
        statusCode: code,
        timestamp: new Date().toISOString(),
      });
    };

    // 1. Refuse live Paddle API keys on every request.
    const bearer = extractBearerToken(req.headers["authorization"]);
    if (bearer && bearer.startsWith(PADDLE_LIVE_KEY_PREFIX)) {
      recordAttempt(
        sendJson(res, 403, {
          error: {
            type: "request_error",
            code: "forbidden",
            detail:
              "Refusing live Paddle API key (pdl_live_apikey_) against Chargeproof offline mock.",
            documentation_url: "https://developer.paddle.com/api-reference/overview",
          },
          meta: { request_id: makeRequestId() },
        }),
      );
      return;
    }

    // 2. Check Paddle-Version header mismatch against recording.apiVersion (warn, still serve).
    if (
      paddleVersion &&
      activeRecording &&
      paddleVersion.trim() !== activeRecording.apiVersion
    ) {
      addWarning(
        `Offline Paddle mock received Paddle-Version "${paddleVersion.trim()}", which differs from recording apiVersion "${activeRecording.apiVersion}".`,
      );
    }

    const snapshots: Record<string, SnapshotEntry> = activeRecording?.snapshots ?? {};

    if (method !== "GET") {
      recordAttempt(sendPaddleUnsupported(res, method, pathname));
      return;
    }

    // GET /subscriptions/:id
    const subGetMatch = /^\/subscriptions\/([^/]+)$/.exec(pathname);
    if (subGetMatch) {
      const id = safeDecodePathParam(subGetMatch[1]!);
      if (id === null) {
        recordAttempt(sendPaddleBadRequest(res, "Malformed URL encoding in subscription ID."));
        return;
      }
      const entry = Object.hasOwn(snapshots, id) ? snapshots[id] : undefined;
      if (!entry || entry.resource !== "subscription") {
        recordAttempt(sendPaddleNotFound(res, "subscription", id));
        return;
      }
      recordAttempt(sendPaddleItem(res, entry.data));
      return;
    }

    // GET /subscriptions
    if (pathname === "/subscriptions") {
      const idFilter = new Set(splitFilterValues(parsedUrl.searchParams, "id"));
      const customerFilter = new Set(splitFilterValues(parsedUrl.searchParams, "customer_id"));
      const statusFilter = new Set(splitFilterValues(parsedUrl.searchParams, "status"));
      const collectionMode = parsedUrl.searchParams.get("collection_mode")?.trim() || null;
      const priceFilter = new Set(splitFilterValues(parsedUrl.searchParams, "price_id"));

      const matches: Record<string, unknown>[] = [];
      for (const entry of Object.values(snapshots)) {
        if (entry.resource !== "subscription") continue;
        const data = entry.data;
        if (idFilter.size > 0 && !idFilter.has(String(data["id"] ?? ""))) continue;
        if (customerFilter.size > 0 && !customerFilter.has(String(data["customer_id"] ?? ""))) {
          continue;
        }
        if (statusFilter.size > 0 && !statusFilter.has(String(data["status"] ?? ""))) continue;
        if (collectionMode && String(data["collection_mode"] ?? "") !== collectionMode) continue;
        if (priceFilter.size > 0 && !subscriptionHasPriceId(data, priceFilter)) continue;
        matches.push(data);
      }

      const sorted = sortEntities(matches, parsedUrl.searchParams.get("order_by"));
      recordAttempt(
        sendPaddleList(
          res,
          sorted,
          boundUrl,
          pathname,
          parsePerPage(parsedUrl.searchParams),
          parsedUrl.searchParams.get("after"),
        ),
      );
      return;
    }

    // GET /transactions/:id
    const txnGetMatch = /^\/transactions\/([^/]+)$/.exec(pathname);
    if (txnGetMatch) {
      const id = safeDecodePathParam(txnGetMatch[1]!);
      if (id === null) {
        recordAttempt(sendPaddleBadRequest(res, "Malformed URL encoding in transaction ID."));
        return;
      }
      const entry = Object.hasOwn(snapshots, id) ? snapshots[id] : undefined;
      if (!entry || entry.resource !== "transaction") {
        recordAttempt(sendPaddleNotFound(res, "transaction", id));
        return;
      }
      recordAttempt(sendPaddleItem(res, entry.data));
      return;
    }

    // GET /transactions
    if (pathname === "/transactions") {
      const idFilter = new Set(splitFilterValues(parsedUrl.searchParams, "id"));
      const customerFilter = new Set(splitFilterValues(parsedUrl.searchParams, "customer_id"));
      const subscriptionFilter = new Set(
        splitFilterValues(parsedUrl.searchParams, "subscription_id"),
      );
      const statusFilter = new Set(splitFilterValues(parsedUrl.searchParams, "status"));
      const collectionMode = parsedUrl.searchParams.get("collection_mode")?.trim() || null;

      const matches: Record<string, unknown>[] = [];
      for (const entry of Object.values(snapshots)) {
        if (entry.resource !== "transaction") continue;
        const data = entry.data;
        if (idFilter.size > 0 && !idFilter.has(String(data["id"] ?? ""))) continue;
        if (customerFilter.size > 0 && !customerFilter.has(String(data["customer_id"] ?? ""))) {
          continue;
        }
        if (
          subscriptionFilter.size > 0 &&
          !subscriptionFilter.has(String(data["subscription_id"] ?? ""))
        ) {
          continue;
        }
        if (statusFilter.size > 0 && !statusFilter.has(String(data["status"] ?? ""))) continue;
        if (collectionMode && String(data["collection_mode"] ?? "") !== collectionMode) continue;
        matches.push(data);
      }

      const sorted = sortEntities(matches, parsedUrl.searchParams.get("order_by"));
      recordAttempt(
        sendPaddleList(
          res,
          sorted,
          boundUrl,
          pathname,
          parsePerPage(parsedUrl.searchParams),
          parsedUrl.searchParams.get("after"),
        ),
      );
      return;
    }

    // GET /customers/:id
    const customerGetMatch = /^\/customers\/([^/]+)$/.exec(pathname);
    if (customerGetMatch) {
      const id = safeDecodePathParam(customerGetMatch[1]!);
      if (id === null) {
        recordAttempt(sendPaddleBadRequest(res, "Malformed URL encoding in customer ID."));
        return;
      }
      const entry = Object.hasOwn(snapshots, id) ? snapshots[id] : undefined;
      if (!entry || entry.resource !== "customer") {
        recordAttempt(sendPaddleNotFound(res, "customer", id));
        return;
      }
      recordAttempt(sendPaddleItem(res, entry.data));
      return;
    }

    // Everything else explicitly returns 501 (never falls through silently).
    recordAttempt(sendPaddleUnsupported(res, method, pathname));
    void statusCode;
  };

  const server = http.createServer(handleRequest);

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const addr = server.address() as AddressInfo;
  boundPort = addr.port;
  boundUrl = `http://${host}:${boundPort}`;

  return {
    port: boundPort,
    host,
    url: boundUrl,
    setRecording(recording) {
      activeRecording = recording;
    },
    getRequestLog() {
      return [...requestLog];
    },
    clearRequestLog() {
      requestLog.length = 0;
    },
    getWarnings() {
      return [...warnings];
    },
    clearWarnings() {
      warnings.length = 0;
      seenWarnings.clear();
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}
