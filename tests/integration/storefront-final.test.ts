import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { seed } from "../../prisma/seed";
import { getCoral, listCorals } from "@/modules/storefront/corals";
import { search } from "@/modules/storefront/search";
import { BagProvider } from "@/components/store/bag";
import CoralPage from "@/app/(store)/corals/[type]/[species]/[code]/page";
import NewArrivalsPage from "@/app/(store)/new-arrivals/page";
import { ProductDetailPage } from "@/components/store/ProductPages";
import { db, resetData, CHANGI_ROAD } from "./helpers";

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

const render = (node: unknown) => renderToStaticMarkup(createElement(BagProvider, null, node as never));
const coralHtml = async (code: string) => {
  const c = (await getCoral(code))!;
  return render(await CoralPage({ params: Promise.resolve({ type: c.type, species: c.speciesSlug, code: c.code.toLowerCase() }) }));
};
const photo = (extra: Record<string, unknown>) => ({ r2KeyBase: "uploads/x", width: 800, height: 600, altText: "", sortOrder: 0, ...extra });

describe("final review fixes", () => {
  test("item 1: a fish's care from the admin shows in the Care and compatibility tab; the placeholder stays when there is none", async () => {
    const page = () => ProductDetailPage({ slug: "yellow-tang", section: "fish" }).then(render);
    expect(await page()).toContain("will be written by the shop");
    await db.product.update({
      where: { slug: "yellow-tang" },
      data: { careProfile: { lighting: "Medium", flow: "High", difficulty: "Beginner", temperament: "Peaceful", reefSafe: true } },
    });
    const html = await page();
    expect(html).not.toContain("will be written by the shop");
    const rows = [...html.matchAll(/<dt[^>]*>([^<]*)<\/dt><dd[^>]*>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ["Lighting", "Medium"],
        ["Flow", "High"],
        ["Care", "Beginner"],
        ["Temperament", "Peaceful"],
        ["Reef safe", "Yes"],
      ]),
    );
    await db.product.update({ where: { slug: "yellow-tang" }, data: { careProfile: { reefSafe: false } } });
    expect(await page()).toContain("<dd");
    expect(await page()).toContain(">No<");
  });

  test("item 2: the gallery uses the description staff wrote for a photo", async () => {
    const s = await db.specimen.findUniqueOrThrow({ where: { code: "CF-SPS-0142" } });
    await db.productImage.deleteMany({ where: { specimenId: s.id } });
    await db.productImage.create({ data: photo({ specimenId: s.id, altText: "Staff wrote this about the colony" }) });
    await db.productImage.create({ data: photo({ specimenId: s.id, altText: "", sortOrder: 1, r2KeyBase: "uploads/y" }) });
    const html = await coralHtml("CF-SPS-0142");
    expect(html).toContain('alt="Staff wrote this about the colony"');
  });

  test("item 3: a NUL byte in a search doesn't throw", async () => {
    await expect(search("\u0000ab")).resolves.toEqual({ corals: expect.any(Array), products: expect.any(Array) });
    await expect(search("li\u0000me")).resolves.toBeDefined();
  });

  test("item 4: no empty 'You may also like' shelf", async () => {
    expect(await coralHtml("CF-SPS-0142")).toContain("You may also like.");
    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps" } });
    const keep = await db.specimen.findUniqueOrThrow({ where: { code: "CF-SPS-0142" } });
    await db.specimen.updateMany({
      where: { code: { not: "CF-SPS-0142" }, product: { categoryId: { in: [sps.id] } } },
      data: { status: "DRAFT", reservedOrderId: null, reservedUntil: null },
    });
    // Any sub-category of SPS too.
    const sub = await db.category.findMany({ where: { parentId: sps.id } });
    await db.specimen.updateMany({
      where: { id: { not: keep.id }, product: { categoryId: { in: sub.map((c) => c.id) } } },
      data: { status: "DRAFT", reservedOrderId: null, reservedUntil: null },
    });
    expect(await coralHtml("CF-SPS-0142")).not.toContain("You may also like.");
  });

  test("item 7: a coral in a hidden coral type has no link to that type's page, in the crumb or the JSON-LD", async () => {
    expect(await coralHtml("CF-SPS-0142")).toContain('href="/corals/sps"');
    await db.category.updateMany({ where: { slug: "sps" }, data: { status: "HIDDEN" } });
    const html = await coralHtml("CF-SPS-0142");
    expect(html).not.toContain('href="/corals/sps"');
    expect(html).not.toContain('/corals/sps"');
    const ld = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => m[1]).join("\n");
    expect(ld).toContain("BreadcrumbList");
    expect(ld).not.toMatch(/"item":"[^"]*\/corals\/sps"/);
    expect(html).toContain("SPS Corals"); // still named in the crumb, as plain text
  });

  test("item 9: new arrivals says so when nothing is on sale", async () => {
    expect(render(await NewArrivalsPage({ searchParams: Promise.resolve({}) }))).not.toContain("Nothing new");
    await db.specimen.updateMany({ data: { status: "DRAFT", reservedOrderId: null, reservedUntil: null } });
    await db.product.updateMany({ data: { status: "DRAFT" } });
    const html = render(await NewArrivalsPage({ searchParams: Promise.resolve({}) }));
    expect(html).toContain("Nothing new this week.");
    expect(html).toContain('href="/corals/sps"');
  });

  test("item 11: listings keep every coral on sale and only the 48 most recently sold", async () => {
    const product = await db.product.findUniqueOrThrow({ where: { slug: "lime-acropora" } });
    const before = (await listCorals("sps")).filter((c) => c.status !== "SOLD").map((c) => c.code);
    expect(before.length).toBeGreaterThan(0);
    await db.specimen.updateMany({ where: { status: "SOLD" }, data: { status: "UNAVAILABLE", unavailableReason: "QUARANTINE" } });
    for (let i = 0; i < 60; i++) {
      await db.specimen.create({
        data: {
          code: `CF-SPS-${9000 + i}`,
          outletId: CHANGI_ROAD,
          productId: product.id,
          priceCents: 1000,
          status: "SOLD",
          soldAt: new Date(Date.UTC(2026, 0, 1 + i)),
          publishedAt: new Date(),
        },
      });
    }
    const all = await listCorals("sps");
    const sold = all.filter((c) => c.status === "SOLD").map((c) => c.code);
    expect(sold).toHaveLength(48);
    // The newest by soldAt: i = 12..59.
    expect(new Set(sold)).toEqual(new Set(Array.from({ length: 48 }, (_, k) => `CF-SPS-${9012 + k}`)));
    expect(
      all
        .filter((c) => c.status !== "SOLD")
        .map((c) => c.code)
        .sort(),
    ).toEqual([...before].sort());
  });
});
