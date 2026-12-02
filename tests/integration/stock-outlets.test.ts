import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Counted stock per outlet (outlets design, decision 3): one row per (size, outlet), receiving, counting and moving
 * stock at an outlet, checkout holds that span outlets, the sale and a cancel each touching the outlet the units were
 * held at, and what shoppers see (the sum across open outlets).
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-stock-outlets";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-stock-outlets";
  return { port, apiKey: process.env.HITPAY_API_KEY };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: () => {} }) }));

import { actorOf, CHANGI_ROAD, createUser, db, resetData, YISHUN, CHANGI_HOURS } from "./helpers";
import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { adjustStock, countStock, listMovements, listStock, lowStockSummary, receiveStock, transferStock } from "@/modules/inventory/service";
import { closeOutlet, createOutlet } from "@/modules/outlets/service";
import { inventoryValuation } from "@/modules/reports/valuation";
import { getProduct } from "@/modules/storefront/products";

const fake = createRequire(import.meta.url)("../fakes/hitpay-server.cjs") as {
  start(o: { port?: number; salt: string; apiKey: string }): Promise<{ url: string; close(): Promise<void> }>;
};
let server: { url: string; close(): Promise<void> };
beforeAll(async () => {
  server = await fake.start({ port: FAKE.port, salt: "unused", apiKey: FAKE.apiKey });
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;
let salt: { productId: string; variantId: string; changi: string; yishun: string };

function ok<T extends object>(r: ({ ok: true } & T) | { ok: false; error: string }): { ok: true } & T {
  if (!r.ok) throw new Error(r.error);
  return r;
}
const row = (id: string) => db.inventoryItem.findUniqueOrThrow({ where: { id } });
const rowAt = (variantId: string, outletId: string) => db.inventoryItem.findUnique({ where: { variantId_outletId: { variantId, outletId } } });

beforeEach(async () => {
  await resetData();
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });
  const p = await db.product.create({
    data: { categoryId: equipment.id, name: "Reef Salt", slug: "reef-salt", inventoryModel: "QUANTITY", status: "PUBLISHED", publishedAt: new Date() },
  });
  const v = await db.productVariant.create({ data: { productId: p.id, name: "20 kg", sku: "SALT-20", priceCents: 4_500, costCents: 2_000 } });
  const changi = await db.inventoryItem.create({ data: { variantId: v.id, outletId: CHANGI_ROAD, onHand: 3, lowStockThreshold: 2 } });
  const yishun = await db.inventoryItem.create({ data: { variantId: v.id, outletId: YISHUN, onHand: 4, lowStockThreshold: 2 } });
  salt = { productId: p.id, variantId: v.id, changi: changi.id, yishun: yishun.id };
});

describe("stock at each outlet", () => {
  test("receiving at an outlet that never held the size makes its row there; the list shows one row per outlet", async () => {
    const tampines = ok(
      await createOutlet(actorOf(owner), { name: "Tampines", shortName: "Tampines", addressLines: "1 Tampines Walk", postalCode: "528523", hours: {} }),
    );
    ok(await receiveStock(actorOf(staff), { outletId: tampines.id, lines: [{ variantId: salt.variantId, quantity: 6 }], reference: "INV-7" }));
    const made = await rowAt(salt.variantId, tampines.id);
    expect(made).toMatchObject({ onHand: 6, reserved: 0, lowStockThreshold: 2 });
    const m = await db.inventoryMovement.findFirstOrThrow({ where: { inventoryItemId: made!.id } });
    expect(m).toMatchObject({ type: "RECEIVED", quantityDelta: 6, onHandAfter: 6, reference: "INV-7", userId: staff.id });
    const list = ok(await listStock(actorOf(staff), {}));
    expect(list.rows.map((r) => [r.outletName, r.onHand])).toEqual([
      ["Changi Road (Hexacube)", 3],
      ["Yishun", 4],
      ["Tampines", 6],
    ]);
    const only = ok(await listStock(actorOf(staff), { outletIds: [YISHUN] }));
    expect(only.rows.map((r) => r.inventoryItemId)).toEqual([salt.yishun]);
  });

  test("count and adjust act on one outlet's row; the history has an outlet column and filter", async () => {
    ok(await countStock(actorOf(staff), { inventoryItemId: salt.yishun, counted: 1 }));
    ok(await adjustStock(actorOf(staff), { inventoryItemId: salt.changi, reason: "damaged", quantity: 1 }));
    expect([(await row(salt.changi)).onHand, (await row(salt.yishun)).onHand]).toEqual([2, 1]);
    const all = ok(await listMovements(actorOf(staff), {}));
    expect(all.rows.map((r) => [r.type, r.outletName]).sort()).toEqual([
      ["ADJUSTMENT", "Yishun"],
      ["DAMAGE", "Changi Road (Hexacube)"],
    ]);
    const yishun = ok(await listMovements(actorOf(staff), { outletIds: [YISHUN] }));
    expect(yishun.rows.map((r) => r.type)).toEqual(["ADJUSTMENT"]);
  });

  test("low stock is per outlet: Yishun at its number is low while the size has plenty overall", async () => {
    await db.inventoryItem.update({ where: { id: salt.yishun }, data: { onHand: 2 } });
    await db.inventoryItem.update({ where: { id: salt.changi }, data: { onHand: 9 } });
    const s = ok(await lowStockSummary(actorOf(staff)));
    expect(s.low).toBe(1);
    expect(s.items).toEqual([{ name: "Reef Salt", size: "20 kg", outlet: "Yishun", available: 2 }]);
  });

  test("the Overview counts sizes, not rows: a size low at both outlets is one size (review M8)", async () => {
    await db.inventoryItem.update({ where: { id: salt.yishun }, data: { onHand: 1 } });
    await db.inventoryItem.update({ where: { id: salt.changi }, data: { onHand: 2 } });
    const s = ok(await lowStockSummary(actorOf(staff)));
    expect(s.sizes).toBe(1);
    expect(s.items.map((i) => i.outlet).sort()).toEqual(["Changi Road (Hexacube)", "Yishun"]);
  });

  test("valuation: the total and each outlet's share", async () => {
    const v = ok(await inventoryValuation(actorOf(owner)));
    expect(v.totalCents).toBe(7 * 2_000);
    expect(v.byOutlet).toEqual([
      { outlet: "Changi Road (Hexacube)", units: 3, valueCents: 6_000 },
      { outlet: "Yishun", units: 4, valueCents: 8_000 },
    ]);
    expect(v.rows.map((r) => [r.outlet, r.onHand])).toEqual([
      ["Yishun", 4],
      ["Changi Road (Hexacube)", 3],
    ]);
  });
});

describe("moving stock", () => {
  test("Move stock: one transaction, a TRANSFER out of one outlet and into the other, audited", async () => {
    const r = ok(await transferStock(actorOf(staff), { inventoryItemId: salt.yishun, toOutletId: CHANGI_ROAD, quantity: 3 }));
    expect(r).toMatchObject({ fromOnHand: 1, toOnHand: 6 });
    const m = await db.inventoryMovement.findMany({ where: { type: "TRANSFER" }, orderBy: { quantityDelta: "asc" } });
    expect(m.map((x) => [x.inventoryItemId, x.quantityDelta, x.onHandAfter, x.fromOutletId, x.toOutletId])).toEqual([
      [salt.yishun, -3, 1, YISHUN, CHANGI_ROAD],
      [salt.changi, 3, 6, YISHUN, CHANGI_ROAD],
    ]);
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "inventory.transferred" } })).toMatchObject({ actorUserId: staff.id });
  });

  test("to an outlet with no row yet, the row is made", async () => {
    await db.inventoryItem.delete({ where: { id: salt.changi } });
    ok(await transferStock(actorOf(staff), { inventoryItemId: salt.yishun, toOutletId: CHANGI_ROAD, quantity: 2 }));
    expect(await rowAt(salt.variantId, CHANGI_ROAD)).toMatchObject({ onHand: 2, lowStockThreshold: 2 });
  });

  test("a move can't take what customers' checkouts hold", async () => {
    await db.inventoryItem.update({ where: { id: salt.yishun }, data: { reserved: 3 } });
    expect(await transferStock(actorOf(staff), { inventoryItemId: salt.yishun, toOutletId: CHANGI_ROAD, quantity: 2 })).toEqual({
      ok: false,
      error: "Only 1 can move: 3 are in customers' checkouts.",
    });
    expect(await db.inventoryMovement.count()).toBe(0);
    expect([(await row(salt.changi)).onHand, (await row(salt.yishun)).onHand]).toEqual([3, 4]);
  });

  test("refused: to the same outlet, to a closed outlet, and without stock permission", async () => {
    expect(await transferStock(actorOf(staff), { inventoryItemId: salt.yishun, toOutletId: YISHUN, quantity: 1 })).toEqual({
      ok: false,
      error: "Choose another outlet to move it to.",
    });
    const tampines = ok(
      await createOutlet(actorOf(owner), { name: "Tampines", shortName: "Tampines", addressLines: "1 Tampines Walk", postalCode: "528523", hours: {} }),
    );
    ok(await closeOutlet(actorOf(owner), { id: tampines.id }));
    expect(await transferStock(actorOf(staff), { inventoryItemId: salt.yishun, toOutletId: tampines.id, quantity: 1 })).toEqual({
      ok: false,
      error: "Tampines is closed.",
    });
    expect(await transferStock(actorOf({ ...staff, status: "DISABLED" }), { inventoryItemId: salt.yishun, toOutletId: CHANGI_ROAD, quantity: 1 })).toEqual({
      ok: false,
      error: "You don't have permission to change stock.",
    });
  });

  test("two moves of the last units at once: one succeeds, nothing goes below zero", async () => {
    const rs = await Promise.all([1, 2].map(() => transferStock(actorOf(staff), { inventoryItemId: salt.yishun, toOutletId: CHANGI_ROAD, quantity: 3 })));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect([(await row(salt.changi)).onHand, (await row(salt.yishun)).onHand]).toEqual([6, 1]);
  });

  test("closing an outlet that holds stock is refused, naming the size", async () => {
    await db.specimen.deleteMany();
    expect(await closeOutlet(actorOf(owner), { id: YISHUN })).toEqual({
      ok: false,
      error: "Yishun still holds stock of 1 size (Reef Salt (20 kg): 4). Move them to another outlet first.",
    });
    ok(await transferStock(actorOf(staff), { inventoryItemId: salt.yishun, toOutletId: CHANGI_ROAD, quantity: 4 }));
    expect(await closeOutlet(actorOf(owner), { id: YISHUN })).toEqual({ ok: true });
  });
});

describe("checkout across outlets", () => {
  const [, , day] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);
  const order = (qty: number, email = "shopper@example.com"): PlaceOrderInput => ({
    lines: [{ kind: "variant", variantId: salt.variantId, qty }],
    email,
    name: "Sam Tan",
    phone: "8123 4567",
    method: "COLLECTION",
    date: day!.value,
    window: "12:00 – 16:00",
    idempotencyKey: randomUUID(),
  });
  const ctx = (n: number) => ({ ip: `198.51.100.${n}`, origin: "http://shop.test" });

  test("shoppers see the sum across open outlets", async () => {
    const p = await getProduct("equipment", "reef-salt");
    expect(p!.variants[0]!.stock).toBe(7);
  });

  test("a line wider than one outlet is held at two, one reservation per stock row; delivery takes the most stocked first", async () => {
    const [deliveryDay] = checkoutDates(new Date(), "DELIVERY");
    const r = await placeOrder(
      { ...order(6), method: "DELIVERY", date: deliveryDay!.value, address: { postalCode: "018956", street: "10 Bayfront Avenue" } },
      ctx(1),
    );
    expect(r.ok).toBe(true);
    const holds = await db.stockReservation.findMany({ orderBy: { quantity: "desc" } });
    expect(holds.map((h) => [h.inventoryItemId, h.quantity])).toEqual([
      [salt.yishun, 4],
      [salt.changi, 2],
    ]);
    expect([(await row(salt.changi)).reserved, (await row(salt.yishun)).reserved]).toEqual([2, 4]);
    const p = await getProduct("equipment", "reef-salt");
    expect(p!.variants[0]!.stock).toBe(1);
  });

  test("a collection takes from its own outlet first", async () => {
    const r = await placeOrder(order(4), ctx(3)); // collected at Changi Road, the first outlet: its 3, then 1 from Yishun
    expect(r.ok).toBe(true);
    const holds = await db.stockReservation.findMany({ orderBy: { quantity: "desc" } });
    expect(holds.map((h) => [h.inventoryItemId, h.quantity])).toEqual([
      [salt.changi, 3],
      [salt.yishun, 1],
    ]);
  });

  test("parallel checkouts never oversell across outlets", async () => {
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => placeOrder(order(2, `p${i}@example.com`), ctx(10 + i))));
    const placed = rs.filter((r) => r.ok).length;
    expect(placed).toBe(3); // 7 units across both outlets: three orders of 2
    const rows = await db.inventoryItem.findMany({ where: { variantId: salt.variantId } });
    expect(rows.reduce((n, r) => n + r.reserved, 0)).toBe(6);
    for (const r of rows) expect(r.reserved).toBeLessThanOrEqual(r.onHand);
    const held = await db.stockReservation.groupBy({ by: ["orderId"], _sum: { quantity: true } });
    expect(held.every((h) => h._sum.quantity === 2)).toBe(true);
  });

  test("stock at a closed outlet isn't offered", async () => {
    // A return can land at a closed outlet (the system never refuses one): it stays out of sale until moved.
    await db.outlet.update({ where: { id: YISHUN }, data: { active: false } });
    expect((await getProduct("equipment", "reef-salt"))!.variants[0]!.stock).toBe(3);
    const r = await placeOrder(order(4), ctx(2));
    expect(r).toMatchObject({ ok: false, error: "Only 3 left of Reef Salt." });
  });
});
