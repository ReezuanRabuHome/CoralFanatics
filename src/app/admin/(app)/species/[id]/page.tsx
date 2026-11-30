import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listCategoryTree } from "@/modules/catalog/categories";
import { getSpecies } from "@/modules/catalog/species";
import { uniqueCategoryOptions } from "../unique-category-options";
import { SpeciesForm } from "../SpeciesForm";

export const metadata: Metadata = { title: "Edit species" };

export default async function EditSpeciesPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("catalog.edit");
  const [r, tree] = await Promise.all([getSpecies(actor, (await params).id), listCategoryTree(actor)]);
  if (!r.ok) notFound();
  if (!tree.ok) throw new Error(tree.error);
  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">{r.species.name}</h1>
      {r.species.scientificName && <p className="latin mt-1 text-[17px] text-fg-2">{r.species.scientificName}</p>}
      <SpeciesForm categories={uniqueCategoryOptions(tree.groups)} species={r.species} canArchive={await isActorAllowed(actor, "catalog.archive")} />
    </div>
  );
}
