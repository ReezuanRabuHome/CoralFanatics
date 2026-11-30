import type { Metadata } from "next";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listCategoryTree } from "@/modules/catalog/categories";
import { listSpecies } from "@/modules/catalog/species";
import { uniqueCategoryOptions } from "../../species/unique-category-options";
import { NewCoralFlow } from "./NewCoralFlow";

export const metadata: Metadata = { title: "New coral" };

export default async function NewCoralPage() {
  const actor = await requirePermission("catalog.edit");
  const [species, tree] = await Promise.all([listSpecies(actor), listCategoryTree(actor)]);
  if (!species.ok) throw new Error(species.error);
  if (!tree.ok) throw new Error(tree.error);
  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">New coral</h1>
      <p className="mt-1 text-fg-2">Photos, species and price. The ID is given when you save.</p>
      <NewCoralFlow
        species={species.species
          .filter((s) => s.status !== "ARCHIVED")
          .map((s) => ({ id: s.id, name: s.name, scientificName: s.scientificName, categoryPath: s.categoryPath }))}
        categories={uniqueCategoryOptions(tree.groups)}
        canPublish={await isActorAllowed(actor, "catalog.publish")}
      />
    </div>
  );
}
