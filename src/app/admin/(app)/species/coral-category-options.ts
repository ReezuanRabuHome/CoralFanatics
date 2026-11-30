import "server-only";
import type { CategoryNode } from "@/modules/catalog/categories";

export type CategoryOption = { id: string; label: string; group: string };

/** Coral categories and their sub-categories, for species pickers ("SPS", "SPS › Acropora"…). */
export function coralCategoryOptions(groups: CategoryNode[]): CategoryOption[] {
  const corals = groups.find((g) => g.slug === "corals");
  return (corals?.children ?? []).flatMap((c) => [
    { id: c.id, label: c.name, group: c.name },
    ...c.children.map((k) => ({ id: k.id, label: `${c.name} › ${k.name}`, group: c.name })),
  ]);
}
