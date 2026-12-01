import "server-only";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { FULFILMENT_LABEL, METHOD_LABEL, PAYMENT_LABEL } from "./fulfilment";
import { describeOrderFilters, describeOrderSort, TAB_LABEL, type OrderQuery } from "./query";
import { listOrders } from "./service";

/** The Orders list as an Excel sheet: exactly the rows the table shows, in the same order (one query: listOrders). */
const COLUMNS: SheetColumn[] = [
  { header: "Order", key: "number", type: "text", width: 12 },
  { header: "Placed", key: "placed", type: "datetime", width: 18 },
  { header: "Customer", key: "customer", type: "text", width: 24 },
  { header: "Email", key: "email", type: "text", width: 28 },
  { header: "Phone", key: "phone", type: "text", width: 14 },
  { header: "Items", key: "items", type: "int", width: 8 },
  { header: "Total", key: "total", type: "money", width: 12 },
  { header: "Payment", key: "payment", type: "text", width: 18 },
  { header: "Fulfilment", key: "fulfilment", type: "text", width: 20 },
  { header: "Method", key: "method", type: "text", width: 12 },
  { header: "Scheduled", key: "scheduled", type: "date", width: 13 },
  { header: "Time", key: "window", type: "text", width: 14 },
  { header: "Needs review", key: "review", type: "text", width: 40 },
];

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

export function exportOrders(actor: Actor, query: OrderQuery, opts: { now?: Date } = {}): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "orders.view", "You don't have permission to see orders.");
    const listed = await listOrders(actor, query, opts);
    if (!listed.ok) throw new Error(listed.error);

    const rows: Record<string, SheetValue>[] = listed.orders.map((o) => ({
      number: o.number,
      placed: o.placedAt,
      customer: o.customerName,
      email: o.email,
      phone: o.phone,
      items: o.itemCount,
      total: o.totalCents,
      payment: PAYMENT_LABEL[o.paymentStatus],
      fulfilment: FULFILMENT_LABEL[o.fulfilmentStatus],
      method: METHOD_LABEL[o.method],
      // The Singapore day at Singapore midnight, which the sheet writes as that calendar day.
      scheduled: o.scheduledDate ? new Date(`${o.scheduledDate}T00:00:00+08:00`) : null,
      window: o.scheduledWindow,
      review: o.needsReview ? (o.reviewReason ?? "Yes") : null,
    }));

    const filters =
      describeOrderFilters(query)
        .map((f) => f.text)
        .join("; ") || "None";
    const now = new Date();
    const file = await writeWorkbook({ name: "Orders", columns: COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ["Tab", TAB_LABEL[query.tab]],
      ["Filters", filters],
      ["Sort", describeOrderSort(query.sort, query.tab)],
      ["Rows", rows.length],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "order.exported",
      entityType: "order",
      entityId: "export",
      after: { tab: query.tab, filters, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-orders-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
