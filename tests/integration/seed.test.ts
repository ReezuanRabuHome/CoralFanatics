import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { seed } from "../../prisma/seed";
import { sampleOrders, specimens } from "../../prisma/seed-data";
import { db, resetData, CHANGI_ROAD, YISHUN } from "./helpers";

const counts = async () => ({
  products: await db.product.count(),
  specimens: await db.specimen.count(),
  variants: await db.productVariant.count(),
  orders: await db.order.count(),
  customers: await db.customer.count(),
  categories: await db.category.count(),
  photos: await db.productImage.count(),
  payments: await db.payment.count(),
});

beforeAll(async () => {
  await resetData();
  await seed(db);
});
afterAll(() => db.$disconnect());

describe("seed", () => {
  test("seeds every sample specimen; mushroom corals are CF-SFT with the sample numbers", async () => {
    const codes = (await db.specimen.findMany({ select: { code: true } })).map((s) => s.code).sort();
    expect(codes).toEqual(specimens.map((s) => s.code.replace("CF-MUS-", "CF-SFT-")).sort());
  });

  test("coral categories carry their codes", async () => {
    const corals = await db.category.findFirstOrThrow({ where: { slug: "corals", parentId: null } });
    const kids = await db.category.findMany({ where: { parentId: corals.id }, orderBy: { specimenCode: "asc" } });
    expect(kids.map((k) => [k.specimenCode, k.name])).toEqual([
      ["LPS", "LPS"],
      ["SFT", "Soft corals"],
      ["SPS", "SPS"],
    ]);
  });

  test("Mushrooms sits under Soft corals and holds the mushroom species", async () => {
    const sft = await db.category.findFirstOrThrow({ where: { specimenCode: "SFT" } });
    const mush = await db.category.findFirstOrThrow({ where: { parentId: sft.id, name: "Mushrooms" } });
    const species = await db.product.findMany({ where: { categoryId: mush.id } });
    expect(species.map((p) => p.slug).sort()).toEqual(["bounce-mushroom", "jawbreaker-mushroom", "ricordea-florida", "ricordea-yuma"]);
  });

  test("sold sample corals keep their sale price; published ones have a first-published date", async () => {
    const sold = await db.specimen.findMany({ where: { status: "SOLD" } });
    expect(sold.length).toBeGreaterThan(0);
    expect(sold.every((s) => s.soldPriceCents === s.priceCents)).toBe(true);
    const live = await db.specimen.findMany({ where: { status: { not: "DRAFT" } } });
    expect(live.every((s) => s.firstPublishedAt !== null)).toBe(true);
  });

  test("prices and statuses match sample data", async () => {
    const rows = await db.specimen.findMany();
    for (const s of specimens) {
      const row = rows.find((r) => r.code === s.code.replace("CF-MUS-", "CF-SFT-"))!;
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

  test("each paid sample order has one completed test payment for its total", async () => {
    const paid = sampleOrders.filter((o) => o.payment === "PAID");
    expect(paid.length).toBeGreaterThan(0);
    for (const o of paid) {
      const row = await db.order.findUniqueOrThrow({ where: { number: o.number }, include: { payments: true } });
      expect(row.payments.map((p) => [p.status, p.amountCents, p.refundedCents, p.providerPaymentRequestId])).toEqual([
        ["COMPLETED", row.totalCents, 0, `seed-pr-${o.number}`],
      ]);
      expect(row.payments[0]!.paidAt!.getTime()).toBeGreaterThan(row.createdAt.getTime());
    }
    // Unpaid orders took no money.
    expect(await db.payment.count({ where: { order: { paymentStatus: { notIn: ["PAID"] } } } })).toBe(0);
  });

  test("quantity products have stock rows, and the TEST stock sits at both outlets", async () => {
    const variants = await db.productVariant.findMany({ include: { inventoryItems: true } });
    expect(variants.length).toBeGreaterThan(0);
    expect(variants.every((v) => v.inventoryItems.length > 0)).toBe(true);
    const at = await db.inventoryItem.groupBy({ by: ["outletId"], _sum: { onHand: true } });
    expect(at.map((a) => a.outletId).sort()).toEqual([CHANGI_ROAD, YISHUN]);
    const pieces = await db.specimen.groupBy({ by: ["outletId"], _count: true });
    expect(pieces.map((a) => a.outletId).sort()).toEqual([CHANGI_ROAD, YISHUN]);
  });

  test("paid TEST orders say where their counted lines came from, so a cancel returns stock (review M9)", async () => {
    const paid = await db.order.findMany({
      where: { paymentStatus: "PAID", items: { some: { variantId: { not: null } } } },
      include: { items: true, reservations: true },
    });
    expect(paid.length).toBeGreaterThan(0);
    for (const o of paid) {
      const counted = o.items.filter((i) => i.variantId).reduce((n, i) => n + i.quantity, 0);
      expect(
        o.reservations.filter((r) => r.status === "CONSUMED").reduce((n, r) => n + r.quantity, 0),
        o.number,
      ).toBe(counted);
    }
    // Seeding twice keeps one set.
    await seed(db);
    const again = await db.stockReservation.count();
    expect(again).toBe(paid.reduce((n, o) => n + o.reservations.length, 0));
  });

  test("moves sequences past seeded numbers", async () => {
    expect((await db.orderSequence.findUniqueOrThrow({ where: { id: 1 } })).nextValue).toBe(10045);
    const seq = Object.fromEntries((await db.specimenSequence.findMany()).map((s) => [s.prefix, s.nextValue]));
    expect(seq).toEqual({ SPS: 147, LPS: 91, SFT: 53 });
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
