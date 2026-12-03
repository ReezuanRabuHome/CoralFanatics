import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

// The search box uses the router; there is none when rendering to a string here.
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, prefetch() {} }),
  usePathname: () => "/search",
  useSearchParams: () => new URLSearchParams(),
}));
import { seed } from "../../prisma/seed";
import { BagProvider } from "@/components/store/bag";
import NewArrivalsPage from "@/app/(store)/new-arrivals/page";
import SearchPage from "@/app/(store)/search/page";
import CoralTypePage from "@/app/(store)/corals/[type]/page";
import sitemap from "@/app/sitemap";
import { ProductDetailPage } from "@/components/store/ProductPages";
import { getCoral, listCorals } from "@/modules/storefront/corals";
import { getProduct } from "@/modules/storefront/products";
import { isVisibleSpecimen, visibleSpecimenWhere } from "@/modules/storefront/visibility";
import { db, resetData, YISHUN } from "./helpers";

/** Shoppers see where things are and can filter by outlet (outlets design, decision 4). */

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

const render = (node: unknown) => renderToStaticMarkup(createElement(BagProvider, null, node as never));
const codesIn = (html: string) => [...new Set([...html.matchAll(/CF-[A-Z]{3}-\d{4}/g)].map((m) => m[0]))].sort();

describe("where things are", () => {
  test("a coral says its outlet; a product says which outlets have it", async () => {
    expect((await getCoral("CF-SPS-0144"))!.outlet).toBe("Yishun");
    expect((await getCoral("CF-SPS-0146"))!.outlet).toBe("Changi Road");
    const salt = await getProduct("equipment", "reef-salt-mix");
    expect(salt!.stockAt.map((o) => o.name)).toEqual(["Changi Road", "Yishun"]);
    expect(salt!.variants.find((v) => v.name === "7 kg")!.stockAt).toEqual(["Changi Road", "Yishun"]);
    const html = render(await ProductDetailPage({ slug: "reef-salt-mix", section: "equipment" }));
    expect(html).toContain("In stock at Changi Road, Yishun.");
  });

  test("a closed outlet is hidden: its stock isn't offered and it isn't in the filter", async () => {
    await db.inventoryItem.updateMany({ where: { outletId: YISHUN }, data: { onHand: 0 } });
    await db.specimen.updateMany({ where: { outletId: YISHUN }, data: { outletId: "outlet_changi_road" } });
    await db.outlet.update({ where: { id: YISHUN }, data: { active: false } });
    const salt = await getProduct("equipment", "reef-salt-mix");
    expect(salt!.stockAt.map((o) => o.name)).toEqual(["Changi Road"]);
    const html = render(await NewArrivalsPage({ searchParams: Promise.resolve({}) }));
    expect(html).not.toContain('aria-label="Filter by outlet"');
  });
});

describe("a closed outlet", () => {
  test("its sold corals stay visible (page, Show sold); its corals on sale do not; the sitemap lists corals on sale only", async () => {
    // CF-SPS-0144 and CF-SPS-0141 are at Yishun and on sale in the seed; sell one, close the outlet.
    await db.specimen.update({ where: { code: "CF-SPS-0144" }, data: { status: "SOLD", soldAt: new Date(), soldChannel: "ONLINE" } });
    await db.outlet.update({ where: { id: YISHUN }, data: { active: false } });

    const sold = await getCoral("CF-SPS-0144");
    expect(sold?.status).toBe("SOLD");
    expect(await getCoral("CF-SPS-0141")).toBeNull();

    // "Show sold" lists the sold piece (its card leaves out the outlet: it is history); the one on sale is gone.
    const codes = (await listCorals("sps")).map((c) => c.code);
    expect(codes).toContain("CF-SPS-0144");
    expect(codes).not.toContain("CF-SPS-0141");
    expect(sold?.status).toBe("SOLD");

    const urls = (await sitemap()).map((e) => e.url.toLowerCase());
    expect(urls.some((u) => u.endsWith("cf-sps-0141"))).toBe(false);
    expect(urls.some((u) => u.endsWith("cf-sps-0144"))).toBe(false);

    // The row rule agrees with the query rule.
    const rows = await db.specimen.findMany({
      select: { id: true, status: true, product: { select: { status: true } }, outlet: { select: { active: true } } },
    });
    const byWhere = new Set((await db.specimen.findMany({ where: visibleSpecimenWhere, select: { id: true } })).map((r) => r.id));
    for (const r of rows) expect(isVisibleSpecimen(r)).toBe(byWhere.has(r.id));
    const ids = Object.fromEntries((await db.specimen.findMany({ select: { id: true, code: true } })).map((r) => [r.code, r.id]));
    expect(byWhere.has(ids["CF-SPS-0144"]!)).toBe(true);
    expect(byWhere.has(ids["CF-SPS-0141"]!)).toBe(false);
  });
});

describe("the outlet filter", () => {
  test("new arrivals at Yishun shows only Yishun's pieces; the chosen chip is marked; an unknown slug shows everything", async () => {
    const all = render(await NewArrivalsPage({ searchParams: Promise.resolve({}) }));
    const yishun = render(await NewArrivalsPage({ searchParams: Promise.resolve({ outlet: "yishun" }) }));
    const atYishun = (await db.specimen.findMany({ where: { outletId: YISHUN, status: { in: ["AVAILABLE", "RESERVED"] } }, select: { code: true } }))
      .map((s) => s.code)
      .sort();
    expect(codesIn(yishun)).toEqual(atYishun);
    expect(codesIn(all).length).toBeGreaterThan(atYishun.length);
    expect(yishun).toMatch(
      /<a[^>]*href="\/new-arrivals\?outlet=yishun"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/new-arrivals\?outlet=yishun"/,
    );
    expect(yishun).toContain('aria-label="Filter by outlet"');
    expect(codesIn(render(await NewArrivalsPage({ searchParams: Promise.resolve({ outlet: "nowhere" }) })))).toEqual(codesIn(all));
  });

  test("search keeps the words and narrows to the outlet", async () => {
    const html = render(await SearchPage({ searchParams: Promise.resolve({ q: "acropora", outlet: "yishun" }) }));
    expect(codesIn(html).every((c) => ["CF-SPS-0144", "CF-SPS-0141", "CF-SPS-0136"].includes(c))).toBe(true);
    expect(codesIn(html).length).toBeGreaterThan(0);
    expect(html).toContain('href="/search?q=acropora&amp;outlet=changi-road"');
  });

  test("the coral page reads ?outlet= into its filter", async () => {
    const html = render(await CoralTypePage({ params: Promise.resolve({ type: "sps" }), searchParams: Promise.resolve({ outlet: "yishun" }) }));
    const sps = (await db.specimen.findMany({ where: { outletId: YISHUN, code: { startsWith: "CF-SPS-" }, status: { in: ["AVAILABLE", "RESERVED"] } } }))
      .map((s) => s.code)
      .sort();
    expect(codesIn(html)).toEqual(sps);
  });

  test("canonical addresses and the sitemap never carry the filter", async () => {
    const urls = (await sitemap()).map((e) => e.url);
    expect(urls.some((u) => u.includes("outlet="))).toBe(false);
    const html = render(await NewArrivalsPage({ searchParams: Promise.resolve({ outlet: "yishun" }) }));
    expect(html).not.toMatch(/rel="canonical"[^>]*outlet=/);
  });
});
