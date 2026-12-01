import { healthResponse } from "@/modules/system/health";

/**
 * GET /api/health: the database and the email backlog, for the uptime monitor and Docker's HEALTHCHECK.
 * Public and plain: 200 {"db":"ok","outbox":n} or 503 {"db":"down"}, never cached, 60 a minute per visitor.
 * Everything is in src/modules/system/health.ts.
 */
export const dynamic = "force-dynamic";

export function GET(req: Request) {
  return healthResponse(req);
}
