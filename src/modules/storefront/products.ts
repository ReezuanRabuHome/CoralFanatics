import "server-only";
import { cache } from "react";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { MAX_PHOTOS } from "@/modules/media/attach";
import { LIST_PHOTOS, productInclude, toProductView, type CategoryTree } from "./map";
import type { ProductView, Section } from "./types";
import { listedCategoryIds, loadCategoryTree, visibleProductWhere } from "./visibility";

/**
 * Counted products for the shop: fish, invertebrates, equipment and additives (Phase 4 spec,
 * decisions 3, 9 and 14). Only published products with an active size; newest first.
 */

const newestFirst: Prisma.ProductOrderByWithRelationInput[] = [{ publishedAt: { sort: "desc", nulls: "last" } }, { name: "asc" }];

/** Categories a section lists from, hidden ones left out. */
function sectionIds(tree: CategoryTree, section: Section): string[] {
  const root = tree.sectionRoot(section);
  return root ? listedCategoryIds(tree, root.id) : [];
}

/** Every product shoppers can see in one section, with the main photo and the next one (LIST_PHOTOS). */
export async function listProducts(section: Section): Promise<ProductView[]> {
  const tree = await loadCategoryTree();
  const rows = await prisma.product.findMany({
    where: { AND: [visibleProductWhere, { categoryId: { in: sectionIds(tree, section) } }] },
    include: productInclude(LIST_PHOTOS),
    orderBy: newestFirst,
  });
  return rows.map((r) => toProductView(r, section, tree));
}

/** The newest fish and invertebrates on sale (New arrivals' second shelf). */
export async function newLivestock(take: number): Promise<ProductView[]> {
  const tree = await loadCategoryTree();
  const rows = await prisma.product.findMany({
    where: { AND: [visibleProductWhere, { isLivestock: true }, { categoryId: { in: [...sectionIds(tree, "fish"), ...sectionIds(tree, "invertebrates")] } }] },
    include: productInclude(LIST_PHOTOS),
    orderBy: newestFirst,
    take,
  });
  return rows.flatMap((r) => {
    const section = tree.section(r.categoryId);
    return section ? [toProductView(r, section, tree)] : [];
  });
}

/** One product page, with all its photos; null unless shoppers can see it in this section. A hidden category's products still open. */
export const getProduct = cache(async (section: Section, slug: string): Promise<ProductView | null> => {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return null;
  const row = await prisma.product.findFirst({ where: { AND: [visibleProductWhere, { slug }] }, include: productInclude(MAX_PHOTOS) });
  if (!row) return null;
  const tree = await loadCategoryTree();
  return tree.section(row.categoryId) === section ? toProductView(row, section, tree) : null;
});

/**
 * The home page's featured product: the newest published product marked featured that has a photo,
 * otherwise the newest equipment or additive with a photo. Hidden categories are left out.
 */
export async function featuredProduct(): Promise<ProductView | null> {
  const tree = await loadCategoryTree();
  const listed = (["fish", "invertebrates", "equipment", "additives"] as const).flatMap((s) => sectionIds(tree, s));
  const dryGoods = [...sectionIds(tree, "equipment"), ...sectionIds(tree, "additives")];
  for (const where of [{ featured: true, categoryId: { in: listed } }, { categoryId: { in: dryGoods } }] satisfies Prisma.ProductWhereInput[]) {
    const row = await prisma.product.findFirst({
      where: { AND: [visibleProductWhere, { images: { some: {} } }, where] },
      include: productInclude(1),
      orderBy: newestFirst,
    });
    const section = row && tree.section(row.categoryId);
    if (row && section) return toProductView(row, section, tree);
  }
  return null;
}

/** The section a visible product belongs to, whatever address was asked for: used to send a link under the wrong section to the right page. */
export async function productSection(slug: string): Promise<Section | null> {
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return null;
  const row = await prisma.product.findFirst({ where: { AND: [visibleProductWhere, { slug }] }, select: { categoryId: true } });
  return row ? (await loadCategoryTree()).section(row.categoryId) : null;
}
