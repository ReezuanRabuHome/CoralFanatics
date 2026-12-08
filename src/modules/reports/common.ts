import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { Actor } from "@/modules/auth/session";
import { requireCan } from "@/modules/shared/service";
import { rangeInstants, ROW_LIMIT, type DayRange } from "./range";

/** What the reports share: the permission, the paid-orders set and Singapore days in SQL. */

export const NO_REPORTS = "Only the Owner and the Developer can see reports.";

/** Reports need `reports.view` (Owner and Developer, Deliverable 6 §10). */
export const requireReports = (actor: Actor) => requireCan(actor, "reports.view", NO_REPORTS);

export type ListOpts = { limit?: number };
export const limitOf = (opts: ListOpts) => Math.max(1, Math.min(opts.limit ?? ROW_LIMIT, ROW_LIMIT));

/** The Singapore calendar day (YYYY-MM-DD) of a timestamp column. Columns are UTC wall-clock times without a zone. */
export const sgDaySql = (column: Prisma.Sql) => Prisma.sql`to_char((${column} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Singapore', 'YYYY-MM-DD')`;

/** The payment statuses of an order that took money (spec Decision 6, the same as the Customers totals). */
export const PAID_STATUSES = Prisma.sql`'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'`;
/** The Payment rows that took money: COMPLETED, or REFUNDED once given back in full (Task 1's "paid"). */
export const MONEY_PAYMENTS = Prisma.sql`'COMPLETED', 'REFUNDED'`;
/** What a money payment (alias `pay`) took: HitPay's own amount when the webhook recorded it, else the amount asked for. */
export const TAKEN = Prisma.sql`COALESCE(pay."takenCents", pay."amountCents")`;
/** The order statuses whose items were sold to them, so the shop supplied them (Sales by section counts their lines). */
export const SUPPLIED_STATUSES = Prisma.sql`'CONFIRMED', 'COMPLETED'`;
/**
 * When a money payment (alias `pay`) was confirmed. The webhook always sets `paidAt`; `createdAt` only covers a row
 * without it, and never moves (unlike `updatedAt`, which a recorded refund changes).
 */
export const PAID_AT = Prisma.sql`COALESCE(pay."paidAt", pay."createdAt")`;

/**
 * The paid orders whose first payment was confirmed inside the range, one row each: id, `status` (the order's),
 * `paidAt` (the first money payment), `gross` (what their money payments took, delivery included), `refunds` (what was
 * refunded of them), the delivery fee, `orderTotal` (what the order asked for) and `withMember` (it used a member code). "Paid" is the order's payment status (PAID, PARTIALLY_REFUNDED, REFUNDED), so a late payment on an
 * expired order counts: the money was taken. Use it as a CTE: `WITH paid AS (${paidOrdersSql(range)})`.
 */
export function paidOrdersSql(range: DayRange): Prisma.Sql {
  const { from, to } = rangeInstants(range);
  return Prisma.sql`
    SELECT o.id, o."status"::text AS status, o."deliveryFeeCents" AS delivery, o."totalCents" AS "orderTotal", MIN(${PAID_AT}) AS "paidAt",
      o."memberCode" IS NOT NULL AS "withMember",
      SUM(${TAKEN})::bigint AS gross, SUM(pay."refundedCents")::bigint AS refunds
    FROM "Order" o
    JOIN "Payment" pay ON pay."orderId" = o.id AND pay.status IN (${MONEY_PAYMENTS})
    WHERE o."paymentStatus" IN (${PAID_STATUSES})
      AND o.id IN (SELECT pay."orderId" FROM "Payment" pay WHERE pay.status IN (${MONEY_PAYMENTS}) AND ${PAID_AT} BETWEEN ${from} AND ${to})
    GROUP BY o.id
    HAVING MIN(${PAID_AT}) BETWEEN ${from} AND ${to}`;
}

export const num = (v: bigint | number | null | undefined): number => (v === null || v === undefined ? 0 : Number(v));
