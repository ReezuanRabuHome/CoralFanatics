import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { seed } from "../../prisma/seed";
import { listCorals } from "@/modules/livestock/service";
import { CORAL_SORTS, type CoralQuery } from "@/modules/livestock/list-query";
import { parseDayRange } from "@/modules/shared/table-query";
import { actorOf, createUser, db, resetData } from "./helpers";

type U = Awaited<ReturnType<typeof createUser>>;
let staff: U;

const cat = (name: string) => db.category.findFirstOrThrow({ where: { name } });
const list = async (q: Omit<CoralQuery, "view"> = {}) => {
  const r = await listCorals(actorOf(staff), q);
  if (!r.ok) throw new Error(r.error);
  return r;
};
const codes = async (q: Omit<CoralQuery, "view">) => (await list(q)).corals.map((c) => c.code);
const dbCodes = async (where: Prisma.SpecimenWhereInput) => (await db.specimen.findMany({ where, select: { code: true } })).map((s) => s.code).sort();

beforeEach(async () => {
  await resetData();
  await seed(db);
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(() => db.$disconnect());

describe("category filter", () => {
  test("SPS includes its sub-categories; a sub-category narrows to itself", async () => {
    const sps = await cat("SPS");
    const all = await codes({ categoryIds: [sps.id] });
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((c) => c.startsWith("CF-SPS-"))).toBe(true);
    expect([...all].sort()).toEqual(await dbCodes({ code: { startsWith: "CF-SPS-" } }));
    const acropora = await cat("Acropora");
    expect((await codes({ categoryIds: [acropora.id] })).sort()).toEqual(await dbCodes({ product: { categoryId: acropora.id } }));
  });

  test("a parent and its child ticked together give no duplicates", async () => {
    const [sps, acropora] = [await cat("SPS"), await cat("Acropora")];
    const both = await codes({ categoryIds: [sps.id, acropora.id] });
    expect(new Set(both).size).toBe(both.length);
    expect(both.sort()).toEqual((await codes({ categoryIds: [sps.id] })).sort());
  });

  test("a species moved to another category follows its new category; its corals keep their IDs", async () => {
    const hammer = await db.product.findUniqueOrThrow({ where: { slug: "hammer-coral" } });
    const before = await dbCodes({ productId: hammer.id });
    await db.product.update({ where: { id: hammer.id }, data: { categoryId: (await cat("Acropora")).id } });
    const sps = await codes({ categoryIds: [(await cat("SPS")).id] });
    for (const c of before) expect(sps).toContain(c);
    expect(before.every((c) => c.startsWith("CF-LPS-"))).toBe(true);
    expect(await codes({ categoryIds: [(await cat("LPS")).id] })).not.toContain(before[0]);
  });

  test("tab counts follow the category filter", async () => {
    const sps = await cat("SPS");
    const r = await list({ categoryIds: [sps.id], status: ["AVAILABLE"] });
    const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
    expect(total).toBe(await db.specimen.count({ where: { code: { startsWith: "CF-SPS-" } } }));
    expect(r.counts.AVAILABLE).toBe(await db.specimen.count({ where: { code: { startsWith: "CF-SPS-" }, status: "AVAILABLE" } }));
    expect(r.corals.length).toBe(r.counts.AVAILABLE);
  });

  test("an unknown category id matches nothing rather than failing", async () => {
    expect(await codes({ categoryIds: ["clx00000000000000000nope0"] })).toEqual([]);
  });
});

describe("column filters", () => {
  test("each filter narrows the list", async () => {
    expect(await codes({ id: "0142" })).toEqual(["CF-SPS-0142"]);
    const fox = await db.product.findUniqueOrThrow({ where: { slug: "fox-flame-acropora" } });
    expect((await codes({ speciesIds: [fox.id] })).sort()).toEqual(await dbCodes({ productId: fox.id }));
    expect((await codes({ price: { from: 8000, to: 9000 } })).sort()).toEqual(await dbCodes({ priceCents: { gte: 8000, lte: 9000 } }));
    expect((await codes({ status: ["SOLD", "RESERVED"] })).sort()).toEqual(await dbCodes({ status: { in: ["SOLD", "RESERVED"] } }));
    const listed = parseDayRange("2026-01-01~2026-11-15")!;
    expect((await codes({ listed })).sort()).toEqual(await dbCodes({ publishedAt: { gte: listed.from, lte: listed.to } }));
    const cutoff = new Date(Date.now() - 30 * 86_400_000);
    expect((await codes({ days: { from: 30 } })).sort()).toEqual(await dbCodes({ publishedAt: { lte: cutoff }, status: { not: "DRAFT" } }));
    expect((await codes({ paid: { from: 1 } })).sort()).toEqual(await dbCodes({ soldPriceCents: { gte: 1 } }));
  });

  test("a sale at 23:30 Singapore time counts on that Singapore day", async () => {
    await db.specimen.update({
      where: { code: "CF-SPS-0142" },
      data: { status: "SOLD", soldChannel: "IN_STORE", soldAt: new Date("2026-11-30T15:30:00Z"), soldPriceCents: 8000 },
    });
    expect(await codes({ sold: parseDayRange("2026-11-30~2026-11-30") })).toContain("CF-SPS-0142");
    expect(await codes({ sold: parseDayRange("2026-12-01~2026-12-01") })).not.toContain("CF-SPS-0142");
  });

  test("the species facet ignores the species filter but respects the others", async () => {
    const sps = await cat("SPS");
    const fox = await db.product.findUniqueOrThrow({ where: { slug: "fox-flame-acropora" } });
    const r = await list({ categoryIds: [sps.id], speciesIds: [fox.id] });
    expect(r.corals.every((c) => c.species === "Fox Flame Acropora")).toBe(true);
    const names = r.facets.species.map((s) => s.name);
    expect(names).toContain("Fox Flame Acropora");
    expect(names).toContain("Lime Acropora");
    expect(names).not.toContain("Hammer Coral");
    expect(r.facets.species.find((s) => s.id === fox.id)!.count).toBe(await db.specimen.count({ where: { productId: fox.id } }));
  });

  test("the category facet is the coral tree, top categories at depth 2 under Corals", async () => {
    const { facets } = await list();
    const byName = Object.fromEntries(facets.categories.map((c) => [c.name, c]));
    expect(byName.Corals).toMatchObject({ depth: 1, parentId: null });
    expect(byName.SPS).toMatchObject({ depth: 2, parentId: byName.Corals!.id });
    expect(byName.Acropora).toMatchObject({ depth: 3, parentId: byName.SPS!.id });
    expect(facets.categories.findIndex((c) => c.name === "Acropora")).toBeGreaterThan(facets.categories.findIndex((c) => c.name === "SPS"));
  });

  test("the livestock category filter includes Marine life", async () => {
    const { facets } = await list();
    const byName = Object.fromEntries(facets.categories.map((c) => [c.name, c]));
    expect(byName["Marine life"]).toMatchObject({ depth: 1, parentId: null });
    expect(byName.Fish).toMatchObject({ depth: 2, parentId: byName["Marine life"]!.id });
    expect(byName.Invertebrates).toMatchObject({ depth: 2, parentId: byName["Marine life"]!.id });
    const names = facets.categories.map((c) => c.name);
    expect(names.indexOf("Marine life")).toBeGreaterThan(names.indexOf("Acropora"));
    // Ticking a group takes in everything under it.
    const marine = await list({ categoryIds: [byName["Marine life"]!.id] });
    expect(marine.corals).toHaveLength(0);
  });

  test("list items carry category names and sale details", async () => {
    const r = await list({ id: "0142" });
    expect(r.corals[0]).toMatchObject({ code: "CF-SPS-0142", topCategory: "SPS", subCategory: "Acropora", soldAt: null, soldPriceCents: null });
  });
});

describe("names for ticked species", () => {
  test("a ticked species with no corals under the other filters keeps its name, with count 0", async () => {
    const lime = await db.product.findUniqueOrThrow({ where: { slug: "lime-acropora" } });
    const r = await list({ status: ["SOLD"], speciesIds: [lime.id] });
    expect(r.corals).toEqual([]);
    expect(r.facets.species.find((s) => s.id === lime.id)).toEqual({ id: lime.id, name: "Lime Acropora", count: 0 });
  });
});

describe("sorting", () => {
  test("sorting by category groups rows by the category shown, in tree order, then by ID", async () => {
    const hammer = await db.product.findUniqueOrThrow({ where: { slug: "hammer-coral" } });
    await db.product.update({ where: { id: hammer.id }, data: { categoryId: (await cat("Acropora")).id } });
    for (const dir of ["asc", "desc"] as const) {
      const r = await list({ sort: { key: "category", dir } });
      const order = r.facets.categories.map((c) => c.id);
      const pos = r.corals.map((c) => order.indexOf(c.categoryId));
      for (let i = 1; i < pos.length; i++) {
        const step = dir === "asc" ? pos[i]! - pos[i - 1]! : pos[i - 1]! - pos[i]!;
        expect(step, `${dir} at ${r.corals[i]!.code}`).toBeGreaterThanOrEqual(0);
        if (pos[i] === pos[i - 1]) expect(r.corals[i - 1]!.code < r.corals[i]!.code).toBe(true);
      }
      // The moved Hammer corals (CF-LPS-…) sit with the other Acropora rows.
      const acro = r.corals.filter((c) => c.subCategory === "Acropora").map((c) => r.corals.indexOf(c));
      expect(acro.at(-1)! - acro[0]! + 1).toBe(acro.length);
    }
  });

  const field: Record<(typeof CORAL_SORTS)[number], (c: Awaited<ReturnType<typeof list>>["corals"][number]) => string | number | null> = {
    id: (c) => c.code,
    category: () => null, // checked by its own test (tree order)
    species: (c) => c.species,
    price: (c) => c.priceCents,
    status: (c) => c.status,
    listed: (c) => c.publishedAt?.getTime() ?? null,
    days: (c) => c.daysListed,
    sold: (c) => c.soldAt?.getTime() ?? null,
    paid: (c) => c.soldPriceCents,
  };
  const STATUS_ORDER = ["DRAFT", "AVAILABLE", "RESERVED", "SOLD", "UNAVAILABLE"];

  test("every sort key sorts both ways, nulls last, ties by ID", async () => {
    for (const key of CORAL_SORTS)
      for (const dir of ["asc", "desc"] as const) {
        const rows = (await list({ status: undefined, sort: { key, dir } })).corals;
        const vals = rows.map(field[key]);
        const firstNull = vals.findIndex((v) => v === null);
        if (firstNull >= 0)
          expect(
            vals.slice(firstNull).every((v) => v === null),
            `${key} ${dir}: nulls last`,
          ).toBe(true);
        for (let i = 1; i < rows.length; i++) {
          const [a, b] = [vals[i - 1]!, vals[i]!];
          if (a === null || b === null) continue;
          const cmp =
            key === "status"
              ? STATUS_ORDER.indexOf(a as string) - STATUS_ORDER.indexOf(b as string)
              : typeof a === "number"
                ? a - (b as number)
                : (a as string).localeCompare(b as string, "en", { sensitivity: "base" });
          const signed = dir === "asc" ? cmp : -cmp;
          expect(signed, `${key} ${dir} at ${rows[i]!.code}`).toBeLessThanOrEqual(0);
          if (cmp === 0 && key !== "id" && key !== "category") expect(rows[i - 1]!.code < rows[i]!.code, `${key} ${dir}: ties by ID`).toBe(true);
        }
      }
  });
});

describe("days listed", () => {
  test("days listed stops counting when a coral is sold", async () => {
    const day = 86_400_000;
    await db.specimen.update({
      where: { code: "CF-SPS-0142" },
      data: {
        status: "SOLD",
        soldChannel: "IN_STORE",
        soldPriceCents: 8000,
        publishedAt: new Date(Date.now() - 10 * day - 3_600_000),
        soldAt: new Date(Date.now() - 4 * day - 3_600_000),
      },
    });
    const r = await list({ id: "0142" });
    expect(r.corals[0]!.daysListed).toBe(6);
    // The days filter, the tab counts and the rows agree.
    const filtered = await list({ days: { from: 6, to: 6 } });
    expect(filtered.corals.map((c) => c.code)).toContain("CF-SPS-0142");
    expect(filtered.counts.SOLD).toBe(filtered.corals.filter((c) => c.status === "SOLD").length);
    expect(filtered.corals.length).toBe(Object.values(filtered.counts).reduce((a, b) => a + b, 0));
    expect(await codes({ days: { from: 10, to: 10 } })).not.toContain("CF-SPS-0142");
    // Sorting by days uses the same number.
    const sorted = await list({ sort: { key: "days", dir: "asc" }, status: ["SOLD", "AVAILABLE"] });
    const days = sorted.corals.map((c) => c.daysListed).filter((d): d is number => d !== null);
    expect(days).toEqual([...days].sort((a, b) => a - b));
    expect(sorted.corals.find((c) => c.code === "CF-SPS-0142")!.daysListed).toBe(6);
  });

  test("the days filter counts a coral still on sale to now, whatever the database's time zone", async () => {
    // Published 3 days less 4 hours ago: 2 whole days. (Read against a database in Singapore time, a count that mixed
    // zones would add 8 hours and say 3.)
    const day = 86_400_000;
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { status: "AVAILABLE", publishedAt: new Date(Date.now() - 3 * day + 4 * 3_600_000) } });
    expect(await codes({ days: { from: 2, to: 2 } })).toContain("CF-SPS-0142");
    expect(await codes({ days: { from: 3, to: 3 } })).not.toContain("CF-SPS-0142");
  });
});

describe("list queries", () => {
  test("a category filter costs no extra category queries", async () => {
    const sps = await cat("SPS");
    const spy = vi.spyOn(prisma.category, "findMany");
    try {
      const r = await listCorals(actorOf(staff), { categoryIds: [sps.id] });
      expect(r.ok).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("with details, one query also returns size, notes, reason and sale details", async () => {
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { sizeNote: "5 cm", specimenNotes: "tip colour" } });
    const r = await listCorals(actorOf(staff), { id: "0142" }, { details: true });
    if (!r.ok) throw new Error(r.error);
    expect(r.corals[0]).toMatchObject({ sizeNote: "5 cm", notes: "tip colour", unavailableReason: null, soldBy: null, orderNumber: null });
  });
});
