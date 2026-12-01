import "server-only";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { run, type Result } from "@/modules/shared/service";
import { limitOf, num, requireReports, type ListOpts } from "./common";
import { oneDecimal, rangeInstants, type DayRange } from "./range";

/**
 * Livestock (Deliverable 6 §8), corals only, over Singapore days:
 * - listed: corals first published in the range (`firstPublishedAt` is set once and never cleared);
 * - sold: corals whose sale (`soldAt`, online or in store) is in the range and still stands (an undone sale or a
 *   cancelled order clears it);
 * - average days to sell: sold minus first published, for the sold corals that have both, to one decimal place;
 * - losses: corals that are lost now and were marked lost in the range (their latest LIVESTOCK_LOSS movement); a loss
 *   the Owner undid isn't one.
 * It also lists the corals sold, oldest sale first, up to the row limit.
 */

export type CoralSold = {
  code: string;
  species: string;
  channel: "ONLINE" | "IN_STORE";
  priceCents: number | null;
  soldAt: Date;
  daysToSell: number | null;
};
export type LivestockReport = {
  listed: number;
  sold: number;
  soldOnline: number;
  soldInStore: number;
  averageDaysToSell: number | null;
  losses: number;
  soldValueCents: number;
  corals: CoralSold[];
  capped: boolean;
};

export function livestockReport(actor: Actor, q: DayRange, opts: ListOpts = {}): Promise<Result<LivestockReport>> {
  return run(async () => {
    await requireReports(actor);
    const { from, to } = rangeInstants(q);
    const limit = limitOf(opts);
    const [[s], corals] = await Promise.all([
      prisma.$queryRaw<{ listed: number; sold: number; online: number; inStore: number; avgDays: number | null; soldValue: bigint | null; losses: number }[]>`
        SELECT
          (SELECT count(*)::int FROM "Specimen" WHERE "firstPublishedAt" BETWEEN ${from} AND ${to}) AS listed,
          count(*)::int AS sold,
          (count(*) FILTER (WHERE "soldChannel" = 'ONLINE'))::int AS online,
          (count(*) FILTER (WHERE "soldChannel" = 'IN_STORE'))::int AS "inStore",
          (AVG(EXTRACT(EPOCH FROM ("soldAt" - "firstPublishedAt")) / 86400) FILTER (WHERE "firstPublishedAt" IS NOT NULL))::float8 AS "avgDays",
          SUM("soldPriceCents")::bigint AS "soldValue",
          (SELECT count(*)::int FROM "Specimen" l
            WHERE l.status = 'UNAVAILABLE' AND l."unavailableReason" = 'LOST'
              AND (SELECT max(m."createdAt") FROM "InventoryMovement" m WHERE m."specimenId" = l.id AND m.type = 'LIVESTOCK_LOSS') BETWEEN ${from} AND ${to}
          ) AS losses
        FROM "Specimen" WHERE status = 'SOLD' AND "soldAt" BETWEEN ${from} AND ${to}`,
      prisma.$queryRaw<{ code: string; species: string; channel: "ONLINE" | "IN_STORE"; priceCents: number | null; soldAt: Date; days: number | null }[]>`
        SELECT s.code, p.name AS species, s."soldChannel"::text AS channel, s."soldPriceCents" AS "priceCents", s."soldAt",
          (EXTRACT(EPOCH FROM (s."soldAt" - s."firstPublishedAt")) / 86400)::float8 AS days
        FROM "Specimen" s JOIN "Product" p ON p.id = s."productId"
        WHERE s.status = 'SOLD' AND s."soldAt" BETWEEN ${from} AND ${to}
        ORDER BY s."soldAt", s.code
        LIMIT ${limit + 1}`,
    ]);
    return {
      listed: num(s?.listed),
      sold: num(s?.sold),
      soldOnline: num(s?.online),
      soldInStore: num(s?.inStore),
      averageDaysToSell: oneDecimal(s?.avgDays ?? null),
      losses: num(s?.losses),
      soldValueCents: num(s?.soldValue),
      corals: corals.slice(0, limit).map((c) => ({
        code: c.code,
        species: c.species,
        channel: c.channel,
        priceCents: c.priceCents,
        soldAt: c.soldAt,
        daysToSell: oneDecimal(c.days),
      })),
      capped: corals.length > limit,
    };
  });
}
