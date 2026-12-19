import type { RecordingV1 } from "./schema.js";

const PROVIDER_ID_PATTERN =
  /^(pri|pro|ctm|sub|txn|add|pay|ntfsim|ntfsimevt|ntfsimntf|evt|cus|prod|price|pi|in|ch|pm|si|sub_sched)_/;

const GENERIC_OBJECT_KEYS: Record<string, string> = {
  customerId: "customer",
  subscriptionId: "subscription",
  transactionId: "transaction",
  productId: "product",
  addressId: "address",
  priceId: "price",
  invoiceId: "invoice",
  paymentIntentId: "paymentIntent",
};

const SPECIFIC_OBJECT_KEYS: Record<string, string> = {
  starterPriceId: "starter",
  proPriceId: "pro",
  subscriptionAId: "subscriptionA",
  subscriptionBId: "subscriptionB",
  customerAId: "customerA",
  customerBId: "customerB",
};

const LEGACY_DUPLICATE_ROLE_KEYS = new Set([
  "pastDueSubscriptionId",
  "pastDueCustomerId",
  "canceledSubscriptionId",
  "canceledCustomerId",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deriveRoleLabelFromObjectKey(key: string): string | null {
  if (key in SPECIFIC_OBJECT_KEYS) {
    return SPECIFIC_OBJECT_KEYS[key]!;
  }
  if (key in GENERIC_OBJECT_KEYS || LEGACY_DUPLICATE_ROLE_KEYS.has(key)) {
    return null;
  }
  const match =
    /^([a-z][a-zA-Z0-9]*)(Price|Product|Subscription|Customer|Transaction|Invoice|Address)Id$/.exec(
      key,
    );
  if (!match) {
    return null;
  }
  const role = match[1]!;
  const entity = match[2]!;
  if (entity === "Price") {
    return role;
  }
  return `${role}${entity}`;
}

function extractSnapshotLabel(resource: string, data: Record<string, unknown>): string | null {
  if (resource !== "price" && resource !== "product") {
    return null;
  }

  const customData = isPlainRecord(data["custom_data"]) ? data["custom_data"] : null;
  const metadata = isPlainRecord(data["metadata"]) ? data["metadata"] : null;

  const tier =
    (typeof customData?.["tier"] === "string" && customData["tier"].trim()) ||
    (typeof metadata?.["tier"] === "string" && metadata["tier"].trim()) ||
    null;
  if (tier) {
    return tier;
  }

  if (resource === "price") {
    const rawDesc =
      (typeof data["description"] === "string" && data["description"].trim()) ||
      (typeof data["name"] === "string" && data["name"].trim()) ||
      (typeof data["nickname"] === "string" && data["nickname"].trim()) ||
      null;
    if (rawDesc) {
      const stripped = rawDesc.replace(/^Chargeproof\s+/i, "").trim();
      return stripped || rawDesc;
    }
  }

  return null;
}

/**
 * Builds a deterministic map of provider entity ID -> concise human-readable label
 * from a recording's `metadata.objects` and `snapshots` (e.g. `pri_01ma... -> "pro"`).
 */
export function buildRecordingIdLabels(
  recording: RecordingV1 | null | undefined,
): Record<string, string> {
  if (!recording) {
    return {};
  }

  const labels: Record<string, string> = {};
  const objects = recording.metadata?.objects ?? {};

  // 1. Specific named role keys first (e.g. starterPriceId -> "starter", proPriceId -> "pro").
  for (const [key, value] of Object.entries(objects)) {
    if (typeof value !== "string" || !PROVIDER_ID_PATTERN.test(value)) {
      continue;
    }
    const label = deriveRoleLabelFromObjectKey(key);
    if (label && !(value in labels)) {
      labels[value] = label;
    }
  }

  // 2. Snapshot tier / price description metadata fills in any remaining unlabeled IDs.
  const snapshots = recording.snapshots ?? {};
  for (const [id, entry] of Object.entries(snapshots)) {
    if (id in labels || !PROVIDER_ID_PATTERN.test(id) || !isPlainRecord(entry?.data)) {
      continue;
    }
    const snapshotLabel = extractSnapshotLabel(entry.resource, entry.data);
    if (snapshotLabel) {
      labels[id] = snapshotLabel;
    }
  }

  // 3. Generic single-entity keys as fallback for remaining IDs.
  for (const [key, value] of Object.entries(objects)) {
    if (typeof value !== "string" || !PROVIDER_ID_PATTERN.test(value) || value in labels) {
      continue;
    }
    const genericLabel = GENERIC_OBJECT_KEYS[key];
    if (genericLabel) {
      labels[value] = genericLabel;
    }
  }

  return labels;
}

/**
 * Recursively formats any string matching an ID in `idLabels` as `<label> (<id>)`,
 * e.g. `pro (pri_01ma53f7g8p5g64w5zs6j4r1yy)`. Returns `value` unchanged when no labels exist.
 */
export function annotateIdsInValue(
  value: unknown,
  idLabels?: Readonly<Record<string, string>>,
): unknown {
  if (!idLabels || Object.keys(idLabels).length === 0) {
    return value;
  }

  if (typeof value === "string") {
    if (Object.hasOwn(idLabels, value)) {
      return `${idLabels[value]} (${value})`;
    }
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => annotateIdsInValue(item, idLabels));
  }

  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = annotateIdsInValue(v, idLabels);
    }
    return out;
  }

  return value;
}
