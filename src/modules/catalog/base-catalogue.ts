import type { Prisma, PrismaClient } from "@/generated/prisma/client";

/**
 * The base catalogue: the four groups and the sub-categories the shop's menus link to (Header.tsx, Footer.tsx), with
 * the slugs the storefront, the import, the species pages and the reports key on, and the coral ID codes.
 *
 * The admin can't add a group (createCategory needs a parent), so a fresh database gets these from here:
 *   npm run catalogue:base            (production: dc run --rm worker npm run catalogue:base)
 * The TEST seed (prisma/seed.ts) builds its tree from the same list, so the two can't drift apart.
 *
 * Production-safe and idempotent: it only adds what is missing, matched by slug under the same parent. An existing
 * category is never renamed, re-coded, moved, shown or hidden. It creates no products, species, photos or users.
 */

export type BaseCategory = {
  name: string;
  slug: string;
  isLivestock: boolean;
  sortOrder: number;
  /** The three-letter ID code (CF-<code>-NNNN) for unique pieces: the coral categories, Fish and Invertebrates. */
  specimenCode?: string;
  children?: BaseCategory[];
};

export const BASE_CATALOGUE: readonly BaseCategory[] = [
  {
    name: "Corals",
    slug: "corals",
    isLivestock: true,
    sortOrder: 1,
    children: [
      { name: "SPS", slug: "sps", isLivestock: true, sortOrder: 0, specimenCode: "SPS" },
      { name: "LPS", slug: "lps", isLivestock: true, sortOrder: 1, specimenCode: "LPS" },
      { name: "Soft corals", slug: "soft-corals", isLivestock: true, sortOrder: 2, specimenCode: "SFT" },
    ],
  },
  {
    name: "Marine life",
    slug: "marine-life",
    isLivestock: true,
    sortOrder: 2,
    children: [
      // Coded from the start, so a unique fish or invert needs no setup on the Categories page first (22 Dec). A code
      // only lets the category hold unique pieces: counted fish and inverts are unaffected.
      { name: "Fish", slug: "fish", isLivestock: true, sortOrder: 1, specimenCode: "FSH" },
      { name: "Invertebrates", slug: "invertebrates", isLivestock: true, sortOrder: 2, specimenCode: "INV" },
    ],
  },
  { name: "Equipment", slug: "equipment", isLivestock: false, sortOrder: 3 },
  { name: "Additives", slug: "additives", isLivestock: false, sortOrder: 4 },
];

/** The base category at a slug path, e.g. baseCategory("corals", "sps"). Throws for a path that isn't in the list. */
export function baseCategory(...path: string[]): BaseCategory {
  let level: readonly BaseCategory[] = BASE_CATALOGUE;
  let found: BaseCategory | undefined;
  for (const slug of path) {
    found = level.find((c) => c.slug === slug);
    if (!found) throw new Error(`Not a base category: ${path.join("/")}`);
    level = found.children ?? [];
  }
  if (!found) throw new Error("Name a base category");
  return found;
}

export type BaseCatalogueRun = {
  /** Slug paths of the categories added, e.g. "corals/sps". */
  created: string[];
  /** Slug paths that were there already (left exactly as they were). */
  existing: string[];
  /** Things a person should look at: a code that couldn't be given. */
  warnings: string[];
};

/** Namespace for the advisory lock that keeps two runs from both adding a group (top-level slugs have no unique index). */
const BASE_LOCK = 50_010;

type Tx = Prisma.TransactionClient;

/** True once an ID was issued with this code (IDs are never reused, so the code is spent): the rule categories.ts applies. */
async function codeSpent(tx: Tx, code: string): Promise<boolean> {
  return ((await tx.specimenSequence.findUnique({ where: { prefix: code } }))?.nextValue ?? 1) > 1;
}

async function ensure(tx: Tx, defs: readonly BaseCategory[], parentId: string | null, parentPath: string, run: BaseCatalogueRun) {
  for (const def of defs) {
    const path = parentPath ? `${parentPath}/${def.slug}` : def.slug;
    let row = await tx.category.findFirst({ where: { parentId, slug: def.slug }, select: { id: true } });
    if (row) run.existing.push(path);
    else {
      let specimenCode: string | null = null;
      if (def.specimenCode) {
        const holder = await tx.category.findFirst({ where: { specimenCode: def.specimenCode }, select: { name: true } });
        if (holder)
          run.warnings.push(`${def.name}: the code ${def.specimenCode} is already used by "${holder.name}", so ${def.name} was added without a code.`);
        else if (await codeSpent(tx, def.specimenCode))
          run.warnings.push(`${def.name}: the code ${def.specimenCode} was used for earlier IDs, so ${def.name} was added without a code.`);
        else specimenCode = def.specimenCode;
      }
      row = await tx.category.create({
        data: { name: def.name, slug: def.slug, parentId, isLivestock: def.isLivestock, sortOrder: def.sortOrder, specimenCode },
        select: { id: true },
      });
      run.created.push(path);
    }
    if (def.children) await ensure(tx, def.children, row.id, path, run);
  }
}

/** Adds whatever is missing of the base catalogue, in one transaction, with one audit row when anything was added. */
export async function ensureBaseCatalogue(db: PrismaClient): Promise<BaseCatalogueRun> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(${BASE_LOCK}::int, 0)`;
    const run: BaseCatalogueRun = { created: [], existing: [], warnings: [] };
    await ensure(tx, BASE_CATALOGUE, null, "", run);
    if (run.created.length)
      await tx.auditLog.create({
        data: {
          actorType: "SYSTEM",
          action: "catalogue.base_added",
          entityType: "category",
          entityId: "base",
          after: { created: run.created, ...(run.warnings.length ? { warnings: run.warnings } : {}) },
        },
      });
    return run;
  });
}
