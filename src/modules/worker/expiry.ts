import { prisma } from "@/lib/db";
import { releaseOrder } from "@/modules/checkout/service";
import { withWorkerLock } from "./lock";

/**
 * Releases holds that have run out (Phase 5 spec, decision 7).
 *
 * Orders are picked by their own state only: PENDING_PAYMENT and a reservation time that has passed. A hold can exist
 * without a Payment row (the payment was still starting), so Payment is never joined. Each order is released by
 * `releaseOrder` in its own transaction, which locks the order row first: if the shopper's payment is being processed
 * at that moment, exactly one of "paid" and "released" wins, and a payment that loses takes the late-payment path.
 */

export const EXPIRY_BATCH = 50;

export type ExpiryRun = { skipped: true } | { skipped: false; released: number; failed: number };

type Release = typeof releaseOrder;

export async function releaseExpiredOrders(now: Date, opts: { batch?: number; release?: Release } = {}): Promise<ExpiryRun> {
  const release = opts.release ?? releaseOrder;
  const ran = await withWorkerLock(async () => {
    const due = await prisma.order.findMany({
      where: { status: "PENDING_PAYMENT", reservationExpiresAt: { lte: now } },
      orderBy: [{ reservationExpiresAt: "asc" }, { id: "asc" }],
      take: opts.batch ?? EXPIRY_BATCH,
      select: { number: true },
    });
    let released = 0;
    let failed = 0;
    for (const { number } of due) {
      try {
        const r = await release(number, "Hold expired", { type: "SYSTEM" });
        if (r.released) released++;
      } catch (e) {
        failed++;
        // The order number and the error's class only: never its message (it could carry customer data).
        console.error(`[worker] releasing ${number} failed: ${e instanceof Error ? e.name : "unknown error"}`);
      }
    }
    return { released, failed };
  });
  return ran.skipped ? { skipped: true } : { skipped: false, ...ran.value };
}
