import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const MEDIA = mkdtempSync(join(tmpdir(), "cf-products-"));
process.env.MEDIA_DIR = MEDIA;

const { seed } = await import("../../prisma/seed");
const svc = await import("@/modules/catalog/products");
const { createUploadSlot, receiveUpload } = await import("@/modules/media/uploads");
const inv = await import("@/modules/inventory/service");
const { LocalStorage } = await import("@/modules/media/local-storage");
const { actorOf, createUser, db, resetData } = await import("./helpers");

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;
let PHOTO: Buffer;
let fishId: string;
let equipmentId: string;

async function upload(u: U): Promise<string> {
  const s = await createUploadSlot(actorOf(u), { contentType: "image/jpeg", size: PHOTO.length });
  if (!s.ok) throw new Error(s.error);
  const r = await receiveUpload(actorOf(u), s.uploadUrl.split("/").pop()!, PHOTO, "image/jpeg");
  if (!r.ok) throw new Error(r.error);
  return r.uploadId;
}
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};
const fail = <T extends { ok: boolean }>(r: T) => (r.ok ? "(it succeeded)" : (r as unknown as { error: string }).error);

const base = () => ({
  categoryId: equipmentId,
  name: "Test Pump",
  isLivestock: false,
  inventoryModel: "QUANTITY" as const,
  collectionOnly: false,
  highlights: [],
  specs: [],
  uploadIds: [] as string[],
  variants: [
    { name: "Small", priceCents: 1500, lowStockThreshold: 2, openingStock: 5 },
    { name: "Large", priceCents: 2500, lowStockThreshold: 0, openingStock: 8 },
  ],
});
/** The product as the editor would send it back, with changes. */
async function inputOf(u: U, id: string, changes: Record<string, unknown> = {}) {
  const g = ok(await svc.getProduct(actorOf(u), id));
  const p = g.product;
  return {
    id,
    categoryId: p.categoryId,
    name: p.name,
    brandId: p.brandId,
    isLivestock: p.isLivestock,
    maxPerOrder: p.maxPerOrder,
    collectionOnly: p.collectionOnly,
    careProfile: p.careProfile,
    description: p.description,
    highlights: p.highlights,
    specs: p.specs,
    variants: g.variants.map((v) => ({
      id: v.id,
      name: v.name,
      sku: v.sku,
      priceCents: v.priceCents,
      compareAtPriceCents: v.compareAtPriceCents,
      lowStockThreshold: v.lowStockThreshold,
      archived: v.archived,
    })),
    ...changes,
  };
}
const audits = (id: string) => db.auditLog.findMany({ where: { entityType: "product", entityId: id }, orderBy: { createdAt: "asc" } });

beforeAll(async () => {
  PHOTO = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: "#3366aa" } })
    .jpeg()
    .toBuffer();
});
beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
  fishId = (await db.category.findFirstOrThrow({ where: { parent: { slug: "fish" } } })).id;
  equipmentId = (await db.category.findFirstOrThrow({ where: { slug: "equipment", parentId: null } })).id;
});
afterAll(async () => {
  rmSync(MEDIA, { recursive: true, force: true });
  await db.$disconnect();
});

describe("products", () => {
  test("a product with two sizes and opening stock creates variants, stock and one movement each", async () => {
    const { id } = ok(await svc.createProduct(actorOf(staff), base()));
    const p = await db.product.findUniqueOrThrow({ where: { id }, include: { variants: { include: { inventoryItem: true }, orderBy: { sortOrder: "asc" } } } });
    expect(p.status).toBe("DRAFT");
    expect(p.firstPublishedAt).toBeNull();
    expect(p.slug).toBe("test-pump");
    expect(p.variants.map((v) => [v.name, v.sku, v.inventoryItem?.onHand, v.inventoryItem?.lowStockThreshold])).toEqual([
      ["Small", "TES-PUM-SMA", 5, 2],
      ["Large", "TES-PUM-LAR", 8, 0],
    ]);
    const moves = await db.inventoryMovement.findMany({
      where: { inventoryItemId: { in: p.variants.map((v) => v.inventoryItem!.id) } },
      orderBy: { quantityDelta: "asc" },
    });
    expect(moves.map((m) => [m.type, m.reason, m.quantityDelta, m.onHandAfter, m.userId])).toEqual([
      ["RECEIVED", "Opening stock", 5, 5, staff.id],
      ["RECEIVED", "Opening stock", 8, 8, staff.id],
    ]);
    // No opening stock: still an inventory item at 0, and no movement.
    const z = ok(await svc.createProduct(actorOf(staff), { ...base(), name: "Zero", variants: [{ name: "One", priceCents: 100, lowStockThreshold: 0 }] }));
    const item = await db.inventoryItem.findFirstOrThrow({ where: { variant: { productId: z.id } } });
    expect(item.onHand).toBe(0);
    expect(await db.inventoryMovement.count({ where: { inventoryItemId: item.id } })).toBe(0);
  });

  test("corals can't be created here, and livestock defaults from the category", async () => {
    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps" } });
    expect(fail(await svc.createProduct(actorOf(staff), { ...base(), categoryId: sps.id }))).toBe("Corals are listed as unique pieces on the Livestock page.");
    const { isLivestock: _drop, ...noFlag } = base();
    void _drop;
    const r = ok(await svc.createProduct(actorOf(staff), { ...noFlag, categoryId: fishId }));
    expect((await db.product.findUniqueOrThrow({ where: { id: r.id } })).isLivestock).toBe(true);
  });

  test("a size with history is archived, not deleted", async () => {
    const { id } = ok(
      await svc.createProduct(actorOf(staff), { ...base(), variants: [...base().variants, { name: "Empty", priceCents: 900, lowStockThreshold: 0 }] }),
    );
    const input = await inputOf(staff, id);
    const [small, large, empty] = input.variants;
    const r = ok(await svc.updateProduct(actorOf(staff), { ...input, variants: [large!] }));
    expect(r.notes).toEqual(["This size has history, so it is archived instead."]);
    expect((await db.productVariant.findUniqueOrThrow({ where: { id: small!.id } })).status).toBe("ARCHIVED");
    expect((await db.productVariant.findUniqueOrThrow({ where: { id: large!.id } })).status).toBe("ACTIVE");
    expect(await db.productVariant.findUnique({ where: { id: empty!.id } })).toBeNull();
    expect(await db.inventoryItem.count({ where: { variantId: empty!.id } })).toBe(0);
    // The archived size's history is still there.
    expect(await db.inventoryMovement.count({ where: { inventoryItem: { variantId: small!.id } } })).toBe(1);
  });

  test("an SKU in use can't change", async () => {
    const { id } = ok(
      await svc.createProduct(actorOf(staff), {
        ...base(),
        variants: [
          { name: "Stocked", priceCents: 100, lowStockThreshold: 0, openingStock: 2 },
          { name: "Fresh", priceCents: 100, lowStockThreshold: 0 },
        ],
      }),
    );
    const input = await inputOf(staff, id);
    const [stocked, fresh] = input.variants;
    expect(fail(await svc.updateProduct(actorOf(staff), { ...input, variants: [{ ...stocked!, sku: "NEW-1" }, fresh!] }))).toBe(
      "This SKU is in use and can't change.",
    );
    ok(await svc.updateProduct(actorOf(staff), { ...input, variants: [stocked!, { ...fresh!, sku: "new-2" }] }));
    expect((await db.productVariant.findUniqueOrThrow({ where: { id: fresh!.id } })).sku).toBe("NEW-2");
    expect(
      fail(
        await svc.updateProduct(actorOf(staff), {
          ...input,
          variants: [stocked!, { ...fresh!, sku: "NEW-2" }, { name: "Third", sku: "new-2", priceCents: 1, lowStockThreshold: 0 }],
        }),
      ),
    ).toBe("That SKU is already used.");
  });

  test("a photo's row goes even when photo storage can't delete its files (R2 review minor 4)", async () => {
    const { id } = ok(await svc.createProduct(actorOf(owner), { ...base(), uploadIds: [await upload(owner), await upload(owner)] }));
    const [first] = await db.productImage.findMany({ where: { productId: id }, orderBy: { sortOrder: "asc" } });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = vi.spyOn(LocalStorage.prototype, "delete").mockRejectedValue(new Error("Photo storage DELETE failed with status 503"));
    try {
      expect(await svc.deleteProductPhoto(actorOf(owner), { imageId: first!.id })).toEqual({ ok: true });
      expect(await db.productImage.count({ where: { productId: id } })).toBe(1);
      expect(errors.mock.calls.map((c) => c.join(" ")).join("\n")).toContain(`[media] couldn't delete ${first!.r2KeyBase}`);
    } finally {
      down.mockRestore();
      errors.mockRestore();
    }
  });

  test("staff can change prices until first publish, not after", async () => {
    const photo = await upload(staff);
    const { id } = ok(await svc.createProduct(actorOf(staff), { ...base(), uploadIds: [photo] }));
    let input = await inputOf(staff, id);
    ok(await svc.updateProduct(actorOf(staff), { ...input, variants: input.variants.map((v) => ({ ...v, priceCents: 1600 })) }));
    // Security review L4: the first publish puts the prices on the shop, so it needs "Change prices" (off for Staff by
    // default). Staff prepare the draft; the Owner publishes it; after that Staff may take it off and put it back.
    const FIRST_PUBLISH = "Ask the Owner to publish this: a first publish puts its price on the shop, and you can't set prices.";
    expect(fail(await svc.publishProduct(actorOf(staff), { id }))).toBe(FIRST_PUBLISH);
    expect(ok(await svc.bulkProducts(actorOf(staff), { ids: [id], action: "publish" })).skipped).toEqual([
      { id, name: "Test Pump", reason: "Needs the Owner (prices)" },
    ]);
    expect((await db.product.findUniqueOrThrow({ where: { id } })).status).toBe("DRAFT");
    ok(await svc.publishProduct(actorOf(owner), { id }));
    ok(await svc.unpublishProduct(actorOf(staff), { id }));
    ok(await svc.publishProduct(actorOf(staff), { id }));
    input = await inputOf(staff, id);
    expect(fail(await svc.updateProduct(actorOf(staff), { ...input, variants: input.variants.map((v) => ({ ...v, priceCents: 1700 })) }))).toBe(
      "Ask the Owner to change prices.",
    );
    expect(fail(await svc.updateProduct(actorOf(staff), { ...input, variants: input.variants.map((v) => ({ ...v, compareAtPriceCents: 3000 })) }))).toBe(
      "Ask the Owner to change prices.",
    );
    // Other fields are fine for staff, and the Owner can change prices.
    ok(await svc.updateProduct(actorOf(staff), { ...input, name: "Test Pump II" }));
    ok(await svc.updateProduct(actorOf(owner), { ...input, name: "Test Pump II", variants: input.variants.map((v) => ({ ...v, priceCents: 1700 })) }));
    expect((await db.productVariant.findFirstOrThrow({ where: { productId: id }, orderBy: { sortOrder: "asc" } })).priceCents).toBe(1700);
  });

  test("opening stock is refused on an archived product and on an archived new size", async () => {
    const { id } = ok(await svc.createProduct(actorOf(owner), base()));
    // A new size created archived can't start with stock.
    const input = await inputOf(owner, id);
    const withNew = (extra: Record<string, unknown>) => ({
      ...input,
      variants: [...input.variants, { name: "Huge", priceCents: 4000, lowStockThreshold: 0, ...extra }],
    });
    expect(fail(await svc.updateProduct(actorOf(owner), withNew({ openingStock: 3, archived: true })))).toBe("An archived size can't start with stock.");
    expect(
      fail(
        await svc.createProduct(actorOf(owner), {
          ...base(),
          name: "Archived start",
          variants: [{ name: "One", priceCents: 100, lowStockThreshold: 0, openingStock: 2, archived: true }],
        }),
      ),
    ).toBe("An archived size can't start with stock.");
    expect(await db.productVariant.count({ where: { productId: id } })).toBe(2);
    // A new size on an archived product can't start with stock either, but can start empty.
    ok(await svc.archiveProduct(actorOf(owner), { id }));
    const again = await inputOf(owner, id);
    const added = { ...again, variants: [...again.variants, { name: "Huge", priceCents: 4000, lowStockThreshold: 0, openingStock: 3 }] };
    expect(fail(await svc.updateProduct(actorOf(owner), added))).toBe("This product is archived. Restore it before adding stock.");
    expect(await db.productVariant.count({ where: { productId: id } })).toBe(2);
    ok(
      await svc.updateProduct(actorOf(owner), {
        ...again,
        variants: [...again.variants, { name: "Huge", priceCents: 4000, lowStockThreshold: 0, openingStock: 0 }],
      }),
    );
    expect(await db.productVariant.count({ where: { productId: id } })).toBe(3);
  });

  test("publishing needs a photo and an active size", async () => {
    const { id } = ok(await svc.createProduct(actorOf(owner), base()));
    expect(fail(await svc.publishProduct(actorOf(owner), { id }))).toBe("Add at least one photo before publishing.");
    ok(await svc.addProductPhotos(actorOf(owner), { id, uploadIds: [await upload(owner)] }));
    const input = await inputOf(owner, id);
    ok(await svc.updateProduct(actorOf(owner), { ...input, variants: input.variants.map((v) => ({ ...v, archived: true })) }));
    expect(fail(await svc.publishProduct(actorOf(owner), { id }))).toBe("Add at least one active size before publishing.");
    ok(await svc.updateProduct(actorOf(owner), { ...input, variants: input.variants.map((v) => ({ ...v, archived: false })) }));
    ok(await svc.publishProduct(actorOf(owner), { id }));
    const first = (await db.product.findUniqueOrThrow({ where: { id } })).firstPublishedAt;
    expect(first).not.toBeNull();
    expect(fail(await svc.publishProduct(actorOf(owner), { id }))).toBe("This product is already published.");
    ok(await svc.unpublishProduct(actorOf(owner), { id }));
    ok(await svc.publishProduct(actorOf(owner), { id }));
    expect((await db.product.findUniqueOrThrow({ where: { id } })).firstPublishedAt).toEqual(first);
    // A published product can't be left with no active size.
    expect(fail(await svc.updateProduct(actorOf(owner), { ...input, variants: input.variants.map((v) => ({ ...v, archived: true })) }))).toBe(
      "A published product needs at least one active size.",
    );
  });

  // Unique pieces take their ID letters from the category, so these tests use a fish with a coded Fish category.
  const fishBase = async () => {
    await db.category.update({ where: { id: fishId }, data: { specimenCode: "FSH" } });
    return { ...base(), isLivestock: true, categoryId: fishId };
  };

  test("only livestock can be switched to unique pieces", async () => {
    const { id } = ok(await svc.createProduct(actorOf(owner), base()));
    expect(fail(await svc.setInventoryModel(actorOf(owner), { id, model: "SPECIMEN" }))).toBe("Only fish and inverts can be sold as unique pieces.");
  });

  test("the type is locked after the first sale", async () => {
    const { id } = ok(await svc.createProduct(actorOf(owner), await fishBase()));
    const item = await db.inventoryItem.findFirstOrThrow({ where: { variant: { productId: id } }, orderBy: { onHand: "asc" } });
    expect(fail(await svc.setInventoryModel(actorOf(owner), { id, model: "SPECIMEN" }))).toBe("This product has sales or stock, so its type is locked.");
    // Stock gone, but a sale is on record.
    await db.inventoryItem.updateMany({ where: { variant: { productId: id } }, data: { onHand: 0 } });
    await db.inventoryMovement.create({ data: { inventoryItemId: item.id, type: "SALE_IN_STORE", quantityDelta: -1, onHandAfter: 0 } });
    expect(fail(await svc.setInventoryModel(actorOf(owner), { id, model: "SPECIMEN" }))).toBe("This product has sales or stock, so its type is locked.");

    const clean = ok(
      await svc.createProduct(actorOf(owner), { ...(await fishBase()), name: "Clean", variants: [{ name: "One", priceCents: 100, lowStockThreshold: 0 }] }),
    );
    ok(await svc.setInventoryModel(actorOf(owner), { id: clean.id, model: "SPECIMEN" }));
    const p = await db.product.findUniqueOrThrow({ where: { id: clean.id }, include: { variants: true } });
    expect(p.inventoryModel).toBe("SPECIMEN");
    expect(p.variants.map((v) => v.status)).toEqual(["ARCHIVED"]);
    expect(fail(await svc.setInventoryModel(actorOf(owner), { id: clean.id, model: "QUANTITY" }))).toBe("Add at least one size.");
    ok(
      await svc.setInventoryModel(actorOf(owner), {
        id: clean.id,
        model: "QUANTITY",
        variants: [{ name: "Fresh", priceCents: 500, lowStockThreshold: 1, openingStock: 3 }],
      }),
    );
    expect((await db.product.findUniqueOrThrow({ where: { id: clean.id } })).inventoryModel).toBe("QUANTITY");
    expect((await db.inventoryItem.findFirstOrThrow({ where: { variant: { productId: clean.id, name: "Fresh" } } })).onHand).toBe(3);
  });

  test("saving without changes writes no history", async () => {
    const { id } = ok(
      await svc.createProduct(actorOf(staff), { ...base(), highlights: ["Quiet"], specs: [{ label: "Flow", value: "900 L/h" }], description: "Hello" }),
    );
    const before = {
      audit: await db.auditLog.count(),
      moves: await db.inventoryMovement.count(),
      at: (await db.product.findUniqueOrThrow({ where: { id } })).updatedAt,
    };
    ok(await svc.updateProduct(actorOf(staff), await inputOf(staff, id)));
    expect(await db.auditLog.count()).toBe(before.audit);
    expect(await db.inventoryMovement.count()).toBe(before.moves);
    expect((await db.product.findUniqueOrThrow({ where: { id } })).updatedAt).toEqual(before.at);
  });

  test("every change writes one audit row", async () => {
    const { id } = ok(await svc.createProduct(actorOf(owner), { ...base(), isLivestock: true, categoryId: fishId }));
    expect((await audits(id)).map((a) => a.action)).toEqual(["product.created"]);
    const input = await inputOf(owner, id);
    ok(await svc.updateProduct(actorOf(owner), { ...input, name: "Renamed" }));
    ok(await svc.addProductPhotos(actorOf(owner), { id, uploadIds: [await upload(owner), await upload(owner)] }));
    const imgs = await db.productImage.findMany({ where: { productId: id }, orderBy: { sortOrder: "asc" } });
    expect(imgs.map((i) => [i.sortOrder, i.isPrimary, i.altText])).toEqual([
      [0, true, "Renamed"],
      [1, false, "Renamed"],
    ]);
    ok(await svc.reorderProductPhotos(actorOf(owner), { id, imageIds: [imgs[1]!.id, imgs[0]!.id] }));
    ok(await svc.setProductPhotoAltText(actorOf(owner), { imageId: imgs[0]!.id, altText: "Front view" }));
    ok(await svc.setRepresentative(actorOf(owner), { imageId: imgs[0]!.id, on: true }));
    ok(await svc.publishProduct(actorOf(owner), { id }));
    ok(await svc.deleteProductPhoto(actorOf(owner), { imageId: imgs[1]!.id }));
    ok(await svc.unpublishProduct(actorOf(owner), { id }));
    ok(await svc.archiveProduct(actorOf(owner), { id }));
    ok(await svc.restoreProduct(actorOf(owner), { id }));
    expect((await audits(id)).map((a) => a.action)).toEqual([
      "product.created",
      "product.updated",
      "product.photos_added",
      "product.photos_reordered",
      "product.photo_described",
      "product.photo_representative",
      "product.published",
      "product.photo_deleted",
      "product.unpublished",
      "product.archived",
      "product.restored",
    ]);
    expect((await db.product.findUniqueOrThrow({ where: { id } })).status).toBe("DRAFT");
    const g = ok(await svc.getProduct(actorOf(owner), id));
    expect(g.history.length).toBe(11);
    expect(g.photos.length).toBe(1);
    expect(g.variants.map((v) => [v.onHand, v.available])).toEqual([
      [5, 5],
      [8, 8],
    ]);
  });

  test("a disabled user is refused", async () => {
    const dis = actorOf(owner, { status: "DISABLED" });
    expect(await svc.createProduct(dis, base())).toEqual({ ok: false, error: "You don't have permission to edit the catalogue." });
    const { id } = ok(await svc.createProduct(actorOf(owner), base()));
    expect(fail(await svc.publishProduct(dis, { id }))).toBe("You don't have permission to publish.");
    expect(fail(await svc.archiveProduct(dis, { id }))).toBe("You don't have permission to archive.");
    expect(fail(await svc.getProduct(dis, id))).toBe("You don't have permission to edit the catalogue.");
  });

  test("the representative-photo flag is for livestock products only", async () => {
    const eq = ok(await svc.createProduct(actorOf(owner), { ...base(), uploadIds: [await upload(owner)] }));
    const img = await db.productImage.findFirstOrThrow({ where: { productId: eq.id } });
    expect(fail(await svc.setRepresentative(actorOf(owner), { imageId: img.id, on: true }))).toBe("Only livestock photos can be marked representative.");
    expect(fail(await svc.createProduct(actorOf(owner), { ...base(), uploadIds: ["x"], representative: ["x"] }))).toBe(
      "Only livestock photos can be marked representative.",
    );

    const up = await upload(owner);
    const fish = ok(
      await svc.createProduct(actorOf(owner), { ...base(), name: "Clownfish", isLivestock: true, categoryId: fishId, uploadIds: [up], representative: [up] }),
    );
    const fimg = await db.productImage.findFirstOrThrow({ where: { productId: fish.id } });
    expect(fimg.isRepresentative).toBe(true);
    ok(await svc.setRepresentative(actorOf(owner), { imageId: fimg.id, on: false }));
    expect((await db.productImage.findUniqueOrThrow({ where: { id: fimg.id } })).isRepresentative).toBe(false);
  });

  test("staff can't add a size to a published product", async () => {
    const { id } = ok(await svc.createProduct(actorOf(owner), { ...base(), uploadIds: [await upload(owner)] }));
    ok(await svc.publishProduct(actorOf(owner), { id }));
    const input = await inputOf(staff, id);
    expect(
      fail(await svc.updateProduct(actorOf(staff), { ...input, variants: [...input.variants, { name: "Huge", priceCents: 9900, lowStockThreshold: 0 }] })),
    ).toBe("Ask the Owner to change prices.");
    ok(await svc.updateProduct(actorOf(owner), { ...input, variants: [...input.variants, { name: "Huge", priceCents: 9900, lowStockThreshold: 0 }] }));
  });

  test("staff can't replace a size to change its price", async () => {
    const { id } = ok(
      await svc.createProduct(actorOf(owner), {
        ...base(),
        uploadIds: [await upload(owner)],
        variants: [...base().variants, { name: "Plain", priceCents: 500, lowStockThreshold: 0 }],
      }),
    );
    ok(await svc.publishProduct(actorOf(owner), { id }));
    const input = await inputOf(staff, id);
    const [small, large, plain] = input.variants;
    void plain;
    expect(
      fail(await svc.updateProduct(actorOf(staff), { ...input, variants: [small!, large!, { name: "Plain", priceCents: 1, lowStockThreshold: 0 }] })),
    ).toBe("Ask the Owner to change prices.");
    expect(await db.productVariant.count({ where: { productId: id } })).toBe(3);
  });

  test("staff can't switch a published product back to counted with new prices", async () => {
    const { id } = ok(
      await svc.createProduct(actorOf(owner), {
        ...(await fishBase()),
        uploadIds: [await upload(owner)],
        variants: [{ name: "One", priceCents: 100, lowStockThreshold: 0 }],
      }),
    );
    ok(await svc.publishProduct(actorOf(owner), { id }));
    ok(await svc.unpublishProduct(actorOf(owner), { id }));
    ok(await svc.setInventoryModel(actorOf(owner), { id, model: "SPECIMEN" }));
    expect(fail(await svc.setInventoryModel(actorOf(staff), { id, model: "QUANTITY", variants: [{ name: "Two", priceCents: 1, lowStockThreshold: 0 }] }))).toBe(
      "Ask the Owner to change prices.",
    );
    expect((await db.product.findUniqueOrThrow({ where: { id } })).inventoryModel).toBe("SPECIMEN");
  });

  test("a published product can't switch to unique until unpublished", async () => {
    const { id } = ok(
      await svc.createProduct(actorOf(owner), {
        ...(await fishBase()),
        uploadIds: [await upload(owner)],
        variants: [{ name: "One", priceCents: 100, lowStockThreshold: 0 }],
      }),
    );
    ok(await svc.publishProduct(actorOf(owner), { id }));
    expect(fail(await svc.setInventoryModel(actorOf(owner), { id, model: "SPECIMEN" }))).toBe("Unpublish this product before changing its type.");
    ok(await svc.unpublishProduct(actorOf(owner), { id }));
    // Was published once, so changing the type also needs publishing rights.
    await db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { publish: false } },
      create: { key: "staffPermissions", value: { publish: false } },
    });
    expect(fail(await svc.setInventoryModel(actorOf(staff), { id, model: "SPECIMEN" }))).toBe("You don't have permission to publish.");
    ok(await svc.setInventoryModel(actorOf(owner), { id, model: "SPECIMEN" }));
  });

  test("saving a seeded product unchanged writes nothing", async () => {
    const line = await db.orderItem.findFirstOrThrow({ where: { variantId: { not: null } } });
    const audit0 = await db.auditLog.count();
    const skus = (await db.productVariant.findMany({ where: { productId: line.productId }, orderBy: { sku: "asc" } })).map((v) => v.sku);
    ok(await svc.updateProduct(actorOf(staff), await inputOf(staff, line.productId)));
    expect(await db.auditLog.count()).toBe(audit0);
    expect((await db.productVariant.findMany({ where: { productId: line.productId }, orderBy: { sku: "asc" } })).map((v) => v.sku)).toEqual(skus);
  });
});

describe("review fixes", () => {
  const fishBase = async () => {
    await db.category.update({ where: { id: fishId }, data: { specimenCode: "FSH" } });
    return { ...base(), isLivestock: true, categoryId: fishId };
  };
  const oneSize = (name: string, extra = {}) => ({ name, priceCents: 100, lowStockThreshold: 0, ...extra });

  test("switching to unique racing a receive never leaves stock on a unique product", async () => {
    // A switch that has taken the product lock and not yet committed: a receive that read the product before
    // it must still see the new type once it gets the lock.
    const { id } = ok(await svc.createProduct(actorOf(owner), { ...(await fishBase()), name: "Held switch", variants: [oneSize("One")] }));
    const item = await db.inventoryItem.findFirstOrThrow({ where: { variant: { productId: id } } });
    let receiving: ReturnType<typeof inv.receiveStock> | null = null;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id} FOR UPDATE`;
      await tx.product.update({ where: { id }, data: { inventoryModel: "SPECIMEN" } });
      await tx.productVariant.updateMany({ where: { productId: id }, data: { status: "ARCHIVED" } });
      receiving = inv.receiveStock(actorOf(staff), { lines: [{ inventoryItemId: item.id, quantity: 3 }] });
      await new Promise((r) => setTimeout(r, 500));
    });
    expect((await receiving!).ok).toBe(false);
    expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).onHand).toBe(0);

    for (let round = 0; round < 10; round++) {
      const p = ok(await svc.createProduct(actorOf(owner), { ...(await fishBase()), name: `Race ${round}`, variants: [oneSize("One")] }));
      const it = await db.inventoryItem.findFirstOrThrow({ where: { variant: { productId: p.id } } });
      await Promise.all([
        svc.setInventoryModel(actorOf(owner), { id: p.id, model: "SPECIMEN" }),
        inv.receiveStock(actorOf(staff), { lines: [{ inventoryItemId: it.id, quantity: 3 }] }),
      ]);
      const prod = await db.product.findUniqueOrThrow({ where: { id: p.id } });
      const stocked = (await db.inventoryItem.findUniqueOrThrow({ where: { id: it.id } })).onHand;
      expect(prod.inventoryModel === "SPECIMEN" && stocked > 0, `round ${round}`).toBe(false);
    }
  });

  test("an SKU can't change once a movement exists, even when the movement lands concurrently", async () => {
    for (let round = 0; round < 10; round++) {
      const { id } = ok(
        await svc.createProduct(actorOf(staff), { ...base(), name: `Sku race ${round}`, variants: [oneSize("One", { sku: `RACE-${round}` })] }),
      );
      const input = await inputOf(staff, id);
      const item = await db.inventoryItem.findFirstOrThrow({ where: { variant: { productId: id } } });
      const [, change] = await Promise.all([
        // A writer that skips the product share lock. Phase 5 checkout will take it (ADR 0006); this proves the SKU check still holds without it.
        db.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id = ${item.id} FOR UPDATE`;
          await tx.inventoryItem.update({ where: { id: item.id }, data: { onHand: 1 } });
          await tx.inventoryMovement.create({ data: { inventoryItemId: item.id, type: "RECEIVED", quantityDelta: 1, onHandAfter: 1 } });
        }),
        svc.updateProduct(actorOf(staff), { ...input, variants: [{ ...input.variants[0]!, sku: `NEW-${round}` }] }),
      ]);
      const v = await db.productVariant.findFirstOrThrow({ where: { productId: id } });
      const moves = await db.inventoryMovement.count({ where: { inventoryItemId: item.id } });
      // Invariant: a size with a movement never has a changed SKU.
      expect(moves > 0 && v.sku !== `RACE-${round}`, `round ${round}: ${JSON.stringify(change)}`).toBe(false);
    }
  });

  test("an SKU check waits for the stock row lock", async () => {
    const { id } = ok(await svc.createProduct(actorOf(staff), { ...base(), name: "Sku wait", variants: [oneSize("One", { sku: "WAIT-1" })] }));
    const input = await inputOf(staff, id);
    const item = await db.inventoryItem.findFirstOrThrow({ where: { variant: { productId: id } } });
    let change: ReturnType<typeof svc.updateProduct> | null = null;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id = ${item.id} FOR UPDATE`;
      await tx.inventoryMovement.create({ data: { inventoryItemId: item.id, type: "RECEIVED", quantityDelta: 1, onHandAfter: 1 } });
      change = svc.updateProduct(actorOf(staff), { ...input, variants: [{ ...input.variants[0]!, sku: "WAIT-2" }] });
      await new Promise((r) => setTimeout(r, 500));
    });
    expect(fail(await change!)).toBe("This SKU is in use and can't change.");
  });

  test("moving a fish to Equipment clears its representative photo flags (edit and bulk move)", async () => {
    const mkFish = async (name: string) => {
      const up = await upload(owner);
      const { id } = ok(await svc.createProduct(actorOf(owner), { ...(await fishBase()), name, uploadIds: [up], representative: [up] }));
      expect((await db.productImage.findFirstOrThrow({ where: { productId: id } })).isRepresentative).toBe(true);
      return id;
    };
    const flagged = (id: string) => db.productImage.count({ where: { productId: id, isRepresentative: true } });
    const edited = await mkFish("Fish edit");
    ok(await svc.updateProduct(actorOf(owner), { ...(await inputOf(owner, edited)), categoryId: equipmentId, isLivestock: false }));
    expect(await flagged(edited)).toBe(0);
    const moved = await mkFish("Fish move");
    const r = ok(await svc.bulkProducts(actorOf(owner), { ids: [moved], action: "move", categoryId: equipmentId }));
    expect(r.changed).toEqual([moved]);
    expect(await flagged(moved)).toBe(0);
  });

  test("the audit row records each changed size's old and new price and SKU", async () => {
    const { id } = ok(
      await svc.createProduct(actorOf(staff), {
        ...base(),
        name: "Audit sizes",
        variants: [oneSize("One", { sku: "AUD-1" }), oneSize("Two", { sku: "AUD-2" })],
      }),
    );
    const input = await inputOf(staff, id);
    ok(await svc.updateProduct(actorOf(staff), { ...input, variants: [{ ...input.variants[0]!, priceCents: 250, sku: "AUD-9" }, input.variants[1]!] }));
    const row = (await audits(id)).find((a) => a.action === "product.updated")!;
    const after = row.after as {
      sizes: { changed: string[]; changes: { size: string; priceCents?: { from: number; to: number }; sku?: { from: string; to: string } }[] };
    };
    expect(after.sizes.changes).toEqual([{ size: "One", priceCents: { from: 100, to: 250 }, sku: { from: "AUD-1", to: "AUD-9" } }]);
  });

  test("a size added while renaming gets its SKU from the new name", async () => {
    const { id } = ok(await svc.createProduct(actorOf(staff), { ...base(), name: "Old Name", variants: [oneSize("One")] }));
    const input = await inputOf(staff, id);
    ok(await svc.updateProduct(actorOf(staff), { ...input, name: "Fresh Title", variants: [...input.variants, oneSize("Big")] }));
    const big = await db.productVariant.findFirstOrThrow({ where: { productId: id, name: "Big" } });
    expect(big.sku).toBe("FRE-TIT-BIG");
  });
});
