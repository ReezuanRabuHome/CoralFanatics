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
 *   archived. AVAILABLE and RESERVED corals also need an open outlet: a closed outlet's corals on sale are hidden and can't
 *   be sold. SOLD corals stay visible whatever their outlet's state (owner's ruling, 3 Dec). DRAFT and UNAVAILABLE corals are hidden and their pages are 404.
 * - Counted products: PUBLISHED, with at least one active size.
 *
 * Hidden categories are a menu matter only: they are left out of menus and listings (see
 * `CategoryTree.hidden`), but what is in them still opens by direct link.
 */
export const visibleSpecimenWhere: Prisma.SpecimenWhereInput = {
  product: { status: { not: "ARCHIVED" } },
  OR: [{ status: "SOLD" }, { status: { in: ["AVAILABLE", "RESERVED"] }, outlet: { active: true } }],
};

/**
 * The same rule as visibleSpecimenWhere, for a coral row already read (its own status and its species' status).
 * Checkout decides from the one row it read, so "sellable" and "why not" can never come from two different moments.
 */
export const isVisibleSpecimen = (s: { status: string; product: { status: string }; outlet: { active: boolean } }): boolean =>
  s.product.status !== "ARCHIVED" && (s.status === "SOLD" || (["AVAILABLE", "RESERVED"].includes(s.status) && s.outlet.active));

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
