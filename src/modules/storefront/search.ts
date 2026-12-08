import "server-only";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { coralCopyFor } from "@/config/coral-copy";
import { LIST_PHOTOS, productInclude, specimenInclude, toProductView, toSpecimenView, type CategoryTree } from "./map";
import { listedCoralIds } from "./corals";
import { escapeLike, searchTerms } from "./search-terms";
import type { ProductView, SpecimenView } from "./types";
import { listedCategoryIds, loadCategoryTree, visibleProductWhere, visibleSpecimenWhere } from "./visibility";

/**
 * Shop search (Phase 4 spec, decision 13). Every word must match somewhere:
 * - a coral: its species name, scientific name, ID, category (Acropora, SPS, Soft corals…) or a colour;
 * - a product: its name, scientific name, brand or category.
 * Matching is a case-insensitive ILIKE with `%`, `_` and `\` taken literally. Only what shoppers can see,
 * newest first, at most 48 of each kind. A blank or one-letter search finds nothing.
 */
export const SEARCH_LIMIT = 48;
const MIN_LENGTH = 2;

const likePattern = (word: string) => `%${escapeLike(word)}%`;
const ilike = (column: Prisma.Sql, pattern: string) => Prisma.sql`${column} ILIKE ${pattern} ESCAPE '\\'`;

/** Ids of the categories a coral page's own name or label contains `word` in (a search for "sps" or "soft"). */
function coralTypeIds(tree: CategoryTree, word: string): string[] {
  return tree
    .coralTypes()
    .filter((t) => !tree.hidden(t.id) && `${coralCopyFor(t).label} ${t.name}`.toLowerCase().includes(word))
    .flatMap((t) => listedCategoryIds(tree, t.id));
}

async function matchingCoralIds(tree: CategoryTree, words: string[]): Promise<string[]> {
  const conditions = words.map((w) => {
    const pat = likePattern(w);
    const typeIds = coralTypeIds(tree, w);
    return Prisma.sql`(${ilike(Prisma.sql`s."code"`, pat)}
      OR ${ilike(Prisma.sql`p."name"`, pat)}
      OR ${ilike(Prisma.sql`p."scientificName"`, pat)}
      OR ${ilike(Prisma.sql`c."name"`, pat)}
      OR (cardinality(${typeIds}::text[]) > 0 AND p."categoryId" = ANY(${typeIds}::text[]))
      OR EXISTS (SELECT 1 FROM unnest(p."colourTags") AS t(colour) WHERE ${ilike(Prisma.sql`t.colour`, pat)}))`;
  });
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT s."id" FROM "Specimen" s
    JOIN "Product" p ON p."id" = s."productId"
    LEFT JOIN "Category" c ON c."id" = p."categoryId"
    WHERE ${Prisma.join(conditions, " AND ")}`;
  return rows.map((r) => r.id);
}

async function matchingProductIds(words: string[]): Promise<string[]> {
  const conditions = words.map((w) => {
    const pat = likePattern(w);
    return Prisma.sql`(${ilike(Prisma.sql`p."name"`, pat)}
      OR ${ilike(Prisma.sql`p."scientificName"`, pat)}
      OR ${ilike(Prisma.sql`b."name"`, pat)}
      OR ${ilike(Prisma.sql`c."name"`, pat)})`;
  });
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p."id" FROM "Product" p
    LEFT JOIN "Brand" b ON b."id" = p."brandId"
    LEFT JOIN "Category" c ON c."id" = p."categoryId"
    WHERE ${Prisma.join(conditions, " AND ")}`;
  return rows.map((r) => r.id);
}

export async function search(q: string): Promise<{ corals: SpecimenView[]; products: ProductView[] }> {
  const words = q.trim().length >= MIN_LENGTH ? searchTerms(q) : [];
  if (!words.length) return { corals: [], products: [] };
  const tree = await loadCategoryTree();
  const now = new Date();

  const productRoots = (["fish", "invertebrates", "equipment", "additives"] as const).flatMap((s) => {
    const root = tree.sectionRoot(s);
    return root ? listedCategoryIds(tree, root.id) : [];
  });
  const [coralIds, productIds] = await Promise.all([matchingCoralIds(tree, words), matchingProductIds(words)]);

  const [coralRows, productRows] = await Promise.all([
    prisma.specimen.findMany({
      where: { AND: [visibleSpecimenWhere, { id: { in: coralIds } }, { product: { categoryId: { in: listedCoralIds(tree) } } }] },
      include: specimenInclude(LIST_PHOTOS),
      orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { code: "asc" }],
      take: SEARCH_LIMIT,
    }),
    prisma.product.findMany({
      where: { AND: [visibleProductWhere, { id: { in: productIds } }, { categoryId: { in: productRoots } }] },
      include: productInclude(LIST_PHOTOS),
      orderBy: [{ publishedAt: { sort: "desc", nulls: "last" } }, { name: "asc" }],
      take: SEARCH_LIMIT,
    }),
  ]);

  return {
    corals: coralRows.map((r) => toSpecimenView(r, tree, now)),
    products: productRows.flatMap((r) => {
      const section = tree.section(r.categoryId);
      return section ? [toProductView(r, section, tree)] : [];
    }),
  };
}
