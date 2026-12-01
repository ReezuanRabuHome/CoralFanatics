"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ACTION_FAILED } from "@/lib/action-failed";
import { formatPrice, parseDollars } from "@/lib/money";
import { addOrderNoteAction, advanceOrderAction, cancelOrderAdminAction, recordRefundAction, resolveReviewAction } from "@/modules/orders/actions";
import {
  CUSTOMER_EMAIL_STEPS,
  FULFILMENT_LABEL,
  stepButton,
  type FulfilmentMethod,
  type FulfilmentStatus,
  type OrderStatus,
  type PaymentStatus,
} from "@/modules/orders/fulfilment";
import { useHydrated } from "../../inventory/hydrated";

/** What the order page's buttons need. The server re-checks every rule and permission. */
export type OrderForActions = {
  number: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfilmentStatus: FulfilmentStatus;
  method: FulfilmentMethod;
  nextStep: FulfilmentStatus | null;
  needsReview: boolean;
  reviewReason: string | null;
  refundableCents: number;
  items: { title: string; code: string | null; size: string | null; variantId: string | null; quantity: number }[];
  can: { advance: boolean; cancel: boolean; refund: boolean; resolveReview: boolean };
};

type Ask = { kind: "advance"; step: FulfilmentStatus } | { kind: "cancel" } | { kind: "refund" } | { kind: "review"; outcome: "fulfil" | "refunded" };
/** A message after an action, sometimes with the next thing to do (record the refund, cancel the order). */
type Done = { text: string; next?: "refund" | "cancel" };
type Reply = { ok: true } | { ok: false; error: string };

const HANDED_OVER: FulfilmentStatus[] = ["COLLECTED", "DELIVERED"];
const dollars = (c: number) => (c / 100).toFixed(2);
const field =
  "min-h-[88px] w-full rounded-[6px] border border-field bg-surface-2 p-3 text-[15px] text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none";
const tick = "size-5 shrink-0 accent-[var(--color-accent)]";

export function OrderActions({ order: o }: { order: OrderForActions }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [ask, setAsk] = useState<Ask>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<Done>();
  const sold = o.status === "CONFIRMED" || o.status === "COMPLETED";
  const closed = o.status === "CANCELLED" || o.status === "EXPIRED";

  /** Runs an action; on success closes the dialog, says what happened and refreshes the page's data. */
  function run<R extends Reply>(fn: () => Promise<R>, after: (r: Extract<R, { ok: true }>) => Done) {
    setError(undefined);
    start(async () => {
      try {
        const r = await fn();
        if (!r.ok) return setError(r.error);
        setAsk(undefined);
        setDone(after(r as Extract<R, { ok: true }>));
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }
  const open = (a: Ask) => {
    setError(undefined);
    setDone(undefined);
    setAsk(a);
  };

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ask) return;
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? "");
    if (ask.kind === "advance") {
      const noEmail = f.get("noEmail") === "on";
      const emails = CUSTOMER_EMAIL_STEPS.includes(ask.step);
      return run(
        () => advanceOrderAction({ number: o.number, to: ask.step, emailCustomer: !noEmail }),
        (r) => ({
          text: `Marked ${FULFILMENT_LABEL[ask.step].toLowerCase()}.${
            !emails
              ? ""
              : r.emailQueued
                ? " The customer has been emailed."
                : noEmail
                  ? " The customer wasn't emailed."
                  : " The customer has no email address we can use."
          }`,
        }),
      );
    }
    if (ask.kind === "cancel") {
      const notReturnable = f.getAll("notReturnable").map(String);
      const keepOffShelf = [...new Set(f.getAll("keepOffShelf").map(String))];
      return run(
        () =>
          cancelOrderAdminAction({
            number: o.number,
            reason: text("reason"),
            // The step this screen showed: if someone advanced the order meanwhile, the cancel is refused as changed.
            fulfilmentStatus: o.fulfilmentStatus,
            ...(sold ? { notReturnable, keepOffShelf } : {}),
          }),
        (r) => ({ text: "Order cancelled.", next: o.can.refund && r.refundableCents > 0 ? "refund" : undefined }),
      );
    }
    if (ask.kind === "refund") {
      const amount = text("amount");
      const cents = parseDollars(amount);
      return run(
        () => recordRefundAction({ number: o.number, amount, reference: text("reference"), note: text("note") }),
        (r) => {
          const left = r.refundableCents - (cents ?? 0);
          return { text: `Refund of ${formatPrice(cents ?? 0)} recorded.`, next: left <= 0 && !closed && o.can.cancel ? "cancel" : undefined };
        },
      );
    }
    return run(
      () => resolveReviewAction({ number: o.number, outcome: ask.outcome, note: text("note"), reference: text("reference") }),
      () => ({ text: ask.outcome === "fulfil" ? "Review resolved. The order can be prepared." : "Refund recorded and the order closed." }),
    );
  }

  const handedOver = HANDED_OVER.includes(o.fulfilmentStatus);
  const corals = o.items.filter((i) => i.code);
  const counted = o.items.filter((i) => !i.code && i.variantId);

  return (
    <div data-hydrates="" data-ready={ready ? "true" : undefined}>
      <div className="space-y-3" aria-live="polite">
        {error && !ask && <Alert>{error}</Alert>}
        {done && (
          <Alert tone="success" className="flex flex-wrap items-center justify-between gap-3">
            <span>{done.text}</span>
            {done.next === "refund" && o.refundableCents > 0 && (
              <Button size="sm" className="h-11" onClick={() => open({ kind: "refund" })}>
                Record refund
              </Button>
            )}
            {done.next === "cancel" && o.can.cancel && (
              <Button size="sm" variant="danger" className="h-11" onClick={() => open({ kind: "cancel" })}>
                Cancel the order
              </Button>
            )}
          </Alert>
        )}
      </div>

      {o.needsReview && (
        <section aria-label="Needs review" className="mt-4 rounded-[10px] border border-[#f5c46a]/60 bg-[#f5c46a]/10 p-4">
          <h2 className="font-semibold">Needs review</h2>
          <p className="mt-1">{o.reviewReason ?? "This order needs a decision about its payment."}</p>
          {o.can.resolveReview ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button variant="outline" className="h-11" disabled={pending} onClick={() => open({ kind: "review", outcome: "refunded" })}>
                Refunded in HitPay
              </Button>
              {sold && (
                <Button variant="outline" className="h-11" disabled={pending} onClick={() => open({ kind: "review", outcome: "fulfil" })}>
                  Fulfil anyway
                </Button>
              )}
            </div>
          ) : (
            <p className="mt-2 text-[13px] text-fg-2">It can&apos;t be prepared until the Owner resolves it.</p>
          )}
        </section>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        {o.can.advance && o.nextStep && (
          <Button className="h-11" disabled={pending} onClick={() => open({ kind: "advance", step: o.nextStep! })}>
            {stepButton(o.nextStep)}
          </Button>
        )}
        {o.can.refund && (
          <Button variant="outline" className="h-11" disabled={pending} onClick={() => open({ kind: "refund" })}>
            Record refund
          </Button>
        )}
        {o.can.cancel && (
          <Button variant="danger" className="h-11" disabled={pending} onClick={() => open({ kind: "cancel" })}>
            Cancel order
          </Button>
        )}
      </div>

      <Dialog open={!!ask} onOpenChange={(v) => !v && (setAsk(undefined), setError(undefined))}>
        {ask && (
          <DialogContent
            className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
            title={
              ask.kind === "advance"
                ? `Mark ${o.number} as ${FULFILMENT_LABEL[ask.step].toLowerCase()}?`
                : ask.kind === "cancel"
                  ? `Cancel ${o.number}?`
                  : ask.kind === "refund"
                    ? "Record a refund"
                    : ask.outcome === "fulfil"
                      ? "Fulfil anyway?"
                      : "Refunded in HitPay?"
            }
            description={
              ask.kind === "advance"
                ? CUSTOMER_EMAIL_STEPS.includes(ask.step)
                  ? `The customer gets an email saying the order is ${FULFILMENT_LABEL[ask.step].toLowerCase()}.`
                  : ask.step === "COLLECTED" || ask.step === "DELIVERED"
                    ? "This finishes the order."
                    : undefined
                : ask.kind === "cancel"
                  ? sold
                    ? "The customer is emailed that the order is cancelled. Refund the payment in HitPay's dashboard, then record it here."
                    : "The items held for this order go back on sale and the customer is emailed."
                  : ask.kind === "refund"
                    ? "Make the refund in HitPay's dashboard first, then record it here. Recording it doesn't change stock."
                    : ask.outcome === "fulfil"
                      ? "The review flag is cleared and the order can be prepared."
                      : `Records a refund of everything not yet refunded (${formatPrice(o.refundableCents)}) and closes the order. Items sold to it go back on sale.`
            }
          >
            <form onSubmit={submit} noValidate className="space-y-4">
              {error && <Alert>{error}</Alert>}

              {ask.kind === "advance" && CUSTOMER_EMAIL_STEPS.includes(ask.step) && (
                <label className="flex min-h-11 items-center gap-3">
                  <input type="checkbox" name="noEmail" className={tick} />
                  Don&apos;t email the customer
                </label>
              )}

              {ask.kind === "cancel" && sold && (corals.length > 0 || counted.length > 0) && (
                <div className="space-y-3">
                  {corals.map((i) => (
                    <fieldset key={i.code} aria-label={`${i.title} ${i.code}`} className="rounded-[6px] border border-line p-3">
                      <p className="font-medium">
                        {i.title} <span className="t-id text-fg-2">{i.code}</span>
                      </p>
                      <label className="mt-1 flex min-h-11 items-center gap-3">
                        <input type="checkbox" name="notReturnable" value={i.code!} className={tick} />
                        Not returnable (died or handed over)
                      </label>
                      <p className="text-[13px] text-fg-2">Ticked, it goes to Unavailable (lost) instead of back on sale.</p>
                    </fieldset>
                  ))}
                  {counted.map((i, n) => (
                    <fieldset
                      key={`${i.variantId}-${n}`}
                      aria-label={`${i.title}${i.size ? `, ${i.size}` : ""}`}
                      className="rounded-[6px] border border-line p-3"
                    >
                      <p className="font-medium">
                        {i.title}
                        {i.size ? `, ${i.size}` : ""} <span className="tabular text-fg-2">× {i.quantity}</span>
                      </p>
                      <label className="mt-1 flex min-h-11 items-center gap-3">
                        <input type="checkbox" name="keepOffShelf" value={i.variantId!} defaultChecked={handedOver} className={tick} />
                        Keep off the shelf (already handed over)
                      </label>
                      <p className="text-[13px] text-fg-2">Unticked, the stock goes back on the shelf.</p>
                    </fieldset>
                  ))}
                </div>
              )}
              {ask.kind === "cancel" && (
                <div>
                  <Label htmlFor="cancel-reason">Reason</Label>
                  <Input id="cancel-reason" name="reason" maxLength={300} placeholder="e.g. The customer asked to cancel" />
                </div>
              )}

              {ask.kind === "refund" && (
                <>
                  <div>
                    <Label htmlFor="refund-amount">Amount (S$)</Label>
                    <Input
                      id="refund-amount"
                      name="amount"
                      inputMode="decimal"
                      defaultValue={dollars(o.refundableCents)}
                      aria-describedby="refund-max"
                      className="tabular"
                    />
                    <p id="refund-max" className="mt-1.5 text-[13px] text-fg-2">
                      Up to {formatPrice(o.refundableCents)}. That is what the order asked HitPay for; if the review says the amount didn&apos;t match, check
                      what was actually paid in HitPay&apos;s dashboard.
                    </p>
                  </div>
                  <div>
                    <Label htmlFor="refund-reference">HitPay reference</Label>
                    <Input id="refund-reference" name="reference" maxLength={100} placeholder="Optional" />
                  </div>
                  <div>
                    <Label htmlFor="refund-note">Note</Label>
                    <Input id="refund-note" name="note" maxLength={500} placeholder="Optional, e.g. refunded to PayNow" />
                  </div>
                </>
              )}

              {ask.kind === "review" && (
                <>
                  {ask.outcome === "refunded" && (
                    <div>
                      <Label htmlFor="review-reference">HitPay reference</Label>
                      <Input id="review-reference" name="reference" maxLength={100} placeholder="Optional" />
                    </div>
                  )}
                  <div>
                    <Label htmlFor="review-note">Note</Label>
                    <textarea id="review-note" name="note" maxLength={500} className={field} placeholder="What was decided, and why" />
                  </div>
                </>
              )}

              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="outline" className="h-11" onClick={() => setAsk(undefined)}>
                  {ask.kind === "cancel" ? "Keep order" : "Back"}
                </Button>
                <Button type="submit" className="h-11" variant={ask.kind === "cancel" ? "danger" : "primary"} disabled={pending}>
                  {ask.kind === "advance"
                    ? stepButton(ask.step)
                    : ask.kind === "cancel"
                      ? "Cancel order"
                      : ask.kind === "refund"
                        ? "Record refund"
                        : ask.outcome === "fulfil"
                          ? "Fulfil anyway"
                          : "Record refund and close"}
                </Button>
              </div>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

/** Internal notes: Staff and the Owner add them; they are never shown to the customer. */
export function NoteForm({ number }: { number: string }) {
  const router = useRouter();
  const ready = useHydrated();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [body, setBody] = useState("");

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(undefined);
    start(async () => {
      try {
        const r = await addOrderNoteAction({ number, body });
        if (!r.ok) return setError(r.error);
        setBody("");
        router.refresh();
      } catch {
        setError(ACTION_FAILED);
      }
    });
  }

  return (
    <form onSubmit={submit} noValidate className="mt-3 space-y-2" data-hydrates="" data-ready={ready ? "true" : undefined}>
      {error && <Alert>{error}</Alert>}
      <label htmlFor="order-note" className="sr-only">
        Add a note
      </label>
      <textarea
        id="order-note"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        maxLength={1000}
        className={field}
        placeholder="Add a note (staff only, never shown to the customer)"
      />
      <Button type="submit" variant="outline" className="h-11" disabled={pending || !body.trim()}>
        Add note
      </Button>
    </form>
  );
}
