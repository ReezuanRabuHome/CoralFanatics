import { describe, expect, test } from "vitest";
import { specimens } from "../../prisma/seed-data";
import { coralCopyFor } from "@/config/coral-copy";
import { photoWidths } from "@/modules/media/widths";
import {
  careFacts,
  categoryTree,
  daysListed,
  listedChildren,
  toProductView,
  toSpecimenView,
  stockAtText,
  type CategoryNode,
  type ProductRow,
  type SpecimenRow,
} from "@/modules/storefront/map";

const at = (iso: string) => new Date(iso);

const cat = (id: string, parentId: string | null, name: string, slug: string, specimenCode: string | null = null): CategoryNode => ({
  id,
  parentId,
  name,
  slug,
  specimenCode,
  description: null,
  status: "ACTIVE",
  sortOrder: 0,
});
const tree = categoryTree([cat("c", null, "Corals", "corals"), cat("sps", "c", "SPS", "sps", "SPS"), cat("acro", "sps", "Acropora", "acropora")]);

/** A coral row as the data layer loads it. */
const row = (careProfile: unknown): SpecimenRow => ({
  id: "s1",
  code: "CF-SPS-0146",
  productId: "p1",
  outletId: "outlet_changi_road",
  outlet: { shortName: "Changi Road", slug: "changi-road", sortOrder: 0 },
  priceCents: 15000,
  costCents: null,
  status: "AVAILABLE",
  unavailableReason: null,
  sizeNote: "6 cm",
  specimenNotes: "Bright lime colony with gold polyps.",
  careOverrides: null,
  reservedOrderId: null,
  reservedUntil: null,
  soldOrderItemId: null,
  soldChannel: null,
  soldAt: null,
  soldPriceCents: null,
  publishedAt: at("2026-12-01T02:00:00Z"),
  firstPublishedAt: at("2026-12-01T02:00:00Z"),
  createdAt: at("2026-12-01T02:00:00Z"),
  updatedAt: at("2026-12-01T02:00:00Z"),
  product: {
    slug: "lime-acropora",
    name: "Lime Acropora",
    scientificName: "Acropora sp.",
    categoryId: "acro",
    careProfile: careProfile as SpecimenRow["product"]["careProfile"],
    colourTags: ["Green"],
    descriptionJson: null,
  },
  images: [],
});

describe("storefront mapping", () => {
  test("days listed are Singapore calendar days", () => {
    // 23:59 on 1 Dec and 00:01 on 2 Dec in Singapore: two minutes apart, but yesterday.
    expect(daysListed(at("2026-12-01T15:59:00Z"), at("2026-12-01T16:01:00Z"))).toBe(1);
    // 00:10 and 23:50 on the same Singapore day: today, although the UTC date changes in between.
    expect(daysListed(at("2026-11-30T16:10:00Z"), at("2026-12-01T15:50:00Z"))).toBe(0);
    // 10:00 on 20 Nov to 09:00 on 27 Nov: seven calendar days, though under seven times 24 hours.
    expect(daysListed(at("2026-11-20T02:00:00Z"), at("2026-11-27T01:00:00Z"))).toBe(7);
    // A publish time a moment ahead of this server's clock still counts as today.
    expect(daysListed(at("2026-12-01T04:00:00Z"), at("2026-12-01T03:59:00Z"))).toBe(0);
    expect(daysListed(null, at("2026-12-01T03:59:00Z"))).toBe(0);
  });

  test("care profile maps to the same words", () => {
    // The seed stores each sample coral's care as its species' care profile; the shop shows the same words.
    for (const s of specimens) {
      const profile = { lighting: s.lighting, flow: s.flow, placement: s.placement, difficulty: s.care, growth: s.growth };
      expect(careFacts(profile), s.code).toEqual({ lighting: s.lighting, flow: s.flow, placement: s.placement, care: s.care, growth: s.growth });
    }
    const v = toSpecimenView(
      row({ lighting: "High", flow: "Medium–High", placement: "Upper", difficulty: "Expert", growth: "Moderate", reefSafe: true }),
      tree,
    );
    expect([v.lighting, v.flow, v.placement, v.care, v.growth]).toEqual(["High", "Medium–High", "Upper", "Expert", "Moderate"]);
    expect([v.type, v.typeLabel, v.subType, v.sizeNote]).toEqual(["sps", "SPS", "Acropora", "6 cm"]);
  });

  test("a coral without a care profile has no care facts", () => {
    for (const profile of [null, {}, "High", [], { lighting: "", flow: 3 }]) {
      const v = toSpecimenView(row(profile), tree);
      expect([v.lighting, v.flow, v.placement, v.care, v.growth], JSON.stringify(profile)).toEqual([undefined, undefined, undefined, undefined, undefined]);
      expect(Object.keys(v)).not.toContain("lighting");
    }
    // Only what the species has is shown.
    expect(careFacts({ lighting: "Low", growth: "Slow" })).toEqual({ lighting: "Low", growth: "Slow" });
  });

  test("the coral copy falls back to the category name", () => {
    expect(coralCopyFor({ specimenCode: "SPS", name: "SPS", description: null })).toEqual({
      label: "SPS",
      title: "SPS corals",
      eyebrow: "Small-polyp stony",
      blurb: "Small-polyp stony corals, including Acropora and Montipora. Every piece is sold individually.",
    });
    expect(coralCopyFor({ specimenCode: "LPS", name: "LPS", description: "Ignored: LPS has approved copy." }).title).toBe("LPS corals");
    expect(coralCopyFor({ specimenCode: "SFT", name: "Soft corals", description: null }).title).toBe("Soft corals");
    // A coral category added later: its name, and its description as the blurb.
    expect(coralCopyFor({ specimenCode: "ZOA", name: "Zoanthids", description: "Colonies of small polyps." })).toEqual({
      label: "Zoanthids",
      title: "Zoanthids",
      eyebrow: "",
      blurb: "Colonies of small polyps.",
    });
    expect(coralCopyFor({ specimenCode: null, name: "Zoanthids", description: null }).blurb).toBe("");
  });

  test("photo sizes stop at the original width", () => {
    expect(photoWidths(2000)).toEqual([400, 600, 1000, 1600]);
    expect(photoWidths(2400)).toEqual([400, 600, 1000, 1600, 2400]);
    expect(photoWidths(1000)).toEqual([400, 600, 1000]);
    // Narrower than every size (a tall, thin photo): the smallest, which the photo route serves from the full-size copy.
    expect(photoWidths(350)).toEqual([400]);
  });
});

describe("listedChildren", () => {
  test("gives no links when the shop has no top-level equipment category", () => {
    expect(tree.sectionRoot("equipment")).toBeUndefined();
    expect(listedChildren(tree, tree.sectionRoot("equipment"))).toEqual([]);
  });

  test("lists the visible categories under the root in the admin's order", () => {
    const hidden = { ...cat("h", "e", "Old stock", "old-stock"), status: "HIDDEN" as const };
    const t = categoryTree([
      cat("e", null, "Equipment", "equipment"),
      { ...cat("b", "e", "Lighting", "lighting"), sortOrder: 2 },
      { ...cat("a", "e", "Filtration", "filtration"), sortOrder: 1 },
      hidden,
    ]);
    expect(listedChildren(t, t.sectionRoot("equipment")).map((c) => c.name)).toEqual(["Filtration", "Lighting"]);
  });
});

describe("toProductView care", () => {
  const prow = (careProfile: unknown) =>
    ({
      id: "p1",
      slug: "yellow-tang",
      name: "Yellow Tang",
      scientificName: null,
      categoryId: "acro",
      isLivestock: true,
      careProfile,
      brand: null,
      variants: [],
      images: [],
      description: null,
      descriptionJson: null,
      highlights: [],
      specs: null,
    }) as unknown as ProductRow;

  test("carries the care facts and Reef safe the admin saved", () => {
    const v = toProductView(prow({ lighting: "Medium", flow: "High", difficulty: "Beginner", temperament: "Peaceful", reefSafe: true }), "fish", tree);
    expect(v.careFacts).toEqual({ lighting: "Medium", flow: "High", care: "Beginner", temperament: "Peaceful" });
    expect(v.reefSafe).toBe(true);
    expect(toProductView(prow({ reefSafe: false }), "fish", tree).reefSafe).toBe(false);
  });
  test("has none when nothing was filled in", () => {
    const v = toProductView(prow(null), "fish", tree);
    expect(v.careFacts).toEqual({});
    expect(v.reefSafe).toBeUndefined();
  });
});

describe("where things are (outlets design, decision 4)", () => {
  test("a coral says the outlet it is at, by its short name", () => {
    const v = toSpecimenView(row(null), tree, at("2026-12-01T03:00:00Z"));
    expect(v.outlet).toBe("Changi Road");
    expect(v.outletSlug).toBe("changi-road");
  });

  test("a product lists the outlets with any size in stock, in the shop's order; none when sold out", () => {
    const item = (onHand: number, reserved: number, shortName: string, slug: string, sortOrder: number) => ({
      onHand,
      reserved,
      lowStockThreshold: 0,
      outlet: { shortName, slug, sortOrder },
    });
    const p = (variants: unknown[]) =>
      ({
        id: "p1",
        slug: "reef-salt",
        name: "Reef Salt",
        scientificName: null,
        categoryId: "acro",
        isLivestock: false,
        careProfile: null,
        brand: null,
        variants,
        images: [],
        descriptionJson: null,
        highlights: [],
        specs: null,
      }) as unknown as ProductRow;
    const v = toProductView(
      p([
        { id: "a", name: "7 kg", priceCents: 4800, inventoryItems: [item(2, 0, "Yishun", "yishun", 1), item(1, 1, "Changi Road", "changi-road", 0)] },
        { id: "b", name: "22 kg", priceCents: 12000, inventoryItems: [item(3, 0, "Changi Road", "changi-road", 0)] },
      ]),
      "equipment",
      tree,
    );
    expect(v.stockAt).toEqual([
      { slug: "changi-road", name: "Changi Road" },
      { slug: "yishun", name: "Yishun" },
    ]);
    expect(v.variants.map((x) => x.stock)).toEqual([2, 3]);
    expect(
      toProductView(p([{ id: "a", name: "7 kg", priceCents: 4800, inventoryItems: [item(1, 1, "Yishun", "yishun", 1)] }]), "equipment", tree).stockAt,
    ).toEqual([]);
  });

  test("the outlet words read plainly", () => {
    expect(stockAtText([{ slug: "changi-road", name: "Changi Road" }])).toBe("In stock at Changi Road");
    expect(
      stockAtText([
        { slug: "changi-road", name: "Changi Road" },
        { slug: "yishun", name: "Yishun" },
      ]),
    ).toBe("In stock at Changi Road, Yishun");
    expect(stockAtText([])).toBeNull();
  });
});

describe("the top-level section of a category (memberships design)", () => {
  test("root finds the top-level category", () => {
    const t = categoryTree([
      cat("ml", null, "Marine life", "marine-life"),
      cat("fish", "ml", "Fish", "fish"),
      cat("clown", "fish", "Clownfish", "clownfish"),
      cat("eq", null, "Equipment", "equipment"),
    ]);
    expect(t.root("clown")?.id).toBe("ml");
    expect(t.root("fish")?.name).toBe("Marine life");
    expect(t.root("eq")?.id).toBe("eq");
    expect(t.root("nope")).toBeNull();
  });

  test("roots are the top-level categories in the admin's order", () => {
    const t = categoryTree([
      { ...cat("add", null, "Additives", "additives"), sortOrder: 2 },
      { ...cat("eq", null, "Equipment", "equipment"), sortOrder: 1 },
      cat("fish", "eq", "Fish", "fish"),
    ]);
    expect(t.roots().map((c) => c.id)).toEqual(["eq", "add"]);
  });
});
