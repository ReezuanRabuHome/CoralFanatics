import "server-only";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";

export { clientIp } from "./client-ip";

/**
 * Login limiter (Deliverable 9 §3), Postgres-backed so it survives restarts:
 * - 5 attempts in 15 minutes for one IP + email pair;
 * - 20 attempts in 15 minutes from one IP.
 * There is deliberately no account-wide lock, so nobody can lock the Owner out from elsewhere.
 *
 * Each attempt is recorded *before* the password or code is checked, then counted, so parallel
 * requests can't all slip under the limit. Attempts that turn out not to count (success, a pending
 * second factor, a refusal for another reason) are removed again; wrong passwords and codes stay.
 */
export const WINDOW_MS = 15 * 60_000;
export const PAIR_LIMIT = 5;
export const IP_LIMIT = 20;

export const normaliseEmail = (email?: string | null): string | undefined => email?.trim().toLowerCase() || undefined;

export function loginKeys(ip: string, email?: string | null): { pair?: string; ip: string } {
  const e = normaliseEmail(email);
  return { pair: e ? `pair:${ip}|${e}` : undefined, ip: `ip:${ip}` };
}

const since = () => new Date(Date.now() - WINDOW_MS);
const recent = (key: string) => prisma.loginFailure.count({ where: { key, createdAt: { gte: since() } } });

export type Attempt = { ip: string; email?: string; ids: string[] };

/** One audit row per block and window, however many requests are refused. */
async function auditBlock(scope: "pair" | "ip", ip: string, email: string | undefined, userAgent?: string) {
  const entityId = scope === "pair" ? email! : ip;
  const already = await prisma.auditLog.count({ where: { action: "auth.login_blocked", entityId, createdAt: { gte: since() } } });
  if (already) return;
  await writeAudit({
    actorType: "SYSTEM",
    action: "auth.login_blocked",
    entityType: "login",
    entityId,
    after: { scope, minutes: WINDOW_MS / 60_000 },
    ip,
    userAgent,
  });
}

export async function beginAttempt(
  ip: string,
  rawEmail?: string | null,
  userAgent?: string,
): Promise<{ blocked: true; scope: "pair" | "ip" } | { blocked: false; attempt: Attempt }> {
  const email = normaliseEmail(rawEmail);
  const k = loginKeys(ip, email);
  const rows = await prisma.$transaction([k.ip, k.pair].filter((x): x is string => !!x).map((key) => prisma.loginFailure.create({ data: { key } })));
  const ids = rows.map((r) => r.id);
  const scope = k.pair && (await recent(k.pair)) > PAIR_LIMIT ? "pair" : (await recent(k.ip)) > IP_LIMIT ? "ip" : null;
  if (scope) {
    await prisma.loginFailure.deleteMany({ where: { id: { in: ids } } });
    await auditBlock(scope, ip, email, userAgent);
    return { blocked: true, scope };
  }
  return { blocked: false, attempt: { ip, email, ids } };
}

/**
 * failed: a wrong password or code, stays counted.
 * succeeded: a completed sign-in, clears that pair's attempts.
 * void: doesn't count (second factor still to come, or refused for another reason).
 */
export async function settleAttempt(attempt: Attempt, outcome: "failed" | "succeeded" | "void"): Promise<void> {
  if (outcome === "failed") return;
  await prisma.loginFailure.deleteMany({ where: { id: { in: attempt.ids } } });
  const pair = loginKeys(attempt.ip, attempt.email).pair;
  if (outcome === "succeeded" && pair) await prisma.loginFailure.deleteMany({ where: { key: pair } });
}

/**
 * A counter for public endpoints: at most `limit` requests per key in a window of `windowMs`. One row per
 * key however many requests come (the login limiter above records one row per attempt), and one atomic
 * statement, so parallel requests cannot all slip under the limit. A key's window starts with its first
 * request and the count starts again once the window has ended.
 */
export async function limitRequest(key: string, limit: number, windowMs: number): Promise<{ ok: boolean; retryAfterSeconds: number }> {
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowMs);
  const [row] = await prisma.$queryRaw<{ count: number; windowStart: Date }[]>`
    INSERT INTO "RequestLimit" ("key", "windowStart", "count")
    VALUES (${key}, ${now}::timestamp, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RequestLimit"."windowStart" <= ${cutoff}::timestamp THEN 1 ELSE "RequestLimit"."count" + 1 END,
      "windowStart" = CASE WHEN "RequestLimit"."windowStart" <= ${cutoff}::timestamp THEN ${now}::timestamp ELSE "RequestLimit"."windowStart" END
    RETURNING "count", "windowStart"`;
  // Old keys are not read again: now and then remove the ones a day past their window.
  if (Math.random() < 0.01) await prisma.requestLimit.deleteMany({ where: { windowStart: { lt: new Date(now.getTime() - 86_400_000) } } }).catch(() => {});
  const retryAfterSeconds = Math.max(1, Math.ceil((row!.windowStart.getTime() + windowMs - now.getTime()) / 1000));
  return { ok: row!.count <= limit, retryAfterSeconds };
}
