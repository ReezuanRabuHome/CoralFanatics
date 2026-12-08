"use client";

import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { StorePhoto } from "@/components/store/StorePhoto";
import { StatusFlip } from "@/components/motion/StatusFlip";
import type { PhotoRef } from "@/modules/storefront/types";
import { holdView } from "@/lib/hold";
import { formatPrice } from "@/lib/money";

export type HoldItem = { title: string; subtitle?: string; code?: string; photo?: PhotoRef; qty: number; unitCents: number };

/**
 * - pay: the order is held; "Pay now" opens HitPay's payment page.
 * - confirming: back from HitPay, waiting for HitPay's confirmation (the webhook).
 * - received: HitPay says the payment went through; the shop is still confirming it.
 * - failed: the payment didn't go through at HitPay; Try again while the hold lasts.
 */
export type HoldMode = "pay" | "confirming" | "received" | "failed";

/**
 * "Held for you" (motion 4): the real hold on an order while the shopper pays on HitPay. The countdown runs to
 * `endsAt`, measured from `serverNow` (the server's clock when the hold was read), so a device with a wrong clock
 * still shows the right time left. The bar drains over the whole hold (`holdSeconds`); under reduced motion it
 * steps down once a minute instead. The corals flip to Reserved, and back to Available when the hold runs out.
 *
 * As a dialog (the checkout page) it is modal: focus moves in and stays, Escape closes it (`onClose`; the hold stays,
 * and checkout shows it again), the page behind doesn't scroll, and everything outside the dialog is `inert` while it
 * is open (screen readers and keyboards can't wander behind it), and no longer inert once it closes. Only the Cancel
 * button releases the hold. `inline` (the return page) shows the same panel in the page.
 */
export function HoldPanel({
  number,
  items,
  totalCents,
  memberDiscount = null,
  endsAt,
  serverNow,
  holdSeconds,
  mode,
  checkoutUrl,
  busy = false,
  error,
  onRetry,
  onCancel,
  onClose,
  inline = false,
}: {
  number: string;
  items: HoldItem[];
  totalCents: number;
  /** The member discount the order took (the server's rate and amount, never the code), shown above the total. */
  memberDiscount?: { ratePercent: number; cents: number } | null;
  endsAt: string;
  serverNow: string;
  holdSeconds: number;
  mode: HoldMode;
  checkoutUrl?: string | null;
  /** A Try again or Cancel request is on its way. */
  busy?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** Cancel (and Start again once the hold ran out). Without it there is no cancel button. */
  onCancel?: () => void;
  /** Escape: closes the dialog without touching the hold. Without it Escape does nothing. */
  onClose?: () => void;
  inline?: boolean;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const startAgain = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const warnBar = useRef<HTMLSpanElement>(null);
  // Time left when the hold was read on the server; the countdown carries on from there with this device's clock.
  const leftAtStart = Math.max(0, Date.parse(endsAt) - Date.parse(serverNow));
  const [label, setLabel] = useState(() => holdView(holdSeconds * 1000 - leftAtStart, { totalSeconds: holdSeconds }).label);
  const [warning, setWarning] = useState(false);
  const [expired, setExpired] = useState(leftAtStart <= 0);
  // Escape calls the latest onClose without re-running the dialog's effect (focus, scroll lock) when the parent re-renders.
  const close = useEffectEvent(() => onClose?.());

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = Date.now();
    const offset = holdSeconds * 1000 - leftAtStart;
    let frame = 0;
    const tick = () => {
      const v = holdView(offset + (Date.now() - start), { totalSeconds: holdSeconds, reduced });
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
    return () => cancelAnimationFrame(frame);
  }, [holdSeconds, leftAtStart]);

  useEffect(() => {
    if (inline) return;
    heading.current?.focus();
    // Modal behaviour: Escape closes (never cancels), Tab stays inside the dialog, the page behind does not scroll.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        return;
      }
      if (e.key !== "Tab" || !dialog.current) return;
      const focusable = Array.from(dialog.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], [tabindex]:not([tabindex='-1'])"));
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === heading.current || !dialog.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !dialog.current.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = overflow;
    };
  }, [inline]);

  // The page behind the modal is inert while it is open: every sibling of the overlay and of each of its ancestors up
  // to <body> (header, checkout form, footer). Only what this dialog made inert is restored when it closes.
  useEffect(() => {
    if (inline || !overlay.current) return;
    const made: HTMLElement[] = [];
    for (let node: HTMLElement | null = overlay.current; node?.parentElement && node !== document.body; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement.children)) {
        if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert || /^(SCRIPT|STYLE|LINK|TEMPLATE)$/.test(sibling.tagName)) continue;
        sibling.inert = true;
        made.push(sibling);
      }
    }
    return () => {
      for (const el of made) el.inert = false;
    };
  }, [inline]);

  // Waiting for HitPay's answer: the hold running out on screen doesn't decide anything (the shop's own check does).
  const waitingOnHitPay = mode === "confirming" || mode === "received";
  const ended = expired && !waitingOnHitPay;

  // When the hold ends, the focused pay button disappears: move focus to "Start again".
  useEffect(() => {
    if (ended) startAgain.current?.focus();
  }, [ended]);

  const message = ended
    ? "The hold ended and the items are back on sale."
    : mode === "confirming"
      ? "Confirming your payment…"
      : mode === "received"
        ? "Payment received, confirming…"
        : mode === "failed"
          ? `Payment didn't go through. Your items are still held for ${label}.`
          : warning
            ? "Under two minutes left. Finish paying to keep these items."
            : "Nobody else can buy these items while you pay.";

  // What screen readers hear: the same words, but never the ticking time, so the polite live region speaks once per
  // change of state (not every second). The visible sentence (with the time) is hidden from them; the countdown
  // itself is on screen above it.
  const spoken = !ended && mode === "failed" ? "Payment didn't go through. Your items are still held." : message;

  const panel = (
    <div
      ref={dialog}
      role={inline ? "region" : "dialog"}
      aria-modal={inline ? undefined : true}
      aria-labelledby={titleId}
      data-hold-panel=""
      data-hold-mode={ended ? "ended" : mode}
      data-hold-ends-at={endsAt}
      className={`surface-reading w-full max-w-[520px] bg-surface-2 p-6 text-fg md:p-8 ${inline ? "rounded-2xl border border-line" : "max-h-[92dvh] overflow-y-auto rounded-t-2xl shadow-2xl sm:rounded-2xl"}`}
      data-surface="reading"
    >
      <p className="eyebrow">
        Order <span data-order-number>{number}</span>
      </p>
      <h2 id={titleId} ref={heading} tabIndex={-1} className="t-title mt-3 text-[26px] outline-none">
        Held for you while you pay
      </h2>

      <div className="mt-6">
        <div className="flex items-baseline justify-between gap-4">
          <span data-hold-remaining className="tabular text-[44px] leading-none font-bold tracking-[-0.02em]">
            {label}
          </span>
          <span className="t-small text-fg-2">{expired ? "Hold ended" : "minutes left"}</span>
        </div>
        <div className="relative mt-4 h-1.5 overflow-hidden rounded-full bg-surface-3">
          <span ref={bar} className="absolute inset-0 origin-left rounded-full bg-gradient-to-r from-glow-2 to-glow" />
          <span
            ref={warnBar}
            className={`absolute inset-0 origin-left rounded-full bg-warn transition-opacity duration-500 ${warning ? "opacity-100" : "opacity-0"}`}
          />
        </div>
        <p aria-hidden="true" data-hold-message className="t-small mt-3 min-h-[2.6em] text-fg-2">
          {message}
        </p>
        <p aria-live="polite" data-hold-live className="sr-only">
          {spoken}
        </p>
      </div>

      <ul className="mt-4 border-t border-line">
        {items.map((it) => (
          <li key={(it.code ?? it.title) + (it.subtitle ?? "")} className="flex items-center gap-4 border-b border-line py-3">
            <div className="w-12 shrink-0 overflow-hidden rounded-lg">
              <StorePhoto photo={it.photo} alt={it.title} tone={it.code ? "specimen" : "white"} compact sizes="48px" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-semibold">{it.title}</p>
              <p className="t-small text-fg-2">
                {it.code ?? it.subtitle}
                {it.qty > 1 ? ` × ${it.qty}` : ""}
              </p>
            </div>
            {it.code && <StatusFlip status={ended ? "AVAILABLE" : "RESERVED"} from="AVAILABLE" />}
          </li>
        ))}
      </ul>

      {memberDiscount && memberDiscount.cents > 0 && (
        <p className="t-small mt-4 flex justify-between" data-testid="hold-member-discount">
          <span className="text-fg-2">Member discount ({memberDiscount.ratePercent}%)</span>
          <span className="tabular">−{formatPrice(memberDiscount.cents)}</span>
        </p>
      )}
      <p className={`${memberDiscount && memberDiscount.cents > 0 ? "mt-2" : "mt-4"} flex justify-between text-[17px] font-semibold`}>
        <span>Total</span>
        <span className="tabular">{formatPrice(totalCents)}</span>
      </p>

      {error && (
        <p role="alert" className="t-small mt-4 text-[#f5a090]">
          {error}
        </p>
      )}

      <div className="mt-6 flex flex-col gap-3">
        {ended ? (
          onCancel ? (
            <button ref={startAgain} type="button" className="btn btn-primary btn-lg w-full" onClick={onCancel} disabled={busy}>
              Start again
            </button>
          ) : null
        ) : mode === "pay" && checkoutUrl ? (
          <a href={checkoutUrl} className="btn btn-primary btn-lg w-full">
            Pay now
          </a>
        ) : mode === "failed" && onRetry ? (
          <button type="button" className="btn btn-primary btn-lg w-full" onClick={onRetry} disabled={busy}>
            {busy ? (
              <>
                <Loader2 className="size-4 animate-spin" /> Opening HitPay…
              </>
            ) : (
              "Try again"
            )}
          </button>
        ) : waitingOnHitPay ? (
          <p className="t-small flex items-center gap-2 text-fg-2">
            <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> This page updates by itself. Please keep it open.
          </p>
        ) : null}
        {!ended && onCancel && (mode === "pay" || mode === "failed") && (
          <button type="button" className="btn btn-quiet btn-lg w-full" onClick={onCancel} disabled={busy}>
            Cancel and return to checkout
          </button>
        )}
      </div>
    </div>
  );

  if (inline) return panel;
  return (
    <div ref={overlay} className="fixed inset-0 z-[75] flex items-end justify-center bg-black/55 p-0 backdrop-blur-sm sm:items-center sm:p-6">
      {panel}
    </div>
  );
}
