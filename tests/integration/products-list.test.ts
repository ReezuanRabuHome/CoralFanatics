import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@/lib/db";
import type { ProductStatus } from "@/generated/prisma/client";
import { seed } from "../../prisma/seed";
import { exportProducts } from "@/modules/catalog/product-export";
import { PRODUCT_SORTS, type ProductQuery } from "@/modules/catalog/product-query";
import { bulkProducts, listProducts } from "@/modules/catalog/products";
import { GET } from "@/app/api/products/export/route";
import { parseDayRange } from "@/modules/shared/table-query";
import { actorOf, createUser, db, headersFor, resetData, signIn, CHANGI_ROAD } from "./helpers";

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U, manager: U;
let fishId: string, equipmentId: string, additivesId: string, spsId: string;

const made = new Set<string>();
type V = { name?: string; price?: number; onHand?: number; reserved?: number; threshold?: number; archived?: boolean };
let sku = 0;
/** A counted product built straight in the database, so each test controls exactly what the list sees. */
async function mk(name: string, o: { cat?: string; status?: ProductStatus; brand?: string; photos?: number; variants?: V[]; updatedAt?: Date } = {}) {
  made.add(name);
  const p = await db.product.create({
    data: {
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      categoryId: o.cat ?? equipmentId,
      brandId: o.brand ?? null,
      inventoryModel: "QUANTITY",
      status: o.status ?? "DRAFT",
      ...(o.status === "PUBLISHED" ? { publishedAt: new Date(), firstPublishedAt: new Date() } : {}),
    },
  });
  for (const [i, v] of (o.variants ?? [{}]).entries()) {
    const variant = await db.productVariant.create({
      data: {
        productId: p.id,
        name: v.name ?? `Size ${i + 1}`,
        sku: `T-${++sku}`,
        priceCents: v.price ?? 1000,
        sortOrder: i,
        status: v.archived ? "ARCHIVED" : "ACTIVE",
      },
    });
    await db.inventoryItem.create({
      data: { outletId: CHANGI_ROAD, variantId: variant.id, onHand: v.onHand ?? 5, reserved: v.reserved ?? 0, lowStockThreshold: v.threshold ?? 0 },
    });
  }
  for (let i = 0; i < (o.photos ?? 0); i++) {
    await db.productImage.create({
      data: { productId: p.id, r2KeyBase: `test/${p.id}-${i}`, width: 10, height: 10, altText: name, sortOrder: i, isPrimary: i === 0 },
    });
  }
  if (o.updatedAt) await db.$executeRaw`UPDATE "Product" SET "updatedAt" = ${o.updatedAt} WHERE id = ${p.id}`;
  return p;
}

const list = async (q: Omit<ProductQuery, "view"> = {}, actor: U = staff) => {
  const r = await listProducts(actorOf(actor), q);
  if (!r.ok) throw new Error(r.error);
  return r;
};
/** The names of the products these tests made that match (the seeded products are left out of the comparisons). */
const names = async (q: Omit<ProductQuery, "view">) => (await list(q)).products.map((p) => p.name).filter((n) => made.has(n));

beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  manager = await createUser({ email: "manager@example.test", role: "DEVELOPER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
  fishId = (await db.category.findFirstOrThrow({ where: { parent: { slug: "fish" } } })).id;
  equipmentId = (await db.category.findFirstOrThrow({ where: { slug: "equipment", parentId: null } })).id;
  additivesId = (await db.category.findFirstOrThrow({ where: { parentId: null, slug: { in: ["additives", "water-additives"] } } })).id;
  spsId = (await db.category.findFirstOrThrow({ where: { name: "SPS" } })).id;
  made.clear();
});
afterAll(() => db.$disconnect());

describe("filters", () => {
  test("unique products are in the list, with no stock", async () => {
    const r = await list({ types: ["SPECIMEN"] });
    expect(r.products.length).toBeGreaterThan(5);
    const p = r.products[0]!;
    expect(p.type).toBe("SPECIMEN");
    expect(p.available).toBeNull();
    expect(p.stock).toBeNull();
    expect(p.topCategory).toBe("Corals");
    expect(p.subCategory).toMatch(/^(SPS|LPS|Soft corals)/);
  });

  test("status", async () => {
    const before = (await list({ types: ["QUANTITY"] })).counts;
    await mk("Draft one", { status: "DRAFT" });
    await mk("Live one", { status: "PUBLISHED" });
    await mk("Old one", { status: "ARCHIVED" });
    expect((await names({ types: ["QUANTITY"], status: ["DRAFT", "PUBLISHED"] })).sort()).toEqual(["Draft one", "Live one"]);
    expect(await names({ types: ["QUANTITY"], status: ["ARCHIVED"] })).toEqual(["Old one"]);
    const r = await list({ types: ["QUANTITY"], status: ["ARCHIVED"] });
    // Tab counts ignore the status filter itself.
    expect(r.counts).toEqual({ DRAFT: before.DRAFT + 1, PUBLISHED: before.PUBLISHED + 1, ARCHIVED: before.ARCHIVED + 1 });
  });

  test("search covers name, brand, scientific name and SKU", async () => {
    const b = await db.brand.create({ data: { name: "Red Sea", slug: "red-sea" } });
    await mk("Pump A", { brand: b.id });
    await mk("Pump B");
    expect(await names({ q: "red sea" })).toEqual(["Pump A"]);
    expect(await names({ q: "pump b" })).toEqual(["Pump B"]);
    const v = await db.productVariant.findFirstOrThrow({ where: { product: { name: "Pump B" } } });
    expect(await names({ q: v.sku.toLowerCase() })).toEqual(["Pump B"]);
    expect((await list({ q: "Acropora" })).products.map((p) => p.name)).toContain("Fox Flame Acropora");
  });

  test("category includes its children; a parent and child give no duplicates", async () => {
    const fish = await db.category.findFirstOrThrow({ where: { slug: "marine-life", parentId: null } });
    await mk("A fish", { cat: fishId });
    await mk("A pump", { cat: equipmentId });
    expect(await names({ categoryIds: [fish.id] })).toEqual(["A fish"]);
    expect(await names({ categoryIds: [fish.id, fishId] })).toEqual(["A fish"]);
    expect((await list({ categoryIds: [spsId] })).products.length).toBeGreaterThan(3);
  });

  test("type and brand", async () => {
    const b = await db.brand.create({ data: { name: "Brand X", slug: "brand-x" } });
    await mk("Branded", { brand: b.id });
    await mk("Plain");
    expect((await names({ types: ["QUANTITY"] })).sort()).toEqual(["Branded", "Plain"]);
    expect((await list({ types: ["QUANTITY"] })).products.every((p) => p.type === "QUANTITY")).toBe(true);
    expect(await names({ brandIds: [b.id] })).toEqual(["Branded"]);
    expect((await list({ brandIds: [b.id] })).products[0]!.brandName).toBe("Brand X");
  });

  test("price is the lowest active size price; archived sizes don't count", async () => {
    await mk("Cheap", { variants: [{ price: 1000 }, { price: 9000 }] });
    await mk("Mid", { variants: [{ price: 5000 }, { price: 100, archived: true }] });
    await mk("Dear", { variants: [{ price: 20000 }] });
    expect(await names({ types: ["QUANTITY"], price: { from: 4000, to: 6000 } })).toEqual(["Mid"]);
    expect(await names({ types: ["QUANTITY"], price: { to: 1000 } })).toEqual(["Cheap"]);
    expect(await names({ types: ["QUANTITY"], price: { from: 10000 } })).toEqual(["Dear"]);
    const cheap = (await list({ q: "Cheap" })).products[0]!;
    expect([cheap.lowestPriceCents, cheap.highestPriceCents, cheap.sizes]).toEqual([1000, 9000, 2]);
  });

  test("low and out follow the threshold rule", async () => {
    await mk("Plenty", { variants: [{ onHand: 10, threshold: 2 }] });
    await mk("Running low", { variants: [{ onHand: 3, reserved: 1, threshold: 2 }] }); // available 2 <= 2
    await mk("No threshold", { variants: [{ onHand: 1, threshold: 0 }] });
    await mk("Gone", { variants: [{ onHand: 0, threshold: 5 }] });
    await mk("All reserved", { variants: [{ onHand: 4, reserved: 4, threshold: 1 }] });
    await mk("One size left", { variants: [{ onHand: 0, threshold: 2 }, { onHand: 9 }] });
    await mk("Archived size out", { variants: [{ onHand: 7 }, { onHand: 0, archived: true }] });
    const q = { types: ["QUANTITY" as const] };
    expect((await names({ ...q, stock: ["low"] })).sort()).toEqual(["One size left", "Running low"]);
    expect((await names({ ...q, stock: ["out"] })).sort()).toEqual(["All reserved", "Gone"]);
    expect((await names({ ...q, stock: ["ok"] })).sort()).toEqual(["Archived size out", "No threshold", "Plenty"]);
    expect((await names({ ...q, stock: ["low", "out"] })).sort()).toEqual(["All reserved", "Gone", "One size left", "Running low"]);
    const row = (await list({ q: "Running low" })).products[0]!;
    expect([row.available, row.reserved, row.onHand, row.stock]).toEqual([2, 1, 3, "low"]);
    // Unique products have no stock, so no stock filter matches them.
    expect((await list({ stock: ["ok", "low", "out"] })).products.every((p) => p.type === "QUANTITY")).toBe(true);
  });

  test("photos=missing", async () => {
    await mk("With photo", { photos: 2 });
    await mk("Without photo");
    expect(await names({ types: ["QUANTITY"], photos: "missing" })).toEqual(["Without photo"]);
    expect((await list({ q: "With photo" })).products[0]!.photos).toBe(2);
  });

  test("updated is a range of Singapore days", async () => {
    await mk("Old", { updatedAt: new Date("2026-01-10T04:00:00Z") });
    await mk("Newer", { updatedAt: new Date("2026-03-10T04:00:00Z") });
    expect(await names({ types: ["QUANTITY"], updated: parseDayRange("2026-01-01~2026-02-01") })).toEqual(["Old"]);
    expect(await names({ types: ["QUANTITY"], updated: parseDayRange("2026-03-01~") })).toEqual(["Newer"]);
  });
});

describe("sorts", () => {
  test("every sort key orders the rows, descending reverses, ties go by name", async () => {
    const b = await db.brand.create({ data: { name: "B", slug: "b" } });
    await mk("Charlie", { cat: fishId, status: "PUBLISHED", variants: [{ price: 3000, onHand: 3 }], updatedAt: new Date("2026-01-03T00:00:00Z"), brand: b.id });
    await mk("Alpha", { cat: equipmentId, status: "DRAFT", variants: [{ price: 1000, onHand: 9 }], updatedAt: new Date("2026-01-01T00:00:00Z") });
    await mk("Bravo", { cat: additivesId, status: "ARCHIVED", variants: [{ price: 2000, onHand: 0 }], updatedAt: new Date("2026-01-02T00:00:00Z") });
    const q = { types: ["QUANTITY" as const] };
    const order = async (key: (typeof PRODUCT_SORTS)[number], dir: "asc" | "desc") => names({ ...q, sort: { key, dir } });
    expect(await order("name", "asc")).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(await order("name", "desc")).toEqual(["Charlie", "Bravo", "Alpha"]);
    expect(await order("price", "asc")).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(await order("price", "desc")).toEqual(["Charlie", "Bravo", "Alpha"]);
    expect(await order("stock", "asc")).toEqual(["Bravo", "Charlie", "Alpha"]);
    expect(await order("stock", "desc")).toEqual(["Alpha", "Charlie", "Bravo"]);
    expect(await order("status", "asc")).toEqual(["Alpha", "Charlie", "Bravo"]); // Draft, Published, Archived
    expect(await order("status", "desc")).toEqual(["Bravo", "Charlie", "Alpha"]);
    expect(await order("updated", "asc")).toEqual(["Alpha", "Bravo", "Charlie"]);
    expect(await order("updated", "desc")).toEqual(["Charlie", "Bravo", "Alpha"]);
    expect((await order("category", "asc")).length).toBe(3);
    expect(await order("category", "asc")).toEqual((await order("category", "desc")).reverse());
    const types = (await list({ sort: { key: "type", dir: "asc" } })).products.map((p) => p.type);
    expect(types).toEqual([...types].sort());
  });

  test("the default order is recently updated first", async () => {
    await mk("Older", { updatedAt: new Date("2026-01-01T00:00:00Z") });
    await mk("Newest", { updatedAt: new Date("2026-06-01T00:00:00Z") });
    const r = await names({ types: ["QUANTITY"] });
    expect(r).toEqual(["Newest", "Older"]);
  });
});

describe("bulk actions", () => {
  test("bulk publish skips products without photos and says why", async () => {
    const ok1 = await mk("Has photo", { photos: 1 });
    const noPhoto = await mk("No photo", {});
    const noSize = await mk("No size", { photos: 1, variants: [{ archived: true }] });
    const live = await mk("Already live", { photos: 1, status: "PUBLISHED" });
    const old = await mk("Shelved", { photos: 1, status: "ARCHIVED" });
    const r = await bulkProducts(actorOf(manager), { ids: [ok1.id, noPhoto.id, noSize.id, live.id, old.id], action: "publish" });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([ok1.id]);
    expect(r.skipped).toEqual([
      { id: noPhoto.id, name: "No photo", reason: "No photo" },
      { id: noSize.id, name: "No size", reason: "No active size" },
      { id: live.id, name: "Already live", reason: "Already published" },
      { id: old.id, name: "Shelved", reason: "Archived" },
    ]);
    expect((await db.product.findUniqueOrThrow({ where: { id: ok1.id } })).status).toBe("PUBLISHED");
    expect((await db.product.findUniqueOrThrow({ where: { id: ok1.id } })).firstPublishedAt).not.toBeNull();
    expect((await db.product.findUniqueOrThrow({ where: { id: noPhoto.id } })).status).toBe("DRAFT");
    // One audit row for the changed product, none for the skipped.
    const rows = await db.auditLog.findMany({ where: { entityType: "product", action: "product.published" } });
    expect(rows.map((a) => a.entityId)).toEqual([ok1.id]);
  });

  test("unpublish, archive and restore use the single-product rules", async () => {
    const a = await mk("A", { photos: 1, status: "PUBLISHED" });
    const b = await mk("B", { status: "DRAFT" });
    let r = await bulkProducts(actorOf(manager), { ids: [a.id, b.id], action: "unpublish" });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([a.id]);
    expect(r.skipped).toEqual([{ id: b.id, name: "B", reason: "This product isn't published." }]);
    r = await bulkProducts(actorOf(manager), { ids: [a.id, b.id], action: "archive" });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed.sort()).toEqual([a.id, b.id].sort());
    r = await bulkProducts(actorOf(manager), { ids: [a.id, b.id], action: "restore" });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed.sort()).toEqual([a.id, b.id].sort());
    expect((await db.product.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("DRAFT");
  });

  test("a product that vanished is skipped, the rest still change", async () => {
    const a = await mk("Real", { photos: 1 });
    const r = await bulkProducts(actorOf(manager), { ids: ["nope0000000000000000", a.id], action: "publish" });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([a.id]);
    expect(r.skipped).toEqual([{ id: "nope0000000000000000", name: "(removed)", reason: "That product no longer exists." }]);
  });

  test("bulk actions need the action's permission for the whole selection", async () => {
    const a = await mk("A", { photos: 1 });
    const b = await mk("B", { photos: 1, status: "PUBLISHED" });
    // The seed lets Staff publish; the Owner can switch that off.
    await db.setting.update({ where: { key: "staffPermissions" }, data: { value: { viewRevenue: false, publish: false, changePrices: false } } });
    const publish = await bulkProducts(actorOf(staff), { ids: [a.id, b.id], action: "publish" });
    expect(publish).toEqual({ ok: false, error: "You don't have permission to publish." });
    const archive = await bulkProducts(actorOf(staff), { ids: [a.id, b.id], action: "archive" });
    expect(archive).toEqual({ ok: false, error: "You don't have permission to archive." });
    expect((await db.product.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("DRAFT");
    expect((await db.product.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("PUBLISHED");
    expect(await db.auditLog.count({ where: { entityType: "product", entityId: { in: [a.id, b.id] } } })).toBe(0);
    // Staff can move (catalog.edit).
    const move = await bulkProducts(actorOf(staff), { ids: [a.id], action: "move", categoryId: fishId });
    expect(move.ok).toBe(true);
  });

  test("the selection is checked: 1 to 200 ids, a move needs a category", async () => {
    expect((await bulkProducts(actorOf(owner), { ids: [], action: "publish" })).ok).toBe(false);
    expect((await bulkProducts(actorOf(owner), { ids: Array.from({ length: 201 }, (_, i) => `id${i}`), action: "publish" })).ok).toBe(false);
    const a = await mk("A");
    expect(await bulkProducts(actorOf(owner), { ids: [a.id], action: "move" })).toEqual({ ok: false, error: "Choose a category." });
    expect((await bulkProducts(actorOf(owner), { ids: [a.id], action: "nuke" })).ok).toBe(false);
  });

  test("bulk move changes the category and follows the single-product rules", async () => {
    const a = await mk("A", { cat: equipmentId });
    const same = await mk("Same", { cat: fishId });
    const r = await bulkProducts(actorOf(manager), { ids: [a.id, same.id], action: "move", categoryId: fishId });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([a.id]);
    expect(r.skipped).toEqual([{ id: same.id, name: "Same", reason: "Already in that category" }]);
    const moved = await db.product.findUniqueOrThrow({ where: { id: a.id } });
    expect(moved.categoryId).toBe(fishId);
    expect(moved.isLivestock).toBe(true); // a fish category is livestock
    const log = await db.auditLog.findFirstOrThrow({ where: { entityId: a.id, action: "product.moved" } });
    expect(log.before).toMatchObject({ categoryId: equipmentId });
    expect(log.after).toMatchObject({ categoryId: fishId });
    // Not into the Corals tree.
    const b = await mk("B");
    const toCorals = await bulkProducts(actorOf(manager), { ids: [b.id], action: "move", categoryId: spsId });
    if (!toCorals.ok) throw new Error(toCorals.error);
    expect(toCorals.skipped[0]!.reason).toBe("Corals are listed as unique pieces on the Livestock page.");
  });

  test("bulk move refuses unique products to non-livestock categories", async () => {
    const coral = await db.product.findFirstOrThrow({ where: { inventoryModel: "SPECIMEN" } });
    const counted = await mk("Counted", { cat: fishId });
    const r = await bulkProducts(actorOf(manager), { ids: [coral.id, counted.id], action: "move", categoryId: equipmentId });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([counted.id]);
    expect(r.skipped).toEqual([{ id: coral.id, name: coral.name, reason: "Unique products can't move to a non-livestock category" }]);
    expect((await db.product.findUniqueOrThrow({ where: { id: coral.id } })).categoryId).toBe(coral.categoryId);
  });

  test("bulk move of a livestock product to a non-livestock category clears its care data, as a single edit does", async () => {
    const fish = await mk("Care fish", { cat: fishId });
    await db.product.update({ where: { id: fish.id }, data: { isLivestock: true, careProfile: { lighting: "MODERATE", reefSafe: true } } });
    const r = await bulkProducts(actorOf(manager), { ids: [fish.id], action: "move", categoryId: equipmentId });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([fish.id]);
    const after = await db.product.findUniqueOrThrow({ where: { id: fish.id } });
    expect(after.isLivestock).toBe(false);
    expect(after.careProfile).toBeNull();
  });

  test("an unexpected error on one product skips it; the others are still changed", async () => {
    const [a, b, c] = [await mk("A", { photos: 1 }), await mk("B", { photos: 1 }), await mk("C", { photos: 1 })];
    const real = prisma.$transaction.bind(prisma) as (...args: unknown[]) => Promise<unknown>;
    let calls = 0;
    const spy = vi
      .spyOn(prisma, "$transaction")
      .mockImplementation(((...args: unknown[]) => (++calls === 2 ? Promise.reject(new Error("boom")) : real(...args))) as never);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const r = await bulkProducts(actorOf(manager), { ids: [a.id, b.id, c.id], action: "publish" });
      if (!r.ok) throw new Error(r.error);
      expect(r.changed).toEqual([a.id, c.id]);
      expect(r.skipped).toEqual([{ id: b.id, name: "B", reason: "Couldn't change it. Try again." }]);
    } finally {
      spy.mockRestore();
      quiet.mockRestore();
    }
    expect((await db.product.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("DRAFT");
  });

  test("unique products are left to their own pages for publishing", async () => {
    const coral = await db.product.findFirstOrThrow({ where: { inventoryModel: "SPECIMEN" } });
    const r = await bulkProducts(actorOf(manager), { ids: [coral.id], action: "unpublish" });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([]);
    expect(r.skipped[0]!.reason).toBe("This species is sold as unique pieces; manage it on the Livestock and Species pages.");
  });

  test("a coral species can't be moved into Fish (bulk move)", async () => {
    await db.category.update({ where: { id: (await db.category.findFirstOrThrow({ where: { slug: "fish" } })).id }, data: { specimenCode: "FSH" } });
    const coral = await db.product.findFirstOrThrow({ where: { inventoryModel: "SPECIMEN" } });
    const r = await bulkProducts(actorOf(manager), { ids: [coral.id], action: "move", categoryId: fishId });
    if (!r.ok) throw new Error(r.error);
    expect(r.changed).toEqual([]);
    expect(r.skipped[0]!.reason).toBe("Corals move between the Corals categories only.");
  });
});

describe("export", () => {
  const HEADERS = [
    "Name",
    "Category",
    "Sub-category",
    "Brand",
    "Type",
    "Status",
    "Lowest price",
    "Highest price",
    "Sizes",
    "Available",
    "Reserved",
    "On hand",
    "Low/out",
    "Photos",
    "Updated",
  ];
  async function sheetOf(q: Omit<ProductQuery, "view">) {
    const r = await exportProducts(actorOf(staff), q);
    if (!r.ok) throw new Error(r.error);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.file as unknown as ArrayBuffer);
    return { r, ws: wb.worksheets[0]!, about: wb.getWorksheet("About this export")! };
  }

  test("the export matches the list", async () => {
    const b = await db.brand.create({ data: { name: "Brand X", slug: "brand-x" } });
    await mk("Low one", {
      cat: fishId,
      brand: b.id,
      status: "PUBLISHED",
      photos: 2,
      variants: [
        { price: 1500, onHand: 3, reserved: 1, threshold: 2 },
        { price: 2500, onHand: 4 },
      ],
    });
    await mk("Out one", { cat: fishId, variants: [{ onHand: 0 }] });
    await mk("Fine one", { cat: equipmentId, variants: [{ onHand: 20 }] });
    const q: Omit<ProductQuery, "view"> = { sort: { key: "name", dir: "asc" }, status: ["DRAFT", "PUBLISHED"] };
    const listed = await list(q);
    const { ws, r, about } = await sheetOf(q);
    expect(ws.getRow(1).values).toEqual([undefined, ...HEADERS]);
    expect(ws.getColumn(1).values.slice(2)).toEqual(listed.products.map((p) => p.name));
    expect(r.rows).toBe(listed.products.length);
    const row = (name: string) => {
      for (let i = 2; i <= ws.rowCount; i++) if (ws.getRow(i).getCell(1).value === name) return ws.getRow(i);
      throw new Error(`${name} not in sheet`);
    };
    const low = row("Low one");
    expect(low.getCell(2).value).toBe("Marine life");
    expect(low.getCell(3).value).toBe("Fish › " + (await db.category.findUniqueOrThrow({ where: { id: fishId } })).name);
    expect(low.getCell(4).value).toBe("Brand X");
    expect(low.getCell(5).value).toBe("Counted");
    expect(low.getCell(6).value).toBe("Published");
    expect(low.getCell(7).value).toBe(15);
    expect(low.getCell(8).value).toBe(25);
    expect([low.getCell(9).value, low.getCell(10).value, low.getCell(11).value, low.getCell(12).value]).toEqual([2, 6, 1, 7]);
    expect(low.getCell(13).value).toBe("Low");
    expect(low.getCell(14).value).toBe(2);
    expect(row("Out one").getCell(13).value).toBe("Out");
    expect(row("Fine one").getCell(13).value ?? "").toBe("");
    const unique = row(listed.products.find((p) => p.type === "SPECIMEN")!.name);
    expect(unique.getCell(5).value).toBe("Unique");
    expect(unique.getCell(10).value).toBeNull();
    const aboutText = JSON.stringify(about.getSheetValues());
    expect(aboutText).toContain("Sam Staff");
    expect(aboutText).toContain("Status: Draft, Published");
  });

  test("the export says how many archived sizes still have stock, and only when there are some", async () => {
    await mk("Plain one", { variants: [{ onHand: 3 }] });
    expect(JSON.stringify((await sheetOf({})).about.getSheetValues())).not.toContain("Archived sizes with stock");
    await mk("Old sizes", {
      variants: [
        { name: "Live", onHand: 3 },
        { name: "Old A", onHand: 2, archived: true },
        { name: "Old B", onHand: 0, reserved: 0, archived: true },
        { name: "Old C", onHand: 1, archived: true },
      ],
    });
    const { about } = await sheetOf({});
    expect(JSON.stringify(about.getSheetValues())).toContain("Archived sizes with stock");
    const row = (about.getSheetValues() as unknown[][]).find((r) => r && r[1] === "Archived sizes with stock");
    expect(row![2]).toBe(2);
    // The list still sells from the active size only.
    expect((await list()).products.find((p) => p.name === "Old sizes")).toMatchObject({ sizes: 1, onHand: 3, archivedWithStock: 2 });
  });

  test("a filtered export has exactly the filtered rows, and is audited", async () => {
    await mk("Low one", { variants: [{ onHand: 1, threshold: 3 }] });
    await mk("Fine one", { variants: [{ onHand: 30 }] });
    const q: Omit<ProductQuery, "view"> = { stock: ["low"], types: ["QUANTITY"] };
    const { ws, r } = await sheetOf(q);
    const shown = (await list(q)).products.map((p) => p.name);
    expect(shown).toContain("Low one");
    expect(shown).not.toContain("Fine one");
    expect(ws.getColumn(1).values.slice(2)).toEqual(shown);
    const a = await db.auditLog.findFirstOrThrow({ where: { action: "product.exported" } });
    expect(a.after).toMatchObject({ rows: shown.length });
    expect(r.filename).toMatch(/^coral-fanatics-products-\d{4}-\d{2}-\d{2}\.xlsx$/);
  });

  test("the route serves the file for a signed-in user and 404s otherwise", async () => {
    await mk("Low one", { variants: [{ onHand: 1, threshold: 3 }] });
    const s = await signIn("staff@example.test");
    const res = await GET(new Request("http://localhost/api/products/export?stock=low&type=QUANTITY", { headers: headersFor(s.cookie) }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="coral-fanatics-products-/);
    const anon = await GET(new Request("http://localhost/api/products/export"));
    expect(anon.status).toBe(404);
  });
});
