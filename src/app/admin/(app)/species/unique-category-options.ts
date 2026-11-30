import "server-only";
import type { CategoryNode } from "@/modules/catalog/categories";

/** `coded` is false for a Fish or Invertebrates category (or one under it) that has no ID code yet. */
export type CategoryOption = { id: string; label: string; group: string; top: "corals" | "marine-life"; coded: boolean };

/**
 * Categories that can hold unique pieces, for species pickers: each coral category, Fish and Invertebrates, with
 * their sub-categories ("SPS", "SPS › Acropora", "Fish › Clownfish"…).
 */
export function uniqueCategoryOptions(groups: CategoryNode[]): CategoryOption[] {
  return groups
    .filter((g) => g.slug === "corals" || g.slug === "marine-life")
    .flatMap((g) =>
      g.children.flatMap((c) => [
        { id: c.id, label: c.name, group: c.name, top: g.slug as CategoryOption["top"], coded: c.specimenCode !== null },
        ...c.children.map((k) => ({
          id: k.id,
          label: `${c.name} › ${k.name}`,
          group: c.name,
          top: g.slug as CategoryOption["top"],
          coded: c.specimenCode !== null,
        })),
      ]),
    );
}
