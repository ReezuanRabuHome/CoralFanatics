import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { run, type Result } from "@/modules/shared/service";
import { limitOf, MONEY_PAYMENTS, num, PAID_AT, paidOrdersSql, requireReports, type ListOpts } from "./common";
import type { DayRange } from "./range";

/**
 * Payments reconciliation (Deliverable 6 §8), for matching against HitPay's payouts: the paid orders of the range (the
 * same set as Sales), one row per payment that took money, oldest first. An order is in the range by its first payment, so
 * a second payment for it is listed with it even when that one was paid on a later day. Each row has HitPay's payment request id and payment
 * id, the method, HitPay's fee and what was refunded. Order numbers only, never customer names.
 *
 * The fee isn't a column: it is read from HitPay's own record of the payment, the `fees` of the matching payment in a
 * correctly signed event stored for it (the latest), when it is a plain amount. Otherwise it is left blank.
 */

export type ReconciliationRow = {
  number: string;
  paidAt: Date;
  amountCents: number;
  requestId: string;
  paymentId: string | null;
  method: string | null;
  feeCents: number | null;
  refundedCents: number;
  paymentStatus: "PAID" | "PARTIALLY_REFUNDED" | "REFUNDED";
};
export type ReconciliationReport = {
  rows: ReconciliationRow[];
  /** `feeCents` sums the fees HitPay's records give; `feesKnown` says for how many of the payments. */
  total: { payments: number; amountCents: number; feeCents: number; feesKnown: number; refundedCents: number };
  capped: boolean;
};

/** Every money payment of the range's paid orders, with the fee read from the stored HitPay event. */
function paymentsSql(range: DayRange): Prisma.Sql {
  return Prisma.sql`
    WITH paid AS (${paidOrdersSql(range)}),
    rows AS (
      SELECT o.number, o."paymentStatus"::text AS "paymentStatus", ${PAID_AT} AS "paidAt",
        pay."amountCents", pay."providerPaymentRequestId" AS "requestId", pay."providerPaymentId" AS "paymentId",
        pay.method, pay."refundedCents",
        (SELECT x->>'fees'
          FROM "PaymentEvent" e
          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.payload->'payments') = 'array' THEN e.payload->'payments' ELSE '[]'::jsonb END) x
          WHERE e."paymentId" = pay.id AND e."signatureValid" AND x->>'id' = pay."providerPaymentId"
          ORDER BY e."receivedAt" DESC, e.id DESC
          LIMIT 1) AS "feeText"
      FROM paid
      JOIN "Order" o ON o.id = paid.id
      JOIN "Payment" pay ON pay."orderId" = o.id AND pay.status IN (${MONEY_PAYMENTS})
    ),
    fees AS (
      SELECT rows.*, CASE WHEN "feeText" ~ '^[0-9]{1,7}([.][0-9]{1,2})?$' THEN round("feeText"::numeric * 100)::int END AS "feeCents"
      FROM rows
    )`;
}

export function paymentsReconciliation(actor: Actor, q: DayRange, opts: ListOpts = {}): Promise<Result<ReconciliationReport>> {
  return run(async () => {
    await requireReports(actor);
    const limit = limitOf(opts);
    const [rows, [t]] = await Promise.all([
      prisma.$queryRaw<ReconciliationRow[]>`
        ${paymentsSql(q)}
        SELECT number, "paidAt", "amountCents", "requestId", "paymentId", method, "feeCents", "refundedCents", "paymentStatus"
        FROM fees ORDER BY "paidAt", number, "requestId"
        LIMIT ${limit + 1}`,
      prisma.$queryRaw<{ payments: number; amount: bigint | null; fee: bigint | null; feesKnown: number; refunded: bigint | null }[]>`
        ${paymentsSql(q)}
        SELECT count(*)::int AS payments, SUM("amountCents")::bigint AS amount, SUM("feeCents")::bigint AS fee, count("feeCents")::int AS "feesKnown", SUM("refundedCents")::bigint AS refunded
        FROM fees`,
    ]);
    return {
      rows: rows.slice(0, limit),
      total: { payments: num(t?.payments), amountCents: num(t?.amount), feeCents: num(t?.fee), feesKnown: num(t?.feesKnown), refundedCents: num(t?.refunded) },
      capped: rows.length > limit,
    };
  });
}
