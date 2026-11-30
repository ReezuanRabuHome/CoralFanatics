import { exportProducts } from "@/modules/catalog/product-export";
import { parseProductQuery } from "@/modules/catalog/product-query";
import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { firstParams } from "@/modules/shared/table-query";

/** GET with the Products page's address params → the filtered list as an Excel file. Refused looks like missing (404). */
export async function GET(req: Request) {
  const notFound = () => new Response("Not found", { status: 404 });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "catalog.edit"))) return notFound();
  // The view (table or grid) doesn't change the rows; the service ignores it.
  const r = await exportProducts(actor, parseProductQuery(firstParams(new URL(req.url).searchParams)));
  if (!r.ok) return notFound();
  return new Response(new Uint8Array(r.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
