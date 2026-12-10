import { afterAll, beforeEach, expect, test } from "vitest";

const { seed } = await import("../../prisma/seed");
const { createBrand, renameBrand, deleteBrand, listBrands } = await import("@/modules/catalog/brands");
const { NO_DELETE } = await import("@/modules/catalog/delete-rules");
const { actorOf, createUser, db, resetData } = await import("./helpers");

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};

beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(() => db.$disconnect());

test("brands: unique names, rename, refuse deleting a used brand", async () => {
  const a = ok(await createBrand(actorOf(staff), { name: "Tunze Test" }));
  expect((await db.brand.findUniqueOrThrow({ where: { id: a.id } })).slug).toBe("tunze-test");
  expect(await createBrand(actorOf(staff), { name: "  tunze TEST " })).toEqual({ ok: false, error: "That brand already exists." });

  const b = ok(await createBrand(actorOf(staff), { name: "Other Co" }));
  expect(await renameBrand(actorOf(staff), { id: b.id, name: "TUNZE test" })).toEqual({ ok: false, error: "That brand already exists." });
  ok(await renameBrand(actorOf(staff), { id: b.id, name: "Other Company" }));
  expect((await db.brand.findUniqueOrThrow({ where: { id: b.id } })).slug).toBe("other-company");
  // Renaming to the same name again changes nothing and writes nothing.
  const before = await db.auditLog.count({ where: { entityType: "brand" } });
  ok(await renameBrand(actorOf(staff), { id: b.id, name: "Other Company" }));
  expect(await db.auditLog.count({ where: { entityType: "brand" } })).toBe(before);

  const cat = await db.category.findFirstOrThrow({ where: { slug: "equipment" } });
  await db.product.createMany({
    data: [1, 2].map((n) => ({ categoryId: cat.id, brandId: a.id, name: `P${n}`, slug: `p${n}`, inventoryModel: "QUANTITY" as const })),
  });
  expect(await deleteBrand(actorOf(owner), { id: a.id })).toEqual({ ok: false, error: "Used by 2 products." });
  expect(await deleteBrand(actorOf(staff), { id: b.id })).toEqual({ ok: false, error: NO_DELETE });
  ok(await deleteBrand(actorOf(owner), { id: b.id }));
  expect(await db.brand.findUnique({ where: { id: b.id } })).toBeNull();

  const list = ok(await listBrands(actorOf(staff)));
  expect(list.brands.find((x) => x.id === a.id)?.productCount).toBe(2);
  expect((await db.auditLog.findMany({ where: { entityType: "brand" }, orderBy: { createdAt: "asc" } })).map((r) => r.action)).toEqual([
    "brand.created",
    "brand.created",
    "brand.renamed",
    "brand.deleted",
  ]);
  expect(await createBrand(actorOf(owner, { status: "DISABLED" }), { name: "Nope" })).toEqual({
    ok: false,
    error: "You don't have permission to edit the catalogue.",
  });
});
