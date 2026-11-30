import Link from "next/link";
import { PrototypeMarker } from "@/components/admin/PrototypeMarker";
import { notFound } from "next/navigation";
import { ChevronLeft, MessageCircle, Printer } from "lucide-react";
import { getProduct, getSpecimen, sampleOrders } from "@/data/sample";
import { formatPrice } from "@/lib/money";
import { PhotoPlaceholder } from "@/components/PhotoPlaceholder";
import { FulfilmentPill, PaymentPill } from "../../pills";
import { fulfilment } from "@/config/placeholders";
import { requirePermission } from "@/modules/auth/session";

export default async function OrderDetail({ params }: { params: Promise<{ number: string }> }) {
  await requirePermission("orders.view");
  const { number } = await params;
  const order = sampleOrders.find((o) => o.number === number);
  if (!order) notFound();

  // Sample line items for the detail layout
  const coral = getSpecimen("CF-SPS-0142")!;
  const salt = getProduct("reef-salt-mix")!;
  const lines = [
    { title: coral.species, sub: coral.code, unit: coral.priceCents, qty: 1, livestock: true },
    { title: salt.name, sub: salt.variants[0]!.name, unit: salt.variants[0]!.priceCents, qty: 1, livestock: false },
  ];
  const subtotal = lines.reduce((n, l) => n + l.unit * l.qty, 0);
  const delivery = fulfilment.deliveryFeeCents;

  const timeline: [string, string, string][] = [
    ["14:22", "Checkout created · 1 specimen + 1 item reserved", "System"],
    ["14:24", "Payment confirmed via HitPay webhook (PayNow)", "Webhook"],
    ["14:24", "Stock committed · CF-SPS-0142 marked sold", "System"],
    ["14:24", "Confirmation email sent to customer", "System"],
    ["15:10", "Fulfilment → Preparing", "Staff (sample)"],
  ];

  return (
    <div className="mx-auto max-w-[1200px]">
      <PrototypeMarker phase={6} />
      <Link href="/admin/orders" className="inline-flex items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" />
        Orders
      </Link>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="tabular font-heading text-[30px] leading-tight font-medium">#{order.number}</h1>
          <p className="mt-1 text-fg-2">
            {order.date} · {order.method}
          </p>
        </div>
        <div className="flex gap-2">
          <button className="inline-flex h-9 items-center gap-2 rounded-[6px] border border-line bg-surface-2 px-3 font-semibold hover:bg-surface-3/50">
            <Printer className="size-4" />
            Packing slip
          </button>
          <button className="inline-flex h-9 items-center rounded-[6px] bg-accent px-3 font-semibold text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]">
            Mark out for delivery
          </button>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-x-8 gap-y-3 rounded-[10px] border border-line bg-surface-2 px-5 py-4">
        <div>
          <p className="text-xs text-fg-2">Payment</p>
          <div className="mt-1 flex items-center gap-2">
            <PaymentPill v={order.payment} />
            <span className="text-xs text-fg-2">Set by HitPay only</span>
          </div>
        </div>
        <div>
          <p className="text-xs text-fg-2">Fulfilment</p>
          <div className="mt-1">
            <FulfilmentPill v={order.fulfilment} />
          </div>
        </div>
        <div>
          <p className="text-xs text-fg-2">Scheduled</p>
          <p className="mt-1 font-semibold">{order.scheduled} · PM [window TBC]</p>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <section className="rounded-[10px] border border-line bg-surface-2">
            <h2 className="border-b border-line px-5 py-3 font-semibold">Items</h2>
            <ul className="divide-y divide-line">
              {lines.map((l) => (
                <li key={l.sub} className="flex items-center gap-4 px-5 py-3">
                  <div className="w-12 shrink-0">
                    <PhotoPlaceholder label={l.title} tone={l.livestock ? "specimen" : "dark"} compact rounded={false} />
                  </div>
                  <div className="flex-1">
                    <p className="font-semibold">
                      {l.livestock && (
                        <span className="mr-1 text-gold-text" title="Livestock">
                          ◆
                        </span>
                      )}
                      {l.title}
                    </p>
                    <p className={l.livestock ? "t-id text-fg-2" : "text-[13px] text-fg-2"}>{l.sub}</p>
                  </div>
                  <span className="tabular text-fg-2">
                    {formatPrice(l.unit)} × {l.qty}
                  </span>
                  <span className="tabular w-24 text-right font-semibold">{formatPrice(l.unit * l.qty)}</span>
                </li>
              ))}
            </ul>
            <dl className="space-y-1.5 border-t border-line px-5 py-4">
              <div className="flex justify-between">
                <dt className="text-fg-2">Subtotal</dt>
                <dd className="tabular">{formatPrice(subtotal)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-fg-2">Delivery</dt>
                <dd className="tabular">{formatPrice(delivery)}</dd>
              </div>
              <div className="flex justify-between pt-1 text-base font-semibold">
                <dt>Total</dt>
                <dd className="tabular">{formatPrice(subtotal + delivery)}</dd>
              </div>
            </dl>
          </section>

          <section className="rounded-[10px] border border-line bg-surface-2">
            <h2 className="border-b border-line px-5 py-3 font-semibold">Timeline</h2>
            <ol className="space-y-3 px-5 py-4">
              {timeline.map(([t, e, who]) => (
                <li key={t + e} className="flex gap-4">
                  <span className="tabular w-12 shrink-0 text-fg-2">{t}</span>
                  <span className="flex-1">{e}</span>
                  <span className="text-xs text-fg-2">{who}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <div className="space-y-6">
          <section className="rounded-[10px] border border-line bg-surface-2 p-5">
            <h2 className="font-semibold">Customer</h2>
            <p className="mt-3">{order.customer}</p>
            <p className="text-fg-2">customer@example.com</p>
            <p className="text-fg-2">+65 8XXX XXXX</p>
            <button className="mt-3 inline-flex items-center gap-1.5 font-semibold hover:underline">
              <MessageCircle className="size-4" />
              WhatsApp customer
            </button>
          </section>
          <section className="rounded-[10px] border border-line bg-surface-2 p-5">
            <h2 className="font-semibold">{order.method}</h2>
            <p className="mt-3 text-fg-2">[Sample address] Blk 123 Sample Street 45, #12-345, Singapore 123456</p>
            <p className="mt-2">{order.scheduled}, [window TBC]</p>
          </section>
          <section className="rounded-[10px] border border-line bg-surface-2 p-5">
            <h2 className="font-semibold">Internal notes</h2>
            <p className="mt-3 rounded-[6px] bg-surface-3 p-3 text-[13px]">Customer prefers WhatsApp updates. (sample)</p>
            <textarea
              className="mt-3 w-full rounded-[6px] border border-field bg-surface-2 p-2.5 text-[13px] text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
              rows={2}
              placeholder="Add a note (staff only)"
            />
          </section>
        </div>
      </div>
    </div>
  );
}
