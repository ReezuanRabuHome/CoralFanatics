import type { Metadata } from "next";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listCategoryTree } from "@/modules/catalog/categories";
import { listSpecies } from "@/modules/catalog/species";
import { defaultCoralOutlet } from "@/modules/livestock/service";
import { inboxPick } from "@/modules/media/inbox";
import { activeOutlets } from "@/modules/outlets/read";
import { uniqueCategoryOptions } from "../../species/unique-category-options";
import { NewCoralFlow } from "./NewCoralFlow";

export const metadata: Metadata = { title: "New coral" };

export default async function NewCoralPage({ searchParams }: { searchParams: Promise<{ inbox?: string | string[] }> }) {
  const actor = await requirePermission("catalog.edit");
  const [species, tree, outlets, outletId, inbox] = await Promise.all([
    listSpecies(actor),
    listCategoryTree(actor),
    activeOutlets(),
    defaultCoralOutlet(actor),
    searchParams.then((p) => inboxPick(actor, p.inbox)),
  ]);
  if (!species.ok) throw new Error(species.error);
  if (!tree.ok) throw new Error(tree.error);
  return (
    <div className="mx-auto max-w-[880px]">
      <NewCoralFlow
        species={species.species
          .filter((s) => s.status !== "ARCHIVED")
          .map((s) => ({ id: s.id, name: s.name, scientificName: s.scientificName, categoryPath: s.categoryPath }))}
        categories={uniqueCategoryOptions(tree.groups)}
        canPublish={await isActorAllowed(actor, "catalog.publish")}
        outlets={outlets.map((o) => ({ id: o.id, name: o.name }))}
        defaultOutletId={outletId}
        inbox={inbox}
      />
    </div>
  );
}
