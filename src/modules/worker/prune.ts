import { prisma } from "@/lib/db";

export const PRUNE_AFTER_DAYS = 30;
export const PRUNE_CAP = 1_000;

/**
 * Old rows nobody reads again. Each prune deletes at most PRUNE_CAP rows a run, so one run stays short; a backlog
 * clears over the next runs.
 *
 * Deletes webhook events whose signature failed and that are older than 30 days, at most 1,000 per run (oldest first).
 * These rows are only a record of junk; signed events are never pruned.
 */
export async function pruneBadSignatureEvents(now: Date): Promise<number> {
  const before = new Date(now.getTime() - PRUNE_AFTER_DAYS * 86_400_000);
  return prisma.$executeRaw`
    DELETE FROM "PaymentEvent" WHERE id IN (
      SELECT id FROM "PaymentEvent" WHERE "signatureValid" = false AND "receivedAt" < ${before}
      ORDER BY "receivedAt" LIMIT ${PRUNE_CAP})`;
}

/**
 * Deletes sign-in attempt rows (an IP or /64 and an email each) older than 30 days, at most 1,000 per run (oldest
 * first). The limiters only ever read the last 15 minutes; older rows are personal data with no use (security review L7).
 */
export async function pruneLoginFailures(now: Date): Promise<number> {
  const before = new Date(now.getTime() - PRUNE_AFTER_DAYS * 86_400_000);
  return prisma.$executeRaw`
    DELETE FROM "LoginFailure" WHERE id IN (
      SELECT id FROM "LoginFailure" WHERE "createdAt" < ${before}
      ORDER BY "createdAt" LIMIT ${PRUNE_CAP})`;
}

/**
 * Clears the visitor's limiter key (Order.placedIpKey) from orders that no longer wait for payment, at most 1,000 a
 * run. The webhook and releaseOrder clear it as the order leaves PENDING_PAYMENT; this catches any other way out (re-review N3).
 */
export async function clearEndedHoldKeys(): Promise<number> {
  return prisma.$executeRaw`
    UPDATE "Order" SET "placedIpKey" = NULL WHERE id IN (
      SELECT id FROM "Order" WHERE "placedIpKey" IS NOT NULL AND "status" <> 'PENDING_PAYMENT' LIMIT ${PRUNE_CAP})`;
}
