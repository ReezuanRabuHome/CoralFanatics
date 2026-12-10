import { afterEach, describe, expect, test, vi } from "vitest";
import { parseEnv } from "@/env";
import { isIndexable } from "../../security-headers.mjs";
import {
  absoluteUrl,
  breadcrumbJsonLd,
  coralDescription,
  coralJsonLd,
  decimalPrice,
  jsonLdString,
  metaDescription,
  openGraphImage,
  pageMetadata,
  productDescription,
  productJsonLd,
  robotsFor,
  robotsMetadata,
  storesJsonLd,
} from "@/modules/storefront/seo";
import type { ProductView, SpecimenView } from "@/modules/storefront/types";
import { FOUNDING } from "./outlet-fixtures";

const photo = { keyBase: "uploads/abc", width: 2400, height: 1800, alt: "Lime Acropora, top-down" };

const coral = (status: SpecimenView["status"], over: Partial<SpecimenView> = {}): SpecimenView => ({
  code: "CF-SPS-0146",
  speciesSlug: "lime-acropora",
  species: "Lime Acropora",
  scientificName: "Acropora sp.",
  type: "sps",
  typeLabel: "SPS",
  subType: "Acropora",
  priceCents: 15000,
  status,
  sizeNote: "6 cm",
  notes: "",
  colours: [],
  listedDaysAgo: 0,
  photo,
  photos: [photo],
  outlet: "Changi Road",
  outletSlug: "changi-road",
  ...over,
});

const product = (stocks: number[], over: Partial<ProductView> = {}): ProductView => ({
  id: "p1",
  slug: "reef-salt-mix",
  name: "Reef Salt Mix",
  brand: "Acme",
  section: "equipment",
  stockAt: [],
  subCategory: "Salt",
  isLivestock: false,
  variants: stocks.map((stock, i) => ({ id: `v${i}`, name: `Size ${i}`, priceCents: 8500 + i * 5, stock, lowStockThreshold: 2, stockAt: [] })),
  description: "Salt for reef tanks.",
  highlights: [],
  careFacts: {},
  specs: [],
  photo,
  photos: [photo],
  representativePhoto: false,
  ...over,
});

describe("JSON-LD", () => {
  test("a sold coral's offer is SoldOut", () => {
    expect(coralJsonLd(coral("SOLD"), "/x").offers.availability).toBe("https://schema.org/SoldOut");
    expect(coralJsonLd(coral("AVAILABLE"), "/x").offers.availability).toBe("https://schema.org/InStock");
    expect(coralJsonLd(coral("RESERVED"), "/x").offers.availability).toBe("https://schema.org/OutOfStock");
  });

  test("prices are decimal SGD", () => {
    expect(decimalPrice(8500)).toBe("85.00");
    expect(decimalPrice(5)).toBe("0.05");
    expect(decimalPrice(12345)).toBe("123.45");
    const c = coralJsonLd(coral("AVAILABLE"), "/corals/sps/lime-acropora/cf-sps-0146");
    expect(c.offers).toMatchObject({ priceCurrency: "SGD", price: "150.00", url: absoluteUrl("/corals/sps/lime-acropora/cf-sps-0146") });
    const p = productJsonLd(product([3, 0]), "/equipment/reef-salt-mix");
    expect(p.offers.map((o) => [o.priceCurrency, o.price])).toEqual([
      ["SGD", "85.00"],
      ["SGD", "85.05"],
    ]);
  });

  test("a product's size is InStock when it has stock, otherwise OutOfStock", () => {
    expect(productJsonLd(product([3, 0]), "/x").offers.map((o) => o.availability)).toEqual(["https://schema.org/InStock", "https://schema.org/OutOfStock"]);
    expect(productJsonLd(product([0]), "/x").offers[0]!.availability).toBe("https://schema.org/OutOfStock");
  });

  test("a name containing a closing script tag cannot break out of the script", () => {
    const evil = coral("AVAILABLE", { species: "</script><script>alert(1)</script>" });
    const text = jsonLdString(coralJsonLd(evil, "/x"));
    expect(text).not.toContain("<");
    expect(text).toContain("\\u003c/script>");
    expect(JSON.parse(text).name).toBe("</script><script>alert(1)</script>");
  });

  test("a breadcrumb list numbers its items from 1 with full addresses", () => {
    const b = breadcrumbJsonLd([
      { name: "SPS Corals", path: "/corals/sps" },
      { name: "Lime Acropora", path: "/corals/sps/lime-acropora/cf-sps-0146" },
    ]);
    expect(b.itemListElement.map((i) => i.position)).toEqual([1, 2]);
    expect(b.itemListElement[0]!.item).toBe(absoluteUrl("/corals/sps"));
  });
});

describe("page metadata", () => {
  test("has a canonical address and an Open Graph image from the main photo, as a full address", () => {
    const m = pageMetadata({ title: "Lime Acropora CF-SPS-0146", description: "d", path: "/corals/sps/x/y", photo });
    expect(m.alternates?.canonical).toBe(absoluteUrl("/corals/sps/x/y"));
    expect(openGraphImage(photo)).toBe(absoluteUrl("/media/uploads/abc/1600.jpg"));
    expect(openGraphImage({ ...photo, width: 500 })).toBe(absoluteUrl("/media/uploads/abc/400.jpg"));
    expect(openGraphImage(undefined)).toBeUndefined();
    expect((m.openGraph as { images: { url: string }[] }).images[0]!.url).toMatch(/^https:\/\/.+\/media\/uploads\/abc\/1600\.jpg$/);
  });
});

describe("page metadata, photo size", () => {
  test("declares the size of the copy the address points to, not the original", () => {
    const big = { ...photo, width: 2400, height: 1800 };
    const img = (pageMetadata({ description: "d", path: "/x", photo: big }).openGraph as { images: { url: string; width: number; height: number }[] })
      .images[0]!;
    expect(img.url).toMatch(/1600\.jpg$/);
    expect([img.width, img.height]).toEqual([1600, 1200]);
    const small = (
      pageMetadata({ description: "d", path: "/x", photo: { ...photo, width: 500, height: 300 } }).openGraph as { images: { width: number; height: number }[] }
    ).images[0]!;
    expect([small.width, small.height]).toEqual([400, 240]);
  });
});

describe("plain-text descriptions for search results and link previews", () => {
  const LONG =
    "This **all-in-one** reef salt mixes fast and clear, with balanced calcium, alkalinity and magnesium for SPS and LPS corals.\n\n" +
    "- Mixes in under an hour\n- No ammonia\n\nSee our [mixing guide](https://coralfanatics.com.sg/guide) before your first water change.";

  test("short plain text is kept as it is", () => {
    expect(metaDescription("Salt for reef tanks.")).toBe("Salt for reef tanks.");
  });

  test("no markdown marks, links reduced to their text, whitespace collapsed", () => {
    const d = metaDescription("A **hardy** coral.\n\nSee [care](https://example.com/care).\n- Low light");
    expect(d).toBe("A hardy coral. See care. Low light");
  });

  test("long text is trimmed to about 155 characters at a word boundary, with an ellipsis", () => {
    const d = metaDescription(LONG);
    expect(d.length).toBeLessThanOrEqual(155);
    expect(d.length).toBeGreaterThan(120);
    expect(d.endsWith("…")).toBe(true);
    expect(d).not.toMatch(/[*\[\]()\n]|https?:/);
    // Cut between words: what's before the ellipsis is a whole word of the original.
    const words = d.slice(0, -1).split(" ");
    expect(LONG.replace(/\*\*/g, "")).toContain(words.at(-1)!);
    expect(d).not.toMatch(/[ ,;:]…$/);
  });

  test("one very long word is cut hard rather than left long", () => {
    const d = metaDescription("x".repeat(400));
    expect(d.length).toBeLessThanOrEqual(155);
    expect(d.endsWith("…")).toBe(true);
  });

  test("a product's meta description: brand and name, then its plain description", () => {
    expect(productDescription(product([1], { description: "**Fast** mixing salt. [Guide](https://x.example/g)" }))).toBe(
      "Acme Reef Salt Mix. Fast mixing salt. Guide",
    );
    expect(productDescription(product([1], { brand: undefined, description: "" }))).toBe("Reef Salt Mix. Sold by Coral Fanatics, Singapore.");
    expect(productDescription(product([1], { description: LONG })).length).toBeLessThanOrEqual(155);
  });

  test("page metadata, Open Graph and the product's JSON-LD all carry the plain text", () => {
    const m = pageMetadata({ title: "t", description: "A **bold** claim\nover [two](https://x.example) lines", path: "/x" });
    expect(m.description).toBe("A bold claim over two lines");
    expect((m.openGraph as { description: string }).description).toBe("A bold claim over two lines");
    const ld = productJsonLd(product([1], { description: LONG }), "/x");
    expect(ld.description).toBe(metaDescription(LONG));
    expect(ld.description).not.toContain("**");
    expect(productJsonLd(product([1], { description: "" }), "/x")).not.toHaveProperty("description");
  });
});

describe("coral description", () => {
  test("leaves the brackets out when the species has no scientific name", () => {
    expect(coralJsonLd(coral("AVAILABLE", { scientificName: "" }), "/x").description).toBe("Lime Acropora. Unique specimen CF-SPS-0146.");
    expect(coralDescription(coral("AVAILABLE", { scientificName: "  " }))).toBe("Lime Acropora. Unique specimen CF-SPS-0146.");
    expect(coralDescription(coral("AVAILABLE"))).toBe("Lime Acropora (Acropora sp.). Unique specimen CF-SPS-0146.");
  });
});

describe("indexing setting", () => {
  test("robots disallows everything until the shop is indexable", () => {
    expect(robotsFor(false)).toEqual({ rules: [{ userAgent: "*", disallow: "/" }] });
    expect(robotsMetadata(false)).toEqual({ index: false, follow: false });
    expect(robotsMetadata(true)).toEqual({ index: true, follow: true });
    expect(JSON.stringify(robotsFor(true))).toContain("sitemap.xml");
  });

  test("env.ts and security-headers.mjs read SITE_INDEXABLE the same way", () => {
    const valid = { DATABASE_URL: "postgresql://u:p@localhost:5432/db", BETTER_AUTH_SECRET: "x".repeat(32), BETTER_AUTH_URL: "http://localhost:3000" };
    for (const raw of [undefined, "", "false", "FALSE", "0", "no", "off", "true", "TRUE", " true ", "1", "yes", "on"]) {
      expect(isIndexable(raw), String(raw)).toBe(parseEnv({ ...valid, SITE_INDEXABLE: raw }).SITE_INDEXABLE);
    }
    expect(parseEnv(valid).SITE_INDEXABLE).toBe(false);
    expect(() => parseEnv({ ...valid, SITE_INDEXABLE: "maybe" })).toThrow(/SITE_INDEXABLE/);
  });

  describe("the X-Robots-Tag header", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
    });
    const headersWith = async (value: string | undefined) => {
      vi.resetModules();
      if (value === undefined) vi.stubEnv("SITE_INDEXABLE", "");
      else vi.stubEnv("SITE_INDEXABLE", value);
      return (await import("../../security-headers.mjs")).securityHeaders.map((h) => h.key);
    };

    test("is sent until the shop is indexable, and not after", async () => {
      expect(await headersWith(undefined)).toContain("X-Robots-Tag");
      expect(await headersWith("false")).toContain("X-Robots-Tag");
      expect(await headersWith("true")).not.toContain("X-Robots-Tag");
      expect(await headersWith("true")).toContain("Content-Security-Policy");
    });
  });
});

describe("the outlets' JSON-LD contact", () => {
  test("leaves the phone and email out unless given (only values the Owner saved are passed)", () => {
    for (const s of storesJsonLd(FOUNDING)) {
      expect(s).not.toHaveProperty("telephone");
      expect(s).not.toHaveProperty("email");
    }
    const withPhone = storesJsonLd(FOUNDING, { telephone: "+65 6123 4567" });
    expect(withPhone).toHaveLength(FOUNDING.length);
    for (const s of withPhone) {
      expect(s).toHaveProperty("telephone", "+65 6123 4567");
      expect(s).not.toHaveProperty("email");
    }
    for (const s of storesJsonLd(FOUNDING, { telephone: "+65 6123 4567", email: "shop@example.com" })) expect(s).toHaveProperty("email", "shop@example.com");
  });
});
