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
      <NewCoralFlow
        species={species.species
          .filter((s) => s.status !== "ARCHIVED")
          .map((s) => ({ id: s.id, name: s.name, scientificName: s.scientificName, categoryPath: s.categoryPath }))}
        categories={uniqueCategoryOptions(tree.groups)}
        // A first publish puts the price on the shop, so "Publish now" needs Change prices too (the server checks again).
        canPublish={(await isActorAllowed(actor, "catalog.publish")) && (await isActorAllowed(actor, "catalog.price"))}
      />
    </div>
  );
}
