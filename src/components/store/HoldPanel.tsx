"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Photo } from "@/components/Photo";
import { StatusFlip } from "@/components/motion/StatusFlip";
import { holdView } from "@/lib/hold";
import { formatPrice } from "@/lib/money";

export type HoldItem = { title: string; subtitle?: string; code?: string; photo?: string; qty: number; unitCents: number };

/**
 * Prototype stand-in for the HitPay payment page, with the "Held for you"
 * countdown (motion 4). In production the order is reserved for 15 minutes
 * (Deliverable 8) while the shopper pays on HitPay; an abandoned or expired
 * payment releases the items (Deliverable 7). Here the hold lives only in this
 * panel: Cancel or expiry flips unique pieces back to Available.
 */
export function HoldPanel({
  items,
  totalCents,
  speed,
  onPaid,
  onCancel,
}: {
  items: HoldItem[];
  totalCents: number;
  speed: number;
  onPaid: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const warnBar = useRef<HTMLSpanElement>(null);
  const [label, setLabel] = useState("15:00");
  const [warning, setWarning] = useState(false);
  const [expired, setExpired] = useState(false);
  // Keep the latest callback without restarting the countdown when the parent re-renders.
  const cancel = useRef(onCancel);
  cancel.current = onCancel;

  useEffect(() => {
    heading.current?.focus();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const v = holdView(now - start, { speed, reduced });
      const scale = `scaleX(${v.fraction.toFixed(4)})`;
      if (bar.current) bar.current.style.transform = scale;
      if (warnBar.current) warnBar.current.style.transform = scale;
      setLabel(v.label);
      setWarning(v.warning);
      if (v.expired) {
        setExpired(true);
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && cancel.current();
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
    };
  }, [speed]);

  return (
    <div className="fixed inset-0 z-[75] flex items-end justify-center bg-black/55 p-0 backdrop-blur-sm sm:items-center sm:p-6">
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="surface-reading max-h-[92dvh] w-full max-w-[520px] overflow-y-auto rounded-t-2xl bg-surface-2 p-6 text-fg shadow-2xl sm:rounded-2xl md:p-8" data-surface="reading">
        <p className="eyebrow">Prototype: stands in for the HitPay payment page</p>
        <h2 id={titleId} ref={heading} tabIndex={-1} className="t-title mt-3 text-[26px] outline-none">
          Held for you while you pay
        </h2>

        <div className="mt-6">
          <div className="flex items-baseline justify-between gap-4">
            <span data-hold-remaining className="font-heading font-wider tabular text-[44px] leading-none font-extrabold">
              {label}
            </span>
            <span className="t-small text-fg-2">{expired ? "Hold ended" : "minutes left"}</span>
          </div>
          <div className="relative mt-4 h-1.5 overflow-hidden rounded-full bg-surface-3">
            <span ref={bar} className="absolute inset-0 origin-left rounded-full bg-gradient-to-r from-glow-2 to-glow" />
            <span ref={warnBar} className={`absolute inset-0 origin-left rounded-full bg-warn transition-opacity duration-500 ${warning ? "opacity-100" : "opacity-0"}`} />
          </div>
          <p aria-live="polite" className="t-small mt-3 min-h-[2.6em] text-fg-2">
            {expired
              ? "The hold ended and the items are back on sale."
              : warning
                ? "Under two minutes left. Finish paying to keep these items."
                : "Nobody else can buy these items while you pay."}
          </p>
        </div>

        <ul className="mt-4 border-t border-line">
          {items.map((it) => (
            <li key={(it.code ?? it.title) + (it.subtitle ?? "")} className="flex items-center gap-4 border-b border-line py-3">
              <div className="w-12 shrink-0 overflow-hidden rounded-lg">
                <Photo src={it.photo} alt={it.title} tone={it.code ? "specimen" : "white"} compact sizes="48px" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-semibold">{it.title}</p>
                <p className="t-small text-fg-2">
                  {it.code ?? it.subtitle}
                  {it.qty > 1 ? ` × ${it.qty}` : ""}
                </p>
              </div>
              {it.code && <StatusFlip status={expired ? "AVAILABLE" : "RESERVED"} from="AVAILABLE" />}
            </li>
          ))}
        </ul>

        <p className="mt-4 flex justify-between text-[17px] font-semibold">
          <span>Total</span>
          <span className="tabular">{formatPrice(totalCents)}</span>
        </p>

        <div className="mt-6 flex flex-col gap-3">
          {expired ? (
            <button type="button" className="btn btn-primary btn-lg w-full" onClick={onCancel}>
              Start again
            </button>
          ) : (
            <button type="button" className="btn btn-primary btn-lg w-full" onClick={onPaid}>
              Simulate successful payment
            </button>
          )}
          {!expired && (
            <button type="button" className="btn btn-quiet btn-lg w-full" onClick={onCancel}>
              Cancel and return to checkout
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
