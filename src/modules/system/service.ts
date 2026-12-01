import "server-only";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../../../package.json";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";

/**
 * The System page (Deliverable 6 §9, Phase 6 spec Goal 8), for the Owner and the Developer (`system.view`): the app's
 * version, database health, the email outbox backlog, the worker, HitPay events that failed to process, and refused
 * webhooks. Backups come in Phase 7. Read-only, and nothing here holds a secret or a customer's details.
 */

export const NO_SYSTEM = "Only the Owner and the Developer can see the System page.";
export const UNPROCESSED_LIST = 20;
const DAY_MS = 86_400_000;

export type UnprocessedEvent = { id: string; receivedAt: Date; attempts: number; eventType: string; orderNumber: string | null };
export type SystemStatus = {
  version: string;
  /** When this build was made (the build's id file), or null when not known (the dev server). */
  builtAt: Date | null;
  database: { ok: boolean; ms: number };
  /** Null when the database can't be reached. */
  outbox: { pending: number; oldestPendingAt: Date | null; failed7d: number } | null;
  /** The worker's last run. Not recorded yet (a heartbeat is a launch item), so always null for now. */
  worker: { lastRunAt: Date } | null;
  unprocessed: { count: number; events: UnprocessedEvent[] } | null;
  invalidSignatures: { day: number; week: number } | null;
};

async function builtAt(): Promise<Date | null> {
  try {
    return (await stat(join(process.cwd(), ".next", "BUILD_ID"))).mtime;
  } catch {
    return null;
  }
}

/** An order number as the checkout writes them (CF-10042), or null: text from an event body is never shown otherwise. */
const orderNumberOf = (v: unknown): string | null => (typeof v === "string" && /^CF-\d{1,10}$/.test(v) ? v : null);

export function systemStatus(actor: Actor, now: Date = new Date()): Promise<Result<SystemStatus>> {
  return run(async () => {
    await requireCan(actor, "system.view", NO_SYSTEM);
    const base = { version: pkg.version, builtAt: await builtAt(), worker: null };
    const t0 = performance.now();
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      return { ...base, database: { ok: false, ms: Math.round(performance.now() - t0) }, outbox: null, unprocessed: null, invalidSignatures: null };
    }
    const database = { ok: true, ms: Math.round(performance.now() - t0) };
    const stuck = { signatureValid: true, processedAt: null, attempts: { gt: 0 } };
    const [pending, oldest, failed7d, count, events, day, week] = await Promise.all([
      prisma.emailOutbox.count({ where: { status: "PENDING" } }),
      prisma.emailOutbox.findFirst({ where: { status: "PENDING" }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      prisma.emailOutbox.count({ where: { status: "FAILED", createdAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } } }),
      prisma.paymentEvent.count({ where: stuck }),
      prisma.paymentEvent.findMany({
        where: stuck,
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
        take: UNPROCESSED_LIST,
        select: { id: true, receivedAt: true, attempts: true, eventType: true, payload: true, payment: { select: { order: { select: { number: true } } } } },
      }),
      prisma.paymentEvent.count({ where: { signatureValid: false, receivedAt: { gte: new Date(now.getTime() - DAY_MS) } } }),
      prisma.paymentEvent.count({ where: { signatureValid: false, receivedAt: { gte: new Date(now.getTime() - 7 * DAY_MS) } } }),
    ]);
    return {
      ...base,
      database,
      outbox: { pending, oldestPendingAt: oldest?.createdAt ?? null, failed7d },
      unprocessed: {
        count,
        events: events.map((e) => ({
          id: e.id,
          receivedAt: e.receivedAt,
          attempts: e.attempts,
          eventType: e.eventType.slice(0, 40),
          // The linked order, else the order number HitPay's body gives (only when it has the shape of one).
          orderNumber: e.payment?.order.number ?? orderNumberOf((e.payload as { reference_number?: unknown } | null)?.reference_number),
        })),
      },
      invalidSignatures: { day, week },
    };
  });
}
