import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { withDeadlockRetry } from "@/lib/db-retry";
import { ORDER_NEW_OWNER_TEMPLATE, type OrderEmailPayload } from "@/modules/checkout/order-email";
import { shopAddresses } from "@/modules/settings/notifications";
import type { FulfilmentMethod, FulfilmentStatus, OrderStatus, PaymentStatus } from "@/modules/orders/fulfilment";
import { allows } from "@/modules/orders/common";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { escapeLike } from "@/modules/storefront/search-terms";
import { ANONYMISED_NOTE, withoutCustomerDetails } from "@/modules/worker/outbox";
import { ANONYMISED_VALUE, customerChanges, orderChanges, scrubHitPayPayload } from "./anonymise";
import type { CustomerQuery } from "./query";

/**
 * Customers (Phase 6 spec, Goal 5; Deliverable 6 §7 and §10): the list with its totals, one customer's detail, their
 * internal notes, and the Owner's Anonymise. The PDPA data export is in export.ts.
 *
 * - Everyone with `customers.view` sees names, phones, order counts, totals and orders. Staff see nothing more: the
 *   email, addresses, notes and marketing consent need `customers.viewFull` (Owner and Developer). What a viewer may
 *   not see is never returned, so it never reaches the browser.
 * - Totals (spec Decision 6, and the owner's decision of 2 Dec): a customer's orders are those whose payment status is
 *   PAID or PARTIALLY_REFUNDED; an order refunded in full isn't counted (the Sales report still counts it). Total spent
 *   is what their Payment rows took (COMPLETED or REFUNDED) less what was refunded, over PAID, PARTIALLY_REFUNDED and
 *   REFUNDED orders (a full refund adds nothing): the same "paid" figure as the orders service's refund rules. The
 *   last order is the newest order of any status.
 * - Total spent is revenue: it needs `dashboard.revenue` (Staff only when the Owner turns on their "view revenue"
 *   toggle). Without it the figure isn't sent, and the list can't be sorted or filtered by it.
 */

type Tx = Prisma.TransactionClient;

export const NOT_FOUND = "That customer doesn't exist.";
export const NO_VIEW = "You don't have permission to see customers.";
export const NO_PDPA = "Only the Owner can use the PDPA tools.";
export const NO_NOTES = "Only the Owner and the Developer can edit customer notes.";
export const OPEN_ORDERS_REFUSAL = "Wait until open orders are finished or cancelled.";
export const TYPE_EMAIL = "Type the customer's email exactly as it is shown.";
export const ALREADY_ANONYMISED = "This customer is already anonymised.";
/** On an email the worker had already claimed when the customer was anonymised: it may be on its way. */
export const MAYBE_SENT_NOTE = "Customer anonymised; may have been sent";

/** The payment statuses whose orders count towards a customer's total spent (paid less refunded). */
const COUNTED = Prisma.sql`'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'`;
/** The payment statuses whose orders count as a customer's orders: not one refunded in full (the owner, 2 Dec). */
const COUNTED_ORDERS = Prisma.sql`'PAID', 'PARTIALLY_REFUNDED'`;

/**
 * An order still in progress: waiting for payment, waiting for the Owner's review, or paid and not yet handed over or
 * cancelled. A customer with one can't be anonymised (it would take the details needed to finish it).
 */
export const openOrderWhere: Prisma.OrderWhereInput = {
  OR: [
    { status: "PENDING_PAYMENT" },
    { needsReview: true },
    {
      status: { in: ["CONFIRMED", "COMPLETED"] },
      paymentStatus: { in: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] },
      fulfilmentStatus: { notIn: ["COLLECTED", "DELIVERED", "CANCELLED"] },
    },
  ],
};

// ── The list ──

export type CustomerRow = {
  id: string;
  name: string;
  /** Null for those who may not see emails (Staff: name and phone only). */
  email: string | null;
  phone: string | null;
  /** Paid orders (PAID, PARTIALLY_REFUNDED); not one refunded in full. */
  orders: number;
  /** Paid less refunded, in cents. Null for those who may not see revenue. */
  spentCents: number | null;
  /** The newest order, of any status. */
  lastOrderAt: Date | null;
  /** Null for those who may not see it. */
  marketingConsent: boolean | null;
  anonymised: boolean;
};

export type CustomerList = { customers: CustomerRow[]; total: number };

/** The most rows the list shows on one page. */
export const CUSTOMERS_PAGE_SIZE = 200;

type StatsRow = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  consent: boolean;
  anonymisedAt: Date | null;
  orders: number;
  spent: bigint;
  lastOrderAt: Date | null;
  total: number;
};

/** Every customer with their totals, filtered, sorted and paged in one query. `total` counts the filtered rows. */
function selectCustomers(where: Prisma.Sql[], order: Prisma.Sql, page: { skip?: number; take?: number } = {}): Promise<StatsRow[]> {
  return prisma.$queryRaw<StatsRow[]>`
    WITH stats AS (
      SELECT c.id, c.name, c.email, c.phone, c."marketingConsent" AS consent, c."anonymisedAt",
        COALESCE(o.paid, 0)::int AS orders, COALESCE(p.spent, 0)::bigint AS spent, o.last AS "lastOrderAt"
      FROM "Customer" c
      LEFT JOIN (
        SELECT "customerId", (count(*) FILTER (WHERE "paymentStatus" IN (${COUNTED_ORDERS})))::int AS paid, max("createdAt") AS last
        FROM "Order" GROUP BY "customerId"
      ) o ON o."customerId" = c.id
      LEFT JOIN (
        SELECT ord."customerId", sum(COALESCE(pay."takenCents", pay."amountCents") - pay."refundedCents") AS spent
        FROM "Payment" pay JOIN "Order" ord ON ord.id = pay."orderId"
        WHERE pay.status IN ('COMPLETED', 'REFUNDED') AND ord."paymentStatus" IN (${COUNTED})
        GROUP BY ord."customerId"
      ) p ON p."customerId" = c.id
    )
    SELECT *, (count(*) OVER ())::int AS total FROM stats
    WHERE ${where.length ? Prisma.join(where, " AND ") : Prisma.sql`TRUE`}
    ORDER BY ${order}
    ${page.take !== undefined ? Prisma.sql`LIMIT ${page.take}` : Prisma.empty}
    ${page.skip ? Prisma.sql`OFFSET ${page.skip}` : Prisma.empty}`;
}

const ilike = (column: Prisma.Sql, text: string) => Prisma.sql`${column} ILIKE ${`%${escapeLike(text)}%`} ESCAPE '\\'`;

/** The column filters. Email and consent are only filtered on for those who may see them. */
function filterSql(q: CustomerQuery, viewFull: boolean, revenue: boolean): Prisma.Sql[] {
  const and: Prisma.Sql[] = [];
  const text = q.q?.trim();
  if (text) {
    const or = [ilike(Prisma.sql`name`, text), ilike(Prisma.sql`phone`, text)];
    // "81234567" finds "8123 4567": phones compared by their digits too.
    const digits = text.replace(/\D/g, "");
    if (digits.length >= 3 && /^[\d\s+()-]+$/.test(text)) or.push(ilike(Prisma.sql`regexp_replace(phone, '\\D', '', 'g')`, digits));
    if (viewFull) or.push(ilike(Prisma.sql`email`, text));
    and.push(Prisma.sql`(${Prisma.join(or, " OR ")})`);
  }
  if (viewFull && q.consent?.length === 1) and.push(q.consent[0] === "YES" ? Prisma.sql`consent` : Prisma.sql`NOT consent`);
  const range = (column: Prisma.Sql, r: { from?: number | Date; to?: number | Date } | undefined) => {
    if (r?.from !== undefined) and.push(Prisma.sql`${column} >= ${r.from}`);
    if (r?.to !== undefined) and.push(Prisma.sql`${column} <= ${r.to}`);
  };
  range(Prisma.sql`orders`, q.orders);
  if (revenue) range(Prisma.sql`spent`, q.spent);
  range(Prisma.sql`"lastOrderAt"`, q.last);
  return and;
}

function orderSql(q: CustomerQuery, revenue: boolean): Prisma.Sql {
  const then = Prisma.sql`lower(name) ASC, id ASC`;
  if (!q.sort || (q.sort.key === "spent" && !revenue)) return Prisma.sql`"lastOrderAt" DESC NULLS LAST, ${then}`;
  const dir = Prisma.raw(q.sort.dir === "desc" ? "DESC" : "ASC");
  switch (q.sort.key) {
    case "name":
      return Prisma.sql`lower(name) ${dir}, id ASC`;
    case "orders":
      return Prisma.sql`orders ${dir}, ${then}`;
    case "spent":
      return Prisma.sql`spent ${dir}, ${then}`;
    case "last":
      return Prisma.sql`"lastOrderAt" ${dir} NULLS LAST, ${then}`;
  }
}

const toRow = (r: StatsRow, viewFull: boolean, revenue: boolean): CustomerRow => ({
  id: r.id,
  name: r.name,
  email: viewFull ? r.email : null,
  phone: r.phone,
  orders: r.orders,
  spentCents: revenue ? Number(r.spent) : null,
  lastOrderAt: r.lastOrderAt,
  marketingConsent: viewFull ? r.consent : null,
  anonymised: !!r.anonymisedAt,
});

/** The customers list (the page and the export read this). `skip`/`take` page the rows; `total` covers every page. */
export function listCustomers(actor: Actor, query: CustomerQuery, opts: { skip?: number; take?: number } = {}): Promise<Result<CustomerList>> {
  return run(async () => {
    await requireCan(actor, "customers.view", NO_VIEW);
    const may = await allows(actor);
    const viewFull = may("customers.viewFull");
    const revenue = may("dashboard.revenue");
    const where = filterSql(query, viewFull, revenue);
    const order = orderSql(query, revenue);
    const rows = await selectCustomers(where, order, opts);
    let total = rows[0]?.total ?? 0;
    // A page past the end has no rows to carry the count.
    if (!rows.length && opts.skip) total = (await selectCustomers(where, order, { take: 1 }))[0]?.total ?? 0;
    return { customers: rows.map((r) => toRow(r, viewFull, revenue)), total };
  });
}

// ── The detail ──

export type CustomerAddress = {
  /** Saved on the customer, or the delivery address of one of their orders. */
  source: "saved" | "order";
  label: string | null;
  recipientName: string | null;
  phone: string | null;
  postalCode: string | null;
  block: string | null;
  street: string | null;
  building: string | null;
  unit: string | null;
};

/** One customer as the detail page shows it, with what this viewer may do. */
export function getCustomer(actor: Actor, id: string) {
  return run(async () => {
    await requireCan(actor, "customers.view", NO_VIEW);
    const may = await allows(actor);
    const viewFull = may("customers.viewFull");
    const c =
      (await prisma.customer.findUnique({
        where: { id: String(id).slice(0, 100) },
        include: {
          addresses: { orderBy: [{ isDefault: "desc" }, { id: "asc" }] },
          orders: { orderBy: [{ createdAt: "desc" }, { number: "desc" }] },
        },
      })) ?? refuse(NOT_FOUND);
    const [stats] = await selectCustomers([Prisma.sql`id = ${c.id}`], Prisma.sql`id`);
    const openOrders = await prisma.order.count({ where: { customerId: c.id, ...openOrderWhere } });

    // Saved addresses first, then each different delivery address their orders went to (newest first).
    const addresses: CustomerAddress[] = [];
    if (viewFull) {
      const key = (a: Omit<CustomerAddress, "source" | "label">) =>
        [a.postalCode, a.block, a.street, a.building, a.unit]
          .map((v) => v ?? "")
          .join("|")
          .toLowerCase();
      const seen = new Set<string>();
      for (const a of c.addresses) {
        const entry = {
          source: "saved" as const,
          label: a.label,
          recipientName: a.recipientName,
          phone: a.phone,
          postalCode: a.postalCode,
          block: a.block,
          street: a.street,
          building: a.building,
          unit: a.unit,
        };
        seen.add(key(entry));
        addresses.push(entry);
      }
      for (const o of c.orders) {
        if (o.fulfilmentMethod !== "DELIVERY" || !o.deliveryStreet) continue;
        const entry = {
          source: "order" as const,
          label: null,
          recipientName: o.deliveryRecipient,
          phone: o.deliveryPhone,
          postalCode: o.deliveryPostalCode,
          block: o.deliveryBlock,
          street: o.deliveryStreet,
          building: o.deliveryBuilding,
          unit: o.deliveryUnit,
        };
        if (seen.has(key(entry))) continue;
        seen.add(key(entry));
        addresses.push(entry);
      }
    }

    return {
      customer: {
        id: c.id,
        name: c.name,
        email: viewFull ? c.email : null,
        phone: c.phone,
        notes: viewFull ? c.notes : null,
        marketingConsent: viewFull ? c.marketingConsent : null,
        consentAt: viewFull ? c.consentAt : null,
        anonymisedAt: c.anonymisedAt,
        createdAt: c.createdAt,
        addresses,
        orderCount: stats?.orders ?? 0,
        spentCents: may("dashboard.revenue") ? Number(stats?.spent ?? 0) : null,
        lastOrderAt: stats?.lastOrderAt ?? null,
        openOrders,
        orders: c.orders.map((o) => ({
          number: o.number,
          placedAt: o.createdAt,
          status: o.status as OrderStatus,
          paymentStatus: o.paymentStatus as PaymentStatus,
          fulfilmentStatus: o.fulfilmentStatus as FulfilmentStatus,
          method: o.fulfilmentMethod as FulfilmentMethod,
          totalCents: o.totalCents,
        })),
        can: { viewFull, editNotes: viewFull && !c.anonymisedAt, pdpa: may("customers.pdpa") },
      },
    };
  });
}

export type CustomerDetail = Extract<Awaited<ReturnType<typeof getCustomer>>, { ok: true }>["customer"];

// ── Notes ──

const notesSchema = z.object({
  id: z.string({ error: NOT_FOUND }).min(1, NOT_FOUND).max(100, NOT_FOUND),
  notes: z.string({ error: "Write the notes first." }).trim().max(1000, "Keep the notes under 1,000 characters."),
});

/** The customer's internal notes ("prefers WhatsApp"), never shown to them. The audit row records the length, not the text. */
export function updateCustomerNotes(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "customers.viewFull", NO_NOTES);
    const d = parse(notesSchema, input);
    await prisma.$transaction(async (tx) => {
      const [c] = await tx.$queryRaw<{ id: string; anonymisedAt: Date | null }[]>`SELECT id, "anonymisedAt" FROM "Customer" WHERE id = ${d.id} FOR UPDATE`;
      if (!c) refuse(NOT_FOUND);
      if (c!.anonymisedAt) refuse(ALREADY_ANONYMISED);
      await tx.customer.update({ where: { id: d.id }, data: { notes: d.notes || null } });
      await writeAudit(
        {
          actorUserId: actor.id,
          actorType: "USER",
          action: "customer.notes_updated",
          entityType: "customer",
          entityId: d.id,
          after: { length: d.notes.length },
        },
        tx,
      );
    });
    return {};
  });
}

// ── What is held about a customer (the PDPA export and Anonymise both read these) ──

/**
 * Their orders' email rows (by order number in the payload), and customer emails sent to their address. The shop's
 * own notifications are found by order number only: matched by address, a record that uses one of the shop's
 * addresses (`shop`: the shop email and the recipients saved in Settings, lower case) would take in every other
 * customer's order emails.
 */
export const emailRowsWhere = (numbers: string[], email: string, shop: string[]) =>
  Prisma.sql`(payload->>'number' = ANY(${numbers}::text[])
    OR (lower("to") = ${email.toLowerCase()} AND template <> ${ORDER_NEW_OWNER_TEMPLATE} AND NOT (lower("to") = ANY(${shop}::text[]))))`;

/**
 * Ids of the HitPay events for their orders: linked to one of their payments, or naming one of their payment
 * requests or order numbers (an event the webhook stored but couldn't link).
 */
export async function paymentEventIds(db: Tx | typeof prisma, orderIds: string[], numbers: string[]): Promise<string[]> {
  if (!orderIds.length) return [];
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT e.id FROM "PaymentEvent" e
    WHERE e."signatureValid" AND (
      e."paymentId" IN (SELECT id FROM "Payment" WHERE "orderId" = ANY(${orderIds}::text[]))
      OR e.payload->>'id' IN (SELECT "providerPaymentRequestId" FROM "Payment" WHERE "orderId" = ANY(${orderIds}::text[]))
      OR e.payload->>'reference_number' = ANY(${numbers}::text[]))
    ORDER BY e."receivedAt", e.id`;
  return rows.map((r) => r.id);
}

// ── Anonymise ──

const anonymiseSchema = z.object({
  id: z.string({ error: NOT_FOUND }).min(1, NOT_FOUND).max(100, NOT_FOUND),
  email: z.string({ error: TYPE_EMAIL }).max(320, TYPE_EMAIL),
});

export type AnonymiseCounts = {
  orders: number;
  addresses: number;
  emailsCancelled: number;
  emailsInFlight: number;
  emailsScrubbed: number;
  /** The shop's own pending emails about their orders: kept going to the shop, with the customer's details taken out. */
  shopEmailsStripped: number;
  paymentEvents: number;
};

/**
 * Anonymise (spec Decision 7), Owner only, after typing the customer's current email. Refused while they have an
 * open order. In one transaction:
 * - the customer: name "Anonymised customer", email anon-<id>@invalid, phone, notes and consent cleared, addresses
 *   deleted, `anonymisedAt` set;
 * - their orders: contact and delivery details and the customer note cleared, the order link's token hash and the
 *   request hash (made from the email and address) removed. Money, items, statuses, history and staff notes stay;
 * - emails: the shop's own pending emails ("new order", "needs a look") keep going to the shop with the customer's
 *   details taken out (`withoutCustomerDetails`); every other pending one is cancelled (one the worker has already
 *   claimed stays pending, noted "may have been sent"), and every other row is cut down to its order number and its
 *   address to "anonymised";
 * - HitPay events: the buyer's details replaced by "anonymised" (amounts, statuses, ids and `dedupeKey` stay);
 * - one audit row with the counts and none of the old values.
 * Shopping again with the same email later makes a new customer (checkout finds customers by email).
 */
export function anonymiseCustomer(actor: Actor, input: unknown): Promise<Result<AnonymiseCounts>> {
  return run(async () => {
    await requireCan(actor, "customers.pdpa", NO_PDPA);
    const d = parse(anonymiseSchema, input);
    return withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        // Customer first, then their orders: the same order checkout takes them in (upsert, then insert). Their
        // PaymentEvent rows come last, after the orders. The webhook takes the opposite order (event, then order), so an
        // event for one of these orders arriving now can deadlock with this: PostgreSQL aborts one side,
        // withDeadlockRetry runs it again (here and in the webhook) and, failing that, HitPay retries the 500.
        const [c] = await tx.$queryRaw<{ id: string; email: string; anonymisedAt: Date | null }[]>`
          SELECT id, email, "anonymisedAt" FROM "Customer" WHERE id = ${d.id} FOR UPDATE`;
        if (!c) refuse(NOT_FOUND);
        if (c!.anonymisedAt) refuse(ALREADY_ANONYMISED);
        if (d.email.trim().toLowerCase() !== c!.email.toLowerCase()) refuse(TYPE_EMAIL);
        const orders = await tx.$queryRaw<{ id: string; number: string }[]>`
          SELECT id, number FROM "Order" WHERE "customerId" = ${c!.id} ORDER BY id FOR UPDATE`;
        if (await tx.order.count({ where: { customerId: c!.id, ...openOrderWhere } })) refuse(OPEN_ORDERS_REFUSAL);
        const orderIds = orders.map((o) => o.id);
        const numbers = orders.map((o) => o.number);

        await tx.customer.update({ where: { id: c!.id }, data: customerChanges(c!.id, new Date()) });
        const addresses = await tx.address.deleteMany({ where: { customerId: c!.id } });
        await tx.order.updateMany({ where: { customerId: c!.id }, data: orderChanges(c!.id) });

        const shop = await shopAddresses(tx);
        // The shop's own pending emails (in flight or not) still go to the shop: only the customer's details come out.
        // The rest of this block leaves them alone.
        const shopPending = await tx.$queryRaw<{ id: string; payload: OrderEmailPayload }[]>`
          SELECT id, payload FROM "EmailOutbox"
          WHERE status = 'PENDING' AND template = ${ORDER_NEW_OWNER_TEMPLATE} AND payload->>'number' = ANY(${numbers}::text[])
          ORDER BY id FOR UPDATE`;
        for (const row of shopPending)
          await tx.emailOutbox.update({ where: { id: row.id }, data: { payload: withoutCustomerDetails(row.payload) as Prisma.InputJsonValue } });
        const notShopPending = Prisma.sql`NOT (status = 'PENDING' AND template = ${ORDER_NEW_OWNER_TEMPLATE} AND payload->>'number' = ANY(${numbers}::text[]))`;
        const cut = Prisma.sql`CASE WHEN payload->'number' IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('number', payload->'number') END`;
        // Sent, failed (and already cancelled) rows: kept as a record that an email went, with nothing personal in it.
        const emailsScrubbed = await tx.$executeRaw`
          UPDATE "EmailOutbox" SET "to" = ${ANONYMISED_VALUE}, payload = ${cut}
          WHERE status <> 'PENDING' AND ${emailRowsWhere(numbers, c!.email, shop)}`;
        // A pending row the worker has claimed (its lease put sendAfter ahead) may be being sent from the worker's own
        // copy right now: it stays pending, so the worker's "sent" lands if it goes, and the worker cancels it itself
        // when it comes due again (its customer is anonymised). The record never says "not sent" for one that went.
        const at = new Date();
        const emailsInFlight = await tx.$executeRaw`
          UPDATE "EmailOutbox" SET "to" = ${ANONYMISED_VALUE}, payload = ${cut}, "lastError" = ${MAYBE_SENT_NOTE}
          WHERE status = 'PENDING' AND "sendAfter" > ${at} AND ${emailRowsWhere(numbers, c!.email, shop)} AND ${notShopPending}`;
        // The other pending rows never go out (the worker would skip them anyway; this closes the gap before it looks).
        const emailsCancelled = await tx.$executeRaw`
          UPDATE "EmailOutbox" SET status = 'CANCELLED', "to" = ${ANONYMISED_VALUE}, payload = ${cut}, "lastError" = ${ANONYMISED_NOTE}
          WHERE status = 'PENDING' AND "sendAfter" <= ${at} AND ${emailRowsWhere(numbers, c!.email, shop)} AND ${notShopPending}`;

        const eventIds = await paymentEventIds(tx, orderIds, numbers);
        if (eventIds.length) await tx.$queryRaw`SELECT id FROM "PaymentEvent" WHERE id = ANY(${eventIds}::text[]) ORDER BY id FOR UPDATE`;
        const events = eventIds.length ? await tx.paymentEvent.findMany({ where: { id: { in: eventIds } }, select: { id: true, payload: true } }) : [];
        for (const e of events) {
          const payload = scrubHitPayPayload(e.payload);
          if (JSON.stringify(payload) !== JSON.stringify(e.payload))
            await tx.paymentEvent.update({ where: { id: e.id }, data: { payload: payload as Prisma.InputJsonValue } });
        }

        const counts: AnonymiseCounts = {
          orders: orders.length,
          addresses: addresses.count,
          emailsCancelled,
          emailsInFlight,
          emailsScrubbed,
          shopEmailsStripped: shopPending.length,
          paymentEvents: events.length,
        };
        await writeAudit(
          { actorUserId: actor.id, actorType: "USER", action: "customer.anonymised", entityType: "customer", entityId: c!.id, after: counts },
          tx,
        );
        return counts;
      }),
    );
  });
}
