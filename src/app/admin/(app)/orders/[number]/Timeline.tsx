import { FULFILMENT_LABEL, PAYMENT_LABEL, type FulfilmentStatus, type PaymentStatus } from "@/modules/orders/fulfilment";
import type { OrderDetail } from "@/modules/orders/read";
import { placedAt } from "../format";

const ORDER_WORDS: Record<string, string> = {
  PENDING_PAYMENT: "Order placed",
  CONFIRMED: "Order confirmed",
  COMPLETED: "Order completed",
  CANCELLED: "Order cancelled",
  EXPIRED: "Hold ended without payment",
};

/** What one history row says, in plain words. */
function words(h: OrderDetail["timeline"][number]): { title: string; note: string | null } {
  if (h.field === "FULFILMENT") return { title: `Fulfilment: ${FULFILMENT_LABEL[h.to as FulfilmentStatus] ?? h.to}`, note: h.note };
  if (h.field === "PAYMENT") return { title: `Payment: ${PAYMENT_LABEL[h.to as PaymentStatus] ?? h.to}`, note: h.note };
  // An order row that didn't change the status (a review resolved) is just its note.
  if (h.from === h.to && h.note) return { title: h.note, note: null };
  const title = ORDER_WORDS[h.to] ?? h.to;
  return { title, note: h.note && h.note !== title ? h.note : null };
}

/** The order's history (OrderStatusHistory), oldest first, with who did each step. */
export function Timeline({ entries }: { entries: OrderDetail["timeline"] }) {
  if (entries.length === 0) return <p className="px-5 py-4 text-fg-2">Nothing recorded yet.</p>;
  return (
    <ol aria-label="Timeline" className="divide-y divide-line">
      {entries.map((h, i) => {
        const w = words(h);
        return (
          <li key={i} className="flex flex-wrap gap-x-4 gap-y-0.5 px-5 py-2.5">
            <span className="tabular w-28 shrink-0 text-fg-2">{placedAt(h.at)}</span>
            <span className="min-w-0 flex-1">
              {w.title}
              {w.note && <span className="block text-[13px] text-fg-2">{w.note}</span>}
            </span>
            <span className="text-[13px] text-fg-2">{h.by}</span>
          </li>
        );
      })}
    </ol>
  );
}
