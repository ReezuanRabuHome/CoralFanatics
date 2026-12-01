import "server-only";
import { prisma } from "@/lib/db";
import { clientIp, limiterKey, limitRequest } from "@/modules/auth/rate-limit";
import { databaseHealth, type HealthDb, pendingEmails, withTimeout } from "./service";

/**
 * GET /api/health (Phase 7 prep): for the uptime monitor and Docker's HEALTHCHECK. Public, so it says only
 * what an outsider may know:
 * - 200 {"db":"ok","outbox":<emails waiting to send>} when the database answers;
 * - 503 {"db":"down"} when it doesn't (or doesn't answer within HEALTH_TIMEOUT_MS), never the error, the address or a version.
 * The same reads as the System page (`databaseHealth`, `pendingEmails`). Never cached; 60 requests a minute per
 * visitor, then 429 with no body. The limiter lives in the database too, so when it can't be reached the answer is
 * the same 503. The worker's last run isn't reported: the worker doesn't record its runs yet (a launch item).
 */
export const HEALTH_TIMEOUT_MS = 3_000;
const NO_STORE = { "cache-control": "no-store" };

export type HealthDeps = { db?: HealthDb; limit?: typeof limitRequest; timeoutMs?: number };

const down = () => Response.json({ db: "down" }, { status: 503, headers: NO_STORE });

export async function healthResponse(req: Request, deps: HealthDeps = {}): Promise<Response> {
  const { db = prisma, limit = limitRequest, timeoutMs = HEALTH_TIMEOUT_MS } = deps;
  const ip = clientIp(req.headers);
  let allowed: boolean;
  try {
    allowed = (await withTimeout(limit(`health:${limiterKey(ip)}`, 60, 60_000), timeoutMs)).ok;
  } catch {
    return down();
  }
  if (!allowed) return new Response(null, { status: 429, headers: NO_STORE });

  if (!(await databaseHealth(db, timeoutMs)).ok) return down();
  let outbox: number;
  try {
    outbox = await withTimeout(pendingEmails(db), timeoutMs);
  } catch {
    return down();
  }
  return Response.json({ db: "ok", outbox }, { headers: NO_STORE });
}
