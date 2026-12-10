import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Alert } from "@/components/ui/alert";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listCategoryTree } from "@/modules/catalog/categories";
import { getSpecies } from "@/modules/catalog/species";
import { uniqueCategoryOptions } from "../unique-category-options";
import { SpeciesForm } from "../SpeciesForm";

export const metadata: Metadata = { title: "Edit species" };

export default async function EditSpeciesPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ changed?: string }> }) {
  const actor = await requirePermission("catalog.edit");
  const [r, tree] = await Promise.all([getSpecies(actor, (await params).id), listCategoryTree(actor)]);
  const changed = (await searchParams).changed === "unique";
  if (!r.ok) notFound();
  if (!tree.ok) throw new Error(tree.error);
  return (
    <div className="mx-auto max-w-[880px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">{r.species.name}</h1>
      {r.species.scientificName && <p className="latin mt-1 text-[17px] text-fg-2">{r.species.scientificName}</p>}
      {changed && (
        <Alert tone="success" role="status" className="mt-4">
          This product is now sold as unique pieces. Add pieces on the Livestock page.
        </Alert>
      )}
      <SpeciesForm
        categories={uniqueCategoryOptions(tree.groups)}
        species={r.species}
        canArchive={await isActorAllowed(actor, "catalog.archive")}
        canDelete={await isActorAllowed(actor, "catalog.delete")}
      />
    </div>
  );
}
