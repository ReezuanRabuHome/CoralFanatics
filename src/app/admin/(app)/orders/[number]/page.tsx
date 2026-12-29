import type { Metadata } from "next";
import { MoveDone } from "./MoveDone";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, MessageCircle, Phone, Printer } from "lucide-react";
import { mediaUrl, NoPhoto } from "@/components/admin/CoralCard";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { formatPrice } from "@/lib/money";
import { requirePermission } from "@/modules/auth/session";
import { METHOD_LABEL } from "@/modules/orders/fulfilment";
import { getOrder } from "@/modules/orders/read";
import { FulfilmentPill, PaymentPill } from "../../pills";
import { addressLines, placedAt, placedAtLong, scheduledText } from "../format";
import { NoteForm, OrderActions } from "./OrderActions";
import { PreOrderPanel } from "./PreOrderPanel";
import { Timeline } from "./Timeline";
import { paymentMethodLabel } from "@/modules/payments/method-label";

export async function generateMetadata({ params }: { params: Promise<{ number: string }> }): Promise<Metadata> {
  return { title: (await params).number.toUpperCase() };
}

/** Singapore numbers for WhatsApp: digits only, with 65 in front of an 8-digit local number. */
const whatsapp = (phone: string) => {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 8 ? `65${digits}` : digits;
};

export default async function OrderPage({ params }: { params: Promise<{ number: string }> }) {
  const actor = await requirePermission("orders.view");
  const r = await getOrder(actor, (await params).number);
  if (!r.ok) notFound();
  const o = r.order;
  const card = o.payments.find((p) => p.status === "COMPLETED" || p.status === "REFUNDED");

  return (
    <div className="mx-auto max-w-[1200px]">
      <Link href="/admin/orders" className="-my-2 inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Orders
      </Link>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="tabular font-heading text-[30px] leading-tight font-medium">{o.number}</h1>
          <p className="mt-1 text-fg-2">
            Placed {placedAtLong(o.placedAt)} · {METHOD_LABEL[o.method]}
          </p>
        </div>
        <Link
          href={`/admin/orders/${o.number}/packing-slip`}
          className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          <Printer className="size-4" aria-hidden />
          Print packing slip
        </Link>
      </div>

      <div className="mt-5 flex flex-wrap gap-x-8 gap-y-3 rounded-[10px] border border-line bg-surface-2 px-5 py-4">
        <div>
          <p className="text-xs text-fg-2">Payment</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span data-testid="payment-status">
              <PaymentPill v={o.paymentStatus} />
            </span>
            <span className="text-xs text-fg-2">
              Set by HitPay{card?.method ? ` · ${paymentMethodLabel(card.method)}` : ""}
              {card?.reference ? ` · ref ${card.reference}` : ""}
            </span>
          </div>
        </div>
        <div>
          <p className="text-xs text-fg-2">Fulfilment</p>
          <div className="mt-1" data-testid="fulfilment-status">
            <FulfilmentPill v={o.fulfilmentStatus} />
          </div>
        </div>
        <div>
          <p className="text-xs text-fg-2">{o.method === "COLLECTION" ? "Collection" : "Delivery"}</p>
          <p className="mt-1 font-semibold">
            {o.preOrder && !o.scheduledDate ? "To arrange when the pre-order arrives" : scheduledText(o.scheduledDate, o.scheduledWindow)}
          </p>
        </div>
      </div>

      {o.preOrder && (
        <PreOrderPanel
          number={o.number}
          method={o.method}
          arrivedAt={o.preOrder.arrivedAt}
          scheduledDate={o.scheduledDate}
          scheduledWindow={o.scheduledWindow}
          can={{ markArrived: o.can.markArrived, setDay: o.can.setDay }}
        />
      )}

      <OrderActions
        order={{
          number: o.number,
          status: o.status,
          paymentStatus: o.paymentStatus,
          fulfilmentStatus: o.fulfilmentStatus,
          method: o.method,
          nextStep: o.nextStep,
          needsReview: o.needsReview,
          reviewReason: o.reviewReason,
          refundableCents: o.refundableCents,
          extraCents: o.extraCents,
          // A pre-order line took no stock, so cancelling has nothing to keep off the shelf for it.
          items: o.items.map((i) => ({ title: i.title, code: i.code, size: i.size, variantId: i.preOrder ? null : i.variantId, quantity: i.quantity })),
          can: { advance: o.can.advance, cancel: o.can.cancel, refund: o.can.refund, resolveReview: o.can.resolveReview },
        }}
      />

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Items</CardTitle>
            </CardHeader>
            <ul className="divide-y divide-line">
              {o.items.map((i, n) => (
                <li key={n} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3">
                  <div className="size-12 shrink-0 overflow-hidden rounded-[6px] bg-[#06090b]">
                    {i.imageKey ? (
                      // eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route
                      <img src={mediaUrl(i.imageKey)} alt="" className="size-full object-cover" loading="lazy" />
                    ) : (
                      <NoPhoto small />
                    )}
                  </div>
                  {/* On a phone the name takes the line beside the photo; the price and line total go below it. */}
                  <div className="min-w-0 flex-1 basis-[calc(100%-4rem)] sm:basis-0">
                    <p className="font-semibold">{i.title}</p>
                    {i.code ? (
                      <p className="t-id text-fg-2">{i.code}</p>
                    ) : (
                      <p className="text-[13px] text-fg-2">{[i.size, i.sku, i.preOrder ? "Pre-order" : null].filter(Boolean).join(" · ")}</p>
                    )}
                    {i.heldAt.length > 0 && (
                      <p className="text-[13px] text-fg-2" data-held-at="">
                        {o.method === "DELIVERY" ? "From " : "Held at "}
                        {i.heldAt.map((h) => (i.code || i.heldAt.length === 1 ? h.outlet : `${h.outlet} (${h.quantity})`)).join(", ")}
                      </p>
                    )}
                  </div>
                  <span className="tabular ml-16 text-fg-2 sm:ml-0">
                    {formatPrice(i.unitCents)} × {i.quantity}
                  </span>
                  <span className="tabular ml-auto w-24 text-right font-semibold sm:ml-0">{formatPrice(i.lineCents)}</span>
                </li>
              ))}
            </ul>
            <dl className="space-y-1.5 border-t border-line px-5 py-4">
              <div className="flex justify-between">
                <dt className="text-fg-2">Subtotal</dt>
                <dd className="tabular">{formatPrice(o.subtotalCents)}</dd>
              </div>
              {o.member && (
                <div className="flex justify-between gap-3" data-member-discount="">
                  <dt className="text-fg-2">
                    Member discount, code{" "}
                    <Link href={`/admin/customers/members/${o.member.id}`} className="t-id text-fg underline underline-offset-2 hover:text-accent">
                      {o.member.code}
                    </Link>{" "}
                    ({o.member.ratePercent}%)
                  </dt>
                  <dd className="tabular">−{formatPrice(o.discountCents)}</dd>
                </div>
              )}
              {o.method === "DELIVERY" && (
                <div className="flex justify-between">
                  <dt className="text-fg-2">Delivery</dt>
                  <dd className="tabular">{formatPrice(o.deliveryFeeCents)}</dd>
                </div>
              )}
              {o.discountCents > 0 && !o.member && (
                <div className="flex justify-between">
                  <dt className="text-fg-2">Discount</dt>
                  <dd className="tabular">−{formatPrice(o.discountCents)}</dd>
                </div>
              )}
              <div className="flex justify-between pt-1 text-base font-semibold">
                <dt>Total</dt>
                <dd className="tabular">{formatPrice(o.totalCents)}</dd>
              </div>
            </dl>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Timeline</CardTitle>
            </CardHeader>
            <Timeline entries={o.timeline} />
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <Card className="p-5">
            <CardTitle>Customer</CardTitle>
            <p className="mt-3">{o.customer.name}</p>
            {o.customer.email && <p className="break-all text-fg-2">{o.customer.email}</p>}
            {o.customer.phone && (
              <div className="mt-2 flex flex-wrap gap-x-4">
                <a href={`tel:${o.customer.phone.replace(/\s/g, "")}`} className="inline-flex min-h-11 items-center gap-1.5 hover:underline">
                  <Phone className="size-4" aria-hidden />
                  {o.customer.phone}
                </a>
                <a
                  href={`https://wa.me/${whatsapp(o.customer.phone)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-1.5 font-semibold hover:underline"
                >
                  <MessageCircle className="size-4" aria-hidden />
                  WhatsApp
                </a>
              </div>
            )}
            {o.customer.anonymised && <p className="mt-2 text-[13px] text-fg-2">This customer&apos;s personal data was removed.</p>}
          </Card>

          <Card className="p-5">
            <CardTitle>{o.method === "COLLECTION" ? "Collection" : "Delivery"}</CardTitle>
            <p className="mt-3">
              {o.preOrder && !o.scheduledDate ? "To arrange when the pre-order arrives" : scheduledText(o.scheduledDate, o.scheduledWindow)}
            </p>
            {o.collectFrom && (
              <p className="mt-1" data-collect-from="">
                At <span className="font-semibold">{o.collectFrom.name}</span>
                <span className="block text-[13px] text-fg-2">{o.collectFrom.address}</span>
              </p>
            )}
            {o.moves.length > 0 && (
              <div className="mt-3 rounded-[6px] border border-line bg-surface-3 p-3 text-[14px]" data-moves="">
                <p className="font-semibold">To bring to {o.collectFrom?.name}</p>
                <ul className="mt-1 space-y-2">
                  {o.moves.map((m) => {
                    const done = o.movesDone.find((x) => x.move === m);
                    return (
                      <li key={m} className="flex flex-wrap items-center justify-between gap-2" data-move-done={done ? "true" : undefined}>
                        <span className={done ? "text-fg-2 line-through" : undefined}>{m}</span>
                        {done ? <span className="text-[13px] text-fg-2">Moved by {done.by}</span> : o.can.addNote && <MoveDone number={o.number} move={m} />}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {o.delivery && (
              <address className="mt-2 text-fg-2 not-italic">
                {addressLines(o.delivery).map((l) => (
                  <span key={l} className="block">
                    {l}
                  </span>
                ))}
              </address>
            )}
            {o.customerNote && (
              <p className="mt-3 rounded-[6px] bg-surface-3 p-3 text-[13px]">
                <span className="font-semibold">Customer note:</span> {o.customerNote}
              </p>
            )}
          </Card>

          <Card className="p-5">
            <CardTitle>Payment</CardTitle>
            <dl className="mt-3 space-y-1.5">
              <div className="flex justify-between gap-3">
                <dt className="text-fg-2">Paid</dt>
                <dd className="tabular">{formatPrice(o.paidCents)}</dd>
              </div>
              {o.refundedCents > 0 && (
                <div className="flex justify-between gap-3">
                  <dt className="text-fg-2">Refunded</dt>
                  <dd className="tabular">{formatPrice(o.refundedCents)}</dd>
                </div>
              )}
            </dl>
            {o.payments.length > 0 && (
              <ul className="mt-3 space-y-1 text-[13px] text-fg-2">
                {o.payments.map((p) => (
                  <li key={p.requestId} className="break-words">
                    {formatPrice(p.amountCents)} · {p.status.toLowerCase()}
                    {p.paidAt ? ` ${placedAt(p.paidAt)}` : ""}
                    {p.reference ? ` · ref ${p.reference}` : ""}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="p-5">
            <CardTitle>Internal notes</CardTitle>
            {o.notes.length === 0 ? (
              <p className="mt-3 text-fg-2">No notes yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {o.notes.map((n) => (
                  <li key={n.id} className="rounded-[6px] bg-surface-3 p-3 text-[13px]">
                    <p className="whitespace-pre-wrap">{n.body}</p>
                    <p className="mt-1 text-fg-2">
                      {n.by} · {placedAt(n.at)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {o.can.addNote && <NoteForm number={o.number} />}
          </Card>
        </div>
      </div>
    </div>
  );
}
