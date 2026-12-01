import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { exportOrders } from "@/modules/orders/export";
import { parseOrderQuery } from "@/modules/orders/query";
import { firstParams } from "@/modules/shared/table-query";

/**
 * GET with the Orders page's address params → the whole filtered tab (every page of it) as an Excel file, up to
 * 5,000 rows. Not allowed looks like missing (404). A bigger result is refused in plain words (the page shows the
 * same words instead of the link).
 */
export async function GET(req: Request) {
  const notFound = () => new Response("Not found", { status: 404 });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "orders.view"))) return notFound();
  // The page number doesn't change the rows: the export holds every page.
  const r = await exportOrders(actor, parseOrderQuery(firstParams(new URL(req.url).searchParams)));
  if (!r.ok) return new Response(r.error, { status: 422, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  return new Response(new Uint8Array(r.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
