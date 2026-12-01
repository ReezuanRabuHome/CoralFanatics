import Link from "next/link";
import { formatPrice } from "@/lib/money";
import { AdjustDialog } from "@/app/admin/(app)/inventory/AdjustDialog";
import { StatePill } from "@/app/admin/(app)/inventory/StatePill";
import { isActorAllowed, type Actor } from "@/modules/auth/session";
import { MOVEMENT_LABEL } from "@/modules/inventory/query";
import { listMovements, listStock } from "@/modules/inventory/service";

const when = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Singapore" }).format(d);
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `-${Math.abs(n)}` : "0");

/** Each size's stock with an Adjust button, and the last ten changes. Shown to people who may adjust stock. */
export async function ProductStock({ actor, productId }: { actor: Actor; productId: string }) {
  const [stock, history] = await Promise.all([listStock(actor, { productIds: [productId] }), listMovements(actor, { productIds: [productId] })]);
  if (!stock.ok || !history.ok) return null;
  if (stock.rows.length === 0) return null;
  const canSetPrice = await isActorAllowed(actor, "catalog.price");
  const recent = history.rows.slice(0, 10);
  return (
    <div className="mt-6 space-y-6">
      <section aria-labelledby="stock-h" className="rounded-[10px] border border-line bg-surface-2 p-5">
        <h2 id="stock-h" className="font-heading text-[20px] font-medium">
          Stock
        </h2>
        <p className="mt-1 text-[14px] text-fg-2">Changes here are saved straight away, with who made them.</p>
        <ul className="mt-3 divide-y divide-line">
          {stock.rows.map((r) => (
            <li key={r.inventoryItemId} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
              <div className="min-w-0 flex-1 basis-48">
                <p className="font-semibold">
                  {r.variantName}
                  {r.archived && <span className="ml-2 text-[12px] font-semibold text-fg-2">Archived</span>}
                </p>
                <p className="text-[13px] text-fg-2">{r.sku}</p>
              </div>
              <p className="tabular text-[14px]">
                <span className="text-fg-2">On hand</span> {r.onHand} <span className="ml-2 text-fg-2">Reserved</span> {r.reserved}{" "}
                <span className="ml-2 text-fg-2">Available</span> {r.available}
              </p>
              <StatePill state={r.state} />
              <AdjustDialog
                target={{
                  inventoryItemId: r.inventoryItemId,
                  productName: r.productName,
                  variantName: r.variantName,
                  onHand: r.onHand,
                  reserved: r.reserved,
                  priceCents: r.priceCents,
                  isLivestock: r.isLivestock,
                  archived: r.archived,
                  canSetPrice,
                }}
              />
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="stock-history-h" className="rounded-[10px] border border-line bg-surface-2 p-5">
        <h2 id="stock-history-h" className="font-heading text-[20px] font-medium">
          Recent stock changes
        </h2>
        {recent.length === 0 ? (
          <p className="mt-2 text-fg-2">No stock changes yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line" aria-labelledby="stock-history-h">
            {recent.map((m) => (
              <li key={m.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2.5 text-[14px]">
                <span className="tabular w-10 font-semibold">{signed(m.delta)}</span>
                <span className="min-w-0 flex-1 basis-40">
                  {MOVEMENT_LABEL[m.type]}, {m.variantName}
                  {m.amountCents !== null ? ` · ${formatPrice(m.amountCents)}` : ""}
                  {m.onHandAfter !== null ? ` · ${m.onHandAfter} on hand after` : ""}
                  {m.reference ? ` · ref ${m.reference}` : ""}
                  {m.note ? <span className="block text-[13px] text-fg-2">{m.note}</span> : null}
                </span>
                <span className="text-[13px] text-fg-2">
                  {when(m.at)} · {m.userName ?? "System"}
                </span>
              </li>
            ))}
          </ul>
        )}
        <Link
          href={`/admin/inventory/history?product=${productId}`}
          className="mt-2 inline-flex min-h-11 items-center font-semibold text-fg underline hover:text-gold-text"
        >
          See the full history
        </Link>
      </section>
    </div>
  );
}
