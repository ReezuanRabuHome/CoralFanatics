import "server-only";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { allows } from "./common";
import { sgDay } from "@/modules/shared/table-query";
import { FULFILMENT_LABEL, METHOD_LABEL, PAYMENT_LABEL } from "./fulfilment";
import { allOutlets } from "@/modules/outlets/read";
import { describeOrderFilters, describeOrderSort, TAB_LABEL, type OrderQuery } from "./query";
import { listOrders } from "./read";

/**
 * The Orders list as an Excel sheet: exactly the rows the table shows, in the same order (one query: listOrders).
 *
 * A file of every customer's name, email and phone is a customer data export, which Deliverable 6 §10 gives the Owner
 * only (`customers.export`). For everyone else the contact columns are left out entirely: the sheet keeps the order
 * number, money, status and schedule, and the screen still shows contact details to those allowed to see them.
 */
const CONTACT_COLUMNS: SheetColumn[] = [
  { header: "Customer", key: "customer", type: "text", width: 24 },
  { header: "Email", key: "email", type: "text", width: 28 },
  { header: "Phone", key: "phone", type: "text", width: 14 },
];
const LEAD_COLUMNS: SheetColumn[] = [
  { header: "Order", key: "number", type: "text", width: 12 },
  { header: "Placed", key: "placed", type: "datetime", width: 18 },
];
const ORDER_COLUMNS: SheetColumn[] = [
  { header: "Items", key: "items", type: "int", width: 8 },
  { header: "Total", key: "total", type: "money", width: 12 },
  { header: "Discount", key: "discount", type: "money", width: 12 },
  { header: "Member code", key: "memberCode", type: "text", width: 14 },
  { header: "Payment", key: "payment", type: "text", width: 18 },
  { header: "Fulfilment", key: "fulfilment", type: "text", width: 20 },
  { header: "Method", key: "method", type: "text", width: 12 },
  { header: "Collect from", key: "outlet", type: "text", width: 22 },
  { header: "Scheduled", key: "scheduled", type: "date", width: 13 },
  { header: "Time", key: "window", type: "text", width: 14 },
  { header: "Needs review", key: "review", type: "text", width: 40 },
];

/** The most rows one export holds. A bigger result is refused with a message asking to narrow the filters. */
export const EXPORT_LIMIT = 5000;
export const exportTooBig = (limit = EXPORT_LIMIT) =>
  `This export would hold more than ${limit.toLocaleString("en-SG")} orders. Narrow the filters (a date range, say) and try again.`;

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

/** The whole filtered list (every page of it), up to `limit` rows (EXPORT_LIMIT; the tests pass a small one). */
export function exportOrders(
  actor: Actor,
  query: OrderQuery,
  opts: { now?: Date; limit?: number } = {},
): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "orders.view", "You don't have permission to see orders.");
    const limit = opts.limit ?? EXPORT_LIMIT;
    const listed = await listOrders(actor, query, { now: opts.now, take: limit + 1 });
    if (!listed.ok) throw new Error(listed.error);
    if (listed.orders.length > limit) refuse(exportTooBig(limit));
    const withContacts = (await allows(actor))("customers.export");
    const columns = [...LEAD_COLUMNS, ...(withContacts ? CONTACT_COLUMNS : []), ...ORDER_COLUMNS];

    const rows: Record<string, SheetValue>[] = listed.orders.map((o) => ({
      number: o.number,
      placed: o.placedAt,
      ...(withContacts ? { customer: o.customerName, email: o.email, phone: o.phone } : {}),
      items: o.itemCount,
      total: o.totalCents,
      discount: o.discountCents,
      memberCode: o.memberCode,
      payment: PAYMENT_LABEL[o.paymentStatus],
      fulfilment: FULFILMENT_LABEL[o.fulfilmentStatus],
      method: METHOD_LABEL[o.method],
      outlet: o.collectionOutlet,
      // The Singapore day at Singapore midnight, which the sheet writes as that calendar day.
      scheduled: o.scheduledDate ? new Date(`${o.scheduledDate}T00:00:00+08:00`) : null,
      window: o.scheduledWindow,
      review: o.needsReview ? (o.reviewReason ?? "Yes") : null,
    }));

    const outletNames = new Map((await allOutlets()).map((o) => [o.id, o.name]));
    const filters =
      describeOrderFilters(query, outletNames)
        .map((f) => f.text)
        .join("; ") || "None";
    const now = opts.now ?? new Date();
    const file = await writeWorkbook({ name: "Orders", columns, rows }, [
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
      // The filters by name only: the search words can be a customer's name, phone or email.
      after: { tab: query.tab, filters: describeOrderFilters(query).map((f) => f.param), sort: query.sort ?? null, rows: rows.length, contacts: withContacts },
    });
    return { file, filename: `coral-fanatics-orders-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
