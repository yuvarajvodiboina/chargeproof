import type { RecordingEvent, SnapshotEntry } from "../../recording/schema.js";
import {
  formatPaddleApiError,
  PaddleHttpError,
  type PaddleApiClient,
} from "./http-client.js";

const PADDLE_ID_REGEX = /^(?:ctm|sub|txn|pro|pri|add|dsc)_[a-z0-9]+$/i;
const MAX_SNAPSHOT_OBJECTS = 200;

export function paddleResourceFromId(id: string): string | null {
  if (id.startsWith("ctm_")) return "customer";
  if (id.startsWith("sub_")) return "subscription";
  if (id.startsWith("txn_")) return "transaction";
  if (id.startsWith("pro_")) return "product";
  if (id.startsWith("pri_")) return "price";
  if (id.startsWith("add_")) return "address";
  if (id.startsWith("dsc_")) return "discount";
  return null;
}

/**
 * Recursively collects referenced Paddle entity IDs and tracks parent customer_id
 * for addresses (`add_...`) so `GET /customers/{customer_id}/addresses/{address_id}` can be fetched.
 */
export function collectPaddleIdsFromValue(
  value: unknown,
  ids: Set<string>,
  addressToCustomer: Map<string, string>,
): void {
  if (typeof value === "string") {
    if (PADDLE_ID_REGEX.test(value)) {
      ids.add(value);
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectPaddleIdsFromValue(item, ids, addressToCustomer);
    }
    return;
  }

  if (value && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const customerId = typeof rec["customer_id"] === "string" ? rec["customer_id"] : undefined;
    const addressId = typeof rec["address_id"] === "string" ? rec["address_id"] : undefined;
    if (customerId && addressId && addressId.startsWith("add_")) {
      addressToCustomer.set(addressId, customerId);
    }
    if (customerId && typeof rec["id"] === "string" && rec["id"].startsWith("add_")) {
      addressToCustomer.set(rec["id"], customerId);
    }

    for (const entry of Object.values(rec)) {
      collectPaddleIdsFromValue(entry, ids, addressToCustomer);
    }
  }
}

export interface CapturePaddleSnapshotsInput {
  paddle: Pick<
    PaddleApiClient,
    | "getCustomer"
    | "getSubscription"
    | "getTransaction"
    | "getProduct"
    | "getPrice"
    | "getDiscount"
    | "getAddress"
  >;
  events: readonly RecordingEvent[];
  seedIds?: Iterable<string>;
  addressCustomerMap?: ReadonlyMap<string, string>;
}

export interface CapturePaddleSnapshotsResult {
  snapshots: Record<string, SnapshotEntry>;
  warnings: string[];
}

/**
 * Walks all captured Paddle event payloads and seed IDs, retrieving each referenced
 * entity's final unexpanded state into a flat map keyed by Paddle ID.
 */
export async function capturePaddleFinalSnapshots(
  input: CapturePaddleSnapshotsInput,
): Promise<CapturePaddleSnapshotsResult> {
  const discovered = new Set<string>();
  const addressToCustomer = new Map<string, string>(input.addressCustomerMap ?? []);

  if (input.seedIds) {
    for (const id of input.seedIds) {
      if (PADDLE_ID_REGEX.test(id)) {
        discovered.add(id);
      }
    }
  }
  for (const event of input.events) {
    collectPaddleIdsFromValue(event.payload, discovered, addressToCustomer);
  }

  const queue: string[] = [...discovered];
  const visited = new Set<string>();
  const snapshots: Record<string, SnapshotEntry> = {};
  const warnings: string[] = [];

  while (queue.length > 0 && visited.size < MAX_SNAPSHOT_OBJECTS) {
    const id = queue.shift()!;
    if (visited.has(id)) {
      continue;
    }
    visited.add(id);

    const resource = paddleResourceFromId(id);
    if (!resource) {
      continue;
    }

    try {
      let data: Record<string, unknown> | null = null;

      if (resource === "customer") data = await input.paddle.getCustomer(id);
      else if (resource === "subscription") data = await input.paddle.getSubscription(id);
      else if (resource === "transaction") data = await input.paddle.getTransaction(id);
      else if (resource === "product") data = await input.paddle.getProduct(id);
      else if (resource === "price") data = await input.paddle.getPrice(id);
      else if (resource === "discount") data = await input.paddle.getDiscount(id);
      else if (resource === "address") {
        const customerId = addressToCustomer.get(id);
        if (!customerId) {
          continue;
        }
        data = await input.paddle.getAddress(customerId, id);
      }

      if (!data) {
        continue;
      }

      const plain = JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
      const nestedIds = new Set<string>();
      collectPaddleIdsFromValue(plain, nestedIds, addressToCustomer);
      for (const nestedId of nestedIds) {
        if (!visited.has(nestedId)) {
          queue.push(nestedId);
        }
      }

      snapshots[id] = { resource, data: plain };
    } catch (error) {
      if (error instanceof PaddleHttpError && error.statusCode === 404) {
        warnings.push(`Skipped snapshot for "${id}" (entity_not_found in Paddle Sandbox).`);
        continue;
      }
      warnings.push(`Could not snapshot "${id}": ${formatPaddleApiError(error)}`);
    }
  }

  return { snapshots, warnings };
}
