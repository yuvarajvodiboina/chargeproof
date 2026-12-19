import { EventName } from "@paddle/paddle-node-sdk";
import { and, eq, lt, lte } from "drizzle-orm";
import { NextResponse } from "next/server";
import {
  creditGrants,
  credits,
  getDemoDb,
  processedEvents,
  statusToHasAccess,
  subscriptions,
} from "../../../../lib/db";
import { getPaddleClient, getWebhookSecret } from "../../../../lib/paddle";

export const dynamic = "force-dynamic";

interface SubscriptionPayloadLike {
  id?: string;
}

interface TransactionPayloadLike {
  id?: string;
  customerId?: string | null;
  subscriptionId?: string | null;
}

const SUBSCRIPTION_EVENTS = new Set<string>([
  EventName.SubscriptionCreated,
  EventName.SubscriptionActivated,
  EventName.SubscriptionUpdated,
  EventName.SubscriptionPastDue,
  EventName.SubscriptionCanceled,
  EventName.SubscriptionPaused,
]);

const TRANSACTION_EVENTS = new Set<string>([
  EventName.TransactionBilled,
  EventName.TransactionPaid,
  EventName.TransactionCompleted,
  EventName.TransactionPastDue,
  EventName.TransactionPaymentFailed,
]);

const HANDLED_EVENTS = new Set<string>([...SUBSCRIPTION_EVENTS, ...TRANSACTION_EVENTS]);

/** Lease duration after which a stuck `pending` claim may be reclaimed by a redelivery. */
const CLAIM_LEASE_MS = 60_000;

const SUB_SECOND_ISO_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/i;

/**
 * Normalizes an RFC 3339 timestamp to UTC with 9-digit fractional precision so
 * SQLite text comparisons preserve sub-millisecond ordering (e.g. `.03911Z` vs `.03999Z`).
 */
function normalizeSortableUtcIso(raw: string): string {
  const match = SUB_SECOND_ISO_RE.exec(raw.trim());
  if (match) {
    const [, dateTime, frac = "", tz] = match;
    if (tz!.toUpperCase() === "Z") {
      return `${dateTime}.${frac.padEnd(9, "0").slice(0, 9)}Z`;
    }
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      const wholeSec = new Date(ms).toISOString().slice(0, 19);
      return `${wholeSec}.${frac.padEnd(9, "0").slice(0, 9)}Z`;
    }
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : raw;
}

/**
 * Production-grade Paddle Billing webhook handler:
 *   1. Reads exact raw UTF-8 body via `await req.text()` and verifies `Paddle-Signature`.
 *   2. Ignores unmapped event types fast (200 OK, zero DB writes).
 *   3. Atomically claims `event_id` in `processed_events` (`ON CONFLICT DO NOTHING`, with
 *      lease-based reclaim for stale `pending` rows older than 60s) and guards credit writes
 *      with `INSERT INTO credit_grants ... ON CONFLICT DO NOTHING` inside the SAME
 *      synchronous SQLite transaction (`BEGIN IMMEDIATE`).
 *   4. Re-syncs subscription state from Paddle via `GET /subscriptions/{id}` keyed strictly
 *      by subscription ID (never listing a customer's subscriptions), so out-of-order events
 *      converge to canonical truth and multi-subscription customers remain isolated.
 */
export async function POST(req: Request): Promise<Response> {
  // IMPORTANT: Always read the exact raw UTF-8 body via `await req.text()`.
  // Calling `await req.json()` and re-serializing with `JSON.stringify()` alters whitespace,
  // key ordering, or Unicode escaping and breaks Paddle-Signature HMAC-SHA256 verification.
  const rawBody = await req.text();
  const signature = req.headers.get("paddle-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing Paddle-Signature header" }, { status: 400 });
  }

  const paddle = getPaddleClient();
  let event;
  try {
    event = await paddle.webhooks.unmarshal(rawBody, getWebhookSecret(), signature);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid webhook signature" },
      { status: 400 },
    );
  }

  // Return 200 quickly for unmapped/unknown event types without modifying the database.
  if (!HANDLED_EVENTS.has(event.eventType)) {
    return NextResponse.json({ received: true, ignored: true, handler: "fixed" }, { status: 200 });
  }

  const db = getDemoDb();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const leaseCutoff = new Date(nowMs - CLAIM_LEASE_MS).toISOString();

  type ClaimOutcome =
    | { kind: "fresh"; grantedCredit: boolean }
    | { kind: "reclaimed"; grantedCredit: boolean }
    | { kind: "skipped" };

  // Atomically claim `event_id` in `processed_events` (reclaiming stale `pending` rows
  // once their lease expires) and apply credit side-effects guarded by `credit_grants`
  // inside the SAME synchronous SQLite transaction.
  const claim = db.transaction(
    (tx): ClaimOutcome => {
      const inserted = tx
        .insert(processedEvents)
        .values({
          eventId: event.eventId,
          eventType: event.eventType,
          status: "pending",
          claimedAt: now,
          processedAt: now,
        })
        .onConflictDoNothing({ target: processedEvents.eventId })
        .returning({ eventId: processedEvents.eventId })
        .get();

      let kind: "fresh" | "reclaimed";
      if (inserted) {
        kind = "fresh";
      } else {
        const reclaimed = tx
          .update(processedEvents)
          .set({ claimedAt: now, processedAt: now })
          .where(
            and(
              eq(processedEvents.eventId, event.eventId),
              eq(processedEvents.status, "pending"),
              lt(processedEvents.claimedAt, leaseCutoff),
            ),
          )
          .returning({ eventId: processedEvents.eventId })
          .get();

        if (!reclaimed) {
          return { kind: "skipped" };
        }
        kind = "reclaimed";
      }

      let grantedCredit = false;
      if (
        event.eventType === EventName.TransactionBilled ||
        event.eventType === EventName.TransactionPaid
      ) {
        const txn = event.data as TransactionPayloadLike;
        if (txn.id && txn.customerId) {
          const grantResult = tx
            .insert(creditGrants)
            .values({
              transactionId: txn.id,
              eventId: event.eventId,
              createdAt: now,
            })
            .onConflictDoNothing({ target: creditGrants.transactionId })
            .run();

          if (grantResult.changes === 1) {
            grantedCredit = true;
            tx.insert(credits)
              .values({
                customerId: txn.customerId,
                transactionId: txn.id,
                subscriptionId: txn.subscriptionId ?? null,
                amount: 1,
                eventId: event.eventId,
                createdAt: now,
              })
              .run();
          }
        }
      }

      return { kind, grantedCredit };
    },
    { behavior: "immediate" },
  );

  if (claim.kind === "skipped") {
    return NextResponse.json(
      { received: true, duplicate: true, handler: "fixed" },
      { status: 200 },
    );
  }

  // Resolve the affected subscription ID and re-fetch its canonical state from Paddle
  // via `GET /subscriptions/{id}` so webhook arrival order can never regress stored state.
  // If Paddle API re-fetch fails transiently, atomically roll back the event claim + credit
  // row so Paddle's retry re-processes cleanly instead of silently dropping the sync.
  try {
    let subscriptionId: string | undefined;

    if (SUBSCRIPTION_EVENTS.has(event.eventType)) {
      const sub = event.data as SubscriptionPayloadLike;
      if (typeof sub.id === "string" && sub.id.startsWith("sub_")) {
        subscriptionId = sub.id;
      }
    } else if (TRANSACTION_EVENTS.has(event.eventType)) {
      const txn = event.data as TransactionPayloadLike;
      if (typeof txn.subscriptionId === "string" && txn.subscriptionId.startsWith("sub_")) {
        subscriptionId = txn.subscriptionId;
      } else if (typeof txn.id === "string" && txn.id.startsWith("txn_")) {
        const canonicalTxn = await paddle.transactions.get(txn.id);
        if (canonicalTxn.subscriptionId) {
          subscriptionId = canonicalTxn.subscriptionId;
        }
      }
    }

    if (subscriptionId) {
      const canonicalSub = await paddle.subscriptions.get(subscriptionId);
      const canonicalPriceId = canonicalSub.items[0]?.price.id ?? "";
      const canonicalHasAccess = statusToHasAccess(canonicalSub.status);
      const rawUpdatedAt = canonicalSub.updatedAt ?? now;
      const canonicalUpdatedAt = normalizeSortableUtcIso(rawUpdatedAt);

      db.insert(subscriptions)
        .values({
          id: canonicalSub.id,
          customerId: canonicalSub.customerId,
          status: canonicalSub.status,
          priceId: canonicalPriceId,
          hasAccess: canonicalHasAccess,
          updatedAt: canonicalUpdatedAt,
        })
        .onConflictDoUpdate({
          target: subscriptions.id,
          set: {
            customerId: canonicalSub.customerId,
            status: canonicalSub.status,
            priceId: canonicalPriceId,
            hasAccess: canonicalHasAccess,
            updatedAt: canonicalUpdatedAt,
          },
          // Monotonic guard: never allow an older snapshot response to overwrite a newer row.
          setWhere: lte(subscriptions.updatedAt, canonicalUpdatedAt),
        })
        .run();
    }

    db.update(processedEvents)
      .set({ status: "completed", processedAt: new Date().toISOString() })
      .where(
        and(
          eq(processedEvents.eventId, event.eventId),
          eq(processedEvents.status, "pending"),
          eq(processedEvents.claimedAt, now),
        ),
      )
      .run();
  } catch (error) {
    db.transaction(
      (tx) => {
        const ownedClaim =
          claim.kind === "fresh"
            ? tx
                .delete(processedEvents)
                .where(
                  and(
                    eq(processedEvents.eventId, event.eventId),
                    eq(processedEvents.status, "pending"),
                    eq(processedEvents.claimedAt, now),
                  ),
                )
                .run().changes === 1
            : tx
                .update(processedEvents)
                .set({ claimedAt: new Date(0).toISOString() })
                .where(
                  and(
                    eq(processedEvents.eventId, event.eventId),
                    eq(processedEvents.status, "pending"),
                    eq(processedEvents.claimedAt, now),
                  ),
                )
                .run().changes === 1;

        if (ownedClaim && claim.grantedCredit) {
          tx.delete(credits).where(eq(credits.eventId, event.eventId)).run();
          tx.delete(creditGrants).where(eq(creditGrants.eventId, event.eventId)).run();
        }
      },
      { behavior: "immediate" },
    );
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to sync canonical subscription state from Paddle.",
      },
      { status: 502 },
    );
  }

  return NextResponse.json({ received: true, handler: "fixed" }, { status: 200 });
}
