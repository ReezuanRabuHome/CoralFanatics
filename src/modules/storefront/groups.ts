import "server-only";
import { cache } from "react";
import { connection } from "next/server";
import { prisma } from "@/lib/db";
import type { GroupSlug, ShopGroup } from "@/lib/shop-groups";

const SLUGS: readonly GroupSlug[] = ["corals", "marine-life", "equipment", "additives"];

let failing = false;

/**
 * The four groups' names and hidden state, for the shop's menus (owner controls design): a renamed group shows its new
 * name, a hidden one drops out. Extra to every page, so with the database down it gives [] and every link shows with
 * today's words. Logged once when reading starts failing, like outletsIfAvailable.
 */
export const groupsIfAvailable = cache(async (): Promise<ShopGroup[]> => {
  // Outside the try: during the build it throws to mark the page dynamic, which must go up.
  await connection();
  try {
    const rows = await prisma.category.findMany({ where: { parentId: null, slug: { in: [...SLUGS] } }, select: { slug: true, name: true, status: true } });
    failing = false;
    return rows.map((r) => ({ slug: r.slug as GroupSlug, name: r.name, hidden: r.status === "HIDDEN" }));
  } catch (e) {
    if (!failing) {
      failing = true;
      console.error(`[groups] couldn't read the groups; the shop's menus show today's words until it works: ${e instanceof Error ? e.message : String(e)}`);
    }
    return [];
  }
});
