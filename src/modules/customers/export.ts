import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import { isActorAllowed, type Actor } from "@/modules/auth/session";
import { refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { describeCustomerFilters, describeCustomerSort, type CustomerQuery } from "./query";
import { shopAddresses } from "@/modules/settings/notifications";
import { emailRowsWhere, listCustomers, NO_PDPA, NOT_FOUND, paymentEventIds } from "./service";

/**
 * Two exports, both the Owner's only (Deliverable 6 §10):
 * - the Customers list as an Excel sheet (`customers.export`): exactly the rows the list shows, in its order;
 * - one customer's data as JSON (`customers.pdpa`): everything held about them, for a PDPA access request.
 */

export const NO_EXPORT = "Only the Owner can export customer data.";

const COLUMNS: SheetColumn[] = [
  { header: "Name", key: "name", type: "text", width: 26 },
  { header: "Email", key: "email", type: "text", width: 30 },
  { header: "Phone", key: "phone", type: "text", width: 16 },
  { header: "Orders", key: "orders", type: "int", width: 9 },
  { header: "Total spent", key: "spent", type: "money", width: 13 },
  { header: "Last order", key: "last", type: "datetime", width: 18 },
  { header: "Marketing consent", key: "consent", type: "text", width: 18 },
];

/** The most rows one export holds. */
export const EXPORT_LIMIT = 5000;
export const exportTooBig = (limit = EXPORT_LIMIT) =>
  `This export would hold more than ${limit.toLocaleString("en-SG")} customers. Narrow the filters and try again.`;

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

/** The whole filtered list (every page of it), up to `limit` rows. */
export function exportCustomers(
  actor: Actor,
  query: CustomerQuery,
  opts: { now?: Date; limit?: number } = {},
): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "customers.export", NO_EXPORT);
    const limit = opts.limit ?? EXPORT_LIMIT;
    const listed = await listCustomers(actor, query, { take: limit + 1 });
    if (!listed.ok) throw new Error(listed.error);
    if (listed.customers.length > limit) refuse(exportTooBig(limit));
    // Total spent is revenue: the sheet carries it only for those who may see revenue (the list leaves it null otherwise).
    const revenue = await isActorAllowed(actor, "dashboard.revenue");
    const columns = COLUMNS.filter((c) => revenue || c.key !== "spent");
    const rows: Record<string, SheetValue>[] = listed.customers.map((c) => ({
      name: c.name,
      email: c.email,
      phone: c.phone,
      orders: c.orders,
      spent: revenue ? c.spentCents : null,
      last: c.lastOrderAt,
      consent: c.marketingConsent === null ? null : c.marketingConsent ? "Yes" : "No",
    }));
    const now = opts.now ?? new Date();
    const file = await writeWorkbook({ name: "Customers", columns, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      [
        "Filters",
        describeCustomerFilters(query)
          .map((f) => f.text)
          .join("; ") || "None",
      ],
      ["Sort", describeCustomerSort(query.sort)],
      ["Rows", rows.length],
      ["Totals", "Orders count paid orders, not those refunded in full. Total spent is paid less refunded."],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "customer.exported",
      entityType: "customer",
      entityId: "export",
      // The filters by name only: the search words can be a customer's name, phone or email.
      after: { filters: describeCustomerFilters(query).map((f) => f.param), sort: query.sort ?? null, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-customers-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}

// ── PDPA: everything held about one customer ──

/**
 * Internal fields that aren't the customer's data (secrets' hashes, the checkout's retry key, and the rate-limit key
 * an unpaid order holds for the open-hold limit; the IP itself is in the "order placed" audit row they get).
 */
const ORDER_OMIT = { accessTokenHash: true, requestHash: true, idempotencyKey: true, placedIpKey: true } as const;

/**
 * One customer's data as JSON: the customer and their saved addresses; every order with its items, payments, status
 * history and staff notes; any membership with the same email, with its codes; the emails about their orders or sent to them; the audit rows about them and their orders;
 * and the HitPay events for their orders. Nothing about anyone else: staff appear only as a role ("USER"), never by
 * id, name or address, and an audit row's IP and browser are kept only when the customer was the one acting.
 * Writes an audit row naming who exported whom, with no personal data.
 */
export function exportCustomerData(actor: Actor, id: string, opts: { now?: Date } = {}): Promise<Result<{ json: string; filename: string }>> {
  return run(async () => {
    await requireCan(actor, "customers.pdpa", NO_PDPA);
    const customer =
      (await prisma.customer.findUnique({ where: { id: String(id).slice(0, 100) }, include: { addresses: { orderBy: { id: "asc" } } } })) ?? refuse(NOT_FOUND);
    const orders = await prisma.order.findMany({
      where: { customerId: customer.id },
      orderBy: [{ createdAt: "asc" }, { number: "asc" }],
      omit: ORDER_OMIT,
      include: {
        items: { orderBy: { id: "asc" } },
        payments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
        history: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], omit: { userId: true } },
        notes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], omit: { userId: true } },
      },
    });
    const orderIds = orders.map((o) => o.id);
    const numbers = orders.map((o) => o.number);
    const emails = await prisma.$queryRaw<unknown[]>`
      SELECT id, "to", template, payload, status, attempts, "lastError", "sendAfter", "sentAt", "createdAt"
      FROM "EmailOutbox" WHERE ${emailRowsWhere(numbers, customer.email, await shopAddresses())} ORDER BY "createdAt", id`;
    const audits = await prisma.auditLog.findMany({
      where: { OR: [{ entityType: "customer", entityId: customer.id }, ...(orderIds.length ? [{ entityType: "order", entityId: { in: orderIds } }] : [])] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // A membership is held separately from online customers (memberships design): one whose email is this customer's is
    // theirs too, with every code it was ever given.
    const memberships = await prisma.membership.findMany({
      where: { email: { equals: customer.email, mode: "insensitive" } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: { codes: { orderBy: [{ issuedAt: "asc" }, { code: "asc" }], select: { code: true, issuedAt: true, retiredAt: true } } },
    });
    const eventIds = await paymentEventIds(prisma, orderIds, numbers);
    const events = eventIds.length
      ? await prisma.paymentEvent.findMany({ where: { id: { in: eventIds } }, orderBy: [{ receivedAt: "asc" }, { id: "asc" }] })
      : [];

    const now = opts.now ?? new Date();
    const data = {
      exportedAt: now.toISOString(),
      about: "Everything Coral Fanatics holds about this customer (PDPA access request). Money is in cents (SGD).",
      customer,
      orders,
      memberships,
      emails,
      auditLog: audits.map((a) => ({
        action: a.action,
        entityType: a.entityType,
        entityId: a.entityId,
        actorType: a.actorType,
        before: a.before,
        after: a.after,
        createdAt: a.createdAt,
        ...(a.actorType === "CUSTOMER" ? { ip: a.ip, userAgent: a.userAgent } : {}),
      })),
      paymentEvents: events.map((e) => ({
        id: e.id,
        paymentId: e.paymentId,
        provider: e.provider,
        dedupeKey: e.dedupeKey,
        eventType: e.eventType,
        payload: e.payload as Prisma.JsonValue,
        receivedAt: e.receivedAt,
        processedAt: e.processedAt,
        note: e.note,
        processingError: e.processingError,
      })),
    };
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "customer.data_exported",
      entityType: "customer",
      entityId: customer.id,
      after: { orders: orders.length, memberships: memberships.length, emails: emails.length, auditRows: audits.length, paymentEvents: events.length },
    });
    return { json: JSON.stringify(data, null, 2), filename: `coral-fanatics-customer-${customer.id}-${sgDay(now)}.json` };
  });
}
