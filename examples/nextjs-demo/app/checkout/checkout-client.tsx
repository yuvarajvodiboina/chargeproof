"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

interface PaddleCheckoutCompletedData {
  id?: string;
  transaction_id?: string;
  customer?: {
    id?: string;
    email?: string;
  };
}

interface PaddleEvent {
  name?: string;
  data?: PaddleCheckoutCompletedData;
}

interface PaddleGlobal {
  Environment: {
    set(env: "sandbox" | "production"): void;
  };
  Initialize(options: {
    token: string;
    eventCallback?: (event: PaddleEvent) => void;
  }): void;
  Checkout: {
    open(options: {
      items: Array<{ priceId: string; quantity: number }>;
      settings?: {
        displayMode?: "overlay" | "inline";
      };
    }): void;
  };
}

declare global {
  interface Window {
    Paddle?: PaddleGlobal;
  }
}

interface CapturedSubscription {
  subscriptionId: string;
  transactionId: string;
  customerId: string | null;
  status: string;
  collectionMode: string;
}

export interface CheckoutClientProps {
  clientToken: string | null;
  clientTokenError: string | null;
  checkoutPriceId: string | null;
  hasSandboxApiKey: boolean;
}

let lastCopyAnnouncement = "";

function CopyValueButton({
  value,
  label,
}: {
  value: string;
  label: string;
}) {
  const [message, setMessage] = useState("");
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    let nextMessage = "Copied";
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      nextMessage = "Copy failed";
    }

    // Append NBSP when repeating the exact same message so VoiceOver announces it again.
    if (nextMessage === lastCopyAnnouncement) {
      nextMessage = `${nextMessage}\u00A0`;
    }
    lastCopyAnnouncement = nextMessage;

    setVisible(true);
    setMessage("");
    requestAnimationFrame(() => setMessage(nextMessage));

    timerRef.current = setTimeout(() => {
      setVisible(false);
      setMessage("");
    }, 2000);
  };

  return (
    <span className="copy-wrap">
      <button
        type="button"
        className="copy-button"
        onClick={handleCopy}
        aria-label={label}
      >
        Copy
      </button>
      <span className="copy-tip" role="status" data-visible={visible ? "true" : "false"}>
        {message}
      </span>
    </span>
  );
}

export function CheckoutClient({
  clientToken,
  clientTokenError,
  checkoutPriceId,
  hasSandboxApiKey,
}: CheckoutClientProps) {
  const [paddleReady, setPaddleReady] = useState(false);
  const [lookingUpTxn, setLookingUpTxn] = useState<string | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<CapturedSubscription[]>([]);

  const initializedRef = useRef(false);
  const seenTransactionsRef = useRef(new Set<string>());

  const resolveSubscriptionForTransaction = useCallback(
    async (transactionId: string, customerId?: string) => {
      if (seenTransactionsRef.current.has(transactionId)) {
        return;
      }
      seenTransactionsRef.current.add(transactionId);
      setLookingUpTxn(transactionId);
      setLookupError(null);

      try {
        const params = new URLSearchParams({ transactionId });
        if (customerId) {
          params.set("customerId", customerId);
        }
        const res = await fetch(`/api/checkout/subscription?${params.toString()}`, {
          cache: "no-store",
        });
        const body = (await res.json()) as Partial<CapturedSubscription> & { error?: string };

        if (!res.ok || !body.subscriptionId) {
          seenTransactionsRef.current.delete(transactionId);
          setLookupError(
            body.error ?? `Failed to look up subscription for transaction ${transactionId}.`,
          );
          return;
        }

        const captured: CapturedSubscription = {
          subscriptionId: body.subscriptionId,
          transactionId,
          customerId: body.customerId ?? customerId ?? null,
          status: body.status ?? "active",
          collectionMode: body.collectionMode ?? "automatic",
        };
        setSubscriptions((prev) => [...prev, captured]);
      } catch (error) {
        seenTransactionsRef.current.delete(transactionId);
        setLookupError(
          error instanceof Error ? error.message : "Network error while looking up subscription.",
        );
      } finally {
        setLookingUpTxn(null);
      }
    },
    [],
  );

  const initializePaddleJs = useCallback(() => {
    if (!clientToken || initializedRef.current) {
      return;
    }
    const paddle = window.Paddle;
    if (!paddle) {
      return;
    }

    paddle.Environment.set("sandbox");
    paddle.Initialize({
      token: clientToken,
      eventCallback: (event: PaddleEvent) => {
        if (event.name === "checkout.completed") {
          const txnId = event.data?.transaction_id;
          const customerId = event.data?.customer?.id;
          if (typeof txnId === "string" && txnId.startsWith("txn_")) {
            void resolveSubscriptionForTransaction(txnId, customerId);
          } else {
            setLookupError(
              "Checkout completed, but Paddle.js did not include data.transaction_id in the event payload.",
            );
          }
        }
      },
    });
    initializedRef.current = true;
    setPaddleReady(true);
  }, [clientToken, resolveSubscriptionForTransaction]);

  useEffect(() => {
    if (window.Paddle) {
      initializePaddleJs();
    }
  }, [initializePaddleJs]);

  const handleOpenCheckout = () => {
    if (!window.Paddle || !checkoutPriceId) {
      return;
    }
    setLookupError(null);
    window.Paddle.Checkout.open({
      items: [{ priceId: checkoutPriceId, quantity: 1 }],
      settings: { displayMode: "overlay" },
    });
  };

  const canCheckout = Boolean(clientToken && checkoutPriceId && paddleReady && hasSandboxApiKey);
  const dunningCommand =
    subscriptions.length >= 2
      ? `pnpm chargeproof record dunning --subscription-a ${subscriptions[0]!.subscriptionId} --subscription-b ${subscriptions[1]!.subscriptionId}`
      : null;

  return (
    <>
      {clientToken ? (
        <Script
          src="https://cdn.paddle.com/paddle/v2/paddle.js"
          strategy="afterInteractive"
          onLoad={initializePaddleJs}
        />
      ) : null}

      {clientTokenError ? (
        <div className="callout callout-err" role="alert">
          {clientTokenError}
        </div>
      ) : null}

      {!clientToken && !clientTokenError ? (
        <div className="callout callout-warn" role="alert">
          <strong>Missing PADDLE_SANDBOX_CLIENT_TOKEN.</strong> Open{" "}
          <code>https://sandbox-vendors.paddle.com/settings/authentication</code> →{" "}
          <strong>Client-side tokens</strong> tab, click{" "}
          <strong>Generate client-side token</strong>, add{" "}
          <code>PADDLE_SANDBOX_CLIENT_TOKEN=test_...</code> to the repo root <code>.env</code>, and
          reload this page. (Also make sure a default payment link is set under{" "}
          <strong>Checkout → Checkout settings</strong>.)
        </div>
      ) : null}

      {!checkoutPriceId ? (
        <div className="callout callout-warn" role="alert">
          <strong>Missing checkoutPriceId.</strong> Set <code>checkoutPriceId</code> to a recurring
          Paddle Sandbox Price ID (<code>pri_...</code> from <strong>Catalog → Products</strong>) in{" "}
          <code>examples/nextjs-demo/.chargeproof.json</code>.
        </div>
      ) : null}

      {!hasSandboxApiKey ? (
        <div className="callout callout-warn" role="alert">
          <strong>Missing PADDLE_SANDBOX_API_KEY.</strong> Add{" "}
          <code>PADDLE_SANDBOX_API_KEY=pdl_sdbx_apikey_...</code> to the repo root <code>.env</code>{" "}
          so the server route can resolve the resulting <code>sub_...</code> ID after checkout.
        </div>
      ) : null}

      <section className="card">
        <dl className="meta-grid">
          <dt>Environment</dt>
          <dd>
            <code>sandbox</code>
          </dd>
          <dt>Client-side token</dt>
          <dd>{clientToken ? <code>{clientToken.slice(0, 12)}…</code> : "Not configured"}</dd>
          <dt>Recurring Price ID</dt>
          <dd>{checkoutPriceId ? <code>{checkoutPriceId}</code> : "Not configured"}</dd>
          <dt>Test card</dt>
          <dd>
            <code>4242 4242 4242 4242</code> (any future expiry, any 3-digit CVC, any postal code)
          </dd>
        </dl>

        <button
          type="button"
          className="primary-button"
          onClick={handleOpenCheckout}
          disabled={!canCheckout}
        >
          {clientToken && !paddleReady ? "Loading Paddle.js…" : "Open Sandbox Checkout"}
        </button>

        {lookingUpTxn ? (
          <div className="callout" style={{ marginTop: "1rem" }}>
            Checkout completed for <code>{lookingUpTxn}</code>. Looking up the resulting{" "}
            <code>sub_...</code> ID from Paddle Sandbox…
          </div>
        ) : null}

        {lookupError ? (
          <div className="callout callout-err" role="alert" style={{ marginTop: "1rem" }}>
            {lookupError}
          </div>
        ) : null}
      </section>

      {subscriptions.length > 0 ? (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Captured Sandbox Subscriptions</h2>
          <ul className="sub-list">
            {subscriptions.map((sub, index) => {
              const roleLabel =
                index === 0
                  ? "Subscription A (--subscription-a, stays active & reusable)"
                  : index === 1
                    ? "Subscription B (--subscription-b, will be canceled for real)"
                    : `Subscription #${index + 1}`;
              return (
                <li key={sub.transactionId} className="sub-item">
                  <div className="sub-header">
                    <span className="sub-role">{roleLabel}</span>
                    <span className="sub-meta">
                      {sub.status} · {sub.collectionMode}
                    </span>
                  </div>
                  <div className="copy-row">
                    <code>{sub.subscriptionId}</code>
                    <CopyValueButton
                      value={sub.subscriptionId}
                      label={`Copy subscription ID ${sub.subscriptionId}`}
                    />
                  </div>
                  <div className="sub-meta" style={{ marginTop: "0.35rem" }}>
                    Transaction: <code>{sub.transactionId}</code>
                    {sub.customerId ? (
                      <>
                        {" "}
                        · Customer: <code>{sub.customerId}</code>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>

          {dunningCommand ? (
            <div className="callout callout-ok" style={{ marginTop: "1rem" }}>
              <div className="copy-row" style={{ justifyContent: "space-between" }}>
                <strong>Ready to record Dunning:</strong>
                <CopyValueButton value={dunningCommand} label="Copy dunning record command" />
              </div>
              <pre>
                <code>{dunningCommand}</code>
              </pre>
            </div>
          ) : (
            <p style={{ marginTop: "0.9rem", marginBottom: 0 }}>
              Complete one more checkout with <code>4242 4242 4242 4242</code> to get{" "}
              <strong>Subscription B</strong>.
            </p>
          )}
        </section>
      ) : null}

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Quick Steps</h2>
        <ol className="steps">
          <li>
            Open <code>https://sandbox-vendors.paddle.com/settings/authentication</code> →{" "}
            <strong>Client-side tokens</strong> tab, click{" "}
            <strong>Generate client-side token</strong>, and add{" "}
            <code>PADDLE_SANDBOX_CLIENT_TOKEN=test_...</code> to <code>.env</code>. Make sure a
            default payment link is set under <strong>Checkout → Checkout settings</strong>.
          </li>
          <li>
            Click <strong>Open Sandbox Checkout</strong>, pay with{" "}
            <code>4242 4242 4242 4242</code>, and copy the resulting <code>sub_...</code> ID for{" "}
            <strong>Subscription A</strong>.
          </li>
          <li>
            Click <strong>Open Sandbox Checkout</strong> again, pay with{" "}
            <code>4242 4242 4242 4242</code>, and copy the second <code>sub_...</code> ID for{" "}
            <strong>Subscription B</strong>.
          </li>
        </ol>
      </section>
    </>
  );
}
