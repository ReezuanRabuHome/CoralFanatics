import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { store } from "@/config/placeholders";
import { storeAddress } from "@/lib/stores";
import { requirePermission } from "@/modules/auth/session";
import { METHOD_LABEL } from "@/modules/orders/fulfilment";
import { getOrder } from "@/modules/orders/read";
import { activeOutlets } from "@/modules/outlets/read";
import { addressLines, placedAtLong, scheduledText } from "../../format";
import { PrintButton } from "./PrintButton";

export async function generateMetadata({ params }: { params: Promise<{ number: string }> }): Promise<Metadata> {
  return { title: `Packing slip ${(await params).number.toUpperCase()}` };
}

/**
 * The packing slip (spec Decision 4): what to pack and who it's for, with a tick box per line and no prices.
 * Printed from the browser: the admin's menus are hidden and the page turns white with black text (globals.css).
 */
export default async function PackingSlip({ params }: { params: Promise<{ number: string }> }) {
  const actor = await requirePermission("orders.view");
  const r = await getOrder(actor, (await params).number);
  if (!r.ok) notFound();
  const o = r.order;
  const outlets = await activeOutlets();
  // The to-do: moves not yet ticked "Moved" on the order page.
  const toMove = o.moves.filter((m) => !o.movesDone.some((d) => d.move === m));

  return (
    <div className="mx-auto max-w-[760px]">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href={`/admin/orders/${o.number}`} className="-my-2 inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
          <ChevronLeft className="size-4" aria-hidden />
          Back to the order
        </Link>
        <PrintButton />
      </div>

      <article className="mt-4 rounded-[10px] border border-line bg-surface-2 p-5 sm:p-8 print:mt-0 print:border-0 print:p-0">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-4">
          <div>
            <p className="font-semibold">{store.name}</p>
            {outlets.map((s) => (
              <p key={s.id} className="text-[13px] text-fg-2">
                {s.name}: {storeAddress(s)}
              </p>
            ))}
            <h1 className="mt-1 font-heading text-[26px] leading-tight font-medium">Packing slip</h1>
          </div>
          <div className="text-right">
            <p className="tabular text-[18px] font-semibold">{o.number}</p>
            <p className="text-fg-2">Placed {placedAtLong(o.placedAt)}</p>
          </div>
        </header>

        <div className="grid gap-4 border-b border-line py-4 sm:grid-cols-2">
          <div>
            <h2 className="text-[13px] text-fg-2">Customer</h2>
            <p className="mt-1 font-semibold">{o.customer.name}</p>
            {o.customer.phone && <p>{o.customer.phone}</p>}
          </div>
          <div>
            <h2 className="text-[13px] text-fg-2">{METHOD_LABEL[o.method]}</h2>
            <p className="mt-1 font-semibold">{scheduledText(o.scheduledDate, o.scheduledWindow)}</p>
            {o.collectFrom && (
              <p data-collect-from="">
                At {o.collectFrom.name}: {o.collectFrom.address}
              </p>
            )}
            {o.delivery && (
              <address className="not-italic">
                {addressLines(o.delivery).map((l) => (
                  <span key={l} className="block">
                    {l}
                  </span>
                ))}
              </address>
            )}
          </div>
        </div>

        {toMove.length > 0 && (
          <div className="border-b border-line py-4" data-moves="">
            <h2 className="text-[13px] text-fg-2">To bring to {o.collectFrom?.name} first</h2>
            <ul className="mt-1 space-y-1">
              {toMove.map((m) => (
                <li key={m} className="flex items-start gap-3">
                  <input type="checkbox" aria-label={`Done: ${m}`} className="mt-0.5 size-5 shrink-0 accent-[var(--color-accent)]" />
                  <span>{m}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <table className="mt-2 w-full text-left">
          <caption className="sr-only">Items to pack</caption>
          <thead className="text-[13px] text-fg-2">
            <tr className="border-b border-line">
              <th scope="col" className="w-12 py-2 font-medium">
                Packed
              </th>
              <th scope="col" className="py-2 font-medium">
                Item
              </th>
              <th scope="col" className="w-16 py-2 text-right font-medium">
                Qty
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {o.items.map((i, n) => {
              const name = [i.title, i.code ?? i.size].filter(Boolean).join(" ");
              return (
                <tr key={n}>
                  <td className="py-3 align-top">
                    <input type="checkbox" aria-label={`Packed: ${name}`} className="size-6 accent-[var(--color-accent)]" />
                  </td>
                  <td className="py-3">
                    <p className="font-semibold">{i.title}</p>
                    {i.code ? (
                      <p className="t-id text-[13px]">{i.code}</p>
                    ) : (
                      <p className="text-[13px] text-fg-2">{[i.size, i.sku, i.preOrder ? "Pre-order" : null].filter(Boolean).join(" · ")}</p>
                    )}
                    {i.heldAt.length > 0 && (
                      <p className="text-[13px] text-fg-2" data-held-at="">
                        {o.method === "DELIVERY" ? "From " : "Held at "}
                        {i.heldAt.map((h) => (i.code || i.heldAt.length === 1 ? h.outlet : `${h.outlet} (${h.quantity})`)).join(", ")}
                      </p>
                    )}
                  </td>
                  <td className="tabular py-3 text-right align-top text-[17px] font-semibold">{i.quantity}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {o.member && (
          // The slip shows no prices, so only the words: whoever packs it knows the customer is a member.
          <p className="mt-4 border-t border-line pt-4" data-member-discount="">
            Member discount ({o.member.ratePercent}%)
          </p>
        )}

        {o.customerNote && (
          <p className="mt-4 border-t border-line pt-4">
            <span className="font-semibold">Customer note:</span> {o.customerNote}
          </p>
        )}
      </article>
    </div>
  );
}
