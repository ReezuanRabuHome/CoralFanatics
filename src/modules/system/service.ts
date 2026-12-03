import "server-only";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import pkg from "../../../package.json";
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { type Heartbeat, readHeartbeat, type WorkerState, workerState, workerWarning } from "@/modules/worker/heartbeat";

/**
 * The System page (Deliverable 6 §9, Phase 6 spec Goal 8), for the Owner and the Developer (`system.view`): the app's
 * version, database health, the email outbox backlog, the worker's heartbeat, HitPay events that failed to process, and refused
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
  /**
   * The worker's heartbeat (its last run, src/modules/worker/heartbeat.ts) with its state and the plain warning when
   * it is late or has never run; null when the database can't be reached.
   */
  worker: { last: Heartbeat | null; state: WorkerState; warning: string | null } | null;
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

/** What the health reads need. The System page uses the shop's client; /api/health can be handed another (tests). */
export type HealthDb = Pick<PrismaClient, "$queryRaw" | "emailOutbox" | "setting">;

/**
 * A read that hasn't answered within `ms` counts as failed, so a database that hangs can't hang the caller.
 * It doesn't cancel the read: the query carries on until the database answers or the connection drops, holding a
 * pool connection meanwhile. That is acceptable for its callers: /api/health is called about twice a minute (Docker
 * and the uptime monitor; it is rate limited per visitor) and the System page only by hand. A hung database can tie
 * up at most the pool's connections (later reads queue for one, and still time out), and they come back when the
 * database recovers or the app restarts. While it hangs the shop itself can't answer anyway.
 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** Whether the database answers a trivial query, and how fast. Shared by the System page and /api/health. */
export async function databaseHealth(db: HealthDb = prisma, timeoutMs = 5_000): Promise<{ ok: boolean; ms: number }> {
  const t0 = performance.now();
  try {
    await withTimeout(Promise.resolve(db.$queryRaw`SELECT 1`), timeoutMs);
    return { ok: true, ms: Math.round(performance.now() - t0) };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - t0) };
  }
}

/** The outbox backlog: emails still waiting to be sent. Shared by the System page and /api/health. */
export const pendingEmails = (db: HealthDb = prisma): Promise<number> => db.emailOutbox.count({ where: { status: "PENDING" } });

/** An order number as the checkout writes them (CF-10042), or null: text from an event body is never shown otherwise. */
const orderNumberOf = (v: unknown): string | null => (typeof v === "string" && /^CF-\d{1,10}$/.test(v) ? v : null);

export function systemStatus(actor: Actor, now: Date = new Date()): Promise<Result<SystemStatus>> {
  return run(async () => {
    await requireCan(actor, "system.view", NO_SYSTEM);
    const base = { version: pkg.version, builtAt: await builtAt() };
    const database = await databaseHealth();
    if (!database.ok) return { ...base, database, worker: null, outbox: null, unprocessed: null, invalidSignatures: null };
    const stuck = { signatureValid: true, processedAt: null, attempts: { gt: 0 } };
    const [last, pending, oldest, failed7d, count, events, day, week] = await Promise.all([
      readHeartbeat(prisma),
      pendingEmails(),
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
      worker: { last, state: workerState(last, now), warning: workerWarning(last, now) },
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
