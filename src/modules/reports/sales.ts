import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { limitOf, num, paidOrdersSql, requireReports, sgDaySql, SUPPLIED_STATUSES, type ListOpts } from "./common";
import { fallbackLabel, loadSections, SECTION_KEYS, type SectionKey } from "./sections";
import { averageCents, bucketLabel, bucketOf, bucketsBetween, type DayRange, type Group } from "./range";

/**
 * Sales (spec Goal 6, Deliverable 6 §8): paid orders, each counted once in the Singapore day, Monday-start week or
 * month of its first payment. Gross is what HitPay took (delivery included), refunds what was refunded of those
 * orders, net the difference and the average order value net ÷ orders. Every bucket of the range is listed, empty
 * ones too; the list stops at the row limit, the totals never do.
 *
 * A refund counts in the bucket of the order's first payment, not on the day it was recorded, so a month already
 * closed can change when a refund is recorded later (the page's caption says so).
 */

export type SalesFigures = { orders: number; grossCents: number; refundsCents: number; netCents: number; averageCents: number | null };
export type SalesRow = SalesFigures & { key: string; label: string };
export type SalesReport = { rows: SalesRow[]; total: SalesFigures; capped: boolean };

const figures = (orders: number, grossCents: number, refundsCents: number): SalesFigures => ({
  orders,
  grossCents,
  refundsCents,
  netCents: grossCents - refundsCents,
  averageCents: averageCents(grossCents - refundsCents, orders),
});

export function salesReport(actor: Actor, q: DayRange & { group: Group }, opts: ListOpts = {}): Promise<Result<SalesReport>> {
  return run(async () => {
    await requireReports(actor);
    return salesFigures(q, opts);
  });
}

/** Adds up figures (the Overview's 7- and 30-day cards from the Sales report's own day rows). */
export const sumFigures = (rows: SalesFigures[]): SalesFigures =>
  figures(
    rows.reduce((n, r) => n + r.orders, 0),
    rows.reduce((n, r) => n + r.grossCents, 0),
    rows.reduce((n, r) => n + r.refundsCents, 0),
  );

export const NO_REVENUE = "You don't have permission to see revenue.";

/**
 * The same figures as the Sales report, for the Overview's revenue cards: checked against `dashboard.revenue` (which
 * follows the Owner's "View revenue" switch for Staff) instead of `reports.view`.
 */
export function revenueFigures(actor: Actor, q: DayRange & { group: Group }): Promise<Result<SalesReport>> {
  return run(async () => {
    await requireCan(actor, "dashboard.revenue", NO_REVENUE);
    return salesFigures(q);
  });
}

/** The Sales report's numbers. Not exported: every caller goes through a wrapper that checks a permission first. */
async function salesFigures(q: DayRange & { group: Group }, opts: ListOpts = {}): Promise<SalesReport> {
  const limit = limitOf(opts);
  // One row per Singapore day with paid orders; weeks and months are rolled up from days (range.ts).
  const days = await prisma.$queryRaw<{ day: string; orders: number; gross: bigint; refunds: bigint }[]>`
    WITH paid AS (${paidOrdersSql(q)})
    SELECT ${sgDaySql(Prisma.sql`"paidAt"`)} AS day, count(*)::int AS orders, SUM(gross)::bigint AS gross, SUM(refunds)::bigint AS refunds
    FROM paid GROUP BY 1 ORDER BY 1`;
  const by = new Map<string, { orders: number; gross: number; refunds: number }>();
  for (const d of days) {
    const k = bucketOf(d.day, q.group);
    const b = by.get(k) ?? { orders: 0, gross: 0, refunds: 0 };
    by.set(k, { orders: b.orders + d.orders, gross: b.gross + num(d.gross), refunds: b.refunds + num(d.refunds) });
  }
  const keys = bucketsBetween(q.from, q.to, q.group, limit + 1);
  const rows = keys.slice(0, limit).map((key) => {
    const b = by.get(key) ?? { orders: 0, gross: 0, refunds: 0 };
    return { key, label: bucketLabel(key, q.group), ...figures(b.orders, b.gross, b.refunds) };
  });
  const sum = (f: (d: (typeof days)[number]) => number) => days.reduce((n, d) => n + f(d), 0);
  const total = figures(
    sum((d) => d.orders),
    sum((d) => num(d.gross)),
    sum((d) => num(d.refunds)),
  );
  return { rows, total, capped: keys.length > limit };
}

// ── Sales by section ──

export type SectionRowKey = SectionKey | "delivery" | "discounts" | "notSupplied" | "difference";
export type SectionRow = { key: SectionRowKey; label: string; quantity: number | null; amountCents: number };
/**
 * `totalCents` is the gross (the rows add up to it); `refundsCents` and `netCents` match the Sales report's.
 * `memberCodeOrders` counts the same paid orders that used a member code (memberships design, Reports).
 */
export type SectionsReport = { rows: SectionRow[]; totalCents: number; refundsCents: number; netCents: number; memberCodeOrders: number };

export const MEMBER_CODE_ORDERS_LABEL = "Orders with a member code";

export const DIFFERENCE_LABEL = "Paid more or less than the order total";
export const NOT_SUPPLIED_LABEL = "Not supplied (refund due or made)";

/**
 * The same paid orders as Sales. The orders whose items were sold to them (confirmed or completed) count their item
 * lines by section (Corals, Fish, Invertebrates, Equipment, Additives, named as the categories are, then "Other"), then
 * their delivery fees. Three rows appear only when not zero:
 * - Discounts: those orders' totals less their item lines and delivery. Member discounts are taken off the order
 *   total, so they land here, never in the difference.
 * - Not supplied (refund due or made): the order totals of paid orders the shop didn't supply: cancelled after payment
 *   (their stock came back), or paid after the hold ended without the items being sold to them. Their lines are not
 *   section sales. (An order cancelled before payment never had items sold to it, whatever its fulfilment says.)
 * - Paid more or less than the order total: what the payments took less what the orders asked for (a customer who paid
 *   twice). With it the total always equals the Sales gross.
 * The refunds of the same orders and the net follow, so the table also reconciles to the Sales net.
 */
export function salesBySection(actor: Actor, q: DayRange): Promise<Result<SectionsReport>> {
  return run(async () => {
    await requireReports(actor);
    const [lines, [sums], sections] = await Promise.all([
      prisma.$queryRaw<{ categoryId: string; quantity: bigint; amount: bigint }[]>`
        WITH paid AS (${paidOrdersSql(q)})
        SELECT p."categoryId", SUM(oi.quantity)::bigint AS quantity, SUM(oi."lineTotalCents")::bigint AS amount
        FROM "OrderItem" oi JOIN paid ON paid.id = oi."orderId" JOIN "Product" p ON p.id = oi."productId"
        WHERE paid.status IN (${SUPPLIED_STATUSES})
        GROUP BY p."categoryId"`,
      prisma.$queryRaw<
        { delivery: bigint | null; supplied: bigint | null; notSupplied: bigint | null; gross: bigint | null; refunds: bigint | null; members: number }[]
      >`
        WITH paid AS (${paidOrdersSql(q)})
        SELECT SUM(delivery) FILTER (WHERE status IN (${SUPPLIED_STATUSES}))::bigint AS delivery,
          SUM("orderTotal") FILTER (WHERE status IN (${SUPPLIED_STATUSES}))::bigint AS supplied,
          SUM("orderTotal") FILTER (WHERE status NOT IN (${SUPPLIED_STATUSES}))::bigint AS "notSupplied",
          SUM(gross)::bigint AS gross, SUM(refunds)::bigint AS refunds, count(*) FILTER (WHERE "withMember")::int AS members
        FROM paid`,
      loadSections(),
    ]);
    const totals = new Map<SectionKey, { quantity: number; amount: number }>();
    for (const l of lines) {
      const k = sections.of(l.categoryId);
      const t = totals.get(k) ?? { quantity: 0, amount: 0 };
      totals.set(k, { quantity: t.quantity + num(l.quantity), amount: t.amount + num(l.amount) });
    }
    const rows: SectionRow[] = [];
    for (const k of SECTION_KEYS) {
      const t = totals.get(k);
      const name = k === "other" ? undefined : sections.label(k);
      // A section the shop doesn't have is left out, unless (oddly) it sold something; Other only when it sold something.
      if (name || t) rows.push({ key: k, label: sections.label(k) ?? fallbackLabel(k), quantity: t?.quantity ?? 0, amountCents: t?.amount ?? 0 });
    }
    const delivery = num(sums?.delivery);
    rows.push({ key: "delivery", label: "Delivery fees", quantity: null, amountCents: delivery });
    const discounts = num(sums?.supplied) - rows.reduce((n, r) => n + r.amountCents, 0);
    if (discounts !== 0) rows.push({ key: "discounts", label: "Discounts", quantity: null, amountCents: discounts });
    const notSupplied = num(sums?.notSupplied);
    if (notSupplied !== 0) rows.push({ key: "notSupplied", label: NOT_SUPPLIED_LABEL, quantity: null, amountCents: notSupplied });
    const orderTotals = num(sums?.supplied) + notSupplied;
    const gross = num(sums?.gross);
    if (gross !== orderTotals) rows.push({ key: "difference", label: DIFFERENCE_LABEL, quantity: null, amountCents: gross - orderTotals });
    const refunds = num(sums?.refunds);
    return { rows, totalCents: gross, refundsCents: refunds, netCents: gross - refunds, memberCodeOrders: sums?.members ?? 0 };
  });
}
