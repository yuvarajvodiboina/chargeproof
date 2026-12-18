import type { Metadata } from "next";
import { readDemoCheckoutConfig } from "../../lib/server-config";
import { CheckoutClient } from "./checkout-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Paddle Sandbox Checkout | Chargeproof Demo",
  description:
    "Open a Paddle.js Sandbox overlay checkout and capture the resulting automatic subscription ID for Chargeproof Dunning recordings.",
};

export default function CheckoutPage() {
  const cfg = readDemoCheckoutConfig();

  return (
    <main>
      <h1>Paddle Sandbox Checkout</h1>
      <p>
        Create automatically-collected Paddle Sandbox subscriptions for{" "}
        <code>chargeproof record dunning</code>. Complete two checkouts to capture{" "}
        <strong>Subscription A</strong> (reusable) and <strong>Subscription B</strong> (canceled
        for real during recording).
      </p>

      <CheckoutClient
        clientToken={cfg.clientToken}
        clientTokenError={cfg.clientTokenError}
        checkoutPriceId={cfg.checkoutPriceId}
        hasSandboxApiKey={cfg.hasSandboxApiKey}
      />
    </main>
  );
}
