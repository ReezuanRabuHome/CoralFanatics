import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { seed } from "../../prisma/seed";
import {
  createCategory,
  listCategoryTree,
  moveCategory,
  renameCategory,
  setCategoryCode,
  setCategoryHidden,
} from "@/modules/catalog/categories";
import { actorOf, createUser, db, resetData } from "./helpers";

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;
const cat = (where: Record<string, unknown>) => db.category.findFirstOrThrow({ where });

beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(() => db.$disconnect());

describe("categories", () => {
  test("staff can add a sub-category under SPS", async () => {
    const sps = await cat({ specimenCode: "SPS" });
    const r = await createCategory(actorOf(staff), { parentId: sps.id, name: "Stylophora" });
    expect(r.ok).toBe(true);
    expect(await cat({ parentId: sps.id, name: "Stylophora" })).toMatchObject({ slug: "stylophora", isLivestock: true, specimenCode: null });
  });

  test("a fourth level is refused", async () => {
    const acropora = await cat({ name: "Acropora" });
    expect(await createCategory(actorOf(owner), { parentId: acropora.id, name: "Too deep" })).toEqual({ ok: false, error: "Categories go at most three levels deep." });
  });

  test("a new coral category needs a valid, unused code", async () => {
    const corals = await cat({ slug: "corals", parentId: null });
    expect((await createCategory(actorOf(owner), { parentId: corals.id, name: "Zoanthids" })).ok).toBe(false);
    expect(await createCategory(actorOf(owner), { parentId: corals.id, name: "Zoanthids", code: "zo" })).toEqual({
      ok: false,
      error: "Choose a three-letter code in capital letters, e.g. SFT.",
    });
    expect(await createCategory(actorOf(owner), { parentId: corals.id, name: "Zoanthids", code: "SPS" })).toEqual({
      ok: false,
      error: "That code is already used by another category.",
    });
    expect((await createCategory(actorOf(owner), { parentId: corals.id, name: "Zoanthids", code: "ZOA" })).ok).toBe(true);
  });

  test("only coral categories get a code", async () => {
    const equipment = await cat({ slug: "equipment", parentId: null });
    expect(await createCategory(actorOf(owner), { parentId: equipment.id, name: "Heaters", code: "HTR" })).toEqual({
      ok: false,
      error: "Only coral categories have an ID code.",
    });
  });

  test("a code can change before any coral uses it, and is locked after", async () => {
    const corals = await cat({ slug: "corals", parentId: null });
    const r = await createCategory(actorOf(owner), { parentId: corals.id, name: "Zoanthids", code: "ZOA" });
    if (!r.ok) throw new Error(r.error);
    expect((await setCategoryCode(actorOf(owner), { id: r.id, code: "ZOE" })).ok).toBe(true);
    const sps = await cat({ specimenCode: "SPS" });
    expect(await setCategoryCode(actorOf(owner), { id: sps.id, code: "SPX" })).toEqual({ ok: false, error: "This code is in use by corals and can't change." });
  });

  test("the tree shows codes, lock state and coral counts", async () => {
    const r = await listCategoryTree(actorOf(staff));
    if (!r.ok) throw new Error(r.error);
    const corals = r.groups.find((g) => g.slug === "corals")!;
    const sft = corals.children.find((c) => c.specimenCode === "SFT")!;
    expect(sft).toMatchObject({ name: "Soft corals", codeLocked: true });
    expect(sft.children.map((c) => c.name)).toContain("Mushrooms");
    expect(sft.specimenCount).toBe(5);
  });

  test("moving up and down reorders siblings only", async () => {
    const corals = await cat({ slug: "corals", parentId: null });
    const before = (await db.category.findMany({ where: { parentId: corals.id }, orderBy: { sortOrder: "asc" } })).map((c) => c.name);
    expect(before).toEqual(["SPS", "LPS", "Soft corals"]);
    const lps = await cat({ specimenCode: "LPS" });
    expect((await moveCategory(actorOf(staff), { id: lps.id, direction: "up" })).ok).toBe(true);
    const after = (await db.category.findMany({ where: { parentId: corals.id }, orderBy: { sortOrder: "asc" } })).map((c) => c.name);
    expect(after).toEqual(["LPS", "SPS", "Soft corals"]);
    expect((await moveCategory(actorOf(staff), { id: lps.id, direction: "up" })).ok).toBe(true); // already first: no change, no error
  });

  test("rename and hide", async () => {
    const sft = await cat({ specimenCode: "SFT" });
    expect((await renameCategory(actorOf(staff), { id: sft.id, name: "Soft & leather corals" })).ok).toBe(true);
    expect((await setCategoryHidden(actorOf(staff), { id: sft.id, hidden: true })).ok).toBe(true);
    expect(await db.category.findUniqueOrThrow({ where: { id: sft.id } })).toMatchObject({ name: "Soft & leather corals", status: "HIDDEN" });
  });

  test("a disabled user is refused", async () => {
    const sps = await cat({ specimenCode: "SPS" });
    expect(await createCategory(actorOf(staff, { status: "DISABLED" }), { parentId: sps.id, name: "X" })).toEqual({
      ok: false,
      error: "You don't have permission to edit the catalogue.",
    });
  });

  test("each change writes one audit row", async () => {
    const sps = await cat({ specimenCode: "SPS" });
    await createCategory(actorOf(staff), { parentId: sps.id, name: "Stylophora" });
    await renameCategory(actorOf(staff), { id: sps.id, name: "SPS corals" });
    const actions = (await db.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(["category.created", "category.renamed"]);
  });
});
