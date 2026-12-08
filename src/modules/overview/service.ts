import "server-only";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { lowStockSummary } from "@/modules/inventory/service";
import type { FulfilmentMethod, PaymentStatus } from "@/modules/orders/fulfilment";
import { placedBefore, tabWhere } from "@/modules/orders/read";
import { addDays } from "@/modules/reports/range";
import { NO_REVENUE, revenueFigures, sumFigures, type SalesFigures } from "@/modules/reports/sales";
import { refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { NO_SYSTEM } from "@/modules/system/service";
import { ENDING_SOON_DAYS } from "@/modules/memberships/rules";
import { allows } from "@/modules/orders/common";
import { readHeartbeat, workerWarning } from "@/modules/worker/heartbeat";

/**
 * The admin Overview (Phase 6 spec Goal 7, Decision 8; Deliverable 6 §2), from the database:
 * - Needs attention: today's collections and deliveries to prepare, orders that need review, orders awaiting payment
 *   for more than 10 minutes, low stock (the Phase 3 rule), published corals and products without photos, and
 *   memberships ending in the next 14 days. Each count links to the matching filtered list.
 * - Revenue cards (today, 7 days, 30 days, on Singapore days) and the last 14 days for the chart: the Sales report's
 *   own figures (revenueFigures), only for those with `dashboard.revenue`. Without it nothing is computed.
 * - The rest of the approved layout: orders today, awaiting payment, to fulfil, recent orders, the livestock snapshot.
 */

export const AWAITING_MINUTES = 10;
const NO_VIEW = "You don't have permission to see the overview.";

export type NeedsAttention = {
  collectionsToday: number;
  deliveriesToday: number;
  needsReview: number;
  awaitingPayment: number;
  /** Null for someone who can't see stock (every admin role can today). */
  lowStock: { low: number; out: number; sizes: number; items: { name: string; size: string; outlet: string; available: number }[] } | null;
  missingPhotos: { corals: number; products: number };
  /**
   * Memberships still in use whose end day is within the next ENDING_SOON_DAYS Singapore days, today included (the
   * Members list's "Ending soon"). Null for someone who can't see customers (`customers.view`). The shop is reminded;
   * the member is not emailed (memberships design).
   */
  membersEndingSoon: number | null;
  links: Record<
    | "collectionsToday"
    | "deliveriesToday"
    | "needsReview"
    | "awaitingPayment"
    | "lowStock"
    | "coralsWithoutPhotos"
    | "productsWithoutPhotos"
    | "membersEndingSoon",
    string
  >;
};

const LINKS: NeedsAttention["links"] = {
  collectionsToday: "/admin/orders?tab=collections-today",
  deliveriesToday: "/admin/orders?tab=deliveries-today",
  needsReview: "/admin/orders?tab=review",
  // The Awaiting payment tab, only orders placed over 10 minutes ago, oldest first.
  awaitingPayment: `/admin/orders?tab=awaiting-payment&waiting=${AWAITING_MINUTES}&sort=placed&dir=asc`,
  lowStock: "/admin/inventory?state=low,out&published=1",
  coralsWithoutPhotos: "/admin/livestock?status=AVAILABLE,RESERVED&photos=missing&view=table",
  productsWithoutPhotos: "/admin/products?status=PUBLISHED&photos=missing",
  membersEndingSoon: "/admin/customers/members?status=ENDING_SOON",
};

/** Midnight UTC of a Singapore day: how a DATE column (startsOn, endsOn) holds it. */
const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);

export function needsAttention(actor: Actor, now: Date = new Date()): Promise<Result<NeedsAttention>> {
  return run(async () => {
    await requireCan(actor, "dashboard.view", NO_VIEW);
    const today = sgDay(now);
    const seesMembers = (await allows(actor))("customers.view");
    const [collectionsToday, deliveriesToday, needsReview, awaitingPayment, corals, products, stock, membersEndingSoon] = await Promise.all([
      prisma.order.count({ where: tabWhere("collections-today", now) }),
      prisma.order.count({ where: tabWhere("deliveries-today", now) }),
      prisma.order.count({ where: tabWhere("review", now) }),
      prisma.order.count({ where: { AND: [tabWhere("awaiting-payment", now), placedBefore(AWAITING_MINUTES, now)] } }),
      // Corals on sale (what the shop lists) with no photo of their own.
      prisma.specimen.count({ where: { status: { in: ["AVAILABLE", "RESERVED"] }, images: { none: {} } } }),
      // Published counted products with no photo: exactly what the Products list's "Photos: Missing" filter shows.
      prisma.product.count({ where: { status: "PUBLISHED", inventoryModel: "QUANTITY", images: { none: {} } } }),
      lowStockSummary(actor),
      // membershipState's ENDING_SOON: not ended, started, and its end day less than ENDING_SOON_DAYS days away.
      seesMembers
        ? prisma.membership.count({
            where: {
              endedAt: null,
              startsOn: { lte: dateOf(today) },
              endsOn: { gte: dateOf(today), lt: dateOf(addDays(today, ENDING_SOON_DAYS)) },
            },
          })
        : null,
    ]);
    return {
      collectionsToday,
      deliveriesToday,
      needsReview,
      awaitingPayment,
      lowStock: stock.ok ? { low: stock.low, out: stock.out, sizes: stock.sizes, items: stock.items } : null,
      missingPhotos: { corals, products },
      membersEndingSoon,
      links: LINKS,
    };
  });
}

/**
 * The worker's warning for Needs attention (pre-launch polish, item 3): the same words as the System page when the
 * worker is late or has never run, else null. Only for those who can see System (the Owner and the Developer).
 */
export function workerAttention(actor: Actor, now: Date = new Date()): Promise<Result<{ warning: string | null; href: string }>> {
  return run(async () => {
    await requireCan(actor, "system.view", NO_SYSTEM);
    return { warning: workerWarning(await readHeartbeat(prisma), now), href: "/admin/system" };
  });
}

export type DayRangeText = { from: string; to: string };
export type RevenueCards = {
  today: SalesFigures;
  week: SalesFigures;
  month: SalesFigures;
  ranges: { today: DayRangeText; week: DayRangeText; month: DayRangeText };
  /** The last 14 Singapore days, oldest first, for the chart. */
  days: { key: string; label: string; netCents: number }[];
};

export function revenueCards(actor: Actor, now: Date = new Date()): Promise<Result<RevenueCards>> {
  return run(async () => {
    await requireCan(actor, "dashboard.revenue", NO_REVENUE);
    const to = sgDay(now);
    const ranges = { today: { from: to, to }, week: { from: addDays(to, -6), to }, month: { from: addDays(to, -29), to } };
    // One run of the Sales report, by day, over the 30 days; the shorter cards add up its last rows.
    const report = await revenueFigures(actor, { ...ranges.month, group: "day" });
    if (!report.ok) return refuse(report.error);
    const rows = report.rows;
    return {
      today: sumFigures(rows.slice(-1)),
      week: sumFigures(rows.slice(-7)),
      month: report.total,
      ranges,
      days: rows.slice(-14).map((r) => ({ key: r.key, label: r.label, netCents: r.netCents })),
    };
  });
}

export type RecentOrder = { number: string; placedAt: Date; paymentStatus: PaymentStatus; totalCents: number | null };
export type OverviewSnapshot = {
  ordersToday: { total: number; byMethod: Record<FulfilmentMethod, number> };
  awaitingPayment: number;
  toFulfil: { count: number; oldestPlacedAt: Date | null };
  recent: RecentOrder[];
  livestock: { available: number; reserved: number; sold7d: number };
};

/**
 * The counts and lists around the revenue cards. Order totals in the recent list are left null unless `withTotals`
 * (the caller passes it only for someone with `dashboard.revenue`).
 */
export function overviewSnapshot(actor: Actor, opts: { now?: Date; withTotals?: boolean } = {}): Promise<Result<OverviewSnapshot>> {
  return run(async () => {
    await requireCan(actor, "dashboard.view", NO_VIEW);
    if (opts.withTotals) await requireCan(actor, "dashboard.revenue", NO_REVENUE);
    const now = opts.now ?? new Date();
    const dayStart = new Date(`${sgDay(now)}T00:00:00+08:00`);
    // Orders placed today that took money (an order still in checkout isn't an order yet).
    const paidToday = { createdAt: { gte: dayStart }, paymentStatus: { in: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] as PaymentStatus[] } };
    const [byMethod, awaitingPayment, toFulfil, oldest, recent, available, reserved, sold7d] = await Promise.all([
      prisma.order.groupBy({ by: ["fulfilmentMethod"], where: paidToday, _count: { _all: true } }),
      prisma.order.count({ where: tabWhere("awaiting-payment", now) }),
      prisma.order.count({ where: tabWhere("fulfil", now) }),
      prisma.order.findFirst({ where: tabWhere("fulfil", now), orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      prisma.order.findMany({
        orderBy: [{ createdAt: "desc" }, { number: "desc" }],
        take: 5,
        select: { number: true, createdAt: true, paymentStatus: true, totalCents: true },
      }),
      prisma.specimen.count({ where: { status: "AVAILABLE" } }),
      prisma.specimen.count({ where: { status: "RESERVED" } }),
      prisma.specimen.count({ where: { status: "SOLD", soldAt: { gte: new Date(now.getTime() - 7 * 86_400_000) } } }),
    ]);
    const count = (m: FulfilmentMethod) => byMethod.find((b) => b.fulfilmentMethod === m)?._count._all ?? 0;
    return {
      ordersToday: { total: count("COLLECTION") + count("DELIVERY"), byMethod: { COLLECTION: count("COLLECTION"), DELIVERY: count("DELIVERY") } },
      awaitingPayment,
      toFulfil: { count: toFulfil, oldestPlacedAt: oldest?.createdAt ?? null },
      recent: recent.map((o) => ({
        number: o.number,
        placedAt: o.createdAt,
        paymentStatus: o.paymentStatus,
        totalCents: opts.withTotals ? o.totalCents : null,
      })),
      livestock: { available, reserved, sold7d },
    };
  });
}
