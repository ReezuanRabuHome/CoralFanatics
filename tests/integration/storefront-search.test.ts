import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { seed } from "../../prisma/seed";
import { newCorals } from "@/modules/storefront/corals";
import { search } from "@/modules/storefront/search";
import { BagProvider } from "@/components/store/bag";
import HomePage from "@/app/(store)/page";
import { db, resetData, CHANGI_ROAD } from "./helpers";

// The home page renders outside a request here; connection() only waits for one in a real request.
vi.mock("next/server", () => ({ connection: async () => {} }));

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

const codes = async (q: string) => (await search(q)).corals.map((c) => c.code);
const slugs = async (q: string) => (await search(q)).products.map((p) => p.slug);

describe("storefront search", () => {
  test("0146 finds CF-SPS-0146", async () => {
    expect(await codes("0146")).toEqual(["CF-SPS-0146"]);
    expect(await codes("cf-sps-0146")).toEqual(["CF-SPS-0146"]);
    expect(await codes("LIME")).toContain("CF-SPS-0146");
  });

  test("every word must match", async () => {
    expect(await codes("lime acropora")).toContain("CF-SPS-0146");
    expect(await codes("lime hammer")).toEqual([]);
    expect((await search("lime zzzz")).products).toEqual([]);
    // Words may match different fields: a species name and a type label.
    expect(await codes("lime sps")).toContain("CF-SPS-0146");
    // Products: name, brand and category words together.
    expect(await slugs("nyos skimmer")).toContain("nyos-quantum-protein-skimmer");
    expect(await slugs("nyos tang")).toEqual([]);
  });

  test("% and _ are literal", async () => {
    for (const q of ["%%", "a%", "%a", "a_", "_c", "\\\\", "100%"]) {
      const r = await search(q);
      expect(r.corals, q).toEqual([]);
      expect(r.products, q).toEqual([]);
    }
    await db.product.update({ where: { slug: "lime-acropora" }, data: { name: "Lime_Acropora 100%" } });
    expect(await codes("e_a")).toContain("CF-SPS-0146");
    expect(await codes("100%")).toContain("CF-SPS-0146");
    expect(await codes("lime%acropora")).toEqual([]);
  });

  test("an empty or one-letter query finds nothing", async () => {
    expect(await search("")).toEqual({ corals: [], products: [] });
    expect(await search("   ")).toEqual({ corals: [], products: [] });
    expect(await search("a")).toEqual({ corals: [], products: [] });
  });

  test("drafts never appear", async () => {
    await db.specimen.update({ where: { code: "CF-SPS-0146" }, data: { status: "DRAFT" } });
    await db.specimen.update({ where: { code: "CF-SPS-0145" }, data: { status: "UNAVAILABLE", unavailableReason: "QUARANTINE" } });
    await db.product.update({ where: { slug: "nyos-quantum-protein-skimmer" }, data: { status: "DRAFT" } });
    expect(await codes("0146")).toEqual([]);
    expect(await codes("0145")).toEqual([]);
    expect(await slugs("nyos")).not.toContain("nyos-quantum-protein-skimmer");
    // Reserved and sold corals still show, as on the old search.
    expect(await codes("0139")).toEqual(["CF-SPS-0139"]);
    expect(await codes("0131")).toEqual(["CF-SPS-0131"]);
  });

  test("at most 48 of each kind", async () => {
    const base = await db.specimen.findUniqueOrThrow({ where: { code: "CF-SPS-0146" } });
    await db.specimen.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({
        code: `CF-SPS-9${String(100 + i)}`,
        outletId: CHANGI_ROAD,
        productId: base.productId,
        priceCents: base.priceCents,
        status: "AVAILABLE" as const,
        publishedAt: new Date(),
      })),
    });
    expect((await search("lime")).corals).toHaveLength(48);
  });
});

describe("home page rules", () => {
  const html = async () => renderToStaticMarkup(createElement(BagProvider, null, await HomePage()));

  test("home picks the newest available coral with a photo for the hero", async () => {
    const species = await db.product.findUniqueOrThrow({ where: { slug: "lime-acropora" } });
    const now = Date.now();
    // Newer than everything, but no photo / reserved: must not be the hero.
    await db.specimen.create({
      data: { code: "CF-SPS-9001", outletId: CHANGI_ROAD, productId: species.id, priceCents: 1000, status: "AVAILABLE", publishedAt: new Date(now) },
    });
    const reserved = await db.specimen.findUniqueOrThrow({ where: { code: "CF-SPS-0139" } });
    await db.specimen.update({ where: { code: "CF-SPS-0139" }, data: { publishedAt: new Date(now - 1000) } });
    expect(reserved.status).toBe("RESERVED");

    const expected = await db.specimen.findFirstOrThrow({
      where: { status: "AVAILABLE", images: { some: {} } },
      orderBy: [{ publishedAt: "desc" }, { code: "asc" }],
    });
    const [hero] = await newCorals({ availableOnly: true, withPhoto: true, take: 1 });
    expect(hero!.code).toBe(expected.code);
    expect(hero!.photo).toBeDefined();
    const page = await html();
    expect(page).toContain(`${hero!.code}</span> · `);
    expect(page).not.toContain("CF-SPS-9001");
  });

  test("home shows Soft corals, not Mushrooms, with live counts", async () => {
    const page = await html();
    expect(page).toContain("Soft corals");
    expect(page).toContain('href="/corals/soft-corals"');
    expect(page).not.toContain("/corals/mushrooms");
    expect(page).not.toContain("CF-MUS");
    const n = await db.specimen.count({ where: { status: "AVAILABLE", product: { category: { OR: [{ slug: "sps" }, { parent: { slug: "sps" } }] } } } });
    expect(page).toContain(`Shop ${n} SPS pieces`);
  });

  test("home still renders when no coral is on sale", async () => {
    await db.specimen.updateMany({ where: { status: "AVAILABLE" }, data: { status: "SOLD", soldChannel: "IN_STORE", soldAt: new Date() } });
    const page = await html();
    expect(page).toContain("<h1");
    expect(page).not.toContain("Just landed");
  });
});
