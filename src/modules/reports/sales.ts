import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { run, type Result } from "@/modules/shared/service";
import { categoryTree, type CategoryTree } from "@/modules/storefront/map";
import { limitOf, num, paidOrdersSql, requireReports, sgDaySql, type ListOpts } from "./common";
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
  });
}

// ── Sales by section ──

export type SectionKey = "corals" | "fish" | "invertebrates" | "equipment" | "additives" | "other" | "delivery" | "difference";
export type SectionRow = { key: SectionKey; label: string; quantity: number | null; amountCents: number };
export type SectionsReport = { rows: SectionRow[]; totalCents: number };

const SECTIONS = ["corals", "fish", "invertebrates", "equipment", "additives"] as const;
export const DIFFERENCE_LABEL = "Paid more or less than the order totals";

/** The shop section of a category, from the category tree's slugs (a rename never moves a product between sections). */
function sectionOf(tree: CategoryTree, categoryId: string): SectionKey {
  if (tree.coralType(categoryId)) return "corals";
  const s = tree.section(categoryId);
  if (s) return s;
  // A product filed directly under Corals, with no coral type below it, is still a coral.
  let c = tree.get(categoryId);
  for (let i = 0; c?.parentId && i < 20; i++) c = tree.get(c.parentId);
  return c && c.parentId === null && c.slug === "corals" ? "corals" : "other";
}

/**
 * The item lines of the same paid orders as Sales, grouped by section (Corals, Fish, Invertebrates, Equipment,
 * Additives, named as the categories are), then the delivery fees. When the payments took more or less than the order
 * totals (a customer who paid twice), the difference has its own row, so the total always equals the Sales gross.
 */
export function salesBySection(actor: Actor, q: DayRange): Promise<Result<SectionsReport>> {
  return run(async () => {
    await requireReports(actor);
    const [lines, [sums], categories] = await Promise.all([
      prisma.$queryRaw<{ categoryId: string; quantity: bigint; amount: bigint }[]>`
        WITH paid AS (${paidOrdersSql(q)})
        SELECT p."categoryId", SUM(oi.quantity)::bigint AS quantity, SUM(oi."lineTotalCents")::bigint AS amount
        FROM "OrderItem" oi JOIN paid ON paid.id = oi."orderId" JOIN "Product" p ON p.id = oi."productId"
        GROUP BY p."categoryId"`,
      prisma.$queryRaw<{ delivery: bigint | null; gross: bigint | null }[]>`
        WITH paid AS (${paidOrdersSql(q)})
        SELECT SUM(delivery)::bigint AS delivery, SUM(gross)::bigint AS gross FROM paid`,
      prisma.category.findMany({
        select: { id: true, parentId: true, name: true, slug: true, status: true, specimenCode: true, description: true, sortOrder: true },
      }),
    ]);
    const tree = categoryTree(categories);
    const totals = new Map<SectionKey, { quantity: number; amount: number }>();
    for (const l of lines) {
      const k = sectionOf(tree, l.categoryId);
      const t = totals.get(k) ?? { quantity: 0, amount: 0 };
      totals.set(k, { quantity: t.quantity + num(l.quantity), amount: t.amount + num(l.amount) });
    }
    const coralsRoot = categories.find((c) => c.parentId === null && c.slug === "corals");
    const label = (k: (typeof SECTIONS)[number]) => (k === "corals" ? coralsRoot?.name : tree.sectionRoot(k)?.name);
    const rows: SectionRow[] = [];
    for (const k of SECTIONS) {
      const t = totals.get(k);
      const name = label(k);
      // A section the shop doesn't have is left out, unless (oddly) it sold something.
      if (name || t) rows.push({ key: k, label: name ?? k[0]!.toUpperCase() + k.slice(1), quantity: t?.quantity ?? 0, amountCents: t?.amount ?? 0 });
    }
    const other = totals.get("other");
    if (other) rows.push({ key: "other", label: "Other", quantity: other.quantity, amountCents: other.amount });
    const delivery = num(sums?.delivery);
    rows.push({ key: "delivery", label: "Delivery fees", quantity: null, amountCents: delivery });
    const gross = num(sums?.gross);
    const difference = gross - rows.reduce((n, r) => n + r.amountCents, 0);
    if (difference !== 0) rows.push({ key: "difference", label: DIFFERENCE_LABEL, quantity: null, amountCents: difference });
    return { rows, totalCents: gross };
  });
}
