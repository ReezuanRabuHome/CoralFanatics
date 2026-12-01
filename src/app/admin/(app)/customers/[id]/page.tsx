import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft, MessageCircle, Phone } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { formatPrice } from "@/lib/money";
import { requirePermission } from "@/modules/auth/session";
import { getCustomer, type CustomerAddress } from "@/modules/customers/service";
import { METHOD_LABEL } from "@/modules/orders/fulfilment";
import { FulfilmentPill, PaymentPill } from "../../pills";
import { placedAt, placedAtLong } from "../../orders/format";
import { NotesForm } from "./NotesForm";
import { PdpaTools } from "./PdpaTools";

export const metadata: Metadata = { title: "Customer" };

/** Singapore numbers for WhatsApp: digits only, with 65 in front of an 8-digit local number. */
const whatsapp = (phone: string) => {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 8 ? `65${digits}` : digits;
};

const day = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" }).format(d);

function addressLines(a: CustomerAddress): string[] {
  return [
    a.recipientName ?? "",
    [a.block, a.street].filter(Boolean).join(" "),
    [a.unit, a.building].filter(Boolean).join(" "),
    a.postalCode ? `Singapore ${a.postalCode}` : "",
    a.phone ?? "",
  ].filter(Boolean);
}

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("customers.view");
  const r = await getCustomer(actor, (await params).id);
  if (!r.ok) notFound();
  const c = r.customer;

  return (
    <div className="mx-auto max-w-[1200px]">
      <Link href="/admin/customers" className="-my-2 inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Customers
      </Link>
      <h1 className="mt-2 font-heading text-[30px] leading-tight font-medium break-words">{c.name}</h1>
      <p className="mt-1 text-fg-2">Customer since {day(c.createdAt)}</p>

      {c.anonymisedAt && (
        <p className="mt-4 rounded-[10px] border border-line bg-surface-3 p-4">
          Anonymised on {day(c.anonymisedAt)}. Their personal data was removed; their orders and payments are kept.
        </p>
      )}

      <dl className="mt-5 flex flex-wrap gap-x-8 gap-y-3 rounded-[10px] border border-line bg-surface-2 px-5 py-4">
        <div>
          <dt className="text-xs text-fg-2">Paid orders</dt>
          <dd className="tabular mt-1 font-semibold" data-testid="customer-orders">
            {c.orderCount}
          </dd>
        </div>
        {c.spentCents !== null && (
          <div>
            <dt className="text-xs text-fg-2">Total spent</dt>
            <dd className="tabular mt-1 font-semibold" data-testid="customer-spent">
              {formatPrice(c.spentCents)}
            </dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-fg-2">Last order</dt>
          <dd className="mt-1 font-semibold">{c.lastOrderAt ? placedAtLong(c.lastOrderAt) : "None"}</dd>
        </div>
      </dl>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="min-w-0 space-y-6 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Orders</CardTitle>
            </CardHeader>
            {c.orders.length === 0 ? (
              <p className="px-5 py-4 text-fg-2">No orders.</p>
            ) : (
              <ul className="divide-y divide-line" aria-label="Orders">
                {c.orders.map((o) => (
                  <li key={o.number} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2">
                    <Link href={`/admin/orders/${o.number}`} className="tabular inline-flex min-h-11 items-center font-semibold hover:underline">
                      {o.number}
                    </Link>
                    <span className="text-[13px] text-fg-2">
                      {placedAt(o.placedAt)} · {METHOD_LABEL[o.method]}
                    </span>
                    <span className="flex flex-wrap gap-1.5">
                      <PaymentPill v={o.paymentStatus} />
                      <FulfilmentPill v={o.fulfilmentStatus} />
                    </span>
                    <span className="tabular ml-auto font-semibold">{formatPrice(o.totalCents)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-6">
          <Card className="p-5">
            <CardTitle>Contact</CardTitle>
            <p className="mt-3">{c.name}</p>
            {c.email && <p className="break-all text-fg-2">{c.email}</p>}
            {c.phone && (
              <div className="mt-2 flex flex-wrap gap-x-4">
                <a href={`tel:${c.phone.replace(/\s/g, "")}`} className="inline-flex min-h-11 items-center gap-1.5 hover:underline">
                  <Phone className="size-4" aria-hidden />
                  {c.phone}
                </a>
                <a
                  href={`https://wa.me/${whatsapp(c.phone)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-1.5 font-semibold hover:underline"
                >
                  <MessageCircle className="size-4" aria-hidden />
                  WhatsApp
                </a>
              </div>
            )}
            {c.marketingConsent !== null && (
              <p className="mt-2 text-[13px] text-fg-2">
                Marketing emails: {c.marketingConsent ? `agreed${c.consentAt ? ` on ${day(c.consentAt)}` : ""}` : "not agreed"}
              </p>
            )}
            {!c.can.viewFull && (
              <p className="mt-2 text-[13px] text-fg-2">Email, addresses, notes and marketing consent are shown to the Owner and the Developer.</p>
            )}
          </Card>

          {c.can.viewFull && (
            <Card className="p-5">
              <CardTitle>Addresses</CardTitle>
              {c.addresses.length === 0 ? (
                <p className="mt-3 text-fg-2">No addresses.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {c.addresses.map((a, i) => (
                    <li key={i}>
                      <p className="text-xs text-fg-2">{a.source === "saved" ? (a.label ?? "Saved") : "Delivered to"}</p>
                      <address className="text-fg not-italic">
                        {addressLines(a).map((l) => (
                          <span key={l} className="block">
                            {l}
                          </span>
                        ))}
                      </address>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          {c.can.viewFull && (
            <Card className="p-5">
              <CardTitle>Notes</CardTitle>
              <p className="mt-1 text-[13px] text-fg-2">Internal. Never shown to the customer.</p>
              {c.can.editNotes ? <NotesForm id={c.id} notes={c.notes} /> : <p className="mt-3 whitespace-pre-wrap text-fg-2">{c.notes || "No notes."}</p>}
            </Card>
          )}

          {c.can.pdpa && c.email && (
            <Card className="p-5">
              <section aria-label="Privacy (PDPA)">
                <CardTitle>Privacy (PDPA)</CardTitle>
                <PdpaTools customer={{ id: c.id, name: c.name, email: c.email, openOrders: c.openOrders, anonymised: !!c.anonymisedAt }} />
              </section>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
