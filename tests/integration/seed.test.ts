import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { seed } from "../../prisma/seed";
import { sampleOrders, specimens } from "@/data/sample";
import { db, resetData } from "./helpers";

const counts = async () => ({
  products: await db.product.count(),
  specimens: await db.specimen.count(),
  variants: await db.productVariant.count(),
  orders: await db.order.count(),
  customers: await db.customer.count(),
  categories: await db.category.count(),
});

beforeAll(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

describe("seed", () => {
  test("seeds every sample specimen with its code", async () => {
    const codes = (await db.specimen.findMany({ select: { code: true } })).map((s) => s.code).sort();
    expect(codes).toEqual(specimens.map((s) => s.code).sort());
  });

  test("prices and statuses match sample data", async () => {
    const rows = await db.specimen.findMany();
    for (const s of specimens) {
      const row = rows.find((r) => r.code === s.code)!;
      expect([row.priceCents, row.status]).toEqual([s.priceCents, s.status]);
    }
  });

  test("reserved specimens are held by their test orders", async () => {
    const held = await db.specimen.findMany({ where: { status: "RESERVED" }, include: { reservedOrder: true }, orderBy: { code: "asc" } });
    expect(held.map((s) => [s.code, s.reservedOrder?.number, s.reservedOrder?.status])).toEqual([
      ["CF-LPS-0084", "CF-10044", "PENDING_PAYMENT"],
      ["CF-SPS-0139", "CF-10043", "PENDING_PAYMENT"],
    ]);
  });

  test("sample orders keep their numbers and statuses", async () => {
    for (const o of sampleOrders) {
      const row = await db.order.findUniqueOrThrow({ where: { number: o.number }, include: { items: true } });
      expect(row.paymentStatus).toBe(o.payment);
      expect(row.fulfilmentStatus).toBe(o.fulfilment);
      expect(row.items).toHaveLength(o.items);
      expect(row.totalCents).toBe(row.items.reduce((sum, i) => sum + i.lineTotalCents, 0));
    }
  });

  test("quantity products have stock rows", async () => {
    const variants = await db.productVariant.findMany({ include: { inventoryItem: true } });
    expect(variants.length).toBeGreaterThan(0);
    expect(variants.every((v) => v.inventoryItem !== null)).toBe(true);
  });

  test("moves sequences past seeded numbers", async () => {
    expect((await db.orderSequence.findUniqueOrThrow({ where: { id: 1 } })).nextValue).toBe(10045);
    const seq = Object.fromEntries((await db.specimenSequence.findMany()).map((s) => [s.prefix, s.nextValue]));
    expect(seq).toEqual({ SPS: 147, LPS: 91, MUS: 53 });
  });

  test("marks the data as test data", async () => {
    expect((await db.setting.findUniqueOrThrow({ where: { key: "seed.testData" } })).value).toBe(true);
    const customers = await db.customer.findMany();
    expect(customers.length).toBe(5);
    expect(customers.every((c) => c.notes?.startsWith("[TEST]") && c.email.endsWith("@example.test"))).toBe(true);
  });

  test("sets the default staff permissions", async () => {
    expect((await db.setting.findUniqueOrThrow({ where: { key: "staffPermissions" } })).value).toEqual({
      viewRevenue: false,
      publish: true,
      changePrices: false,
    });
  });

  test("running twice creates no duplicates", async () => {
    const before = await counts();
    await seed(db);
    expect(await counts()).toEqual(before);
  });

  test("refuses in production without the flag", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await expect(seed(db)).rejects.toThrow("Refusing to load TEST data in production");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
