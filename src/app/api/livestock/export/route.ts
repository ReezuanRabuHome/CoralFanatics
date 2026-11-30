import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { exportCorals } from "@/modules/livestock/export";
import { parseCoralQuery } from "@/modules/livestock/list-query";
import { firstParams } from "@/modules/shared/table-query";

/** GET with the Livestock page's address params → the filtered list as an Excel file. Refused looks like missing (404). */
export async function GET(req: Request) {
  const notFound = () => new Response("Not found", { status: 404 });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "livestock.status"))) return notFound();
  // The view (board or table) doesn't change the rows; the service ignores it.
  const r = await exportCorals(actor, parseCoralQuery(firstParams(new URL(req.url).searchParams)));
  if (!r.ok) return notFound();
  return new Response(new Uint8Array(r.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
