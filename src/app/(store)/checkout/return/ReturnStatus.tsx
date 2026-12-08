"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { HoldPanel } from "@/components/store/HoldPanel";
import { retryPaymentAction } from "@/modules/checkout/actions";
import type { HeldOrderView, OrderStatusWord } from "@/modules/checkout/order-access";
import { NotOnThisDevice } from "../NotOnThisDevice";

type Shown = Exclude<OrderStatusWord, "paid" | "confirming"> | "missing";

/** How often the page asks: every 2 seconds for the first 30, then every 5. After a minute it lets the shop ask HitPay. */
const FAST_MS = 2_000;
const SLOW_MS = 5_000;
const FAST_FOR_MS = 30_000;
const ASK_HITPAY_AFTER_MS = 60_000;
/** Once the hold has ended, a payment can still be confirmed late: keep asking (HitPay too) every 10 seconds for 10 minutes. */
const ENDED_MS = 10_000;
const KEEP_ASKING_AFTER_END_MS = 10 * 60_000;
const noop = () => () => {};

/**
 * The return page's live part. It polls the order's status (GET /api/orders/<number>/status, which needs the
 * order cookie) and moves on when the shop knows the answer: paid goes to the confirmation; a failed payment offers
 * Try again while the hold lasts. If no answer has come after a minute, the shop asks HitPay, and "Payment
 * received, confirming…" shows when HitPay says it went through.
 *
 * An ended hold is not the end of the story: a payment can arrive late (the webhook's late-payment path). So once
 * the hold has ended the page asks HitPay before it says anything, shows "Payment received, confirming…" if HitPay
 * took the money, and keeps asking slowly for 10 minutes. It never tells the shopper they weren't charged.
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
  const [status, setStatusState] = useState<Shown>(initial);
  const current = useRef<Shown>(initial);
  const setStatus = useCallback((s: Shown) => {
    current.current = s;
    setStatusState(s);
  }, []);
  const [received, setReceived] = useState(false);
  // Once the hold has ended, the page says so only after the shop has asked HitPay at least once.
  const [endChecked, setEndChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const number = view.number;

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    let endedAt: number | null = null;
    let checkedSinceEnd = false;
    const poll = async () => {
      const waited = Date.now() - started;
      const ended = current.current === "expired";
      if (ended) endedAt ??= Date.now();
      const check = ended || waited >= ASK_HITPAY_AFTER_MS;
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(number)}/status${check ? "?check=1" : ""}`, { cache: "no-store" });
        if (stopped) return;
        if (res.status === 404) {
          stopped = true;
          return setStatus("missing");
        }
        if (res.ok) {
          const body = (await res.json()) as { status: OrderStatusWord };
          if (stopped) return;
          if (body.status === "paid") {
            stopped = true;
            return router.replace(`/checkout/confirmation?order=${encodeURIComponent(number)}`);
          }
          if (body.status === "confirming") setReceived(true);
          else if (body.status === "expired") {
            endedAt ??= Date.now();
            if (current.current !== "expired") setStatus("expired");
            if (check) {
              checkedSinceEnd = true;
              setEndChecked(true);
            }
          } else if (body.status === "failed" && current.current !== "failed") setStatus("failed");
        }
      } catch {
        // Offline for a moment: keep asking.
      }
      if (stopped) return;
      if (endedAt !== null && Date.now() - endedAt > KEEP_ASKING_AFTER_END_MS) return setEndChecked(true);
      // Just ended and HitPay not asked yet (or no answer): ask again soon; then every 10 seconds.
      const delay = endedAt !== null ? (checkedSinceEnd ? ENDED_MS : FAST_MS) : Date.now() - started < FAST_FOR_MS ? FAST_MS : SLOW_MS;
      timer = setTimeout(poll, delay);
    };
    timer = setTimeout(poll, current.current === "expired" ? 0 : FAST_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [number, router, setStatus]);

  async function retry() {
    setBusy(true);
    setError(null);
    const r = await retryPaymentAction(number).catch(() => null);
    if (r?.ok) return window.location.assign(r.checkoutUrl);
    setBusy(false);
    // Paid meanwhile (the webhook came while Try again ran): the confirmation.
    if (r && !r.ok && r.code === "ALREADY_PAID") return router.replace(`/checkout/confirmation?order=${encodeURIComponent(number)}`);
    // The hold has ended: the page asks HitPay before it says anything (see above).
    if (r && !r.ok && r.code === "CHECKOUT_ENDED") return setStatus("expired");
    setError(r ? r.error : "We couldn't reach the shop. Check your connection and try again.");
  }

  if (status === "missing") return <NotOnThisDevice />;

  // The hold has ended, HitPay has been asked and hasn't said it took the money. A payment may still be confirmed
  // late, so this never says the shopper wasn't charged.
  if (status === "expired" && endChecked && !received)
    return (
      <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
        <div className="container-content pt-28 pb-24 lg:pt-36" data-hydrates="" data-ready={hydrated ? "true" : undefined}>
          <h1 className="t-section">Your hold has ended</h1>
          <p data-hold-ended className="t-sub mt-4 max-w-[44ch] text-fg-2">
            The hold on order <span className="whitespace-nowrap">{number}</span> has ended and its items are back on sale. If you completed the payment,
            we&rsquo;ll email you about it. If not, your bag still has the items if you&rsquo;d like to check out again.
          </p>
          <Link href="/checkout" className="btn btn-primary mt-8">
            Back to checkout
          </Link>
        </div>
      </div>
    );

  const failed = status === "failed" && !received;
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
            memberDiscount={view.memberDiscount}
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
            again, with Pay now and Cancel. Not once HitPay says it took the money: that would lead to Cancel and a
            second order and payment. */}
        {!received && (
          <p className="mt-6">
            <Link href="/checkout" className="link text-[17px]" data-back-to-checkout="">
              Back to checkout
            </Link>
          </p>
        )}
      </div>
    </div>
  );
}
