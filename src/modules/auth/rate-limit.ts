import "server-only";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import { SIGN_IN_ALERT_TEMPLATE, type SignInAlertPayload } from "@/modules/email/account-email";
import { limiterKey } from "./client-ip";

export { clientIp, limiterKey } from "./client-ip";

/**
 * Login limiter (Deliverable 9 §3), Postgres-backed so it survives restarts:
 * - 5 attempts in 15 minutes for one IP + email pair;
 * - 20 attempts in 15 minutes from one IP;
 * - 10 failed attempts in 15 minutes for one email, from any IP (security review M2): the account's sign-in is
 *   refused until its failures are 15 minutes old, and the active Owners get one email about it (at most one an hour
 *   per account).
 * "IP" is the limiter key (client-ip.ts): the address for IPv4, the /64 for IPv6, so rotating addresses inside one
 * connection's /64 gets nothing. Every block answers with the same words, and an unknown email is counted and refused
 * exactly like a real one, so a block never tells anyone whether an account exists. The per-email ceiling can keep a
 * real person out while someone keeps guessing their password; that is the price of a ceiling at all, and the email
 * tells the Owner it is happening.
 *
 * Each attempt is recorded *before* the password or code is checked, then counted, so parallel
 * requests can't all slip under the limit. Attempts that turn out not to count (success, a pending
 * second factor, a refusal for another reason) are removed again; wrong passwords and codes stay.
 */
export const WINDOW_MS = 15 * 60_000;
export const PAIR_LIMIT = 5;
export const IP_LIMIT = 20;
export const EMAIL_LIMIT = 10;
/** At most one email to the Owners per account in this long. */
export const ALERT_EVERY_MS = 60 * 60_000;
/** Namespace for the advisory lock that makes "at most one alert an hour" hold under parallel requests. */
const ALERT_LOCK = 50_020;

export const normaliseEmail = (email?: string | null): string | undefined => email?.trim().toLowerCase() || undefined;

export function loginKeys(ip: string, email?: string | null): { pair?: string; ip: string; email?: string } {
  const e = normaliseEmail(email);
  const k = limiterKey(ip);
  return { pair: e ? `pair:${k}|${e}` : undefined, ip: `ip:${k}`, email: e ? `email:${e}` : undefined };
}

const since = () => new Date(Date.now() - WINDOW_MS);
const recent = (key: string) => prisma.loginFailure.count({ where: { key, createdAt: { gte: since() } } });

export type Attempt = { ip: string; email?: string; ids: string[] };
type Scope = "pair" | "ip" | "email";

/** Namespace for the advisory lock that keeps "one audit row per block, scope and window" true under parallel blocks. */
const BLOCK_LOCK = 50_021;

/**
 * One audit row per block, scope and window, however many requests are refused. The row names the account by its
 * user id, or by its masked address when no account has it (re-review N7): never the typed email. The IP and user
 * agent are kept, as before.
 */
async function auditBlock(scope: Scope, ip: string, email: string | undefined, userId: string | undefined, userAgent?: string) {
  const entityId = scope === "ip" ? limiterKey(ip) : (userId ?? maskEmail(email!));
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${BLOCK_LOCK}::int, hashtext(${`${scope}|${entityId}`}))`;
    const already = await tx.auditLog.count({
      where: { action: "auth.login_blocked", entityId, createdAt: { gte: since() }, after: { path: ["scope"], equals: scope } },
    });
    if (already) return;
    await writeAudit(
      {
        actorType: "SYSTEM",
        action: "auth.login_blocked",
        entityType: "login",
        entityId,
        after: { scope, minutes: WINDOW_MS / 60_000, ...(scope !== "ip" && email ? { account: maskEmail(email) } : {}) },
        ip,
        userAgent,
      },
      tx,
    );
  });
}

const ROLE_WORD: Record<string, string> = { OWNER: "Owner", DEVELOPER: "Developer", STAFF: "Staff" };

/** "staff@example.com" → "s***@example.com": enough for the Owner to know which account, nothing more in the outbox. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  return at > 0 ? `${email[0]}***${email.slice(at)}` : "***";
}

/**
 * Queues the "several failed sign-ins" email to every active Owner, when the email is an admin account's and no such
 * email went out for it in the last hour. One transaction under an advisory lock on the account, so parallel blocked
 * requests queue it once. Run in the background (recordBlock), for an existing account only.
 */
async function alertOwners(email: string, user: { id: string; role: string }): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${ALERT_LOCK}::int, hashtext(${user.id}))`;
    const sent = await tx.auditLog.count({
      where: { action: "auth.sign_in_alert", entityId: user.id, createdAt: { gte: new Date(Date.now() - ALERT_EVERY_MS) } },
    });
    if (sent) return;
    const owners = await tx.user.findMany({ where: { role: "OWNER", status: "ACTIVE" }, select: { email: true }, orderBy: { email: "asc" } });
    const payload: SignInAlertPayload = {
      role: ROLE_WORD[user.role] ?? "Admin",
      account: maskEmail(email),
      failures: EMAIL_LIMIT,
      minutes: WINDOW_MS / 60_000,
      at: new Date().toISOString(),
    };
    if (owners.length) await tx.emailOutbox.createMany({ data: owners.map((o) => ({ to: o.email, template: SIGN_IN_ALERT_TEMPLATE, payload })) });
    await tx.auditLog.create({
      data: { actorType: "SYSTEM", action: "auth.sign_in_alert", entityType: "user", entityId: user.id, after: { owners: owners.length } },
    });
  });
}

/** Block records still being written (the audit row, the Owner's email). */
const pending = new Set<Promise<void>>();

/**
 * What a block leaves behind, written after the refusal is on its way (re-review N5): the account lookup, the audit
 * row and, for the per-email ceiling, the Owner's email. A blocked request therefore does the same work whether the
 * email is an admin's or nobody's. A failure here is logged by name only.
 */
function recordBlock(scope: Scope, ip: string, email: string | undefined, userAgent?: string): void {
  const run = (async () => {
    const user = email ? await prisma.user.findUnique({ where: { email }, select: { id: true, role: true } }) : null;
    await auditBlock(scope, ip, email, user?.id, userAgent);
    if (scope === "email" && user) await alertOwners(email!, user);
  })()
    .catch((e: unknown) => console.error(`[auth] recording a sign-in block failed: ${e instanceof Error ? e.name : "unknown error"}`))
    .finally(() => pending.delete(run));
  pending.add(run);
}

/** Waits for the block records already started (tests, and a clean shutdown). */
export async function settleBlockRecords(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}

export async function beginAttempt(
  ip: string,
  rawEmail?: string | null,
  userAgent?: string,
): Promise<{ blocked: true; scope: Scope } | { blocked: false; attempt: Attempt }> {
  const email = normaliseEmail(rawEmail);
  const k = loginKeys(ip, email);
  const rows = await prisma.$transaction([k.ip, k.pair, k.email].filter((x): x is string => !!x).map((key) => prisma.loginFailure.create({ data: { key } })));
  const ids = rows.map((r) => r.id);
  const scope: Scope | null =
    k.pair && (await recent(k.pair)) > PAIR_LIMIT
      ? "pair"
      : (await recent(k.ip)) > IP_LIMIT
        ? "ip"
        : k.email && (await recent(k.email)) > EMAIL_LIMIT
          ? "email"
          : null;
  if (scope) {
    await prisma.loginFailure.deleteMany({ where: { id: { in: ids } } });
    recordBlock(scope, ip, email, userAgent);
    return { blocked: true, scope };
  }
  return { blocked: false, attempt: { ip, email, ids } };
}

/**
 * failed: a wrong password or code, stays counted.
 * succeeded: a completed sign-in, clears that pair's attempts (the email's failures from elsewhere stay counted).
 * void: doesn't count (second factor still to come, or refused for another reason).
 */
export async function settleAttempt(attempt: Attempt, outcome: "failed" | "succeeded" | "void"): Promise<void> {
  if (outcome === "failed") return;
  await prisma.loginFailure.deleteMany({ where: { id: { in: attempt.ids } } });
  const pair = loginKeys(attempt.ip, attempt.email).pair;
  if (outcome === "succeeded" && pair) await prisma.loginFailure.deleteMany({ where: { key: pair } });
}

/**
 * The longest window limitRequest takes. The worker deletes a key's row once its window can only have ended more
 * than a day ago (pruneRequestLimits), which it can tell from windowStart alone because no window is longer than this.
 */
export const LONGEST_REQUEST_WINDOW_MS = 60 * 60_000;

/**
 * A counter for public endpoints: at most `limit` requests per key in a window of `windowMs`. One row per
 * key however many requests come (the login limiter above records one row per attempt), and one atomic
 * statement, so parallel requests cannot all slip under the limit. A key's window starts with its first
 * request and the count starts again once the window has ended. Old rows are deleted by the worker
 * (pruneRequestLimits), not here, so no shopper's request ever waits on a clean-up.
 */
export async function limitRequest(key: string, limit: number, windowMs: number): Promise<{ ok: boolean; retryAfterSeconds: number }> {
  if (windowMs > LONGEST_REQUEST_WINDOW_MS) throw new Error(`limitRequest: a window over ${LONGEST_REQUEST_WINDOW_MS} ms would be pruned while still open`);
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowMs);
  const [row] = await prisma.$queryRaw<{ count: number; windowStart: Date }[]>`
    INSERT INTO "RequestLimit" ("key", "windowStart", "count")
    VALUES (${key}, ${now}::timestamp, 1)
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RequestLimit"."windowStart" <= ${cutoff}::timestamp THEN 1 ELSE "RequestLimit"."count" + 1 END,
      "windowStart" = CASE WHEN "RequestLimit"."windowStart" <= ${cutoff}::timestamp THEN ${now}::timestamp ELSE "RequestLimit"."windowStart" END
    RETURNING "count", "windowStart"`;
  const retryAfterSeconds = Math.max(1, Math.ceil((row!.windowStart.getTime() + windowMs - now.getTime()) / 1000));
  return { ok: row!.count <= limit, retryAfterSeconds };
}
