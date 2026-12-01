import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { exportReport } from "@/modules/reports/export";
import { parseReportQuery } from "@/modules/reports/range";
import { firstParams } from "@/modules/shared/table-query";

/**
 * GET with the Reports page's address params (report, from, to, group) → that report as an Excel file, for those with
 * `reports.view` (Owner and Developer). Not allowed looks like missing (404).
 */
export async function GET(req: Request) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "reports.view"))) return notFound();
  const r = await exportReport(actor, parseReportQuery(firstParams(new URL(req.url).searchParams)));
  if (!r.ok) return new Response(r.error, { status: 422, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  return new Response(new Uint8Array(r.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
