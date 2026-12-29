import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { seed } from "../../prisma/seed";
import { createCategory, listCategoryTree, moveCategory, renameCategory, setCategoryCode, setCategoryHidden } from "@/modules/catalog/categories";
import { createCoral } from "@/modules/livestock/service";
import { archiveSpecies, createSpecies, listSpecies, updateSpecies } from "@/modules/catalog/species";
import { setInventoryModel } from "@/modules/catalog/products";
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
    expect(await createCategory(actorOf(owner), { parentId: acropora.id, name: "Too deep" })).toEqual({
      ok: false,
      error: "Categories go at most three levels deep.",
    });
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
      error: "Only coral, fish and invertebrate categories have an ID code.",
    });
  });

  test("Fish takes the code FSH; a unique fish species gets CF-FSH-0001", async () => {
    const fish = await cat({ slug: "fish" });
    expect((await setCategoryCode(actorOf(owner), { id: fish.id, code: "FSH" })).ok).toBe(true);
    const sp = await createSpecies(actorOf(staff), {
      name: "Yellow Tang",
      scientificName: "Zebrasoma flavescens",
      categoryId: fish.id,
      care: {},
      colourTags: [],
      description: "",
      highlights: [],
    });
    if (!sp.ok) throw new Error(sp.error);
    const piece = await createCoral(actorOf(staff), { speciesId: sp.id, priceCents: 4500, uploadIds: [] });
    if (!piece.ok) throw new Error(piece.error);
    expect(piece.code).toBe("CF-FSH-0001");
  });

  test("a fish species without a coded category can't get unique pieces", async () => {
    const fish = await cat({ slug: "fish" });
    // Fish has FSH from the base catalogue; a database set up before that (or a code taken off) has none.
    await db.category.update({ where: { id: fish.id }, data: { specimenCode: null } });
    const body = { name: "Yellow Tang", categoryId: fish.id, care: {}, colourTags: [], description: "", highlights: [] };
    expect(await createSpecies(actorOf(staff), body)).toEqual({ ok: false, error: "Give Fish an ID code on the Categories page first." });
    // A fish product that is already there can't be switched to unique pieces either.
    const product = await db.product.findFirstOrThrow({ where: { category: { slug: "pumps" } } });
    await db.product.update({ where: { id: product.id }, data: { status: "DRAFT", categoryId: fish.id, isLivestock: true } });
    expect(await setInventoryModel(actorOf(staff), { id: product.id, model: "SPECIMEN" })).toEqual({
      ok: false,
      error: "Give Fish an ID code on the Categories page first.",
    });
  });

  test("Equipment can't take a code", async () => {
    const equipment = await cat({ slug: "equipment", parentId: null });
    const pumps = await cat({ name: "Pumps" });
    expect(await createCategory(actorOf(owner), { parentId: equipment.id, name: "Heaters", code: "HTR" })).toEqual({
      ok: false,
      error: "Only coral, fish and invertebrate categories have an ID code.",
    });
    expect(await setCategoryCode(actorOf(owner), { id: pumps.id, code: "PMP" })).toEqual({
      ok: false,
      error: "Only coral, fish and invertebrate categories have an ID code.",
    });
  });

  test("a code can change before any coral uses it, and is locked after", async () => {
    const corals = await cat({ slug: "corals", parentId: null });
    const r = await createCategory(actorOf(owner), { parentId: corals.id, name: "Zoanthids", code: "ZOA" });
    if (!r.ok) throw new Error(r.error);
    expect((await setCategoryCode(actorOf(owner), { id: r.id, code: "ZOE" })).ok).toBe(true);
    const sps = await cat({ specimenCode: "SPS" });
    expect(await setCategoryCode(actorOf(owner), { id: sps.id, code: "SPX" })).toEqual({
      ok: false,
      error: "This code is already used in IDs and can't change.",
    });
  });

  test("once a code has issued an ID it stays locked and can't be given to another category", async () => {
    const corals = await cat({ slug: "corals", parentId: null });
    const r = await createCategory(actorOf(owner), { parentId: corals.id, name: "Zoanthids", code: "ZOA" });
    if (!r.ok) throw new Error(r.error);
    // A coral was given CF-ZOA-0001 and later its species moved away: the category has no corals now.
    await db.specimenSequence.create({ data: { prefix: "ZOA", nextValue: 2 } });
    expect(await setCategoryCode(actorOf(owner), { id: r.id, code: "ZOB" })).toEqual({
      ok: false,
      error: "This code is already used in IDs and can't change.",
    });
    const tree = await listCategoryTree(actorOf(owner));
    if (!tree.ok) throw new Error(tree.error);
    expect(tree.groups.find((g) => g.slug === "corals")!.children.find((c) => c.specimenCode === "ZOA")).toMatchObject({ codeLocked: true });
    // A retired code (category renamed away from it before the fix, or deleted) can't be reused.
    await db.specimenSequence.create({ data: { prefix: "OLD", nextValue: 5 } });
    expect(await createCategory(actorOf(owner), { parentId: corals.id, name: "Other", code: "OLD" })).toEqual({
      ok: false,
      error: "That code was used for earlier IDs and can't be reused.",
    });
  });

  test("the tree shows codes, lock state and coral counts", async () => {
    const r = await listCategoryTree(actorOf(staff));
    if (!r.ok) throw new Error(r.error);
    const corals = r.groups.find((g) => g.slug === "corals")!;
    const sft = corals.children.find((c) => c.specimenCode === "SFT")!;
    expect(sft).toMatchObject({ name: "Soft corals", codeLocked: true });
    expect(sft.children.map((c) => c.name)).toContain("Mushrooms");
    expect(sft.specimenCount).toBe(5);
    const fish = r.groups.find((g) => g.slug === "marine-life")!.children.find((c) => c.name === "Fish")!;
    expect(fish.productCount).toBe(6); // counts products in its sub-categories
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

describe("species", () => {
  const input = async (extra: Record<string, unknown> = {}) => ({
    name: "Tricolour Valida",
    scientificName: "Acropora valida",
    categoryId: (await cat({ name: "Acropora" })).id,
    care: { lighting: "High", flow: "High", placement: "Upper", difficulty: "Expert", growth: "Moderate", reefSafe: true, temperament: "Peaceful" },
    colourTags: ["Purple", "Green"],
    description: "A **striking** colony.\n\n- Needs stable alkalinity",
    highlights: ["Grown in house"],
    ...extra,
  });

  test("create and update round-trip every field", async () => {
    const r = await createSpecies(actorOf(staff), await input());
    if (!r.ok) throw new Error(r.error);
    const row = await db.product.findUniqueOrThrow({ where: { id: r.id } });
    expect(row).toMatchObject({
      name: "Tricolour Valida",
      slug: "tricolour-valida",
      scientificName: "Acropora valida",
      inventoryModel: "SPECIMEN",
      isLivestock: true,
      colourTags: ["Purple", "Green"],
      highlights: ["Grown in house"],
      descriptionJson: { text: "A **striking** colony.\n\n- Needs stable alkalinity" },
    });
    expect(row.careProfile).toMatchObject({ lighting: "High", reefSafe: true });
    expect((await updateSpecies(actorOf(staff), { id: r.id, ...(await input({ name: "Tricolour Valida (WWC)" })) })).ok).toBe(true);
    expect((await db.product.findUniqueOrThrow({ where: { id: r.id } })).name).toBe("Tricolour Valida (WWC)");
  });

  test("a species must sit in a coral, fish or invertebrate category", async () => {
    const pumps = await cat({ name: "Pumps" });
    expect(await createSpecies(actorOf(staff), await input({ categoryId: pumps.id }))).toEqual({
      ok: false,
      error: "Choose a coral, fish or invertebrate category.",
    });
  });

  const MOVE_CORAL = "Corals move between the Corals categories only.";
  const MOVE_FISH = "Fish and inverts move between the Marine life categories only.";
  const codedFish = async () => {
    const fish = await cat({ slug: "fish" });
    await db.category.update({ where: { id: fish.id }, data: { specimenCode: "FSH" } });
    return fish;
  };

  test("a coral species can't be moved into Fish (edit)", async () => {
    const fish = await codedFish();
    const fox = await db.product.findFirstOrThrow({ where: { inventoryModel: "SPECIMEN" } });
    const full = { ...(await input()), name: fox.name };
    expect(await updateSpecies(actorOf(staff), { id: fox.id, ...full, categoryId: fish.id })).toEqual({ ok: false, error: MOVE_CORAL });
  });

  test("a unique fish can't be moved into a coral category", async () => {
    const fish = await codedFish();
    const r = await createSpecies(actorOf(staff), await input({ name: "Yellow Tang", categoryId: fish.id }));
    if (!r.ok) throw new Error(r.error);
    expect(await updateSpecies(actorOf(staff), { id: r.id, ...(await input({ name: "Yellow Tang" })) })).toEqual({ ok: false, error: MOVE_FISH });
  });

  test("a duplicate name gets its own slug", async () => {
    const r = await createSpecies(actorOf(staff), await input({ name: "Fox Flame Acropora" }));
    if (!r.ok) throw new Error(r.error);
    expect((await db.product.findUniqueOrThrow({ where: { id: r.id } })).slug).toBe("fox-flame-acropora-2");
  });

  test("archiving is refused while a coral is on sale, and Staff can't archive", async () => {
    const fox = await db.product.findUniqueOrThrow({ where: { slug: "fox-flame-acropora" } });
    expect(await archiveSpecies(actorOf(owner), { id: fox.id })).toEqual({ ok: false, error: "This species still has corals on sale or in a checkout." });
    const r = await createSpecies(actorOf(staff), await input());
    if (!r.ok) throw new Error(r.error);
    expect(await archiveSpecies(actorOf(staff), { id: r.id })).toEqual({ ok: false, error: "You don't have permission to archive." });
    expect((await archiveSpecies(actorOf(owner), { id: r.id })).ok).toBe(true);
    expect((await db.product.findUniqueOrThrow({ where: { id: r.id } })).status).toBe("ARCHIVED");
  });

  test("the list searches names and shows coral counts", async () => {
    const r = await listSpecies(actorOf(staff), { q: "fox" });
    if (!r.ok) throw new Error(r.error);
    expect(r.species.map((s) => s.name)).toEqual(["Fox Flame Acropora"]);
    expect(r.species[0]).toMatchObject({ categoryPath: "SPS › Acropora", counts: { AVAILABLE: 2, RESERVED: 1 } });
  });

  test("changes are audited", async () => {
    const r = await createSpecies(actorOf(staff), await input());
    if (!r.ok) throw new Error(r.error);
    await updateSpecies(actorOf(staff), { id: r.id, ...(await input({ highlights: ["Grown in house", "Colony from 2024"] })) });
    expect((await db.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map((a) => a.action)).toEqual(["species.created", "species.updated"]);
  });

  test("saving without changes writes no history", async () => {
    const r = await createSpecies(actorOf(staff), await input());
    if (!r.ok) throw new Error(r.error);
    expect(await updateSpecies(actorOf(staff), { id: r.id, ...(await input()) })).toMatchObject({ ok: true });
    expect((await db.auditLog.findMany({ orderBy: { createdAt: "asc" } })).map((a) => a.action)).toEqual(["species.created"]);
  });
});
