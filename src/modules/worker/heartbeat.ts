import type { PrismaClient } from "@/generated/prisma/client";

/**
 * The worker's heartbeat (pre-launch polish, item 3): each run of `npm run worker` writes when it ran and what it did
 * to one `Setting` row, `workerHeartbeat`. The System page shows it ("Last run: 2 minutes ago"), the Overview warns
 * the Owner and the Developer when it is late, and /api/health reports "worker": "ok" | "late" | "unknown" for the
 * uptime monitor (without changing its status code, so a dead worker never makes Docker restart the app).
 * Without the worker, holds never end and no email is sent, so "late" is worth an alert.
 */
export const HEARTBEAT_KEY = "workerHeartbeat";
/** The worker runs every WORKER_INTERVAL_SECONDS (30 by default): five minutes without a run means it has stopped. */
export const WORKER_LATE_MINUTES = 5;

export type Heartbeat = {
  at: Date;
  /** False when a step of the run failed (it is logged as "[worker] … failed"). */
  ok: boolean;
  released: number;
  sent: number;
  failedSteps: string[];
};
export type WorkerState = "ok" | "late" | "unknown";
export type HeartbeatDb = Pick<PrismaClient, "setting">;

/** The row's JSON. */
export const heartbeatValue = (b: Heartbeat) => ({ at: b.at.toISOString(), ok: b.ok, released: b.released, sent: b.sent, failedSteps: b.failedSteps });

const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** The row's JSON back as a heartbeat, or null when it isn't one (only `at` is required). */
export function heartbeatFromValue(v: unknown): Heartbeat | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.at !== "string") return null;
  const at = new Date(o.at);
  if (Number.isNaN(at.getTime())) return null;
  return {
    at,
    ok: o.ok !== false,
    released: count(o.released),
    sent: count(o.sent),
    failedSteps: Array.isArray(o.failedSteps) ? o.failedSteps.filter((s): s is string => typeof s === "string").slice(0, 10) : [],
  };
}

/** The client is passed in (the shop's, or a test's), so this file stays free of the database and the settings. */
export async function recordHeartbeat(b: Heartbeat, db: HeartbeatDb): Promise<void> {
  const value = heartbeatValue(b);
  await db.setting.upsert({ where: { key: HEARTBEAT_KEY }, create: { key: HEARTBEAT_KEY, value }, update: { value } });
}

export async function readHeartbeat(db: HeartbeatDb): Promise<Heartbeat | null> {
  const row = await db.setting.findUnique({ where: { key: HEARTBEAT_KEY } });
  return row ? heartbeatFromValue(row.value) : null;
}

const minutesSince = (at: Date, now: Date) => (now.getTime() - at.getTime()) / 60_000;

export function workerState(b: Heartbeat | null, now: Date = new Date()): WorkerState {
  if (!b) return "unknown";
  return minutesSince(b.at, now) > WORKER_LATE_MINUTES ? "late" : "ok";
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** "7 minutes", "2 hours", "3 days". */
export function sinceWords(at: Date, now: Date): string {
  const minutes = Math.max(0, Math.floor(minutesSince(at, now)));
  if (minutes < 120) return plural(minutes, "minute");
  if (minutes < 48 * 60) return plural(Math.floor(minutes / 60), "hour");
  return plural(Math.floor(minutes / 1440), "day");
}

const CONSEQUENCE = "holds won't expire and emails won't send.";

/** The plain warning for System and the Overview, or null while the worker is on time. */
export function workerWarning(b: Heartbeat | null, now: Date = new Date()): string | null {
  const state = workerState(b, now);
  if (state === "ok") return null;
  if (state === "unknown") return `The worker hasn't recorded a run yet: ${CONSEQUENCE}`;
  return `The worker hasn't run for ${sinceWords(b!.at, now)}: ${CONSEQUENCE}`;
}

/** "Last run: 2 minutes ago", "Last run: less than a minute ago". */
export function lastRunWords(at: Date, now: Date = new Date()): string {
  return `Last run: ${minutesSince(at, now) < 1 ? "less than a minute" : sinceWords(at, now)} ago`;
}
