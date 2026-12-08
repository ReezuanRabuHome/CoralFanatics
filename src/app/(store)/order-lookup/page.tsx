"use client";

/**
 * Order lookup for guest customers: the order number and the email used at checkout, checked on the server
 * (lookupOrderAction, limited per visitor). It shows the order's status, items, total, method and date, and the
 * same words whichever detail was wrong.
 */
import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { Check, Loader2 } from "lucide-react";
import { formatPrice } from "@/lib/money";
import { lookupOrderAction } from "@/modules/checkout/actions";
import type { OrderSummary } from "@/modules/checkout/lookup";

const noop = () => () => {};

export default function OrderLookupPage() {
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  const [found, setFound] = useState<OrderSummary | null>(null);
  const [miss, setMiss] = useState<{ text: string; notFound: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setMiss(null);
    const r = await lookupOrderAction({ number: String(data.get("number") ?? ""), email: String(data.get("email") ?? "") }).catch(() => null);
    setBusy(false);
    if (r?.ok) return setFound(r.order);
    setMiss(
      r ? { text: r.error, notFound: r.code === "NOT_FOUND" } : { text: "We couldn't reach the shop. Check your connection and try again.", notFound: false },
    );
  }

  return (
    <div data-surface="reading" className="surface-reading min-h-dvh bg-surface text-fg">
      <div className="container-content flex min-h-[80vh] flex-col items-center pt-28 pb-24 lg:pt-36">
        <h1 className="t-section text-center">Check your order</h1>
        <p className="t-sub mt-4 max-w-[34ch] text-center text-fg-2">Enter your order number and the email you used at checkout.</p>

        {!found ? (
          <form className="mt-12 w-full max-w-[420px] space-y-4" onSubmit={submit} data-hydrates="" data-ready={hydrated ? "true" : undefined}>
            <div>
              <label htmlFor="number" className="label">
                Order number
              </label>
              <input id="number" name="number" required maxLength={20} autoComplete="off" placeholder="CF-10042" className="field tabular" />
            </div>
            <div>
              <label htmlFor="email" className="label">
                Email
              </label>
              <input id="email" name="email" type="email" required maxLength={254} autoComplete="email" className="field" />
            </div>
            {miss && (
              <p role="alert" className="t-small text-[#f5a090]">
                {miss.notFound ? <>{miss.text} Check the number in your confirmation email.</> : miss.text}
              </p>
            )}
            <button className="btn btn-primary btn-lg w-full" disabled={busy}>
              {busy ? (
                <>
                  <Loader2 className="size-4 animate-spin" /> Checking…
                </>
              ) : (
                "Check order"
              )}
            </button>
          </form>
        ) : (
          <div data-order-summary className="mt-12 w-full max-w-[520px] rounded-[10px] border border-line bg-surface-2 p-6 md:p-8">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <p className="tabular text-[13px] text-fg-2">Order {found.number}</p>
              <p className="text-[13px] text-fg-2">Placed {found.placedOn}</p>
            </div>
            <p data-order-status className="mt-3 text-[19px] font-semibold">
              {found.status}
            </p>
            <ol className="mt-6 space-y-5">
              {found.steps.map(({ label, done }, i) => (
                <li key={label} className="flex items-center gap-4">
                  <span
                    className={`grid size-8 shrink-0 place-items-center rounded-full text-[13px] font-semibold ${done ? "bg-[#2f7d5b] text-white" : "bg-surface-2 text-fg-2 ring-1 ring-field"}`}
                  >
                    {done ? <Check className="size-4" strokeWidth={2.5} /> : i + 1}
                  </span>
                  <span className={done ? "font-medium" : "text-fg-2"}>{label}</span>
                </li>
              ))}
            </ol>
            <ul className="mt-6 border-t border-line">
              {found.items.map((it) => (
                <li key={`${it.title}-${it.detail}`} className="flex items-baseline justify-between gap-4 border-b border-line py-3 text-[15px]">
                  <span className="min-w-0">
                    <span className="font-semibold">{it.title}</span>
                    <span className="t-small block text-fg-2">
                      {it.detail}
                      {it.qty > 1 ? ` × ${it.qty}` : ""}
                    </span>
                  </span>
                  <span className="tabular">{formatPrice(it.lineCents)}</span>
                </li>
              ))}
            </ul>
            {found.memberDiscount && (
              <p className="mt-4 flex justify-between text-[15px]">
                <span className="text-fg-2">Member discount ({found.memberDiscount.ratePercent}%)</span>
                <span className="tabular">−{formatPrice(found.memberDiscount.cents)}</span>
              </p>
            )}
            <p className="mt-4 flex justify-between text-[17px] font-semibold">
              <span>Total</span>
              <span className="tabular">{formatPrice(found.totalCents)}</span>
            </p>
            <p className="t-small mt-6 text-fg-2">
              {found.method === "COLLECTION" ? "Collection" : "Delivery"}: {found.when}
            </p>
            <div className="mt-6 flex gap-4">
              <button
                className="link"
                onClick={() => {
                  setFound(null);
                  setMiss(null);
                }}
              >
                Check another order
              </button>
              <Link href="/new-arrivals" className="link">
                Continue shopping
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
