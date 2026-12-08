import "server-only";
import { cache } from "react";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { coralCopyFor } from "@/config/coral-copy";
import { MAX_PHOTOS } from "@/modules/media/attach";
import { LIST_PHOTOS, specimenInclude, toSpecimenView, type CategoryTree } from "./map";
import type { CoralTypeView, SpecimenView } from "./types";
import { listedCategoryIds, loadCategoryTree, visibleSpecimenWhere } from "./visibility";

/**
 * Unique corals for the shop (Phase 4 spec, decisions 3 to 8). Every function reads only what shoppers
 * can see, newest first. Listings leave out hidden categories; a coral's own page still opens.
 */

const newestFirst: Prisma.SpecimenOrderByWithRelationInput[] = [{ publishedAt: { sort: "desc", nulls: "last" } }, { code: "asc" }];
const SHELF = 8;
const SIBLINGS = 12;

/** Visible corals matching `where`, mapped for the shop. Lists load the main photo and the next one (LIST_PHOTOS). */
async function corals(tree: CategoryTree, where: Prisma.SpecimenWhereInput, take?: number): Promise<SpecimenView[]> {
  const now = new Date();
  const rows = await prisma.specimen.findMany({
    where: { AND: [visibleSpecimenWhere, where] },
    include: specimenInclude(LIST_PHOTOS),
    orderBy: newestFirst,
    take,
  });
  return rows.map((r) => toSpecimenView(r, tree, now));
}

/** Corals in these categories (the species' category). */
const inCategories = (ids: string[]): Prisma.SpecimenWhereInput => ({ product: { categoryId: { in: ids } } });

/** Every category under Corals that isn't hidden: what the coral listings read from. */
export function listedCoralIds(tree: CategoryTree): string[] {
  return tree.coralTypes().flatMap((t) => listedCategoryIds(tree, t.id));
}

/** The coral pages (SPS, LPS, Soft corals…), in the admin's order, with how many corals are on sale in each. */
export const listCoralTypes = cache(async (): Promise<CoralTypeView[]> => {
  const tree = await loadCategoryTree();
  const types = tree.coralTypes().filter((t) => !tree.hidden(t.id));
  return Promise.all(
    types.map(async (t) => ({
      slug: t.slug,
      code: t.specimenCode,
      name: t.name,
      ...coralCopyFor(t),
      available: await prisma.specimen.count({ where: { AND: [visibleSpecimenWhere, { status: "AVAILABLE" }, inCategories(listedCategoryIds(tree, t.id))] } }),
    })),
  );
});

/** One coral page's words and count, or null if there is no such page (or it is hidden). */
export async function getCoralType(typeSlug: string): Promise<CoralTypeView | null> {
  return (await listCoralTypes()).find((t) => t.slug === typeSlug) ?? null;
}

/** How many sold corals a listing carries (behind "Show sold"): every one is sent to the browser with its photo's blur preview. */
export const SOLD_SHOWN = 48;

/**
 * The corals on one coral page: every one on sale or in a checkout, plus the newest sold ones (by sale date, else by
 * last change), at most SOLD_SHOWN of them. Newest listed first, like every listing.
 */
export async function listCorals(typeSlug: string): Promise<SpecimenView[]> {
  const tree = await loadCategoryTree();
  const type = tree.coralTypes().find((t) => t.slug === typeSlug);
  if (!type) return [];
  const here = inCategories(listedCategoryIds(tree, type.id));
  const newestSold = await prisma.specimen.findMany({
    where: { AND: [visibleSpecimenWhere, here, { status: "SOLD" }] },
    select: { id: true },
    orderBy: [{ soldAt: { sort: "desc", nulls: "last" } }, { updatedAt: "desc" }, { code: "asc" }],
    take: SOLD_SHOWN,
  });
  return corals(tree, { AND: [here, { OR: [{ status: { in: ["AVAILABLE", "RESERVED"] } }, { id: { in: newestSold.map((x) => x.id) } }] }] });
}

/** Coral IDs look like CF-SPS-0142; they are stored in capitals. */
const normaliseCode = (code: string) => {
  const c = code.trim().toUpperCase();
  return /^[A-Z0-9-]{1,40}$/.test(c) ? c : null;
};

/** One coral by its ID (any letter case), with all its photos and its species description; null if shoppers can't see it. */
export const getCoral = cache(async (code: string): Promise<SpecimenView | null> => {
  const c = normaliseCode(code);
  if (!c) return null;
  const row = await prisma.specimen.findFirst({ where: { AND: [visibleSpecimenWhere, { code: c }] }, include: specimenInclude(MAX_PHOTOS) });
  if (!row) return null;
  const tree = await loadCategoryTree();
  // Unique fish and invertebrates have codes too, but no coral page.
  return tree.coralType(row.product.categoryId) ? toSpecimenView(row, tree) : null;
});

async function speciesOf(code: string) {
  const c = normaliseCode(code);
  return c ? prisma.specimen.findUnique({ where: { code: c }, select: { code: true, productId: true } }) : null;
}

/** Other pieces of the same species that are on sale now. */
export async function coralSiblings(code: string): Promise<SpecimenView[]> {
  const s = await speciesOf(code);
  if (!s) return [];
  const tree = await loadCategoryTree();
  return corals(tree, { productId: s.productId, code: { not: s.code }, status: "AVAILABLE" }, SIBLINGS);
}

/** "You may also like": corals on sale on the same coral page, of other species than `exceptCode`'s. */
export async function moreCorals(typeSlug: string, exceptCode: string): Promise<SpecimenView[]> {
  const tree = await loadCategoryTree();
  const type = tree.coralTypes().find((t) => t.slug === typeSlug);
  if (!type) return [];
  const s = await speciesOf(exceptCode);
  const notThis: Prisma.SpecimenWhereInput = s ? { productId: { not: s.productId } } : {};
  return corals(tree, { AND: [inCategories(listedCategoryIds(tree, type.id)), { status: "AVAILABLE" }, notThis] }, SHELF);
}

/**
 * The newest corals: on sale or in a checkout (New arrivals), or only those on sale (`availableOnly`),
 * optionally only those with a photo (home page hero and "Just landed" rail).
 */
export async function newCorals(opts: { availableOnly?: boolean; withPhoto?: boolean; take?: number } = {}): Promise<SpecimenView[]> {
  const tree = await loadCategoryTree();
  return corals(
    tree,
    {
      AND: [
        inCategories(listedCoralIds(tree)),
        { status: { in: opts.availableOnly ? ["AVAILABLE"] : ["AVAILABLE", "RESERVED"] } },
        opts.withPhoto ? { images: { some: {} } } : {},
      ],
    },
    opts.take,
  );
}

/** How many corals on sale were listed at or after `since` (the homepage's "today" strip; src/modules/storefront/today.ts). */
export async function countCoralsListedSince(since: Date): Promise<number> {
  const tree = await loadCategoryTree();
  return prisma.specimen.count({
    where: { AND: [visibleSpecimenWhere, inCategories(listedCoralIds(tree)), { status: "AVAILABLE" }, { publishedAt: { gte: since } }] },
  });
}
