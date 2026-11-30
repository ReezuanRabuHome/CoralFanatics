import type { Metadata } from "next";
import { requirePermission } from "@/modules/auth/session";
import { listCategoryTree } from "@/modules/catalog/categories";
import { uniqueCategoryOptions } from "../unique-category-options";
import { SpeciesForm } from "../SpeciesForm";

export const metadata: Metadata = { title: "New species" };

export default async function NewSpeciesPage() {
  const actor = await requirePermission("catalog.edit");
  const tree = await listCategoryTree(actor);
  if (!tree.ok) throw new Error(tree.error);
  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">New species</h1>
      <SpeciesForm categories={uniqueCategoryOptions(tree.groups)} />
    </div>
  );
}
