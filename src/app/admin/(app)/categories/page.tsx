import type { Metadata } from "next";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listCategoryTree } from "@/modules/catalog/categories";
import { CategoryTree } from "./CategoryTree";

export const metadata: Metadata = { title: "Categories" };

export default async function CategoriesPage() {
  const actor = await requirePermission("catalog.edit");
  const r = await listCategoryTree(actor);
  if (!r.ok) throw new Error(r.error);
  return (
    <div className="mx-auto max-w-[960px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Categories</h1>
      <p className="mt-1 max-w-[62ch] text-fg-2">
        How the shop is organised. Coral categories, Fish and Invertebrates carry the three letters used in IDs, for example SPS in CF-SPS-0142. A code locks
        once a piece uses it, so IDs never change.
      </p>
      <CategoryTree groups={r.groups} canDelete={await isActorAllowed(actor, "catalog.delete")} />
    </div>
  );
}
