import "server-only";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { run, type Result } from "@/modules/shared/service";
import { limitOf, num, requireReports, type ListOpts } from "./common";
import { oneDecimal, rangeInstants, type DayRange } from "./range";
import { fallbackLabel, loadSections, SECTION_KEYS, type SectionKey } from "./sections";

/**
 * Livestock (Deliverable 6 §8: specimens): all unique livestock, meaning corals, fish and invertebrates with their own
 * ID, over Singapore days, in total and by section (the sections that hold any, from the category tree):
 * - listed: first published in the range (`firstPublishedAt` is set once and never cleared);
 * - sold: the sale (`soldAt`, online or in store) is in the range and still stands (an undone sale or a cancelled order
 *   clears it);
 * - average days to sell: sold minus first published, for those sold that have both, to one decimal place;
 * - losses: lost now and marked lost in the range (their latest LIVESTOCK_LOSS movement); a loss the Owner undid isn't
 *   one.
 * It also lists what was sold, oldest sale first, up to the row limit.
 */

export type LivestockFigures = {
  listed: number;
  sold: number;
  soldOnline: number;
  soldInStore: number;
  averageDaysToSell: number | null;
  losses: number;
  soldValueCents: number;
};
export type LivestockSection = LivestockFigures & { key: SectionKey; label: string };
export type LivestockSold = {
  code: string;
  section: string;
  species: string;
  channel: "ONLINE" | "IN_STORE";
  priceCents: number | null;
  soldAt: Date;
  daysToSell: number | null;
};
export type LivestockReport = { total: LivestockFigures; sections: LivestockSection[]; items: LivestockSold[]; capped: boolean };

type Sums = { listed: number; sold: number; online: number; inStore: number; daysSum: number; daysCount: number; soldValue: number; losses: number };
const ZERO: Sums = { listed: 0, sold: 0, online: 0, inStore: 0, daysSum: 0, daysCount: 0, soldValue: 0, losses: 0 };
const add = (a: Sums, b: Sums): Sums => ({
  listed: a.listed + b.listed,
  sold: a.sold + b.sold,
  online: a.online + b.online,
  inStore: a.inStore + b.inStore,
  daysSum: a.daysSum + b.daysSum,
  daysCount: a.daysCount + b.daysCount,
  soldValue: a.soldValue + b.soldValue,
  losses: a.losses + b.losses,
});
const figures = (s: Sums): LivestockFigures => ({
  listed: s.listed,
  sold: s.sold,
  soldOnline: s.online,
  soldInStore: s.inStore,
  averageDaysToSell: s.daysCount ? oneDecimal(s.daysSum / s.daysCount) : null,
  losses: s.losses,
  soldValueCents: s.soldValue,
});

export function livestockReport(actor: Actor, q: DayRange, opts: ListOpts = {}): Promise<Result<LivestockReport>> {
  return run(async () => {
    await requireReports(actor);
    const { from, to } = rangeInstants(q);
    const limit = limitOf(opts);
    // Every category holding specimens appears, so a section with nothing in the range still shows its zeros.
    const [byCategory, sold, sections] = await Promise.all([
      prisma.$queryRaw<
        {
          categoryId: string;
          listed: number;
          sold: number;
          online: number;
          inStore: number;
          daysSum: number | null;
          daysCount: number;
          soldValue: bigint | null;
          losses: number;
        }[]
      >`
        WITH s AS (
          SELECT s.*, p."categoryId", (s.status = 'SOLD' AND s."soldAt" BETWEEN ${from} AND ${to}) AS "isSold", l."lostAt"
          FROM "Specimen" s
          JOIN "Product" p ON p.id = s."productId"
          LEFT JOIN (
            SELECT "specimenId", max("createdAt") AS "lostAt" FROM "InventoryMovement" WHERE type = 'LIVESTOCK_LOSS' GROUP BY "specimenId"
          ) l ON l."specimenId" = s.id
        )
        SELECT "categoryId",
          (count(*) FILTER (WHERE "firstPublishedAt" BETWEEN ${from} AND ${to}))::int AS listed,
          (count(*) FILTER (WHERE "isSold"))::int AS sold,
          (count(*) FILTER (WHERE "isSold" AND "soldChannel" = 'ONLINE'))::int AS online,
          (count(*) FILTER (WHERE "isSold" AND "soldChannel" = 'IN_STORE'))::int AS "inStore",
          (SUM(EXTRACT(EPOCH FROM ("soldAt" - "firstPublishedAt")) / 86400) FILTER (WHERE "isSold" AND "firstPublishedAt" IS NOT NULL))::float8 AS "daysSum",
          (count(*) FILTER (WHERE "isSold" AND "firstPublishedAt" IS NOT NULL))::int AS "daysCount",
          (SUM("soldPriceCents") FILTER (WHERE "isSold"))::bigint AS "soldValue",
          (count(*) FILTER (WHERE status = 'UNAVAILABLE' AND "unavailableReason" = 'LOST' AND "lostAt" BETWEEN ${from} AND ${to}))::int AS losses
        FROM s GROUP BY "categoryId"`,
      prisma.$queryRaw<
        { code: string; categoryId: string; species: string; channel: "ONLINE" | "IN_STORE"; priceCents: number | null; soldAt: Date; days: number | null }[]
      >`
        SELECT s.code, p."categoryId", p.name AS species, s."soldChannel"::text AS channel, s."soldPriceCents" AS "priceCents", s."soldAt",
          (EXTRACT(EPOCH FROM (s."soldAt" - s."firstPublishedAt")) / 86400)::float8 AS days
        FROM "Specimen" s JOIN "Product" p ON p.id = s."productId"
        WHERE s.status = 'SOLD' AND s."soldAt" BETWEEN ${from} AND ${to}
        ORDER BY s."soldAt", s.code
        LIMIT ${limit + 1}`,
      loadSections(),
    ]);
    const bySection = new Map<SectionKey, Sums>();
    for (const c of byCategory) {
      const k = sections.of(c.categoryId);
      const row: Sums = {
        listed: c.listed,
        sold: c.sold,
        online: c.online,
        inStore: c.inStore,
        daysSum: c.daysSum ?? 0,
        daysCount: c.daysCount,
        soldValue: num(c.soldValue),
        losses: c.losses,
      };
      bySection.set(k, add(bySection.get(k) ?? ZERO, row));
    }
    const label = (k: SectionKey) => sections.label(k) ?? fallbackLabel(k);
    return {
      total: figures([...bySection.values()].reduce(add, ZERO)),
      sections: SECTION_KEYS.filter((k) => bySection.has(k)).map((k) => ({ key: k, label: label(k), ...figures(bySection.get(k)!) })),
      items: sold.slice(0, limit).map((c) => ({
        code: c.code,
        section: label(sections.of(c.categoryId)),
        species: c.species,
        channel: c.channel,
        priceCents: c.priceCents,
        soldAt: c.soldAt,
        daysToSell: oneDecimal(c.days),
      })),
      capped: sold.length > limit,
    };
  });
}
