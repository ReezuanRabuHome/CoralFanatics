import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { exportAuditLog } from "@/modules/settings/audit-log";
import { parseAuditQuery } from "@/modules/settings/audit-query";
import { firstParams } from "@/modules/shared/table-query";

/**
 * GET with the audit log page's address params → the whole filtered log (every page of it) as an Excel file, for the
 * Owner and the Developer (`audit.view`). Not allowed looks like missing (404). A result over the limit is refused in plain words.
 */
export async function GET(req: Request) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "audit.view"))) return notFound();
  const r = await exportAuditLog(actor, parseAuditQuery(firstParams(new URL(req.url).searchParams)));
  if (!r.ok) return new Response(r.error, { status: 422, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  return new Response(new Uint8Array(r.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
