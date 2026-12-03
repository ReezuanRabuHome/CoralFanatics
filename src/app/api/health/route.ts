import { healthResponse } from "@/modules/system/health";

/**
 * GET /api/health: the database, the email backlog and the worker's heartbeat, for the uptime monitor and Docker's
 * HEALTHCHECK. Public and plain: 200 {"db":"ok","outbox":n,"worker":"ok"|"late"|"unknown"} or 503 {"db":"down"},
 * never cached, 60 a minute per visitor. A late worker doesn't change the status code.
 * Everything is in src/modules/system/health.ts.
 */
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return healthResponse(req);
}
