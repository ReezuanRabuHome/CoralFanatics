import "server-only";
import { prisma } from "@/lib/db";
import { clientIp, limiterKey, limitRequest } from "@/modules/auth/rate-limit";
import { readHeartbeat, type WorkerState, workerState } from "@/modules/worker/heartbeat";
import { databaseHealth, type HealthDb, pendingEmails, withTimeout } from "./service";

/**
 * GET /api/health (Phase 7 prep): for the uptime monitor and Docker's HEALTHCHECK. Public, so it says only
 * what an outsider may know:
 * - 200 {"db":"ok","outbox":<emails waiting to send>,"worker":"ok"|"late"|"unknown"} when the database answers;
 * - 503 {"db":"down"} when it doesn't (or doesn't answer within HEALTH_TIMEOUT_MS), never the error, the address or a version.
 * "worker" is the worker's heartbeat (src/modules/worker/heartbeat.ts): "ok" when it ran in the last 5 minutes, "late"
 * when it hasn't, "unknown" when it has never recorded a run (or its row can't be read in time). It never changes the
 * status code: Docker's HEALTHCHECK restarts the app on a failing check, and restarting the app can't fix the worker.
 * The uptime monitor alerts on it instead (deploy/README.md, "Health").
 * The same reads as the System page (`databaseHealth`, `pendingEmails`, `readHeartbeat`). Never cached; 60 requests a
 * minute per visitor, then 429 with no body. The limiter lives in the database too, so when it can't be reached the
 * answer is the same 503.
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
  let worker: WorkerState;
  try {
    worker = workerState(await withTimeout(readHeartbeat(db), timeoutMs), new Date());
  } catch {
    worker = "unknown";
  }
  return Response.json({ db: "ok", outbox, worker }, { headers: NO_STORE });
}
