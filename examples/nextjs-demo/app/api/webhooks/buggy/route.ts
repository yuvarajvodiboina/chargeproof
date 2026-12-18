import { EventName } from "@paddle/paddle-node-sdk";
import { NextResponse } from "next/server";
import { credits, getDemoDb, statusToHasAccess, subscriptions } from "../../../../lib/db";
import { getPaddleClient, getWebhookSecret } from "../../../../lib/paddle";

export const dynamic = "force-dynamic";

interface SubscriptionPayloadLike {
  id?: string;
  customerId?: string;
  status?: string;
  updatedAt?: string;
  items?: Array<{ price?: { id?: string } }>;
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

/**
 * Deliberately buggy (yet realistic) Paddle Billing webhook handler.
 *
 * Signature verification IS implemented properly, but two common production bugs remain:
 *   1. No idempotency (`processed_events` is never checked) -> duplicate deliveries double-credit.
 *   2. Trusts the incoming webhook payload & arrival order without re-fetching from Paddle ->
 *      an older `subscription.created` / `subscription.activated` arriving after `subscription.updated`
 *      silently overwrites the customer's upgraded plan back to Starter.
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

  let event;
  try {
    const paddle = getPaddleClient();
    event = await paddle.webhooks.unmarshal(rawBody, getWebhookSecret(), signature);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid webhook signature" },
      { status: 400 },
    );
  }

  const db = getDemoDb();
  const now = new Date().toISOString();

  // BUG 1: No idempotency check! Concurrent or retried `transaction.billed` / `transaction.paid`
  // webhooks insert a brand-new credit row every single time.
  if (
    event.eventType === EventName.TransactionBilled ||
    event.eventType === EventName.TransactionPaid
  ) {
    const txn = event.data as TransactionPayloadLike;
    if (txn.id && txn.customerId) {
      db.insert(credits)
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
    return NextResponse.json({ received: true, handler: "buggy" }, { status: 200 });
  }

  // BUG 2: Trusts the webhook payload in arrival order without re-fetching canonical state
  // from `GET /subscriptions/{id}` or guarding against stale events.
  if (SUBSCRIPTION_EVENTS.has(event.eventType)) {
    const sub = event.data as SubscriptionPayloadLike;
    if (sub.id && sub.customerId && sub.status) {
      const priceId = sub.items?.[0]?.price?.id ?? "";
      const hasAccess = statusToHasAccess(sub.status);
      const updatedAt = sub.updatedAt ?? now;

      db.insert(subscriptions)
        .values({
          id: sub.id,
          customerId: sub.customerId,
          status: sub.status,
          priceId,
          hasAccess,
          updatedAt,
        })
        .onConflictDoUpdate({
          target: subscriptions.id,
          set: {
            customerId: sub.customerId,
            status: sub.status,
            priceId,
            hasAccess,
            updatedAt,
          },
        })
        .run();
    }
    return NextResponse.json({ received: true, handler: "buggy" }, { status: 200 });
  }

  // Ignore unmapped / unknown event types cleanly and return 200 fast.
  return NextResponse.json({ received: true, ignored: true, handler: "buggy" }, { status: 200 });
}
