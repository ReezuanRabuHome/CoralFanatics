import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { limitOf, num, paidOrdersSql, requireReports, sgDaySql, type ListOpts } from "./common";
import { fallbackLabel, loadSections, SECTION_KEYS, type SectionKey } from "./sections";
import { averageCents, bucketLabel, bucketOf, bucketsBetween, type DayRange, type Group } from "./range";

/**
 * Sales (spec Goal 6, Deliverable 6 §8): paid orders, each counted once in the Singapore day, Monday-start week or
 * month of its first payment. Gross is what HitPay took (delivery included), refunds what was refunded of those
 * orders, net the difference and the average order value net ÷ orders. Every bucket of the range is listed, empty
 * ones too; the list stops at the row limit, the totals never do.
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

export type SectionRowKey = SectionKey | "delivery" | "discounts" | "difference";
export type SectionRow = { key: SectionRowKey; label: string; quantity: number | null; amountCents: number };
export type SectionsReport = { rows: SectionRow[]; totalCents: number };

export const DIFFERENCE_LABEL = "Paid more or less than the order total";

/**
 * The item lines of the same paid orders as Sales, grouped by section (Corals, Fish, Invertebrates, Equipment,
 * Additives, named as the categories are, then "Other"), then the delivery fees. Two rows appear only when not zero:
 * - Discounts: order totals less item lines and delivery. Discounts (unused by checkout today) are taken off the order
 *   total, so they land here, never in the difference.
 * - Paid more or less than the order total: what the payments took less what the orders asked for (a customer who paid
 *   twice). With it the total always equals the Sales gross.
 */
export function salesBySection(actor: Actor, q: DayRange): Promise<Result<SectionsReport>> {
  return run(async () => {
    await requireReports(actor);
    const [lines, [sums], sections] = await Promise.all([
      prisma.$queryRaw<{ categoryId: string; quantity: bigint; amount: bigint }[]>`
        WITH paid AS (${paidOrdersSql(q)})
        SELECT p."categoryId", SUM(oi.quantity)::bigint AS quantity, SUM(oi."lineTotalCents")::bigint AS amount
        FROM "OrderItem" oi JOIN paid ON paid.id = oi."orderId" JOIN "Product" p ON p.id = oi."productId"
        GROUP BY p."categoryId"`,
      prisma.$queryRaw<{ delivery: bigint | null; totals: bigint | null; gross: bigint | null }[]>`
        WITH paid AS (${paidOrdersSql(q)})
        SELECT SUM(delivery)::bigint AS delivery, SUM("orderTotal")::bigint AS totals, SUM(gross)::bigint AS gross FROM paid`,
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
    const orderTotals = num(sums?.totals);
    const discounts = orderTotals - rows.reduce((n, r) => n + r.amountCents, 0);
    if (discounts !== 0) rows.push({ key: "discounts", label: "Discounts", quantity: null, amountCents: discounts });
    const gross = num(sums?.gross);
    if (gross !== orderTotals) rows.push({ key: "difference", label: DIFFERENCE_LABEL, quantity: null, amountCents: gross - orderTotals });
    return { rows, totalCents: gross };
  });
}
