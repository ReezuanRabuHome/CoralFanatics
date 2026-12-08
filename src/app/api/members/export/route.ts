import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { exportMembers } from "@/modules/memberships/export";
import { parseMemberQuery } from "@/modules/memberships/query";
import { firstParams } from "@/modules/shared/table-query";

/**
 * GET with the Members page's address params → the whole filtered list as an Excel file, for the Owner only
 * (`customers.export`). Not allowed looks like missing (404).
 */
export async function GET(req: Request) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "customers.export"))) return notFound();
  const r = await exportMembers(actor, parseMemberQuery(firstParams(new URL(req.url).searchParams)));
  if (!r.ok) return new Response(r.error, { status: 422, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  return new Response(new Uint8Array(r.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
