import type { RecordingEvent, StripeObjectSnapshot } from "./schema.js";
import { formatStripeApiError } from "./stripe-client.js";

const SNAPSHOT_ID_PATTERN =
  /^(?:cus|sub|si|in|pi|ch|price|prod|pm)_[A-Za-z0-9]+$/;

const EXPANDABLE_REF_FIELDS = new Set([
  "customer",
  "subscription",
  "invoice",
  "latest_invoice",
  "payment_intent",
  "charge",
  "latest_charge",
  "default_payment_method",
  "payment_method",
  "product",
]);

const MAX_SNAPSHOT_OBJECTS = 200;

export interface StripeRetrieveResource {
  retrieve(id: string): Promise<Record<string, unknown>>;
}

export interface StripeSnapshotClient {
  customers: StripeRetrieveResource;
  subscriptions: StripeRetrieveResource;
  subscriptionItems: StripeRetrieveResource;
  invoices: StripeRetrieveResource;
  paymentIntents: StripeRetrieveResource;
  charges: StripeRetrieveResource;
  prices: StripeRetrieveResource;
  products: StripeRetrieveResource;
  paymentMethods: StripeRetrieveResource;
}

/**
 * Recursively walks any event payload or Stripe object to collect all referenced Stripe IDs
 * across customer, subscription, subscription_item, invoice, payment_intent, charge, price,
 * product, and payment_method resources.
 */
export function collectStripeIdsFromValue(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (SNAPSHOT_ID_PATTERN.test(value)) {
      out.add(value);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectStripeIdsFromValue(item, out);
    }
    return;
  }

  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collectStripeIdsFromValue(entry, out);
    }
  }
}

function isExpandedStripeObject(value: unknown): value is { id: string; object: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return typeof rec["id"] === "string" && typeof rec["object"] === "string";
}

/**
 * Strips SDK-attached response metadata and ensures expandable single-object references
 * are stored unexpanded as string IDs so the offline mock can resolve `expand[]` on demand.
 */
export function normalizeUnexpandedSnapshot(
  raw: Record<string, unknown>,
): StripeObjectSnapshot {
  const clone = JSON.parse(JSON.stringify(raw)) as Record<string, unknown>;
  delete clone["lastResponse"];

  function collapse(node: unknown): unknown {
    if (Array.isArray(node)) {
      return node.map((item) => collapse(item));
    }
    if (!node || typeof node !== "object") {
      return node;
    }

    const input = node as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(input)) {
      if (EXPANDABLE_REF_FIELDS.has(key) && isExpandedStripeObject(val)) {
        output[key] = val.id;
      } else {
        output[key] = collapse(val);
      }
    }
    return output;
  }

  const collapsed = collapse(clone) as Record<string, unknown>;
  if (typeof collapsed["id"] !== "string" || typeof collapsed["object"] !== "string") {
    throw new Error(
      `Retrieved Stripe object is missing required "id" or "object" discriminator field.`,
    );
  }

  return collapsed as StripeObjectSnapshot;
}

async function retrieveById(
  stripe: StripeSnapshotClient,
  id: string,
): Promise<Record<string, unknown> | null> {
  if (id.startsWith("cus_")) {
    return stripe.customers.retrieve(id);
  }
  if (id.startsWith("sub_")) {
    return stripe.subscriptions.retrieve(id);
  }
  if (id.startsWith("si_")) {
    return stripe.subscriptionItems.retrieve(id);
  }
  if (id.startsWith("in_")) {
    return stripe.invoices.retrieve(id);
  }
  if (id.startsWith("pi_")) {
    return stripe.paymentIntents.retrieve(id);
  }
  if (id.startsWith("ch_")) {
    return stripe.charges.retrieve(id);
  }
  if (id.startsWith("price_")) {
    return stripe.prices.retrieve(id);
  }
  if (id.startsWith("prod_")) {
    return stripe.products.retrieve(id);
  }
  if (id.startsWith("pm_")) {
    return stripe.paymentMethods.retrieve(id);
  }
  return null;
}

export interface CaptureFinalSnapshotsInput {
  stripe: StripeSnapshotClient;
  events: readonly RecordingEvent[];
  seedIds?: Iterable<string>;
}

export interface CaptureFinalSnapshotsResult {
  snapshots: Record<string, StripeObjectSnapshot>;
  warnings: string[];
}

/**
 * Walks all captured events (and seed IDs) to discover every referenced Stripe object ID,
 * then retrieves each object's final unexpanded state into a single flat map keyed by object ID.
 */
export async function captureFinalSnapshots(
  input: CaptureFinalSnapshotsInput,
): Promise<CaptureFinalSnapshotsResult> {
  const discovered = new Set<string>();
  if (input.seedIds) {
    for (const id of input.seedIds) {
      if (SNAPSHOT_ID_PATTERN.test(id)) {
        discovered.add(id);
      }
    }
  }
  for (const event of input.events) {
    collectStripeIdsFromValue(event.data.object, discovered);
  }

  const queue: string[] = [...discovered];
  const visited = new Set<string>();
  const snapshots: Record<string, StripeObjectSnapshot> = {};
  const warnings: string[] = [];

  while (queue.length > 0 && visited.size < MAX_SNAPSHOT_OBJECTS) {
    const id = queue.shift()!;
    if (visited.has(id)) {
      continue;
    }
    visited.add(id);

    try {
      const retrieved = await retrieveById(input.stripe, id);
      if (!retrieved) {
        continue;
      }

      // Discover any newly referenced IDs from the retrieved object BEFORE collapsing references.
      const nestedIds = new Set<string>();
      collectStripeIdsFromValue(retrieved, nestedIds);
      for (const nestedId of nestedIds) {
        if (!visited.has(nestedId)) {
          queue.push(nestedId);
        }
      }

      const normalized = normalizeUnexpandedSnapshot(retrieved);
      snapshots[normalized.id] = normalized;
    } catch (error) {
      const err = error as { code?: string; statusCode?: number };
      if (err?.code === "resource_missing" || err?.statusCode === 404) {
        warnings.push(
          `Skipped snapshot for "${id}" (resource_missing in Stripe test mode).`,
        );
        continue;
      }
      warnings.push(`Could not snapshot "${id}": ${formatStripeApiError(error)}`);
    }
  }

  return { snapshots, warnings };
}
