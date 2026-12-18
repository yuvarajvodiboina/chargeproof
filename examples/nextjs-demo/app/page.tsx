import Link from "next/link";

export default function HomePage() {
  return (
    <main>
      <h1>Chargeproof Next.js Demo</h1>
      <p>
        Minimal Paddle Billing Sandbox companion app for Chargeproof. Use the sandbox checkout
        helper to create automatically-collected subscriptions for Dunning recordings.
      </p>
      <div className="card">
        <p>
          <Link href="/checkout">Open Paddle Sandbox Checkout (/checkout)</Link>
        </p>
      </div>
    </main>
  );
}
