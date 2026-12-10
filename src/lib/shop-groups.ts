import { BASE_CATALOGUE } from "@/modules/catalog/base-catalogue";

/**
 * The four groups as the shop's menus see them (owner controls design). Pure, so the Header (a client component) and
 * the Footer can use it. A group missing from the list (the database was down) shows with today's words.
 */
export type GroupSlug = "corals" | "marine-life" | "equipment" | "additives";
export type ShopGroup = { slug: GroupSlug; name: string; hidden: boolean };

export function groupShown(groups: ShopGroup[], slug: GroupSlug): boolean {
  return !groups.find((g) => g.slug === slug)?.hidden;
}

/** Today's menu word while the group keeps its base name; the stored name once the Owner renames it. */
export function groupLabel(groups: ShopGroup[], slug: GroupSlug, menuWord: string): string {
  const stored = groups.find((g) => g.slug === slug)?.name;
  const base = BASE_CATALOGUE.find((c) => c.slug === slug)?.name;
  return !stored || stored === base ? menuWord : stored;
}
