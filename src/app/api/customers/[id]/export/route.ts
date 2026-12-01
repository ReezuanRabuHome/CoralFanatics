import { apiActor, isActorAllowed } from "@/modules/auth/session";
import { exportCustomerData } from "@/modules/customers/export";

/**
 * GET → everything held about one customer as a JSON download (PDPA access request), for the Owner only
 * (`customers.pdpa`). Not allowed, or no such customer, looks like missing (404). Never cached.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  const actor = await apiActor(req);
  if (!actor || !(await isActorAllowed(actor, "customers.pdpa"))) return notFound();
  const r = await exportCustomerData(actor, (await params).id);
  if (!r.ok) return notFound();
  return new Response(r.json, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${r.filename}"`,
      "cache-control": "no-store",
    },
  });
}
