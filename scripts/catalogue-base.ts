/**
 * Adds the base catalogue to a fresh shop: Corals (SPS, LPS, Soft corals) and Marine life (Fish, Invertebrates), with
 * their ID codes (SPS, LPS, SFT, FSH, INV), Equipment and Additives. Safe to run in production and to run again: it only adds what is
 * missing and never changes a category that is already there. No products, species, photos or users.
 *   npm run catalogue:base
 *   dc run --rm worker npm run catalogue:base      (on the server, after migrate deploy)
 */
import { prisma } from "@/lib/db";
import { ensureBaseCatalogue } from "@/modules/catalog/base-catalogue";
import { isMain } from "./cli-args";

export async function main(): Promise<number> {
  try {
    const run = await ensureBaseCatalogue(prisma);
    for (const path of run.created) console.log(`Added ${path}`);
    for (const w of run.warnings) console.log(`Check: ${w}`);
    console.log(
      run.created.length
        ? `Base catalogue: added ${run.created.length} ${run.created.length === 1 ? "category" : "categories"}, ${run.existing.length} already there.`
        : `Base catalogue: nothing to add, all ${run.existing.length} categories are already there.`,
    );
    return 0;
  } catch (e) {
    console.error(`Base catalogue failed: ${e instanceof Error ? e.message : "unknown error"}`);
    return 1;
  }
}

if (isMain("scripts/catalogue-base.ts")) main().then((code) => prisma.$disconnect().then(() => process.exit(code)));
