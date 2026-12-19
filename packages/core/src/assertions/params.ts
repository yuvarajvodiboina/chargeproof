import type { AssertionExpect } from "../config/schema.js";
import type { RecordingV1 } from "../recording/schema.js";
import type { SqlDialect } from "./types.js";

const BLOCKED_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const MUSTACHE_EXACT_REGEX = /^\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}$/;
const MUSTACHE_INLINE_REGEX = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

export class MissingVariableError extends Error {
  readonly variablePath: string;
  readonly availablePaths: string[];

  constructor(variablePath: string, availablePaths: string[]) {
    const hint =
      availablePaths.length > 0
        ? ` Available variables: ${availablePaths.slice(0, 20).join(", ")}.`
        : " No recording variables are available.";
    super(`Unknown assertion variable "{{${variablePath}}}".${hint}`);
    this.name = "MissingVariableError";
    this.variablePath = variablePath;
    this.availablePaths = availablePaths;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectLeafPaths(
  obj: Record<string, unknown>,
  prefix = "",
  out: string[] = [],
): string[] {
  for (const [key, value] of Object.entries(obj)) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (isPlainRecord(value)) {
      collectLeafPaths(value, nextPath, out);
    } else if (value !== undefined) {
      out.push(nextPath);
    }
  }
  return out;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function firstStringInArray(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  for (const item of value) {
    if (typeof item === "string" && item.length > 0) {
      return item;
    }
  }
  return undefined;
}

/**
 * Builds a structured variable lookup context from a RecordingV1 so SQL assertions
 * can bind named variables like `{{customer.id}}`, `{{subscription.id}}`, or
 * `{{expected.subscriptionStatus}}` as real query parameters.
 */
export function buildRecordingVariableContext(
  recording: RecordingV1 | null,
): Record<string, unknown> {
  if (!recording) {
    return {};
  }

  const objects = recording.metadata.objects;
  const firstEvent = recording.events[0];
  const rawPayload = firstEvent?.payload ?? {};
  // Stripe nests object under payload.data.object; Paddle puts entity fields directly under payload.data.
  const rawData = isPlainRecord(rawPayload["data"]) ? rawPayload["data"] : {};
  const firstEventObj = isPlainRecord(rawData["object"]) ? rawData["object"] : rawData;

  const customerId =
    stringOrUndefined(objects["customerId"]) ??
    (isPlainRecord(objects["customer"]) ? stringOrUndefined(objects["customer"]["id"]) : undefined) ??
    stringOrUndefined(firstEventObj["customer_id"]) ??
    stringOrUndefined(firstEventObj["customer"]) ??
    (firstEventObj["object"] === "customer" ? stringOrUndefined(firstEventObj["id"]) : undefined);

  const subscriptionId =
    stringOrUndefined(objects["subscriptionId"]) ??
    (isPlainRecord(objects["subscription"])
      ? stringOrUndefined(objects["subscription"]["id"])
      : undefined) ??
    stringOrUndefined(firstEventObj["subscription_id"]) ??
    stringOrUndefined(firstEventObj["subscription"]) ??
    (firstEventObj["object"] === "subscription" ||
    (typeof firstEventObj["id"] === "string" && firstEventObj["id"].startsWith("sub_"))
      ? stringOrUndefined(firstEventObj["id"])
      : undefined);

  const transactionId =
    stringOrUndefined(objects["transactionId"]) ??
    (typeof firstEventObj["id"] === "string" && firstEventObj["id"].startsWith("txn_")
      ? firstEventObj["id"]
      : undefined);

  const invoiceId =
    stringOrUndefined(objects["invoiceId"]) ??
    firstStringInArray(objects["invoiceIds"]) ??
    (firstEventObj["object"] === "invoice" ? stringOrUndefined(firstEventObj["id"]) : undefined);

  const priceId =
    stringOrUndefined(objects["priceId"]) ??
    (isPlainRecord(objects["price"]) ? stringOrUndefined(objects["price"]["id"]) : undefined);

  const productId =
    stringOrUndefined(objects["productId"]) ??
    (isPlainRecord(objects["product"]) ? stringOrUndefined(objects["product"]["id"]) : undefined);

  const context: Record<string, unknown> = {
    ...objects,
    objects,
    expected: recording.metadata.expectedFinalState,
    snapshots: recording.snapshots,
    recording: {
      provider: recording.provider,
      scenario: recording.scenario,
      objects,
      expectedFinalState: recording.metadata.expectedFinalState,
      snapshots: recording.snapshots,
    },
  };

  if (customerId) {
    const existing = isPlainRecord(context["customer"]) ? context["customer"] : {};
    context["customer"] = { ...existing, id: customerId };
  }
  if (subscriptionId) {
    const existing = isPlainRecord(context["subscription"]) ? context["subscription"] : {};
    context["subscription"] = { ...existing, id: subscriptionId };
  }
  if (transactionId) {
    const existing = isPlainRecord(context["transaction"]) ? context["transaction"] : {};
    context["transaction"] = { ...existing, id: transactionId };
  }
  if (invoiceId) {
    const existing = isPlainRecord(context["invoice"]) ? context["invoice"] : {};
    context["invoice"] = { ...existing, id: invoiceId };
  }
  if (priceId) {
    const existing = isPlainRecord(context["price"]) ? context["price"] : {};
    context["price"] = { ...existing, id: priceId };
  }
  if (productId) {
    const existing = isPlainRecord(context["product"]) ? context["product"] : {};
    context["product"] = { ...existing, id: productId };
  }
  if (firstEvent) {
    context["event"] = {
      id: firstEvent.id,
      type: firstEvent.type,
      occurredAt: firstEvent.occurredAt,
    };
  }

  // Convenience aliases for two-subscription dunning recordings (Paddle & Stripe).
  const pastDueCustomerId =
    stringOrUndefined(objects["customerAId"]) ?? stringOrUndefined(objects["pastDueCustomerId"]);
  if (pastDueCustomerId) {
    context["pastDueCustomer"] = { id: pastDueCustomerId };
    context["customerA"] = { id: pastDueCustomerId };
  }
  const canceledCustomerId =
    stringOrUndefined(objects["customerBId"]) ?? stringOrUndefined(objects["canceledCustomerId"]);
  if (canceledCustomerId) {
    context["canceledCustomer"] = { id: canceledCustomerId };
    context["customerB"] = { id: canceledCustomerId };
  }
  const pastDueSubscriptionId =
    stringOrUndefined(objects["subscriptionAId"]) ??
    stringOrUndefined(objects["pastDueSubscriptionId"]);
  if (pastDueSubscriptionId) {
    context["pastDueSubscription"] = { id: pastDueSubscriptionId };
    context["subscriptionA"] = { id: pastDueSubscriptionId };
  }
  const canceledSubscriptionId =
    stringOrUndefined(objects["subscriptionBId"]) ??
    stringOrUndefined(objects["canceledSubscriptionId"]);
  if (canceledSubscriptionId) {
    context["canceledSubscription"] = { id: canceledSubscriptionId };
    context["subscriptionB"] = { id: canceledSubscriptionId };
  }

  return context;
}

export function resolveVariablePath(
  context: Record<string, unknown>,
  variablePath: string,
): unknown {
  const segments = variablePath.split(".").filter((s) => s.length > 0);
  if (segments.length === 0) {
    throw new MissingVariableError(variablePath, collectLeafPaths(context));
  }

  let current: unknown = context;
  for (const segment of segments) {
    if (BLOCKED_PATH_SEGMENTS.has(segment)) {
      throw new Error(`Disallowed variable path segment "${segment}" in "{{${variablePath}}}".`);
    }
    if (!isPlainRecord(current) || !(segment in current)) {
      throw new MissingVariableError(variablePath, collectLeafPaths(context));
    }
    current = current[segment];
  }

  if (current === undefined) {
    throw new MissingVariableError(variablePath, collectLeafPaths(context));
  }

  return current;
}

function resolveTemplateValue(
  value: unknown,
  context: Record<string, unknown>,
): unknown {
  if (typeof value === "string") {
    const exactMatch = MUSTACHE_EXACT_REGEX.exec(value);
    if (exactMatch) {
      return resolveVariablePath(context, exactMatch[1]!);
    }
    if (value.includes("{{")) {
      return value.replace(MUSTACHE_INLINE_REGEX, (_match, varPath: string) => {
        const resolved = resolveVariablePath(context, varPath);
        return String(resolved);
      });
    }
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateValue(item, context));
  }

  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = resolveTemplateValue(v, context);
    }
    return out;
  }

  return value;
}

export function resolveExpectValue(
  expect: AssertionExpect,
  context: Record<string, unknown>,
): AssertionExpect {
  return resolveTemplateValue(expect, context) as AssertionExpect;
}

export interface CompileQueryInput {
  query: string;
  params?: readonly unknown[];
  context: Record<string, unknown>;
  dialect: SqlDialect;
}

export interface CompiledQuery {
  sql: string;
  boundParams: unknown[];
}

/**
 * Compiles an assertion SQL query by replacing named variables (`{{customer.id}}`)
 * or positional parameters (`$1`, `$2`) with real driver parameter placeholders
 * (`?` for SQLite, `$1..$N` for Postgres). Variable values are NEVER interpolated
 * into the SQL string, preventing SQL injection completely.
 */
export function compileParameterizedQuery(input: CompileQueryInput): CompiledQuery {
  const { query, context, dialect } = input;
  const resolvedExplicitParams = (input.params ?? []).map((p) =>
    resolveTemplateValue(p, context),
  );

  let out = "";
  const boundParams: unknown[] = [];
  let sawNamedPlaceholder = false;
  let sawPositionalPlaceholder = false;

  const DOLLAR_QUOTE_OPEN_REGEX = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

  let i = 0;
  while (i < query.length) {
    const ch = query[i]!;
    const next = query[i + 1];
    const prev = i > 0 ? query[i - 1] : undefined;

    // PostgreSQL C-style escape string literal: E'...' or e'...' (handles \' and '' escapes).
    if (
      (ch === "E" || ch === "e") &&
      next === "'" &&
      (prev === undefined || !/[A-Za-z0-9_$]/.test(prev))
    ) {
      out += ch + "'";
      i += 2;
      while (i < query.length) {
        const inner = query[i]!;
        out += inner;
        i++;
        if (inner === "\\") {
          if (i < query.length) {
            out += query[i]!;
            i++;
          }
          continue;
        }
        if (inner === "'") {
          if (query[i] === "'") {
            out += "'";
            i++;
            continue;
          }
          break;
        }
      }
      continue;
    }

    // Single-quoted SQL string literal (respecting '' escapes).
    if (ch === "'") {
      out += ch;
      i++;
      while (i < query.length) {
        const inner = query[i]!;
        out += inner;
        i++;
        if (inner === "'") {
          if (query[i] === "'") {
            out += "'";
            i++;
            continue;
          }
          break;
        }
      }
      continue;
    }

    // Double-quoted SQL identifier (respecting "" escapes).
    if (ch === '"') {
      out += ch;
      i++;
      while (i < query.length) {
        const inner = query[i]!;
        out += inner;
        i++;
        if (inner === '"') {
          if (query[i] === '"') {
            out += '"';
            i++;
            continue;
          }
          break;
        }
      }
      continue;
    }

    // Single-line SQL comment: -- ... \n
    if (ch === "-" && next === "-") {
      while (i < query.length && query[i] !== "\n") {
        out += query[i]!;
        i++;
      }
      continue;
    }

    // Block SQL comment: /* ... */ (supports PostgreSQL nested block comments).
    if (ch === "/" && next === "*") {
      out += "/*";
      i += 2;
      let depth = 1;
      while (i < query.length && depth > 0) {
        if (query[i] === "/" && query[i + 1] === "*") {
          out += "/*";
          i += 2;
          depth++;
          continue;
        }
        if (query[i] === "*" && query[i + 1] === "/") {
          out += "*/";
          i += 2;
          depth--;
          continue;
        }
        out += query[i]!;
        i++;
      }
      continue;
    }

    // PostgreSQL dollar-quoted string literal: $$...$$ or $tag$...$tag$.
    // Positional params ($1, $2) start with a digit so they never match DOLLAR_QUOTE_OPEN_REGEX.
    // Guard `prev` so Postgres identifiers containing `$tag$` are not misparsed as dollar-quotes.
    if (ch === "$" && (prev === undefined || !/[A-Za-z0-9_$]/.test(prev))) {
      const tagMatch = DOLLAR_QUOTE_OPEN_REGEX.exec(query.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const closeIndex = query.indexOf(tag, i + tag.length);
        if (closeIndex === -1) {
          out += query.slice(i);
          i = query.length;
        } else {
          out += query.slice(i, closeIndex + tag.length);
          i = closeIndex + tag.length;
        }
        continue;
      }
    }

    // Named variable placeholder: {{customer.id}}
    if (ch === "{" && next === "{") {
      const closeIndex = query.indexOf("}}", i + 2);
      if (closeIndex !== -1) {
        const innerPath = query.slice(i + 2, closeIndex).trim();
        if (!/^[A-Za-z0-9_.-]+$/.test(innerPath)) {
          throw new Error(
            `Invalid variable placeholder "{{${innerPath}}}" in SQL assertion query.`,
          );
        }

        sawNamedPlaceholder = true;
        if (resolvedExplicitParams.length > 0) {
          throw new Error(
            "Do not mix inline {{variable}} placeholders with an explicit `params` array in the same assertion query.",
          );
        }

        const value = resolveVariablePath(context, innerPath);
        boundParams.push(value);
        out += dialect === "postgres" ? `$${boundParams.length}` : "?";
        i = closeIndex + 2;
        continue;
      }
    }

    // PostgreSQL-style positional placeholder: $1, $2, ...
    if (ch === "$" && next !== undefined && next >= "1" && next <= "9") {
      let end = i + 1;
      while (end < query.length && query[end]! >= "0" && query[end]! <= "9") {
        end++;
      }
      const paramIndex = Number.parseInt(query.slice(i + 1, end), 10);
      sawPositionalPlaceholder = true;

      if (sawNamedPlaceholder) {
        throw new Error(
          "Do not mix inline {{variable}} placeholders with positional $1/$2 placeholders in the same query.",
        );
      }

      if (paramIndex < 1 || paramIndex > resolvedExplicitParams.length) {
        throw new Error(
          `SQL placeholder $${paramIndex} has no matching entry in assertion params (length ${resolvedExplicitParams.length}).`,
        );
      }

      if (dialect === "sqlite") {
        boundParams.push(resolvedExplicitParams[paramIndex - 1]);
        out += "?";
      } else {
        out += `$${paramIndex}`;
      }
      i = end;
      continue;
    }

    out += ch;
    i++;
  }

  if (sawPositionalPlaceholder && dialect === "postgres") {
    return {
      sql: out,
      boundParams: resolvedExplicitParams,
    };
  }

  if (!sawNamedPlaceholder && !sawPositionalPlaceholder && resolvedExplicitParams.length > 0) {
    // Support SQLite queries that directly wrote `?` with explicit params.
    return {
      sql: out,
      boundParams: resolvedExplicitParams,
    };
  }

  return {
    sql: out,
    boundParams,
  };
}
