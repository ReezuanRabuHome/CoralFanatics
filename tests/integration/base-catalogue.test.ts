import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { BASE_CATALOGUE, ensureBaseCatalogue } from "@/modules/catalog/base-catalogue";
import { createSpecies } from "@/modules/catalog/species";
import { previewImport } from "@/modules/catalog/import";
import { createCoral } from "@/modules/livestock/service";
import { getCoralType } from "@/modules/storefront/corals";
import { categoryTree } from "@/modules/storefront/map";
import { main } from "../../scripts/catalogue-base";
import { actorOf, createUser, db, resetData } from "./helpers";

/** Final review C1: a fresh production database gets the groups and sub-categories the shop links to, and nothing else. */

const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};

/** Every href in the shop's top menu and footer. */
function menuLinks(): string[] {
  const header = readFileSync("src/components/store/Header.tsx", "utf8");
  const footer = readFileSync("src/components/store/Footer.tsx", "utf8");
  return [...[...header.matchAll(/href: "([^"]+)"/g)].map((m) => m[1]!), ...[...footer.matchAll(/\["[^"]+", "(\/[^"]*)"\]/g)].map((m) => m[1]!)];
}

const snapshot = () =>
  db.category
    .findMany({ orderBy: [{ parentId: "asc" }, { slug: "asc" }] })
    .then((rows) => rows.map(({ updatedAt, createdAt, ...r }) => ({ ...r, at: [+createdAt, +updatedAt] })));

beforeEach(async () => {
  await resetData();
});
afterAll(() => db.$disconnect());

describe("the base catalogue (npm run catalogue:base)", () => {
  test("every category link in the top menu and the footer resolves after it, on an empty database", async () => {
    expect(await db.category.count()).toBe(0);
    expect(await main()).toBe(0);
    const tree = categoryTree(
      await db.category.findMany({
        select: { id: true, parentId: true, name: true, slug: true, status: true, specimenCode: true, description: true, sortOrder: true },
      }),
    );
    const categoryLinks = menuLinks().filter((h) => /^\/(corals|marine-life|equipment|additives)(\/|$)/.test(h));
    expect([...new Set(categoryLinks)].sort()).toEqual(
      ["/additives", "/corals/lps", "/corals/soft-corals", "/corals/sps", "/equipment", "/marine-life/fish", "/marine-life/invertebrates"].sort(),
    );
    for (const href of categoryLinks) {
      const [, group, sub] = href.split("/");
      if (group === "corals") expect(await getCoralType(sub!), href).not.toBeNull();
      else if (group === "marine-life") expect(tree.sectionRoot(sub as "fish" | "invertebrates"), href).toBeDefined();
      else expect(tree.sectionRoot(group as "equipment" | "additives"), href).toBeDefined();
    }
    // The coral pages carry their ID codes, and nothing but categories was made.
    expect(
      (await db.category.findMany({ where: { specimenCode: { not: null } }, orderBy: { specimenCode: "asc" } })).map((c) => [c.slug, c.specimenCode]),
    ).toEqual([
      ["lps", "LPS"],
      ["soft-corals", "SFT"],
      ["sps", "SPS"],
    ]);
    expect(await db.category.count()).toBe(9);
    for (const n of [db.product.count(), db.specimen.count(), db.productImage.count(), db.user.count(), db.brand.count()]) expect(await n).toBe(0);
    expect(await db.auditLog.count({ where: { action: "catalogue.base_added" } })).toBe(1);
  });

  test("running it twice changes nothing", async () => {
    const first = await ensureBaseCatalogue(db);
    expect(first.created).toHaveLength(9);
    const before = await snapshot();
    const second = await ensureBaseCatalogue(db);
    expect(second).toEqual({ created: [], existing: first.created, warnings: [] });
    expect(await snapshot()).toEqual(before);
    expect(await db.auditLog.count({ where: { action: "catalogue.base_added" } })).toBe(1);
  });

  test("an existing category with the same slug is left exactly as it is; only what is missing is added", async () => {
    const corals = await db.category.create({ data: { name: "Reef corals", slug: "corals", sortOrder: 7, isLivestock: true, status: "HIDDEN" } });
    const sps = await db.category.create({ data: { name: "Acropora and friends", slug: "sps", parentId: corals.id, sortOrder: 5, isLivestock: true } });
    // Same slug under another parent is a different category: Fish under Equipment doesn't stand in for Marine life's.
    const equipment = await db.category.create({ data: { name: "Kit", slug: "equipment", sortOrder: 9 } });
    const strayFish = await db.category.create({ data: { name: "Fish", slug: "fish", parentId: equipment.id } });
    const before = await db.category.findMany({ where: { id: { in: [corals.id, sps.id, equipment.id, strayFish.id] } }, orderBy: { id: "asc" } });

    const run = await ensureBaseCatalogue(db);
    expect(run.existing.sort()).toEqual(["corals", "corals/sps", "equipment"]);
    expect(run.created.sort()).toEqual(["additives", "corals/lps", "corals/soft-corals", "marine-life", "marine-life/fish", "marine-life/invertebrates"]);
    // Not renamed, re-coded, shown, moved or re-ordered.
    expect(await db.category.findMany({ where: { id: { in: before.map((c) => c.id) } }, orderBy: { id: "asc" } })).toEqual(before);
    expect((await db.category.findUniqueOrThrow({ where: { id: sps.id } })).specimenCode).toBeNull();
    const marine = await db.category.findFirstOrThrow({ where: { parentId: null, slug: "marine-life" } });
    expect(await db.category.count({ where: { parentId: marine.id, slug: "fish" } })).toBe(1);
  });

  test("a code another category already has is not taken from it", async () => {
    const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
    await db.category.create({ data: { name: "Acropora", slug: "acropora", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
    const run = await ensureBaseCatalogue(db);
    expect(run.created).toContain("corals/sps");
    expect(run.warnings).toEqual(['SPS: the code SPS is already used by "Acropora", so SPS was added without a code.']);
    expect((await db.category.findFirstOrThrow({ where: { slug: "acropora" } })).specimenCode).toBe("SPS");
  });

  test("a coral can be created under SPS afterwards, and gets an SPS code", async () => {
    await ensureBaseCatalogue(db);
    const owner = actorOf(await createUser({ email: "owner@example.test", role: "OWNER" }));
    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps", parent: { slug: "corals", parentId: null } } });
    const species = ok(await createSpecies(owner, { name: "Lime Acropora", categoryId: sps.id }));
    const coral = ok(await createCoral(owner, { speciesId: species.id, priceCents: 8500, uploadIds: [], publish: false }));
    expect(coral.code).toBe("CF-SPS-0001");
  });

  test("the CSV import template's category paths resolve after it", async () => {
    await ensureBaseCatalogue(db);
    const owner = actorOf(await createUser({ email: "owner@example.test", role: "OWNER" }));
    const text = readFileSync("public/templates/products-import-template.csv", "utf8");
    const r = ok(await previewImport(owner, text));
    expect(r.rows).toHaveLength(3);
    // Every row's category path is found; the example brand is the only thing a fresh shop still has to add.
    expect(r.rows.filter((row) => row.outcome === "error" && !/^Unknown brand "Sample Brand"/.test(row.message ?? ""))).toEqual([]);
    await db.brand.create({ data: { name: "Sample Brand", slug: "sample-brand" } });
    expect(ok(await previewImport(owner, text)).summary).toEqual({ products: 2, sizes: 3, errors: 0 });
  });

  test("the TEST seed builds its groups from the same list", () => {
    const seed = readFileSync("prisma/seed.ts", "utf8");
    expect(seed).toMatch(/from "\.\.\/src\/modules\/catalog\/base-catalogue"/);
    for (const g of BASE_CATALOGUE) expect(seed).not.toContain(`"${g.name}", "${g.slug}"`);
  });
});
