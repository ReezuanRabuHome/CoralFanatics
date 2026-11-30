import "server-only";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";

/**
 * Login limiter (Deliverable 9 §3), Postgres-backed so it survives restarts:
 * - 5 failures in 15 minutes for one IP + email pair blocks that pair;
 * - 20 failures in 15 minutes from one IP blocks that IP.
 * There is deliberately no account-wide lock, so nobody can lock the Owner out from elsewhere.
 */
export const WINDOW_MS = 15 * 60_000;
export const PAIR_LIMIT = 5;
export const IP_LIMIT = 20;

export const normaliseEmail = (email?: string | null): string | undefined => email?.trim().toLowerCase() || undefined;

export function loginKeys(ip: string, email?: string | null): { pair?: string; ip: string } {
  const e = normaliseEmail(email);
  return { pair: e ? `pair:${ip}|${e}` : undefined, ip: `ip:${ip}` };
}

const recent = (key: string) => prisma.loginFailure.count({ where: { key, createdAt: { gte: new Date(Date.now() - WINDOW_MS) } } });

export async function checkLogin(ip: string, email?: string | null): Promise<{ blocked: false } | { blocked: true; scope: "pair" | "ip" }> {
  const k = loginKeys(ip, email);
  if (k.pair && (await recent(k.pair)) >= PAIR_LIMIT) return { blocked: true, scope: "pair" };
  if ((await recent(k.ip)) >= IP_LIMIT) return { blocked: true, scope: "ip" };
  return { blocked: false };
}

export async function recordFailure(ip: string, email?: string | null, userAgent?: string): Promise<void> {
  const k = loginKeys(ip, email);
  await prisma.loginFailure.createMany({ data: [k.ip, k.pair].filter(Boolean).map((key) => ({ key: key! })) });
  const blocks: { scope: "pair" | "ip"; reached: boolean }[] = [
    { scope: "pair", reached: !!k.pair && (await recent(k.pair)) === PAIR_LIMIT },
    { scope: "ip", reached: (await recent(k.ip)) === IP_LIMIT },
  ];
  for (const b of blocks.filter((b) => b.reached)) {
    await writeAudit({
      actorType: "SYSTEM",
      action: "auth.login_blocked",
      entityType: "login",
      entityId: b.scope === "pair" ? normaliseEmail(email)! : ip,
      after: { scope: b.scope, minutes: WINDOW_MS / 60_000 },
      ip,
      userAgent,
    });
  }
}

/** After a successful sign-in: forget that pair's failures (the IP's count stays). */
export async function clearFailures(ip: string, email?: string | null): Promise<void> {
  const k = loginKeys(ip, email);
  if (k.pair) await prisma.loginFailure.deleteMany({ where: { key: k.pair } });
}

/** Client IP as set by the reverse proxy (Caddy in production). */
export function clientIp(headers?: Headers | null): string {
  const forwarded = headers?.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers?.get("x-real-ip")?.trim() || "unknown";
}
