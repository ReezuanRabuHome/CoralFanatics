import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { movementsExport, stockExport } from "@/modules/inventory/export";
import { parseMovementQuery, parseStockQuery } from "@/modules/inventory/query";
import { firstParams } from "@/modules/shared/table-query";

/** GET ?sheet=stock|history with the page's address params → the rows shown as an Excel file. Refused looks like missing (404). */
export async function GET(req: Request) {
  const notFound = () => new Response("Not found", { status: 404 });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "inventory.adjust"))) return notFound();
  const params = firstParams(new URL(req.url).searchParams);
  const r =
    params.sheet === "stock"
      ? await stockExport(actor, parseStockQuery(params))
      : params.sheet === "history"
        ? await movementsExport(actor, parseMovementQuery(params))
        : null;
  if (!r || !r.ok) return notFound();
  return new Response(new Uint8Array(r.file), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
