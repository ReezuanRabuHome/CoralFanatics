import { afterAll, beforeEach, describe, expect, test } from "vitest";

const { seed } = await import("../../prisma/seed");
const { createCategory, deleteCategory, listCategoryTree, renameCategory, setCategoryHidden } = await import("@/modules/catalog/categories");
const { createSpecies, deleteSpecies, getSpecies } = await import("@/modules/catalog/species");
const { GROUP_KEPT, NO_DELETE } = await import("@/modules/catalog/delete-rules");
const { actorOf, createUser, db, resetData } = await import("./helpers");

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
