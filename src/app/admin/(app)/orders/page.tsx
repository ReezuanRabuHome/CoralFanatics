import type { Metadata } from "next";
import Link from "next/link";
import { PrototypeMarker } from "@/components/admin/PrototypeMarker";
import { sampleOrders } from "@/data/sample";
import { formatPrice } from "@/lib/money";
import { FulfilmentPill, PaymentPill } from "../pills";
import { requirePermission } from "@/modules/auth/session";

export const metadata: Metadata = { title: "Orders" };

export default async function OrdersList() {
  await requirePermission("orders.view");
  return (
    <div className="mx-auto max-w-[1280px]">
      <PrototypeMarker phase={6} />
      <h1 className="font-heading text-[30px] leading-tight font-medium">Orders</h1>
      <p className="mt-1 text-fg-2">Sample orders. Payment status is set only by HitPay; fulfilment is advanced by staff.</p>
      <div className="mt-6 overflow-x-auto rounded-[10px] border border-line bg-surface-2">
        <table className="w-full min-w-[820px] text-left">
          <thead className="text-xs text-fg-2">
            <tr className="border-b border-line">
              {["Order", "Date", "Customer", "Items", "Total", "Payment", "Fulfilment", "Method", "Scheduled"].map((h) => (
                <th key={h} className={`px-4 py-2.5 font-medium ${h === "Total" ? "text-right" : ""}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {sampleOrders.map((o) => (
              <tr key={o.number} className="h-12 hover:bg-surface-3/50">
                <td className="px-4">
                  <Link href={`/admin/orders/${o.number}`} className="tabular font-semibold hover:underline">
                    {o.number}
                  </Link>
                </td>
                <td className="px-4 text-fg-2">{o.date}</td>
                <td className="px-4">{o.customer}</td>
                <td className="tabular px-4">{o.items}</td>
                <td className="tabular px-4 text-right">{formatPrice(o.totalCents)}</td>
                <td className="px-4">
                  <PaymentPill v={o.payment} />
                </td>
                <td className="px-4">
                  <FulfilmentPill v={o.fulfilment} />
                </td>
                <td className="px-4">{o.method}</td>
                <td className="px-4 text-fg-2">{o.scheduled}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
