import "server-only";
import { prisma } from "@/lib/db";
import { categoryTree, type CategoryTree } from "@/modules/storefront/map";

/**
 * The shop's sections for reports, from the category tree (never from category names): Corals, Fish, Invertebrates,
 * Equipment and Additives, each labelled with its category's own name, then "Other" for a category in none of them.
 * Groups are found by slug, so a rename never moves anything between sections; a hidden category keeps its section.
 */

export const SECTION_KEYS = ["corals", "fish", "invertebrates", "equipment", "additives", "other"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export type Sections = {
  /** The section a category belongs to. */
  of(categoryId: string): SectionKey;
  /** The section's label: its category's name, or "Other". Undefined for a section the shop doesn't have. */
  label(key: SectionKey): string | undefined;
};

function sectionOf(tree: CategoryTree, categoryId: string): SectionKey {
  if (tree.coralType(categoryId)) return "corals";
  const s = tree.section(categoryId);
  if (s) return s;
  // A product filed directly under Corals, with no coral type below it, is still a coral.
  let c = tree.get(categoryId);
  for (let i = 0; c?.parentId && i < 20; i++) c = tree.get(c.parentId);
  return c && c.parentId === null && c.slug === "corals" ? "corals" : "other";
}

export async function loadSections(): Promise<Sections> {
  const rows = await prisma.category.findMany({
    select: { id: true, parentId: true, name: true, slug: true, status: true, specimenCode: true, description: true, sortOrder: true },
  });
  const tree = categoryTree(rows);
  const corals = rows.find((c) => c.parentId === null && c.slug === "corals");
  return {
    of: (id) => sectionOf(tree, id),
    label: (k) => (k === "other" ? "Other" : k === "corals" ? corals?.name : tree.sectionRoot(k)?.name),
  };
}

/** A label for a section the shop has no category for (only reached when, oddly, it still has figures). */
export const fallbackLabel = (k: SectionKey) => k[0]!.toUpperCase() + k.slice(1);
