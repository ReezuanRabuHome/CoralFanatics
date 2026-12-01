import type { MetadataRoute } from "next";
import { prisma } from "@/lib/db";
import { listCoralTypes } from "@/modules/storefront/corals";
import { productHref, sectionHref, specimenHref } from "@/modules/storefront/map";
import { absoluteUrl } from "@/modules/storefront/seo";
import { loadCategoryTree, visibleProductWhere, visibleSpecimenWhere } from "@/modules/storefront/visibility";
import type { Section } from "@/modules/storefront/types";

/**
 * Every page worth finding: the coral pages, the product sections, corals on sale and published products.
 * Drafts, unavailable and archived items, sold corals (their pages stay up but are not worth searching for)
 * and hidden categories are left out. The sitemap is built whether or not the shop is indexable.
 */
export const dynamic = "force-dynamic";

const sections: Section[] = ["fish", "invertebrates", "equipment", "additives"];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const tree = await loadCategoryTree();
  const [types, specimens, products] = await Promise.all([
    listCoralTypes(),
    prisma.specimen.findMany({
      where: { AND: [visibleSpecimenWhere, { status: "AVAILABLE" }] },
      select: { code: true, updatedAt: true, product: { select: { slug: true, categoryId: true } } },
      orderBy: { code: "asc" },
    }),
    prisma.product.findMany({
      where: visibleProductWhere,
      select: { slug: true, categoryId: true, updatedAt: true },
      orderBy: { slug: "asc" },
    }),
  ]);

  const entries: MetadataRoute.Sitemap = [
    { url: absoluteUrl("/") },
    { url: absoluteUrl("/new-arrivals") },
    ...types.map((t) => ({ url: absoluteUrl(`/corals/${t.slug}`) })),
    ...sections.map((s) => ({ url: absoluteUrl(sectionHref[s]) })),
  ];
  for (const s of specimens) {
    const type = tree.coralType(s.product.categoryId);
    if (!type || tree.hidden(s.product.categoryId)) continue;
    entries.push({ url: absoluteUrl(specimenHref({ type: type.slug, speciesSlug: s.product.slug, code: s.code })), lastModified: s.updatedAt });
  }
  for (const p of products) {
    const section = tree.section(p.categoryId);
    if (!section || tree.hidden(p.categoryId)) continue;
    entries.push({ url: absoluteUrl(productHref({ section, slug: p.slug })), lastModified: p.updatedAt });
  }
  return entries;
}
