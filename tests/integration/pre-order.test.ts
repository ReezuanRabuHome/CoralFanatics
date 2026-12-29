import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { actorOf, createUser, db, resetData, CHANGI_ROAD, CHANGI_HOURS } from "./helpers";

/**
 * Pre-order equipment (docs/superpowers/specs/2026-12-29-pre-order-design.md) against the real test database: the
 * real placeOrder with the fake HitPay in this process, and real signed webhooks.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-pre-order";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-pre-order-tests";
  return { port, apiKey: process.env.HITPAY_API_KEY, salt: process.env.HITPAY_WEBHOOK_SALT };
});

import { createProduct, updateProduct } from "@/modules/catalog/products";
import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { tabWhere } from "@/modules/orders/read";
import { advanceOrder, cancelOrder, markPreOrderArrived, setOrderDay } from "@/modules/orders/service";
import { handleHitPayWebhook } from "@/modules/payments/webhook";
import { sgDay } from "@/modules/shared/table-query";

const fake = createRequire(import.meta.url)("../fakes/hitpay-server.cjs") as {
  start(o: { port?: number; salt: string; apiKey: string }): Promise<{ url: string; close(): Promise<void> }>;
};
let server: { url: string; close(): Promise<void> };

beforeAll(async () => {
  server = await fake.start({ port: FAKE.port, salt: FAKE.salt, apiKey: FAKE.apiKey });
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

type Fixture = { coral: string; coralId: string; salt: string; saltItem: string; chiller: string; chillerProduct: string; equipment: string };
let f: Fixture;
let owner: Awaited<ReturnType<typeof createUser>>;
let staff: Awaited<ReturnType<typeof createUser>>;

async function fixtures(): Promise<Fixture> {
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });
  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame-acropora", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const coral = await db.specimen.create({
    data: { code: "CF-SPS-0142", outletId: CHANGI_ROAD, productId: species.id, priceCents: 12_000, status: "AVAILABLE", publishedAt: new Date() },
  });
  const salt = await db.product.create({
    data: { categoryId: equipment.id, name: "Reef Salt", slug: "reef-salt", inventoryModel: "QUANTITY", status: "PUBLISHED" },
  });
  const sv = await db.productVariant.create({ data: { productId: salt.id, name: "20 kg", sku: "SKU-SALT", priceCents: 4_500 } });
  const item = await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: sv.id, onHand: 50 } });
  // A big chiller, never stocked: a pre-order, with an empty stock row as the editor makes one.
  const chiller = await db.product.create({
    data: {
      categoryId: equipment.id,
      name: "Big Chiller",
      slug: "big-chiller",
      inventoryModel: "QUANTITY",
      status: "PUBLISHED",
      preOrder: true,
      preOrderWait: "usually 2–3 weeks",
    },
  });
  const cv = await db.productVariant.create({ data: { productId: chiller.id, name: "Standard", sku: "SKU-CHILL", priceCents: 90_000 } });
  await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: cv.id, onHand: 0 } });
  return { coral: coral.code, coralId: coral.id, salt: sv.id, saltItem: item.id, chiller: cv.id, chillerProduct: chiller.id, equipment: equipment.id };
}

beforeEach(async () => {
  await resetData();
  f = await fixtures();
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
  await fetch(server.url + "/test/reset", { method: "POST" });
});

const CTX = { ip: "203.0.113.19", origin: "http://shop.test" };
const [, , day] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);

function input(lines: PlaceOrderInput["lines"], extra: Partial<PlaceOrderInput> = {}): PlaceOrderInput {
  return {
    lines,
    email: "shopper@example.com",
    name: "Sam Tan",
    phone: "8123 4567",
    method: "COLLECTION",
    livestockTermsAccepted: true,
    idempotencyKey: randomUUID(),
    ...extra,
  };
}
const chiller = (qty = 1) => ({ kind: "variant" as const, variantId: f.chiller, qty });
const salt = (qty = 1) => ({ kind: "variant" as const, variantId: f.salt, qty });
const coral = () => ({ kind: "specimen" as const, code: f.coral });

async function place(lines: PlaceOrderInput["lines"], extra: Partial<PlaceOrderInput> = {}) {
  const r = await placeOrder(input(lines, extra), CTX);
  if (!r.ok) throw new Error(r.error);
  return db.order.findUniqueOrThrow({ where: { number: r.number }, include: { payments: true, items: true, reservations: true } });
}

/** HitPay says the order was paid: a real signed "completed" event. */
async function pay(o: { number: string; totalCents: number; payments: { providerPaymentRequestId: string }[] }) {
  const amount = `${Math.floor(o.totalCents / 100)}.${String(o.totalCents % 100).padStart(2, "0")}`;
  const body = {
    id: o.payments[0]!.providerPaymentRequestId,
    email: "shopper@example.com",
    name: "Sam Tan",
    amount,
    currency: "SGD",
    status: "completed",
    reference_number: o.number,
    payments: [
      {
        id: `pay_${randomUUID().slice(0, 8)}`,
        status: "succeeded",
        amount,
        currency: "SGD",
        refunded_amount: "0.00",
        payment_type: "paynow_online",
        fees: "0.00",
      },
    ],
  };
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const headers = new Headers({
    "content-type": "application/json",
    "user-agent": "HitPay v2.0",
    "hitpay-event-object": "payment_request",
    "hitpay-event-type": "completed",
    "hitpay-signature": createHmac("sha256", FAKE.salt).update(raw).digest("hex"),
  });
  await handleHitPayWebhook(raw, headers);
}

const inTab = async (tab: Parameters<typeof tabWhere>[0], number: string) =>
  (await db.order.count({ where: { AND: [tabWhere(tab, new Date()), { number }] } })) === 1;

describe("checkout with a pre-order", () => {
  test("no day is needed; the pre-order line holds no stock, the rest is held as usual", async () => {
    const o = await place([chiller(), salt(2), coral()]);
    expect(o).toMatchObject({ hasPreOrder: true, scheduledDate: null, scheduledWindow: null, preOrderArrivedAt: null });
    expect(o.items.find((i) => i.variantId === f.chiller)!.preOrder).toBe(true);
    expect(o.items.find((i) => i.variantId === f.salt)!.preOrder).toBe(false);
    // Only the salt is held; the chiller's empty stock row is never touched.
    expect(o.reservations.map((r) => [r.inventoryItemId, r.quantity])).toEqual([[f.saltItem, 2]]);
    expect(o.totalCents).toBe(90_000 + 9_000 + 12_000); // a collection: no delivery fee
  });

  test("the pre-order can be bought in any number, whatever its stock row says", async () => {
    const o = await place([chiller(5)]);
    expect(o.items[0]).toMatchObject({ quantity: 5, preOrder: true });
    expect(o.reservations).toHaveLength(0);
  });

  test("an order without a pre-order still needs a day", async () => {
    expect(await placeOrder(input([salt()]), CTX)).toMatchObject({ ok: false, error: "Please choose a date from the list." });
    const ok = await placeOrder(input([salt()], { date: day!.value, window: "12:00 – 16:00" }), CTX);
    expect(ok.ok).toBe(true);
  });

  test("a day sent with a pre-order is not kept: the shop arranges it when the item arrives", async () => {
    const o = await place([chiller()], { date: day!.value, window: "12:00 – 16:00" });
    expect(o).toMatchObject({ hasPreOrder: true, scheduledDate: null });
  });

  test("the delivery fee is worked out once on the whole order", async () => {
    const small = await db.product.create({
      data: {
        categoryId: f.equipment,
        name: "Small Pump",
        slug: "small-pump",
        inventoryModel: "QUANTITY",
        status: "PUBLISHED",
        preOrder: true,
        preOrderWait: "about a week",
      },
    });
    const v = await db.productVariant.create({ data: { productId: small.id, name: "Standard", sku: "SKU-PUMP", priceCents: 5_000 } });
    const address = { postalCode: "419728", street: "160 Changi Road" };
    const cheap = await place([{ kind: "variant", variantId: v.id, qty: 1 }], { method: "DELIVERY", address });
    expect(cheap.deliveryFeeCents).toBe(1_500);
    const big = await place([chiller()], { method: "DELIVERY", address });
    expect(big.deliveryFeeCents).toBe(0);
  });
});

describe("paying, waiting and arriving", () => {
  test("payment sells the stocked lines and leaves the pre-order alone; the order waits in its own tab", async () => {
    const o = await place([chiller(), salt(2), coral()]);
    await pay(o);
    const paid = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(paid).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID", needsReview: false });
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 48, reserved: 0 });
    expect((await db.specimen.findUniqueOrThrow({ where: { id: f.coralId } })).status).toBe("SOLD");
    expect((await db.inventoryItem.findFirstOrThrow({ where: { variantId: f.chiller } })).onHand).toBe(0);
    expect(await inTab("pre-orders", o.number)).toBe(true);
    expect(await inTab("fulfil", o.number)).toBe(false);
  });

  test("Advance waits for Mark arrived; arriving emails the customer and moves the order to To fulfil", async () => {
    const o = await place([chiller(), salt()]);
    await pay(o);
    expect(await advanceOrder(actorOf(staff), { number: o.number, to: "PREPARING" })).toEqual({
      ok: false,
      error: "This order is waiting for its pre-order item. Mark it arrived first.",
    });
    expect(await setOrderDay(actorOf(staff), { number: o.number, date: sgDay(new Date()) })).toMatchObject({ ok: false });

    expect(await markPreOrderArrived(actorOf(staff), { number: o.number })).toEqual({ ok: true, emailQueued: true });
    const arrived = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(arrived.preOrderArrivedAt).toBeInstanceOf(Date);
    expect((await db.emailOutbox.findMany({ where: { template: "pre-order-arrived" } })).map((e) => e.to)).toEqual(["shopper@example.com"]);
    expect(await db.auditLog.count({ where: { action: "order.pre_order_arrived", entityId: o.id } })).toBe(1);
    expect(await inTab("pre-orders", o.number)).toBe(false);
    expect(await inTab("fulfil", o.number)).toBe(true);
    // A second press is told the order changed.
    expect(await markPreOrderArrived(actorOf(staff), { number: o.number })).toMatchObject({ ok: false });

    // The day agreed with the customer puts it in Today's collections.
    const today = sgDay(new Date());
    expect(await setOrderDay(actorOf(staff), { number: o.number, date: today, window: "2pm to 4pm" })).toEqual({ ok: true });
    expect(await db.order.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ scheduledWindow: "2pm to 4pm" });
    expect(await inTab("collections-today", o.number)).toBe(true);
    expect(await setOrderDay(actorOf(staff), { number: o.number, date: "2020-01-01" })).toEqual({ ok: false, error: "Choose today or a later day." });

    expect((await advanceOrder(actorOf(staff), { number: o.number, to: "PREPARING" })).ok).toBe(true);
  });

  test("Mark arrived without emailing the customer", async () => {
    const o = await place([chiller()]);
    await pay(o);
    expect(await markPreOrderArrived(actorOf(staff), { number: o.number, emailCustomer: false })).toEqual({ ok: true, emailQueued: false });
    expect(await db.emailOutbox.count({ where: { template: "pre-order-arrived" } })).toBe(0);
  });

  test("an order without a pre-order can't be marked arrived", async () => {
    const o = await place([salt()], { date: day!.value, window: "12:00 – 16:00" });
    await pay(o);
    expect(await markPreOrderArrived(actorOf(staff), { number: o.number })).toEqual({ ok: false, error: "This order has no pre-order item." });
  });

  test("the Owner cancelling a paid pre-order order puts back the stocked lines only", async () => {
    const o = await place([chiller(), salt(3)]);
    await pay(o);
    expect((await cancelOrder(actorOf(owner), { number: o.number, reason: "Supplier can't supply", notReturnable: [] })).ok).toBe(true);
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 50 });
    expect((await db.inventoryItem.findFirstOrThrow({ where: { variantId: f.chiller } })).onHand).toBe(0);
  });
});

describe("the product rules", () => {
  const base = (extra: Record<string, unknown> = {}) => ({
    name: "Giant Cabinet",
    categoryId: f.equipment,
    variants: [{ name: "Standard", priceCents: 120_000, lowStockThreshold: 0 }],
    ...extra,
  });

  test("a pre-order needs its wait; it is saved with it and audited", async () => {
    expect(await createProduct(actorOf(staff), base({ preOrder: true }))).toEqual({
      ok: false,
      error: "Say how long the wait usually is, e.g. usually 2–3 weeks.",
    });
    const r = await createProduct(actorOf(staff), base({ preOrder: true, preOrderWait: "usually 4 weeks" }));
    expect(r.ok).toBe(true);
    const p = await db.product.findUniqueOrThrow({ where: { id: (r as unknown as { id: string }).id } });
    expect(p).toMatchObject({ preOrder: true, preOrderWait: "usually 4 weeks" });
  });

  test("livestock can't be a pre-order", async () => {
    const life = await db.category.create({ data: { name: "Marine life", slug: "marine-life", isLivestock: true } });
    const fish = await db.category.create({ data: { name: "Fish", slug: "fish", parentId: life.id, isLivestock: true } });
    expect(await createProduct(actorOf(staff), base({ categoryId: fish.id, preOrder: true, preOrderWait: "a week" }))).toEqual({
      ok: false,
      error: "Livestock can't be a pre-order: fish and inverts come from the shop's tanks.",
    });
  });

  test("turning it off on an existing product clears the wait", async () => {
    const r = await updateProduct(actorOf(owner), {
      id: f.chillerProduct,
      name: "Big Chiller",
      categoryId: f.equipment,
      preOrder: false,
      variants: [{ id: f.chiller, name: "Standard", sku: "SKU-CHILL", priceCents: 90_000, lowStockThreshold: 0 }],
    });
    expect(r.ok).toBe(true);
    expect(await db.product.findUniqueOrThrow({ where: { id: f.chillerProduct } })).toMatchObject({ preOrder: false, preOrderWait: null });
  });

  test("the database refuses a pre-order unique piece or one with no wait, and an arrival on an order without one", async () => {
    const sps = await db.category.findFirstOrThrow({ where: { slug: "sps" } });
    await expect(
      db.product.create({
        data: { categoryId: sps.id, name: "X", slug: "x", inventoryModel: "SPECIMEN", isLivestock: true, preOrder: true, preOrderWait: "soon" },
      }),
    ).rejects.toThrow(/Product_pre_order/);
    await expect(db.product.create({ data: { categoryId: f.equipment, name: "Y", slug: "y", inventoryModel: "QUANTITY", preOrder: true } })).rejects.toThrow(
      /Product_pre_order/,
    );
    const o = await place([salt()], { date: day!.value, window: "12:00 – 16:00" });
    await expect(db.order.update({ where: { id: o.id }, data: { preOrderArrivedAt: new Date() } })).rejects.toThrow(/Order_pre_order_arrival/);
  });
});
