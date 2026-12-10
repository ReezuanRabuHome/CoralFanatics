import type { Metadata } from "next";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listBrands } from "@/modules/catalog/brands";
import { BrandList } from "./BrandList";

export const metadata: Metadata = { title: "Brands" };

export default async function BrandsPage() {
  const actor = await requirePermission("catalog.edit");
  const r = await listBrands(actor);
  if (!r.ok) throw new Error(r.error);
  return (
    <div className="mx-auto max-w-[720px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Brands</h1>
      <p className="mt-1 text-fg-2">
        Makers of equipment, additives and food. Pick one on a product. A brand that products use can be renamed but not deleted.
      </p>
      <BrandList brands={r.brands} canDelete={await isActorAllowed(actor, "catalog.delete")} />
    </div>
  );
}
