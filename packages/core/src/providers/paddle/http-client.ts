import { CHARGEPROOF_VERSION } from "../../types.js";
import { PADDLE_SANDBOX_BASE_URL, PINNED_PADDLE_API_VERSION } from "./constants.js";
import { assertSafePaddleKey } from "./guard.js";

export interface PaddleRawEntity {
  id: string;
  [key: string]: unknown;
}

export interface PaddleRawEvent {
  event_id: string;
  event_type: string;
  occurred_at: string;
  notification_id?: string | null;
  data: Record<string, unknown>;
}

export interface PaddleRawSimulationRunEvent {
  id: string;
  status: string;
  event_type: string;
  payload?: unknown;
  request?: { body: string } | null;
  response?: { status_code?: number; body?: string } | null;
  created_at?: string;
}

export interface PaddleApiErrorBody {
  error?: {
    type?: string;
    code?: string;
    detail?: string;
    documentation_url?: string;
    errors?: Array<{ field?: string; message?: string }>;
  };
}

export class PaddleHttpError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly detail?: string;
  readonly fieldErrors?: Array<{ field?: string; message?: string }>;

  constructor(statusCode: number, body: PaddleApiErrorBody | string) {
    const parsed = typeof body === "string" ? undefined : body.error;
    const fieldSummary =
      parsed?.errors && parsed.errors.length > 0
        ? ` (${parsed.errors.map((e) => `${e.field ?? "field"}: ${e.message ?? "invalid"}`).join("; ")})`
        : "";
    const detail = parsed?.detail ?? (typeof body === "string" ? body : `HTTP ${statusCode}`);
    const codePart = parsed?.code ? ` [${parsed.code}]` : "";
    super(`Paddle API error (HTTP ${statusCode})${codePart}: ${detail}${fieldSummary}`);
    this.name = "PaddleHttpError";
    this.statusCode = statusCode;
    this.code = parsed?.code;
    this.detail = detail;
    this.fieldErrors = parsed?.errors;
  }
}

export function formatPaddleApiError(error: unknown): string {
  if (error instanceof PaddleHttpError) {
    if (error.statusCode === 401) {
      return `${error.message}\nHint: Verify PADDLE_SANDBOX_API_KEY is an active Paddle Sandbox API key (pdl_sdbx_apikey_...).`;
    }
    if (error.statusCode === 403) {
      return `${error.message}\nHint: Ensure your Paddle Sandbox API key has read/write permissions for products, prices, customers, addresses, transactions, subscriptions, events, notification settings, and simulations.`;
    }
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/**
 * Structural Paddle Sandbox API client interface returning raw snake_case Paddle JSON
 * (so recorded events and unexpanded snapshots preserve exact Paddle wire payloads).
 */
export interface PaddleApiClient {
  createProduct(body: Record<string, unknown>): Promise<PaddleRawEntity>;
  createPrice(body: Record<string, unknown>): Promise<PaddleRawEntity>;
  createCustomer(body: Record<string, unknown>): Promise<PaddleRawEntity>;
  createAddress(customerId: string, body: Record<string, unknown>): Promise<PaddleRawEntity>;
  createTransaction(body: Record<string, unknown>): Promise<PaddleRawEntity>;
  updateTransaction(transactionId: string, body: Record<string, unknown>): Promise<PaddleRawEntity>;
  getSubscription(subscriptionId: string): Promise<PaddleRawEntity>;
  listSubscriptions(params?: { customer_id?: string; status?: string }): Promise<PaddleRawEntity[]>;
  updateSubscription(subscriptionId: string, body: Record<string, unknown>): Promise<PaddleRawEntity>;
  cancelSubscription(subscriptionId: string, body: { effective_from: "immediately" | "next_billing_period" }): Promise<PaddleRawEntity>;
  getTransaction(transactionId: string): Promise<PaddleRawEntity>;
  getCustomer(customerId: string): Promise<PaddleRawEntity>;
  getAddress(customerId: string, addressId: string): Promise<PaddleRawEntity>;
  getProduct(productId: string): Promise<PaddleRawEntity>;
  getPrice(priceId: string): Promise<PaddleRawEntity>;
  getDiscount(discountId: string): Promise<PaddleRawEntity>;
  listEvents(params: {
    from?: string;
    to?: string;
    event_type?: string;
    filter?: string;
    per_page?: number;
    order_by?: string;
  }): AsyncIterable<PaddleRawEvent>;
  createNotificationSetting(body: Record<string, unknown>): Promise<PaddleRawEntity>;
  deleteNotificationSetting(notificationSettingId: string): Promise<void>;
  listNotificationSettings(): Promise<PaddleRawEntity[]>;
  createSimulation(body: Record<string, unknown>): Promise<PaddleRawEntity>;
  createSimulationRun(simulationId: string): Promise<PaddleRawEntity>;
  getSimulationRun(simulationId: string, runId: string): Promise<PaddleRawEntity>;
  listSimulationRunEvents(
    simulationId: string,
    runId: string,
  ): Promise<PaddleRawSimulationRunEvent[]>;
  getSimulationRunEvent?(
    simulationId: string,
    runId: string,
    eventId: string,
  ): Promise<PaddleRawSimulationRunEvent>;
}

const MAX_RETRIES = 3;
const MAX_PAGINATION_PAGES = 100;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class PaddleSandboxClient implements PaddleApiClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly baseOrigin: string;
  private readonly fetchFn: typeof fetch;

  constructor(
    apiKey: string | undefined,
    options?: { baseUrl?: string; fetchImpl?: typeof fetch },
  ) {
    this.apiKey = assertSafePaddleKey(apiKey);
    this.baseUrl = (options?.baseUrl ?? PADDLE_SANDBOX_BASE_URL).replace(/\/+$/, "");
    this.baseOrigin = new URL(this.baseUrl).origin;
    this.fetchFn = options?.fetchImpl ?? fetch;
  }

  private resolveSameOriginUrl(pathOrUrl: string): string {
    if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
      const parsed = new URL(pathOrUrl);
      if (parsed.origin !== this.baseOrigin) {
        throw new Error(
          `Refusing to follow cross-origin Paddle pagination URL "${parsed.origin}" (expected "${this.baseOrigin}").`,
        );
      }
      return parsed.toString();
    }
    return `${this.baseUrl}${pathOrUrl}`;
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    pathOrUrl: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const url = this.resolveSameOriginUrl(pathOrUrl);
    // Only retry idempotent methods automatically to avoid duplicating POST/PATCH mutations on 502/timeout.
    const canRetry = method === "GET" || method === "DELETE";

    let lastError: unknown;
    for (let attempt = 0; attempt <= (canRetry ? MAX_RETRIES : 0); attempt++) {
      try {
        const res = await this.fetchFn(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Paddle-Version": PINNED_PADDLE_API_VERSION,
            "Content-Type": "application/json",
            "User-Agent": `chargeproof-paddle-client/${CHARGEPROOF_VERSION}`,
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });

        const text = await res.text();
        if (res.status === 204 || text.trim() === "") {
          if (res.ok) {
            return undefined as T;
          }
          throw new PaddleHttpError(res.status, `HTTP ${res.status}`);
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          if (res.ok) {
            return text as T;
          }
          throw new PaddleHttpError(res.status, text);
        }

        if (!res.ok) {
          const httpErr = new PaddleHttpError(res.status, parsed as PaddleApiErrorBody);
          if (canRetry && (res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
            const retryAfter = Number(res.headers.get("retry-after") ?? "0");
            const delayMs = retryAfter > 0 ? retryAfter * 1000 : 300 * 2 ** attempt;
            await sleep(delayMs);
            lastError = httpErr;
            continue;
          }
          throw httpErr;
        }

        return parsed as T;
      } catch (error) {
        if (error instanceof PaddleHttpError) {
          throw error;
        }
        lastError = error;
        if (canRetry && attempt < MAX_RETRIES) {
          await sleep(300 * 2 ** attempt);
          continue;
        }
        throw error;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  private async requestAllPages<T>(initialPath: string): Promise<T[]> {
    const items: T[] = [];
    const seenUrls = new Set<string>();
    let nextUrl: string | undefined = initialPath;
    let pages = 0;
    while (nextUrl) {
      const resolvedUrl = this.resolveSameOriginUrl(nextUrl);
      if (seenUrls.has(resolvedUrl)) {
        throw new Error(`Paddle pagination loop detected at URL "${resolvedUrl}".`);
      }
      if (++pages > MAX_PAGINATION_PAGES) {
        throw new Error(`Paddle pagination exceeded max page limit (${MAX_PAGINATION_PAGES}).`);
      }
      seenUrls.add(resolvedUrl);

      const page: {
        data: T[];
        meta?: { pagination?: { has_more?: boolean; next?: string } };
      } = await this.requestJson("GET", resolvedUrl);
      if (Array.isArray(page.data)) {
        items.push(...page.data);
      }
      if (page.meta?.pagination?.has_more && page.meta.pagination.next) {
        nextUrl = page.meta.pagination.next;
      } else {
        nextUrl = undefined;
      }
    }
    return items;
  }

  private async requestData<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    pathOrUrl: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const json = await this.requestJson<{ data: T }>(method, pathOrUrl, body);
    return json.data;
  }

  createProduct(body: Record<string, unknown>): Promise<PaddleRawEntity> {
    return this.requestData("POST", "/products", body);
  }

  createPrice(body: Record<string, unknown>): Promise<PaddleRawEntity> {
    return this.requestData("POST", "/prices", body);
  }

  createCustomer(body: Record<string, unknown>): Promise<PaddleRawEntity> {
    return this.requestData("POST", "/customers", body);
  }

  createAddress(customerId: string, body: Record<string, unknown>): Promise<PaddleRawEntity> {
    return this.requestData("POST", `/customers/${encodeURIComponent(customerId)}/addresses`, body);
  }

  createTransaction(body: Record<string, unknown>): Promise<PaddleRawEntity> {
    return this.requestData("POST", "/transactions", body);
  }

  updateTransaction(
    transactionId: string,
    body: Record<string, unknown>,
  ): Promise<PaddleRawEntity> {
    return this.requestData("PATCH", `/transactions/${encodeURIComponent(transactionId)}`, body);
  }

  getSubscription(subscriptionId: string): Promise<PaddleRawEntity> {
    return this.requestData("GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
  }

  async listSubscriptions(params?: {
    customer_id?: string;
    status?: string;
  }): Promise<PaddleRawEntity[]> {
    const qs = new URLSearchParams();
    if (params?.customer_id) qs.set("customer_id", params.customer_id);
    if (params?.status) qs.set("status", params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return this.requestAllPages(`/subscriptions${suffix}`);
  }

  updateSubscription(
    subscriptionId: string,
    body: Record<string, unknown>,
  ): Promise<PaddleRawEntity> {
    return this.requestData("PATCH", `/subscriptions/${encodeURIComponent(subscriptionId)}`, body);
  }

  cancelSubscription(
    subscriptionId: string,
    body: { effective_from: "immediately" | "next_billing_period" },
  ): Promise<PaddleRawEntity> {
    return this.requestData(
      "POST",
      `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
      body,
    );
  }

  getTransaction(transactionId: string): Promise<PaddleRawEntity> {
    return this.requestData("GET", `/transactions/${encodeURIComponent(transactionId)}`);
  }

  getCustomer(customerId: string): Promise<PaddleRawEntity> {
    return this.requestData("GET", `/customers/${encodeURIComponent(customerId)}`);
  }

  getAddress(customerId: string, addressId: string): Promise<PaddleRawEntity> {
    return this.requestData(
      "GET",
      `/customers/${encodeURIComponent(customerId)}/addresses/${encodeURIComponent(addressId)}`,
    );
  }

  getProduct(productId: string): Promise<PaddleRawEntity> {
    return this.requestData("GET", `/products/${encodeURIComponent(productId)}`);
  }

  getPrice(priceId: string): Promise<PaddleRawEntity> {
    return this.requestData("GET", `/prices/${encodeURIComponent(priceId)}`);
  }

  getDiscount(discountId: string): Promise<PaddleRawEntity> {
    return this.requestData("GET", `/discounts/${encodeURIComponent(discountId)}`);
  }

  listEvents(params: {
    from?: string;
    to?: string;
    event_type?: string;
    filter?: string;
    per_page?: number;
    order_by?: string;
  }): AsyncIterable<PaddleRawEvent> {
    const qs = new URLSearchParams();
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.event_type) qs.set("event_type", params.event_type);
    if (params.filter) qs.set("filter", params.filter);
    if (params.per_page) qs.set("per_page", String(params.per_page));
    if (params.order_by) qs.set("order_by", params.order_by);
    const initialPath = `/events${qs.toString() ? `?${qs.toString()}` : ""}`;
    const self = this;

    return {
      async *[Symbol.asyncIterator]() {
        const seenUrls = new Set<string>();
        let nextUrl: string | undefined = initialPath;
        let pages = 0;
        while (nextUrl) {
          const resolvedUrl = self.resolveSameOriginUrl(nextUrl);
          if (seenUrls.has(resolvedUrl)) {
            throw new Error(`Paddle events pagination loop detected at URL "${resolvedUrl}".`);
          }
          if (++pages > MAX_PAGINATION_PAGES) {
            throw new Error(
              `Paddle events pagination exceeded max page limit (${MAX_PAGINATION_PAGES}).`,
            );
          }
          seenUrls.add(resolvedUrl);

          const page: {
            data: PaddleRawEvent[];
            meta?: { pagination?: { has_more?: boolean; next?: string } };
          } = await self.requestJson("GET", resolvedUrl);

          for (const item of page.data ?? []) {
            yield item;
          }

          if (page.meta?.pagination?.has_more && page.meta.pagination.next) {
            nextUrl = page.meta.pagination.next;
          } else {
            nextUrl = undefined;
          }
        }
      },
    };
  }

  createNotificationSetting(body: Record<string, unknown>): Promise<PaddleRawEntity> {
    return this.requestData("POST", "/notification-settings", body);
  }

  async deleteNotificationSetting(notificationSettingId: string): Promise<void> {
    await this.requestJson(
      "DELETE",
      `/notification-settings/${encodeURIComponent(notificationSettingId)}`,
    );
  }

  listNotificationSettings(): Promise<PaddleRawEntity[]> {
    return this.requestAllPages("/notification-settings");
  }

  createSimulation(body: Record<string, unknown>): Promise<PaddleRawEntity> {
    return this.requestData("POST", "/simulations", body);
  }

  createSimulationRun(simulationId: string): Promise<PaddleRawEntity> {
    return this.requestData(
      "POST",
      `/simulations/${encodeURIComponent(simulationId)}/runs`,
    );
  }

  getSimulationRun(simulationId: string, runId: string): Promise<PaddleRawEntity> {
    return this.requestData(
      "GET",
      `/simulations/${encodeURIComponent(simulationId)}/runs/${encodeURIComponent(runId)}`,
    );
  }

  listSimulationRunEvents(
    simulationId: string,
    runId: string,
  ): Promise<PaddleRawSimulationRunEvent[]> {
    return this.requestData(
      "GET",
      `/simulations/${encodeURIComponent(simulationId)}/runs/${encodeURIComponent(runId)}/events?per_page=200`,
    );
  }

  getSimulationRunEvent(
    simulationId: string,
    runId: string,
    eventId: string,
  ): Promise<PaddleRawSimulationRunEvent> {
    return this.requestData(
      "GET",
      `/simulations/${encodeURIComponent(simulationId)}/runs/${encodeURIComponent(runId)}/events/${encodeURIComponent(eventId)}`,
    );
  }
}
