import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { run, type Result } from "@/modules/shared/service";
import type { OrderStatus, PaymentStatus } from "@/modules/orders/fulfilment";
import { limitOf, MONEY_PAYMENTS, num, PAID_AT, requireReports, TAKEN, type ListOpts } from "./common";
import { rangeInstants, type DayRange } from "./range";

/**
 * Payments reconciliation (Deliverable 6 §8), for matching against HitPay's payouts: every payment that took money
 * (COMPLETED, or REFUNDED once given back) and was confirmed inside the range, one row each, oldest first, whatever its
 * order's status: money HitPay took on an order that never became paid (an amount that didn't match, then the hold
 * expired) is in HitPay's payout too, so it is listed, with the order's status beside it. The amount is what HitPay
 * took (`takenCents` when the webhook recorded it). Each row has HitPay's payment request id and payment id, the
 * method, HitPay's fee and what was refunded. Order numbers only, never customer names.
 *
 * Sales counts paid orders by their first payment, so its gross can differ from this total: a second payment on a
 * later day is listed on its own day here, and money on an order that isn't paid is listed here only.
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
  /** The order's payment status, and its status (Expired, say, for money taken on an order that never became paid). */
  paymentStatus: PaymentStatus;
  orderStatus: OrderStatus;
};
export type ReconciliationReport = {
  rows: ReconciliationRow[];
  /** `feeCents` sums the fees HitPay's records give; `feesKnown` says for how many of the payments. */
  total: { payments: number; amountCents: number; feeCents: number; feesKnown: number; refundedCents: number };
  capped: boolean;
};

/** Every money payment confirmed inside the range, with the fee read from the stored HitPay event. */
function paymentsSql(range: DayRange): Prisma.Sql {
  const { from, to } = rangeInstants(range);
  return Prisma.sql`
    WITH rows AS (
      SELECT o.number, o."paymentStatus"::text AS "paymentStatus", o."status"::text AS "orderStatus", ${PAID_AT} AS "paidAt",
        ${TAKEN} AS "amountCents", pay."providerPaymentRequestId" AS "requestId", pay."providerPaymentId" AS "paymentId",
        pay.method, pay."refundedCents",
        (SELECT x->>'fees'
          FROM "PaymentEvent" e
          CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.payload->'payments') = 'array' THEN e.payload->'payments' ELSE '[]'::jsonb END) x
          WHERE e."paymentId" = pay.id AND e."signatureValid" AND x->>'id' = pay."providerPaymentId"
          ORDER BY e."receivedAt" DESC, e.id DESC
          LIMIT 1) AS "feeText"
      FROM "Payment" pay
      JOIN "Order" o ON o.id = pay."orderId"
      WHERE pay.status IN (${MONEY_PAYMENTS}) AND ${PAID_AT} BETWEEN ${from} AND ${to}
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
        SELECT number, "paidAt", "amountCents", "requestId", "paymentId", method, "feeCents", "refundedCents", "paymentStatus", "orderStatus"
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
