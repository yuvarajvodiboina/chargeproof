import { formatPaddleApiError, PaddleSandboxClient } from "@chargeproof/core";
import { NextResponse } from "next/server";
import { ensureRootEnvLoaded } from "../../../../lib/server-config";

export const dynamic = "force-dynamic";

const TXN_ID_REGEX = /^txn_[a-z0-9]+$/i;
const CTM_ID_REGEX = /^ctm_[a-z0-9]+$/i;
const POLL_INTERVAL_MS = 750;
const POLL_TIMEOUT_MS = 15_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function GET(request: Request): Promise<Response> {
  ensureRootEnvLoaded();

  const url = new URL(request.url);
  const transactionId = url.searchParams.get("transactionId")?.trim() ?? "";
  const queryCustomerId = url.searchParams.get("customerId")?.trim() ?? "";

  if (!TXN_ID_REGEX.test(transactionId)) {
    return NextResponse.json(
      { error: "Missing or invalid transactionId query parameter (expected txn_...)." },
      { status: 400 },
    );
  }

  let paddle: PaddleSandboxClient;
  try {
    paddle = new PaddleSandboxClient(process.env["PADDLE_SANDBOX_API_KEY"]);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 500 },
    );
  }

  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let lastCustomerId = CTM_ID_REGEX.test(queryCustomerId) ? queryCustomerId : undefined;
  let lastTransactionStatus: string | undefined;
  let polls = 0;

  try {
    while (true) {
      polls++;
      const txn = await paddle.getTransaction(transactionId);
      if (typeof txn["status"] === "string") {
        lastTransactionStatus = txn["status"];
      }
      if (typeof txn["customer_id"] === "string" && CTM_ID_REGEX.test(txn["customer_id"])) {
        lastCustomerId = txn["customer_id"];
      }

      let subscriptionId =
        typeof txn["subscription_id"] === "string" && txn["subscription_id"].startsWith("sub_")
          ? txn["subscription_id"]
          : undefined;

      // Fallback after 3 polls: look up the latest active automatic subscription for this customer.
      if (!subscriptionId && polls >= 3 && lastCustomerId) {
        const subs = await paddle.listSubscriptions({
          customer_id: lastCustomerId,
          status: "active",
        });
        const newestAutomatic = subs
          .filter((s) => s["collection_mode"] === "automatic")
          .sort((a, b) => String(b["created_at"] ?? "").localeCompare(String(a["created_at"] ?? "")))[0];
        if (newestAutomatic && typeof newestAutomatic.id === "string") {
          subscriptionId = newestAutomatic.id;
        }
      }

      if (subscriptionId) {
        const sub = await paddle.getSubscription(subscriptionId);
        return NextResponse.json({
          subscriptionId: sub.id,
          transactionId,
          customerId: typeof sub["customer_id"] === "string" ? sub["customer_id"] : (lastCustomerId ?? null),
          status: typeof sub["status"] === "string" ? sub["status"] : "unknown",
          collectionMode: typeof sub["collection_mode"] === "string" ? sub["collection_mode"] : "unknown",
        });
      }

      if (Date.now() >= deadline) {
        return NextResponse.json(
          {
            error: `Timed out waiting for Paddle to attach a subscription_id to transaction ${transactionId} (status: ${lastTransactionStatus ?? "unknown"}). Refresh or check Paddle Sandbox -> Subscriptions.`,
          },
          { status: 504 },
        );
      }

      await sleep(Math.min(POLL_INTERVAL_MS, Math.max(1, deadline - Date.now())));
    }
  } catch (error) {
    return NextResponse.json(
      { error: formatPaddleApiError(error) },
      { status: 502 },
    );
  }
}
