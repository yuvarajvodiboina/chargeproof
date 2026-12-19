import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Subscription state keyed strictly by Paddle subscription ID (`sub_...`), NOT customer ID,
 * so a single customer can hold multiple subscriptions in independent states.
 */
export const subscriptions = sqliteTable("subscriptions", {
  id: text("id").primaryKey(),
  customerId: text("customer_id").notNull(),
  status: text("status").notNull(),
  priceId: text("price_id").notNull(),
  hasAccess: integer("has_access").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * Append-only ledger of billing credits granted per paid/billed transaction.
 * Without event-level idempotency (`processed_events`), duplicate webhook deliveries
 * insert duplicate credit rows.
 */
export const credits = sqliteTable("credits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  customerId: text("customer_id").notNull(),
  transactionId: text("transaction_id").notNull(),
  subscriptionId: text("subscription_id"),
  amount: integer("amount").notNull().default(1),
  eventId: text("event_id").notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * Unique ledger guard ensuring a given Paddle transaction (`txn_...`) can grant
 * credits at most once in the fixed handler, even across lease reclaims or retries.
 * Kept separate from `credits` so `/api/webhooks/buggy` can still demonstrate
 * duplicate credit rows against the shared `credits` table.
 */
export const creditGrants = sqliteTable("credit_grants", {
  transactionId: text("transaction_id").primaryKey(),
  eventId: text("event_id").notNull(),
  createdAt: text("created_at").notNull(),
});

/**
 * Deduplication and lease table enforcing at-most-once concurrent webhook processing
 * via a PRIMARY KEY (UNIQUE constraint) on `event_id`. Crashed `pending` claims can
 * be atomically reclaimed once `claimed_at` is older than the lease timeout.
 */
export const processedEvents = sqliteTable("processed_events", {
  eventId: text("event_id").primaryKey(),
  eventType: text("event_type").notNull(),
  status: text("status").notNull().default("completed"),
  claimedAt: text("claimed_at").notNull(),
  processedAt: text("processed_at").notNull(),
});

/**
 * Access policy: keep access active while a subscription is `active`, `trialing`, or
 * in its `past_due` dunning grace period; revoke access only on terminal states
 * (`canceled`, `paused`, etc.).
 */
export function statusToHasAccess(status: string): number {
  return status === "active" || status === "trialing" || status === "past_due" ? 1 : 0;
}
