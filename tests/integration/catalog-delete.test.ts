import { afterAll, beforeEach, describe, expect, test } from "vitest";

const { seed } = await import("../../prisma/seed");
const { createCategory, deleteCategory, listCategoryTree, renameCategory, setCategoryHidden } = await import("@/modules/catalog/categories");
const { createSpecies, deleteSpecies, getSpecies } = await import("@/modules/catalog/species");
const { GROUP_KEPT, HELD, IN_ORDER_CORAL, LAST_SIZE, LOST_KEPT, NO_DELETE, SOLD_KEPT } = await import("@/modules/catalog/delete-rules");
const products = await import("@/modules/catalog/products");
const livestock = await import("@/modules/livestock/service");
const { receiveStock, transferStock } = await import("@/modules/inventory/service");
const { resolveBag } = await import("@/modules/storefront/bag");
const { actorOf, CHANGI_ROAD, createUser, db, resetData, YISHUN } = await import("./helpers");

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U, developer: U;
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};
const group = (slug: string) => db.category.findFirstOrThrow({ where: { slug, parentId: null } });

beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
  developer = await createUser({ email: "developer@example.test", role: "DEVELOPER" });
});
afterAll(() => db.$disconnect());

describe("categories and groups", () => {
  test("the Owner deletes an empty sub-category; one audit row names it", async () => {
    const equipment = await group("equipment");
    const { id } = ok(await createCategory(actorOf(staff), { parentId: equipment.id, name: "Heaters" }));
    const row = await db.category.findUniqueOrThrow({ where: { id } });

    expect(await deleteCategory(actorOf(owner), { id })).toEqual({ ok: true });
    expect(await db.category.findUnique({ where: { id } })).toBeNull();
    const audits = await db.auditLog.findMany({ where: { action: "category.deleted" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityType: "category", entityId: id, actorUserId: owner.id });
    expect(audits[0]!.before).toMatchObject({ name: "Heaters", slug: row.slug, parentId: equipment.id, specimenCode: null, status: "ACTIVE" });
    expect(audits[0]!.after).toBeNull();
  });

  test("Staff are refused; a Developer may delete", async () => {
    const equipment = await group("equipment");
    const { id } = ok(await createCategory(actorOf(staff), { parentId: equipment.id, name: "Heaters" }));

    expect(await deleteCategory(actorOf(staff), { id })).toEqual({ ok: false, error: NO_DELETE });
    expect(await db.category.findUnique({ where: { id } })).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: "category.deleted" } })).toBe(0);

    expect(await deleteCategory(actorOf(developer), { id })).toEqual({ ok: true });
    expect(await db.category.findUnique({ where: { id } })).toBeNull();
  });

  test("a category with sub-categories or products says why", async () => {
    const equipment = await group("equipment");
    const parent = ok(await createCategory(actorOf(owner), { parentId: equipment.id, name: "Lighting" }));
    ok(await createCategory(actorOf(owner), { parentId: parent.id, name: "LED bars" }));
    expect(await deleteCategory(actorOf(owner), { id: parent.id })).toEqual({ ok: false, error: "Move or delete its 1 item first." });

    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps", parentId: (await group("corals")).id } });
    const r = await deleteCategory(actorOf(owner), { id: sps.id });
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toMatch(/^Move or delete its /);
    expect(await db.category.findUnique({ where: { id: sps.id } })).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: "category.deleted" } })).toBe(0);
  });

  test("the four groups can't be deleted", async () => {
    for (const slug of ["corals", "marine-life", "equipment", "additives"]) {
      const g = await group(slug);
      expect(await deleteCategory(actorOf(owner), { id: g.id }), slug).toEqual({ ok: false, error: GROUP_KEPT });
      expect(await db.category.findUnique({ where: { id: g.id } })).not.toBeNull();
    }
  });

  test("an emptied coral category goes, and its used code is never given again", async () => {
    const corals = await group("corals");
    const { id } = ok(await createCategory(actorOf(owner), { parentId: corals.id, name: "Test corals", code: "ZZT" }));
    // A coral was given CF-ZZT-0001 and later went: the category is empty but the code is spent.
    await db.specimenSequence.create({ data: { prefix: "ZZT", nextValue: 2 } });

    expect(await deleteCategory(actorOf(owner), { id })).toEqual({ ok: true });
    expect(await createCategory(actorOf(owner), { parentId: corals.id, name: "New", code: "ZZT" })).toEqual({
      ok: false,
      error: "That code was used for earlier IDs and can't be reused.",
    });
    expect((await db.specimenSequence.findUniqueOrThrow({ where: { prefix: "ZZT" } })).nextValue).toBe(2);
  });

  test("a group renames and hides; its slug never changes", async () => {
    const equipment = await group("equipment");
    ok(await renameCategory(actorOf(owner), { id: equipment.id, name: "Gear" }));
    expect(await db.category.findUniqueOrThrow({ where: { id: equipment.id } })).toMatchObject({ name: "Gear", slug: "equipment" });

    ok(await setCategoryHidden(actorOf(owner), { id: equipment.id, hidden: true }));
    expect((await db.category.findUniqueOrThrow({ where: { id: equipment.id } })).status).toBe("HIDDEN");

    const actions = (await db.auditLog.findMany({ where: { entityId: equipment.id }, orderBy: { createdAt: "asc" } })).map((r) => r.action);
    expect(actions).toEqual(["category.renamed", "category.hidden"]);
  });

  test("deleting twice says it no longer exists", async () => {
    const equipment = await group("equipment");
    const { id } = ok(await createCategory(actorOf(owner), { parentId: equipment.id, name: "Heaters" }));
    ok(await deleteCategory(actorOf(owner), { id }));
    expect(await deleteCategory(actorOf(owner), { id })).toEqual({ ok: false, error: "That category no longer exists." });
    expect(await db.auditLog.count({ where: { action: "category.deleted" } })).toBe(1);
  });

  test("the tree carries each row's delete block", async () => {
    const equipment = await group("equipment");
    const { id } = ok(await createCategory(actorOf(owner), { parentId: equipment.id, name: "Heaters" }));
    const { groups } = ok(await listCategoryTree(actorOf(owner)));
    const node = groups.find((g) => g.slug === "equipment")!;
    expect(node).toMatchObject({ isGroup: true, deleteBlock: GROUP_KEPT });
    expect(node.children.find((c) => c.id === id)).toMatchObject({ isGroup: false, deleteBlock: null });
  });
});

describe("brands and species", () => {
  const newSpecies = async (name = "Test Acropora") => {
    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps", parentId: (await group("corals")).id } });
    return ok(await createSpecies(actorOf(owner), { name, scientificName: "Acropora sp.", categoryId: sps.id })).id;
  };

  test("a species with no corals and no orders goes with its photos; the audit row names it", async () => {
    const id = await newSpecies();
    const row = await db.product.findUniqueOrThrow({ where: { id } });
    await db.productImage.create({ data: { productId: id, r2KeyBase: "test/species-photo", width: 800, height: 600, altText: "" } });

    expect(await deleteSpecies(actorOf(owner), { id })).toEqual({ ok: true });
    expect(await db.product.findUnique({ where: { id } })).toBeNull();
    expect(await db.productImage.count({ where: { productId: id } })).toBe(0);
    const audits = await db.auditLog.findMany({ where: { action: "species.deleted" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityType: "species", entityId: id, actorUserId: owner.id });
    expect(audits[0]!.before).toMatchObject({ name: "Test Acropora", scientificName: "Acropora sp.", categoryId: row.categoryId, photos: 1 });
    expect(audits[0]!.after).toBeNull();
  });

  test("a species with corals says how many", async () => {
    const species = await db.product.findFirstOrThrow({ where: { inventoryModel: "SPECIMEN", specimens: { some: {} } } });
    const n = await db.specimen.count({ where: { productId: species.id } });
    expect(await deleteSpecies(actorOf(owner), { id: species.id })).toEqual({ ok: false, error: `Delete or move its ${n} coral${n === 1 ? "" : "s"} first.` });
    expect(await db.product.findUnique({ where: { id: species.id } })).not.toBeNull();
    const got = ok(await getSpecies(actorOf(owner), species.id));
    expect(got.species.deleteBlock).toBe(`Delete or move its ${n} coral${n === 1 ? "" : "s"} first.`);
  });

  test("a species on an order can only be archived", async () => {
    const id = await newSpecies();
    const variant = await db.productVariant.create({ data: { productId: id, name: "Piece", sku: "TEST-SP-ORD", priceCents: 1000 } });
    const order = await db.order.findFirstOrThrow();
    await db.orderItem.create({
      data: { orderId: order.id, productId: id, variantId: variant.id, productName: "Test", unitPriceCents: 1000, quantity: 1, lineTotalCents: 1000 },
    });

    expect(await deleteSpecies(actorOf(owner), { id })).toEqual({ ok: false, error: "In 1 order, so it can only be archived." });
    expect(await db.product.findUnique({ where: { id } })).not.toBeNull();
  });

  test("Staff are refused, and a second delete says it no longer exists", async () => {
    const id = await newSpecies();
    expect(await deleteSpecies(actorOf(staff), { id })).toEqual({ ok: false, error: NO_DELETE });
    expect(await db.product.findUnique({ where: { id } })).not.toBeNull();
    ok(await deleteSpecies(actorOf(owner), { id }));
    expect(await deleteSpecies(actorOf(owner), { id })).toEqual({ ok: false, error: "That species no longer exists." });
    expect(await db.auditLog.count({ where: { action: "species.deleted" } })).toBe(1);
  });
});

describe("products and sizes", () => {
  const pump = async (name = "Test Pump", sizes: { name: string; priceCents: number; openingStock?: number }[] | null = null) => {
    const equipment = await group("equipment");
    const variants = (
      sizes ?? [
        { name: "Small", priceCents: 1500, openingStock: 5 },
        { name: "Large", priceCents: 2500, openingStock: 8 },
      ]
    ).map((v) => ({ ...v, lowStockThreshold: 0, openingOutletId: CHANGI_ROAD }));
    const { id } = ok(
      await products.createProduct(actorOf(owner), {
        categoryId: equipment.id,
        name,
        isLivestock: false,
        inventoryModel: "QUANTITY",
        collectionOnly: false,
        highlights: [],
        specs: [],
        uploadIds: [],
        variants,
      }),
    );
    await db.productImage.create({ data: { productId: id, r2KeyBase: "test/p-photo", width: 800, height: 600, altText: "" } });
    const sizeRows = await db.productVariant.findMany({ where: { productId: id }, orderBy: { sortOrder: "asc" }, include: { inventoryItems: true } });
    ok(await receiveStock(actorOf(owner), { outletId: CHANGI_ROAD, lines: [{ variantId: sizeRows[0]!.id, quantity: 2 }] }));
    return { id, sizes: sizeRows };
  };
  /** Outlets are data: the audit row names each by its name as stored. */
  const outletName = async (id: string) => (await db.outlet.findUniqueOrThrow({ where: { id } })).name;
  const orderedProduct = () => db.product.findFirstOrThrow({ where: { inventoryModel: "QUANTITY", orderItems: { some: {} } } });

  test("a never-ordered product goes with its sizes, stock at every outlet, history, photos and cart lines", async () => {
    const { id, sizes } = await pump();
    const [small, large] = sizes;
    ok(await transferStock(actorOf(owner), { inventoryItemId: small!.inventoryItems[0]!.id, toOutletId: YISHUN, quantity: 1 }));
    const cart = await db.cart.create({ data: { token: "test-cart-token", expiresAt: new Date(Date.now() + 86_400_000) } });
    await db.cartItem.create({ data: { cartId: cart.id, variantId: large!.id, quantity: 1 } });
    const variantIds = sizes.map((s) => s.id);
    const itemIds = (await db.inventoryItem.findMany({ where: { variantId: { in: variantIds } } })).map((i) => i.id);
    expect(itemIds).toHaveLength(3);
    const movementIds = (await db.inventoryMovement.findMany({ where: { inventoryItemId: { in: itemIds } } })).map((m) => m.id);
    expect(movementIds.length).toBeGreaterThan(0);

    expect(await products.deleteProduct(actorOf(owner), { id })).toEqual({ ok: true });
    expect(await db.product.findUnique({ where: { id } })).toBeNull();
    expect(await db.productVariant.count({ where: { id: { in: variantIds } } })).toBe(0);
    expect(await db.inventoryItem.count({ where: { id: { in: itemIds } } })).toBe(0);
    expect(await db.inventoryMovement.count({ where: { id: { in: movementIds } } })).toBe(0);
    expect(await db.productImage.count({ where: { productId: id } })).toBe(0);
    expect(await db.cartItem.count({ where: { variantId: { in: variantIds } } })).toBe(0);

    const audits = await db.auditLog.findMany({ where: { action: "product.deleted" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityType: "product", entityId: id, actorUserId: owner.id });
    const [changi, yishun] = [await outletName(CHANGI_ROAD), await outletName(YISHUN)];
    expect(audits[0]!.before).toMatchObject({
      name: "Test Pump",
      skus: [small!.sku, large!.sku],
      stock: expect.arrayContaining([
        { sku: small!.sku, outlet: changi, onHand: 6 },
        { sku: small!.sku, outlet: yishun, onHand: 1 },
        { sku: large!.sku, outlet: changi, onHand: 8 },
      ]),
      photos: 1,
    });
    expect(audits[0]!.after).toBeNull();
  });

  test("a product on any order can only be archived", async () => {
    const p = await orderedProduct();
    const n = await db.orderItem.count({ where: { productId: p.id } });
    const sizes = await db.productVariant.count({ where: { productId: p.id } });
    expect(await products.deleteProduct(actorOf(owner), { id: p.id })).toEqual({
      ok: false,
      error: `In ${n} order${n === 1 ? "" : "s"}, so it can only be archived.`,
    });
    expect(await db.product.findUnique({ where: { id: p.id } })).not.toBeNull();
    expect(await db.productVariant.count({ where: { productId: p.id } })).toBe(sizes);
    expect(await db.auditLog.count({ where: { action: "product.deleted" } })).toBe(0);
  });

  test("held stock blocks the delete", async () => {
    const { id, sizes } = await pump();
    await db.inventoryItem.update({ where: { id: sizes[1]!.inventoryItems[0]!.id }, data: { reserved: 1 } });
    expect(await products.deleteProduct(actorOf(owner), { id })).toEqual({ ok: false, error: HELD });
    expect(await db.product.findUnique({ where: { id } })).not.toBeNull();
  });

  test("Staff are refused; deleting twice says it no longer exists", async () => {
    const { id } = await pump();
    expect(await products.deleteProduct(actorOf(staff), { id })).toEqual({ ok: false, error: NO_DELETE });
    expect(await db.product.findUnique({ where: { id } })).not.toBeNull();
    ok(await products.deleteProduct(actorOf(owner), { id }));
    expect(await products.deleteProduct(actorOf(owner), { id })).toEqual({ ok: false, error: "That product no longer exists." });
    expect(await db.auditLog.count({ where: { action: "product.deleted" } })).toBe(1);
  });

  test("history stays append-only outside a delete", async () => {
    await pump();
    const m = await db.inventoryMovement.findFirstOrThrow({ where: { inventoryItemId: { not: null } } });
    await expect(db.inventoryMovement.delete({ where: { id: m.id } })).rejects.toThrow(/inventory history is append-only/);
  });

  test("a deleted product's size drops out of a shopper's bag", async () => {
    const { id, sizes } = await pump();
    ok(await products.deleteProduct(actorOf(owner), { id }));
    expect(await resolveBag([{ kind: "variant", variantId: sizes[0]!.id, qty: 1 }])).toEqual({ lines: [], removed: 1, capped: 0 });
  });

  test("a size with stock and history but no orders goes; the audit row names it", async () => {
    const { id, sizes } = await pump();
    const [small, large] = sizes;
    expect(await products.deleteProductSize(actorOf(owner), { productId: id, variantId: small!.id })).toEqual({ ok: true });
    expect(await db.productVariant.findUnique({ where: { id: small!.id } })).toBeNull();
    expect(await db.inventoryItem.count({ where: { variantId: small!.id } })).toBe(0);
    expect(await db.productVariant.findUnique({ where: { id: large!.id } })).not.toBeNull();
    const audits = await db.auditLog.findMany({ where: { action: "product.size_deleted" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityType: "product", entityId: id, actorUserId: owner.id });
    expect(audits[0]!.before).toMatchObject({
      size: "Small",
      sku: small!.sku,
      priceCents: 1500,
      stock: [{ outlet: await outletName(CHANGI_ROAD), onHand: 7 }],
    });
    expect(audits[0]!.after).toBeNull();
  });

  test("the last size can't be deleted", async () => {
    const { id, sizes } = await pump("Solo", [{ name: "One", priceCents: 900, openingStock: 1 }]);
    expect(await products.deleteProductSize(actorOf(owner), { productId: id, variantId: sizes[0]!.id })).toEqual({ ok: false, error: LAST_SIZE });
    expect(await db.productVariant.findUnique({ where: { id: sizes[0]!.id } })).not.toBeNull();
  });

  test("bulk delete deletes the allowed ones and reports the rest", async () => {
    const fresh = (await pump()).id;
    const ordered = (await orderedProduct()).id;
    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps", parentId: (await group("corals")).id } });
    const emptySpecies = ok(await createSpecies(actorOf(owner), { name: "Bulk Acropora", categoryId: sps.id })).id;
    const coralSpecies = (await db.product.findFirstOrThrow({ where: { inventoryModel: "SPECIMEN", specimens: { some: {} } } })).id;
    const ids = [fresh, ordered, emptySpecies, coralSpecies];

    expect(await products.bulkProducts(actorOf(staff), { ids, action: "delete" })).toEqual({ ok: false, error: NO_DELETE });

    const r = ok(await products.bulkProducts(actorOf(owner), { ids, action: "delete" }));
    expect(r.changed).toEqual([fresh, emptySpecies]);
    expect(r.skipped.map((s) => [s.id, s.reason])).toEqual([
      [ordered, "In orders"],
      [coralSpecies, "Has corals"],
    ]);
    expect(await db.product.count({ where: { id: { in: [fresh, emptySpecies] } } })).toBe(0);
    expect(await db.product.count({ where: { id: { in: [ordered, coralSpecies] } } })).toBe(2);
    for (const [id, action] of [
      [fresh, "product.deleted"],
      [emptySpecies, "species.deleted"],
    ] as const) {
      const rows = await db.auditLog.findMany({ where: { entityId: id, action } });
      expect(rows, action).toHaveLength(1);
      expect(rows[0]!.after).toBeNull();
      expect((rows[0]!.before as { bulk?: boolean }).bulk).toBe(true);
    }
  });

  test("the editor shows each block", async () => {
    const ordered = ok(await products.getProduct(actorOf(owner), (await orderedProduct()).id));
    expect(ordered.product.deleteBlock).toMatch(/^In /);

    const fresh = ok(await products.getProduct(actorOf(owner), (await pump()).id));
    expect(fresh.product.deleteBlock).toBeNull();
    expect(fresh.variants.map((v) => v.deleteBlock)).toEqual([null, null]);

    const solo = ok(await products.getProduct(actorOf(owner), (await pump("Solo", [{ name: "One", priceCents: 900 }])).id));
    expect(solo.variants.map((v) => v.deleteBlock)).toEqual([LAST_SIZE]);
  });

  test("a species with a leftover size and stock row deletes cleanly", async () => {
    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps", parentId: (await group("corals")).id } });
    const id = ok(await createSpecies(actorOf(owner), { name: "Switched Acropora", categoryId: sps.id })).id;
    const variant = await db.productVariant.create({ data: { productId: id, name: "Old size", sku: "TEST-SP-LEFT", priceCents: 1000, status: "ARCHIVED" } });
    const item = await db.inventoryItem.create({ data: { variantId: variant.id, outletId: CHANGI_ROAD, onHand: 0 } });
    await db.inventoryMovement.create({ data: { inventoryItemId: item.id, type: "RECEIVED", quantityDelta: 1, onHandAfter: 1, reason: "Opening stock" } });

    expect(await deleteSpecies(actorOf(owner), { id })).toEqual({ ok: true });
    expect(await db.product.findUnique({ where: { id } })).toBeNull();
    expect(await db.productVariant.count({ where: { productId: id } })).toBe(0);
    expect(await db.inventoryItem.count({ where: { id: item.id } })).toBe(0);
    expect(await db.inventoryMovement.count({ where: { inventoryItemId: item.id } })).toBe(0);
  });
});

describe("corals", () => {
  const newCoral = async (publish = true) => {
    const species = await db.product.findUniqueOrThrow({ where: { slug: "fox-flame-acropora" } });
    const { code } = ok(await livestock.createCoral(actorOf(owner), { speciesId: species.id, priceCents: 8500, uploadIds: [], publish: false }));
    const row = await db.specimen.findUniqueOrThrow({ where: { code } });
    await db.productImage.create({ data: { specimenId: row.id, r2KeyBase: `test/${code}`, width: 800, height: 600, altText: "" } });
    if (publish) ok(await livestock.changeCoralStatus(actorOf(owner), { code, action: "publish" }));
    return { code, id: row.id };
  };
  const next = async () => (await db.specimenSequence.findUniqueOrThrow({ where: { prefix: "SPS" } })).nextValue;

  test("an unordered coral goes with its photos and movements; its ID is never given again", async () => {
    const { code, id } = await newCoral();
    expect(await db.inventoryMovement.count({ where: { specimenId: id } })).toBeGreaterThan(0);
    const before = await next();

    expect(await livestock.deleteCoral(actorOf(owner), { code })).toEqual({ ok: true });
    expect(await db.specimen.findUnique({ where: { code } })).toBeNull();
    expect(await db.productImage.count({ where: { specimenId: id } })).toBe(0);
    expect(await db.inventoryMovement.count({ where: { specimenId: id } })).toBe(0);
    expect(await next()).toBe(before);

    const again = ok(
      await livestock.createCoral(actorOf(owner), {
        speciesId: (await db.specimen.findFirstOrThrow({ where: { code: "CF-SPS-0142" } })).productId,
        priceCents: 100,
        uploadIds: [],
        publish: false,
      }),
    );
    expect(again.code > code).toBe(true);
    expect(await db.specimen.findUnique({ where: { code } })).toBeNull();

    const rows = await db.auditLog.findMany({ where: { action: "coral.deleted" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityType: "coral", entityId: code, actorUserId: owner.id });
    expect(rows[0]!.before).toMatchObject({
      species: "Fox Flame Acropora",
      status: "AVAILABLE",
      priceCents: 8500,
      outlet: "Changi Road (Hexacube)",
      photos: 1,
    });
  });

  test("a reserved coral can't go", async () => {
    const { code } = await newCoral();
    const order = await db.order.findFirstOrThrow();
    // The table's rule: RESERVED goes with a holding order and an expiry, and neither is allowed otherwise.
    await db.specimen.update({ where: { code }, data: { status: "RESERVED", reservedOrderId: order.id, reservedUntil: new Date(Date.now() + 600_000) } });
    expect(await livestock.deleteCoral(actorOf(owner), { code })).toEqual({ ok: false, error: HELD });
    expect(await db.specimen.findUnique({ where: { code } })).not.toBeNull();
  });

  test("a coral on an order can't go", async () => {
    const { code, id } = await newCoral();
    const order = await db.order.findFirstOrThrow();
    const species = await db.product.findUniqueOrThrow({ where: { slug: "fox-flame-acropora" } });
    await db.orderItem.create({
      data: {
        orderId: order.id,
        productId: species.id,
        specimenId: id,
        productName: species.name,
        specimenCode: code,
        isLivestock: true,
        unitPriceCents: 8500,
        quantity: 1,
        lineTotalCents: 8500,
      },
    });
    expect(await livestock.deleteCoral(actorOf(owner), { code })).toEqual({ ok: false, error: IN_ORDER_CORAL });
    expect(await db.specimen.findUnique({ where: { code } })).not.toBeNull();
  });

  test("a coral sold in store stays as the record of the sale", async () => {
    const { code } = await newCoral();
    ok(await livestock.changeCoralStatus(actorOf(owner), { code, action: "markSoldInStore" }));
    expect(await livestock.deleteCoral(actorOf(owner), { code })).toEqual({ ok: false, error: SOLD_KEPT });
  });

  test("a lost coral stays as the record of the loss; the page shows why", async () => {
    const { code } = await newCoral();
    ok(await livestock.changeCoralStatus(actorOf(owner), { code, action: "markUnavailable", reason: "LOST" }));
    expect(await livestock.deleteCoral(actorOf(owner), { code })).toEqual({ ok: false, error: LOST_KEPT });
    expect(await db.specimen.findUnique({ where: { code } })).not.toBeNull();
    expect(ok(await livestock.getCoral(actorOf(owner), code)).coral.deleteBlock).toBe(LOST_KEPT);
  });

  test("Staff are refused; deleting twice says it no longer exists", async () => {
    const { code } = await newCoral();
    expect(await livestock.deleteCoral(actorOf(staff), { code })).toEqual({ ok: false, error: NO_DELETE });
    expect(await livestock.deleteCoral(actorOf(developer), { code })).toEqual({ ok: true });
    expect(await livestock.deleteCoral(actorOf(owner), { code })).toEqual({ ok: false, error: "That coral no longer exists." });
  });

  test("a deleted coral drops out of a shopper's bag; the page shows the block", async () => {
    const { code } = await newCoral();
    expect(ok(await livestock.getCoral(actorOf(owner), code)).coral.deleteBlock).toBeNull();
    ok(await livestock.changeCoralStatus(actorOf(owner), { code, action: "markSoldInStore" }));
    expect(ok(await livestock.getCoral(actorOf(owner), code)).coral.deleteBlock).toBe(SOLD_KEPT);
    const b = await newCoral();
    ok(await livestock.deleteCoral(actorOf(owner), { code: b.code }));
    expect(await resolveBag([{ kind: "specimen", code: b.code }])).toEqual({ lines: [], removed: 1, capped: 0 });
  });
});
