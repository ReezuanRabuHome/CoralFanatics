import "server-only";
import { cache } from "react";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { categoryTree, type CategoryTree } from "./map";

/**
 * What shoppers can see (Phase 4 spec, decision 3). One definition, used by every shop page and by the
 * public photo route, so a photo is served exactly when its coral or product can be seen.
 *
 * - Corals: AVAILABLE, RESERVED or SOLD (sold ones behind "Show sold"), of a species that isn't
 *   archived, at an open outlet (a closed outlet is hidden from shoppers, outlets design decision 1). DRAFT and UNAVAILABLE corals are hidden and their pages are 404.
 * - Counted products: PUBLISHED, with at least one active size.
 *
 * Hidden categories are a menu matter only: they are left out of menus and listings (see
 * `CategoryTree.hidden`), but what is in them still opens by direct link.
 */
export const visibleSpecimenWhere: Prisma.SpecimenWhereInput = {
  status: { in: ["AVAILABLE", "RESERVED", "SOLD"] },
  product: { status: { not: "ARCHIVED" } },
  outlet: { active: true },
};

/**
 * The same rule as visibleSpecimenWhere, for a coral row already read (its own status and its species' status).
 * Checkout decides from the one row it read, so "sellable" and "why not" can never come from two different moments.
 */
export const isVisibleSpecimen = (s: { status: string; product: { status: string }; outlet: { active: boolean } }): boolean =>
  ["AVAILABLE", "RESERVED", "SOLD"].includes(s.status) && s.product.status !== "ARCHIVED" && s.outlet.active;

export const visibleProductWhere: Prisma.ProductWhereInput = {
  status: "PUBLISHED",
  inventoryModel: "QUANTITY",
  variants: { some: { status: "ACTIVE" } },
};

/** The category tree for this request (read once per request). */
export const loadCategoryTree = cache(async (): Promise<CategoryTree> => {
  return categoryTree(
    await prisma.category.findMany({
      select: { id: true, parentId: true, name: true, slug: true, status: true, specimenCode: true, description: true, sortOrder: true },
    }),
  );
});

/** Categories under `rootId` (itself included) that aren't hidden: what a listing reads from. */
export const listedCategoryIds = (tree: CategoryTree, rootId: string) => tree.subtree(rootId).filter((id) => !tree.hidden(id));
