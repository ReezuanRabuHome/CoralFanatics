import { readFileSync } from "node:fs";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { seed } from "../../prisma/seed";
import { products as sampleProducts, specimens as sampleSpecimens } from "../../prisma/seed-data";
import { mediaStorage } from "@/modules/media/storage";
import { coralSiblings, getCoral, listCoralTypes, listCorals, moreCorals, newCorals } from "@/modules/storefront/corals";
import { featuredProduct, getProduct, listProducts } from "@/modules/storefront/products";
import { db, resetData } from "./helpers";

const dbCode = (code: string) => code.replace("CF-MUS-", "CF-SFT-");

beforeEach(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

describe("storefront data", () => {
  test("draft, unavailable and archived-species corals are not visible", async () => {
    await db.specimen.update({ where: { code: "CF-SPS-0146" }, data: { status: "DRAFT" } });
    await db.specimen.update({ where: { code: "CF-SPS-0145" }, data: { status: "UNAVAILABLE", unavailableReason: "QUARANTINE" } });
    await db.product.update({ where: { slug: "pink-birdsnest" }, data: { status: "ARCHIVED" } }); // CF-SPS-0133
    const hidden = ["CF-SPS-0146", "CF-SPS-0145", "CF-SPS-0133"];

    const listed = (await listCorals("sps")).map((c) => c.code);
    for (const code of hidden) {
      expect(listed).not.toContain(code);
      expect(await getCoral(code), code).toBeNull();
    }
    expect((await newCorals()).map((c) => c.code)).not.toContain("CF-SPS-0146");
    expect((await moreCorals("sps", "CF-SPS-0142")).map((c) => c.code)).not.toContain("CF-SPS-0145");
    // Reserved and sold corals stay visible (sold ones show behind "Show sold").
    expect(listed).toEqual(expect.arrayContaining(["CF-SPS-0144", "CF-SPS-0139", "CF-SPS-0131"]));
    expect((await getCoral("cf-sps-0139"))?.status).toBe("RESERVED");
    expect((await getCoral("CF-SPS-0131"))?.status).toBe("SOLD");
    // An unknown or malformed code is simply not found.
    expect(await getCoral("CF-SPS-9999")).toBeNull();
    expect(await getCoral("'; drop table x; --")).toBeNull();
  });

  test("only published products with an active size are visible", async () => {
    await db.product.update({ where: { slug: "royal-gramma" }, data: { status: "DRAFT" } });
    await db.product.update({ where: { slug: "yellow-tang" }, data: { status: "ARCHIVED" } });
    const wrasse = await db.product.findUniqueOrThrow({ where: { slug: "six-line-wrasse" } });
    await db.productVariant.updateMany({ where: { productId: wrasse.id }, data: { status: "ARCHIVED" } });
    await db.productVariant.update({ where: { sku: "ocellaris-clownfish-oc-s" }, data: { status: "ARCHIVED" } });

    expect((await listProducts("fish")).map((p) => p.slug)).toEqual(["regal-blue-tang", "yellow-watchman-goby", "ocellaris-clownfish"]);
    for (const slug of ["royal-gramma", "yellow-tang", "six-line-wrasse"]) expect(await getProduct("fish", slug), slug).toBeNull();
    // Only the active size is offered.
    expect((await getProduct("fish", "ocellaris-clownfish"))?.variants.map((v) => v.name)).toEqual(["Medium ~5 cm"]);
    // A product opens only under its own section.
    expect(await getProduct("equipment", "regal-blue-tang")).toBeNull();
    // Species of unique corals aren't counted products.
    expect(await getProduct("fish", "lime-acropora")).toBeNull();
  });

  test("seeded sample corals have their real shop photos", async () => {
    const withPhoto = sampleSpecimens.filter((s) => s.photo);
    expect(withPhoto.length).toBe(6);
    for (const s of withPhoto) {
      const c = (await getCoral(dbCode(s.code)))!;
      expect(c.photo, s.code).toMatchObject({ alt: `${s.species} ${dbCode(s.code)}` });
      const source = await sharp(readFileSync(`public${s.photo}`)).metadata();
      expect([c.photo!.width, c.photo!.height]).toEqual([source.width, source.height]);
      expect(await mediaStorage().get(`${c.photo!.keyBase}/400.webp`), `${s.code} 400.webp`).not.toBeNull();
      expect(await mediaStorage().get(`${c.photo!.keyBase}/400.jpg`), `${s.code} 400.jpg`).not.toBeNull();
    }
    // Pieces without a shop photo have none (never a stand-in).
    expect((await getCoral("CF-SPS-0142"))?.photo).toBeUndefined();
    for (const p of sampleProducts.filter((x) => x.photo)) {
      const v = (await getProduct(p.section, p.slug))!;
      expect(v.photo?.keyBase, p.slug).toMatch(/^seed\//);
      expect(v.representativePhoto, p.slug).toBe(Boolean(p.representativePhoto));
    }
    // Each source file is processed once and shared by everything that shows it.
    const keys = await db.productImage.findMany({ select: { r2KeyBase: true } });
    const files = new Set([...sampleSpecimens, ...sampleProducts].map((x) => x.photo).filter(Boolean));
    expect(new Set(keys.map((k) => k.r2KeyBase)).size).toBe(files.size);
  });

  test("the shop sees the sample data: days listed, newest first, words and prices", async () => {
    const sps = await listCorals("sps");
    const sample = sampleSpecimens.filter((s) => s.type === "sps");
    expect(sps.map((c) => c.code).sort()).toEqual(sample.map((s) => s.code).sort());
    for (const c of sps) {
      const s = sample.find((x) => x.code === c.code)!;
      expect([c.listedDaysAgo, c.priceCents, c.status, c.species, c.scientificName, c.subType, c.sizeNote, c.notes, c.care, c.colours]).toEqual([
        s.listedDaysAgo,
        s.priceCents,
        s.status,
        s.species,
        s.scientificName,
        s.subType,
        `${s.sizeCm} cm`,
        s.notes,
        s.care,
        s.colours,
      ]);
    }
    // Newest first; pieces listed on the same day keep the sample's order.
    const days = sps.map((c) => c.listedDaysAgo);
    expect(days).toEqual([...days].sort((a, b) => a - b));
    expect(sps.slice(0, 4).map((c) => c.code)).toEqual(["CF-SPS-0146", "CF-SPS-0145", "CF-SPS-0142", "CF-SPS-0143"]);
    // Mushrooms are a type under Soft corals.
    const soft = await listCorals("soft-corals");
    expect(new Set(soft.map((c) => [c.type, c.typeLabel, c.subType].join("|")))).toEqual(new Set(["soft-corals|Soft corals|Mushrooms"]));
    expect(await listCorals("mushrooms")).toEqual([]);

    expect((await listCoralTypes()).map((t) => [t.slug, t.code, t.title, t.available])).toEqual([
      ["sps", "SPS", "SPS corals", sample.filter((s) => s.status === "AVAILABLE").length],
      ["lps", "LPS", "LPS corals", sampleSpecimens.filter((s) => s.type === "lps" && s.status === "AVAILABLE").length],
      ["soft-corals", "SFT", "Soft corals", sampleSpecimens.filter((s) => s.type === "mushrooms" && s.status === "AVAILABLE").length],
    ]);

    // Siblings: other available pieces of the same species. More: the same type, other species.
    expect((await coralSiblings("CF-SPS-0142")).map((c) => c.code)).toEqual(["CF-SPS-0143"]);
    const more = await moreCorals("sps", "CF-SPS-0142");
    expect(more.length).toBe(8);
    expect(more.every((c) => c.type === "sps" && c.speciesSlug !== "fox-flame-acropora" && c.status === "AVAILABLE")).toBe(true);
    // New arrivals: available and reserved corals, newest first.
    expect((await newCorals()).every((c) => c.status === "AVAILABLE" || c.status === "RESERVED")).toBe(true);
    expect((await newCorals({ availableOnly: true, withPhoto: true, take: 1 })).map((c) => c.code)).toEqual(["CF-SPS-0146"]);
  });

  test("sizes carry their own low-stock number; livestock facts and dry-goods specs stay separate", async () => {
    await db.inventoryItem.updateMany({ where: { variant: { sku: "regal-blue-tang-rbt-s" } }, data: { lowStockThreshold: 5 } });
    const tang = (await getProduct("fish", "regal-blue-tang"))!;
    expect(tang.variants.map((v) => [v.name, v.priceCents, v.stock, v.lowStockThreshold])).toEqual([
      ["Small ~5 cm", 6800, 6, 5],
      ["Medium ~8 cm", 9800, 3, 2],
    ]);
    expect(tang.specs).toEqual(sampleProducts.find((p) => p.slug === "regal-blue-tang")!.facts);
    expect([tang.section, tang.subCategory, tang.isLivestock, tang.scientificName]).toEqual(["fish", "Tangs", true, "Paracanthurus hepatus"]);

    const salt = (await getProduct("equipment", "reef-salt-mix"))!;
    const sampleSalt = sampleProducts.find((p) => p.slug === "reef-salt-mix")!;
    expect([salt.brand, salt.description, salt.highlights, salt.specs]).toEqual([
      sampleSalt.brand,
      sampleSalt.description,
      sampleSalt.highlights,
      sampleSalt.specs,
    ]);

    // The stock shown is what can still be bought: on hand less what checkouts hold.
    await db.inventoryItem.updateMany({ where: { variant: { sku: "regal-blue-tang-rbt-m" } }, data: { reserved: 2 } });
    expect((await getProduct("fish", "regal-blue-tang"))!.variants[1]!.stock).toBe(1);

    // Listings keep the sample's order (all seeded products were listed the same day).
    for (const section of ["fish", "invertebrates", "equipment", "additives"] as const) {
      expect(
        (await listProducts(section)).map((p) => p.slug),
        section,
      ).toEqual(sampleProducts.filter((p) => p.section === section).map((p) => p.slug));
    }
  });

  test("a hidden category is left out of listings, but its products still open by direct link", async () => {
    await db.category.updateMany({ where: { slug: "tangs" }, data: { status: "HIDDEN" } });
    await db.category.updateMany({ where: { slug: "acropora" }, data: { status: "HIDDEN" } });
    expect((await listProducts("fish")).map((p) => p.slug)).not.toContain("regal-blue-tang");
    expect((await getProduct("fish", "regal-blue-tang"))?.name).toBe("Regal Blue Tang");
    expect((await listCorals("sps")).some((c) => c.subType === "Acropora")).toBe(false);
    expect((await getCoral("CF-SPS-0146"))?.code).toBe("CF-SPS-0146");

    await db.category.updateMany({ where: { specimenCode: "LPS" }, data: { status: "HIDDEN" } });
    expect((await listCoralTypes()).map((t) => t.slug)).toEqual(["sps", "soft-corals"]);
  });

  test("the featured product is one marked featured with a photo, else the newest dry good with a photo", async () => {
    expect((await featuredProduct())?.slug).toBe("nyos-quantum-protein-skimmer");
    await db.product.update({ where: { slug: "regal-blue-tang" }, data: { featured: true } });
    await db.product.update({ where: { slug: "reef-salt-mix" }, data: { featured: true } }); // no photo
    expect((await featuredProduct())?.slug).toBe("regal-blue-tang");
  });
});
