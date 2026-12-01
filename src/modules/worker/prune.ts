import { prisma } from "@/lib/db";

export const PRUNE_AFTER_DAYS = 30;
export const PRUNE_CAP = 1_000;

/**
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
