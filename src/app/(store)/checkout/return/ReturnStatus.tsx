"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { HoldPanel } from "@/components/store/HoldPanel";
import { retryPaymentAction } from "@/modules/checkout/actions";
import type { HeldOrderView, OrderStatusWord } from "@/modules/checkout/order-access";
import { NotOnThisDevice } from "../NotOnThisDevice";

type Shown = Exclude<OrderStatusWord, "paid"> | "missing";

/** How often the page asks: every 2 seconds for the first 30, then every 5. After a minute it lets the shop ask HitPay. */
const FAST_MS = 2_000;
const SLOW_MS = 5_000;
const FAST_FOR_MS = 30_000;
const ASK_HITPAY_AFTER_MS = 60_000;
const noop = () => () => {};

/**
 * The return page's live part. It polls the order's status (GET /api/orders/<number>/status, which needs the
 * order cookie) and moves on when the shop knows the answer: paid goes to the confirmation; a failed payment offers
 * Try again while the hold lasts; an ended hold says so (the bag still has the items). If no answer has come after a
 * minute, the shop asks HitPay, and "Payment received, confirming…" shows when HitPay says it went through.
 */
export function ReturnStatus({
  view,
  initial,
  holdSeconds,
}: {
  view: HeldOrderView;
  initial: Exclude<OrderStatusWord, "paid" | "confirming">;
  holdSeconds: number;
}) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  const [status, setStatus] = useState<Shown>(initial);
  const [received, setReceived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const number = view.number;

  useEffect(() => {
    // A failed payment keeps being watched too: the hold may end, or a payment may still be confirmed.
    if (status === "expired" || status === "missing") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    const poll = async () => {
      const waited = Date.now() - started;
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(number)}/status${waited >= ASK_HITPAY_AFTER_MS ? "?check=1" : ""}`, { cache: "no-store" });
        if (stopped) return;
        if (res.status === 404) return setStatus("missing");
        if (res.ok) {
          const body = (await res.json()) as { status: OrderStatusWord };
          if (stopped) return;
          if (body.status === "paid") {
            stopped = true;
            return router.replace(`/checkout/confirmation?order=${encodeURIComponent(number)}`);
          }
          if (body.status === "expired" || (body.status === "failed" && status !== "failed")) return setStatus(body.status);
          if (body.status === "confirming") setReceived(true);
        }
      } catch {
        // Offline for a moment: keep asking.
      }
      if (!stopped) timer = setTimeout(poll, Date.now() - started < FAST_FOR_MS ? FAST_MS : SLOW_MS);
    };
    timer = setTimeout(poll, FAST_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [status, number, router]);

  async function retry() {
    setBusy(true);
    setError(null);
    const r = await retryPaymentAction(number).catch(() => null);
    if (r?.ok) return window.location.assign(r.checkoutUrl);
    setBusy(false);
    if (r && !r.ok && r.code === "CHECKOUT_ENDED") return setStatus("expired");
    setError(r ? r.error : "We couldn't reach the shop. Check your connection and try again.");
  }

  if (status === "missing") return <NotOnThisDevice />;

  if (status === "expired")
    return (
      <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
        <div className="container-content pt-28 pb-24 lg:pt-36" data-hydrates="" data-ready={hydrated ? "true" : undefined}>
          <h1 className="t-section">Your hold has ended</h1>
          <p data-hold-ended className="t-sub mt-4 max-w-[44ch] text-fg-2">
            Order <span className="whitespace-nowrap">{number}</span> wasn&rsquo;t paid, so its items are back on sale. Your bag still has them if you&rsquo;d
            like to check out again.
          </p>
          <Link href="/checkout" className="btn btn-primary mt-8">
            Back to checkout
          </Link>
        </div>
      </div>
    );

  const failed = status === "failed";
  return (
    <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
      <div className="container-content pt-28 pb-24 lg:pt-36" data-hydrates="" data-ready={hydrated ? "true" : undefined}>
        <h1 className="t-section">{failed ? <>Payment didn&rsquo;t go through</> : "Checking your payment"}</h1>
        <div className="mt-10">
          <HoldPanel
            inline
            number={number}
            items={view.items.map((i) => ({
              title: i.title,
              subtitle: i.detail,
              code: i.code ?? undefined,
              photo: i.photo,
              qty: i.qty,
              unitCents: i.unitCents,
            }))}
            totalCents={view.totalCents}
            endsAt={view.holdEndsAt}
            serverNow={view.now}
            holdSeconds={holdSeconds}
            mode={failed ? "failed" : received ? "received" : "confirming"}
            busy={busy}
            error={error}
            onRetry={retry}
          />
        </div>
        {/* A way out if HitPay never answers (a cancel or Back at HitPay may send nothing): checkout shows this hold
            again, with Pay now and Cancel. */}
        <p className="mt-6">
          <Link href="/checkout" className="link text-[17px]" data-back-to-checkout="">
            Back to checkout
          </Link>
        </p>
      </div>
    </div>
  );
}
