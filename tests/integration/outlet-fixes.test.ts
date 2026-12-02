import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * Review fix round 1 for the outlets work: a closed outlet never sells or shows a coral (I1), takes no new stock (M1),
 * collection hours are checked in the transaction and an hours edit warns about booked collections (M2), a late
 * payment for a collection at a since-closed outlet is flagged (M4), and the orders outlet filter ignores released
 * holds (M6).
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-outlet-fixes";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-outlet-fixes";
  return { port, apiKey: process.env.HITPAY_API_KEY, salt: process.env.HITPAY_WEBHOOK_SALT };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: () => {} }) }));

import { actorOf, CHANGI_HOURS, CHANGI_ROAD, createUser, db, resetData, YISHUN, YISHUN_HOURS } from "./helpers";
import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, releaseOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { adjustStock, receiveStock } from "@/modules/inventory/service";
import { changeCoralStatus, moveCoral } from "@/modules/livestock/service";
import { cancelOrder } from "@/modules/orders/service";
import { listOrders } from "@/modules/orders/read";
import { closeOutlet, updateOutlet } from "@/modules/outlets/service";
import { handleHitPayWebhook } from "@/modules/payments/webhook";
import { getCoral } from "@/modules/storefront/corals";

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

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;
let coral: { id: string; code: string };
let salt: { variantId: string; changi: string; yishun: string };

function ok<T extends object>(r: ({ ok: true } & T) | { ok: false; error: string }): { ok: true } & T {
  if (!r.ok) throw new Error(r.error);
  return r;
}

beforeEach(async () => {
  await resetData();
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });
  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame-acropora", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const c = await db.specimen.create({
    data: {
      code: "CF-SPS-0142",
      productId: species.id,
      outletId: YISHUN,
      priceCents: 12_000,
      status: "AVAILABLE",
      publishedAt: new Date(),
      firstPublishedAt: new Date(),
    },
  });
  coral = { id: c.id, code: c.code };
  const p = await db.product.create({
    data: { categoryId: equipment.id, name: "Reef Salt", slug: "reef-salt", inventoryModel: "QUANTITY", status: "PUBLISHED" },
  });
  const v = await db.productVariant.create({ data: { productId: p.id, name: "20 kg", sku: "SALT-20", priceCents: 4_500 } });
  const changi = await db.inventoryItem.create({ data: { variantId: v.id, outletId: CHANGI_ROAD, onHand: 5 } });
  const yishun = await db.inventoryItem.create({ data: { variantId: v.id, outletId: YISHUN, onHand: 0 } });
  salt = { variantId: v.id, changi: changi.id, yishun: yishun.id };
});

const CTX = { ip: "203.0.113.9", origin: "http://shop.test" };
const order = (extra: Partial<PlaceOrderInput> = {}): PlaceOrderInput => {
  const [day] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);
  return {
    lines: [{ kind: "specimen", code: coral.code }],
    email: "shopper@example.com",
    name: "Sam Tan",
    phone: "8123 4567",
    method: "COLLECTION",
    collectionOutletId: CHANGI_ROAD,
    date: day!.value,
    window: "16:00 – 20:00",
    livestockTermsAccepted: true,
    idempotencyKey: randomUUID(),
    ...extra,
  };
};

async function pay(number: string) {
  const o = await db.order.findUniqueOrThrow({ where: { number }, include: { payments: true } });
  const amount = (o.totalCents / 100).toFixed(2);
  const body = {
    id: o.payments[0]!.providerPaymentRequestId,
    amount,
    currency: "SGD",
    status: "completed",
    reference_number: number,
    payments: [{ id: `pay_${randomUUID().slice(0, 8)}`, status: "succeeded", amount, currency: "SGD", payment_type: "paynow_online" }],
  };
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const headers = new Headers({ "hitpay-signature": createHmac("sha256", FAKE.salt).update(raw).digest("hex"), "hitpay-event-type": "completed" });
  const quiet = [vi.spyOn(console, "info").mockImplementation(() => {}), vi.spyOn(console, "warn").mockImplementation(() => {})];
  expect((await handleHitPayWebhook(raw, headers)).status).toBe(200);
  for (const q of quiet) q.mockRestore();
}

/** Yishun closed directly (the coral there counts as held, so closeOutlet would refuse). */
const closeYishun = () => db.outlet.update({ where: { id: YISHUN }, data: { active: false } });

describe("I1: a coral at a closed outlet is never shown or sold", () => {
  test("not on the shop, and checkout refuses it even when the visibility read is bypassed", async () => {
    await closeYishun();
    expect(await getCoral(coral.code)).toBeNull();
    const r = await placeOrder(order(), CTX);
    expect(r).toMatchObject({ ok: false, error: `${coral.code} is no longer available.` });
    expect((await db.specimen.findUniqueOrThrow({ where: { id: coral.id } })).status).toBe("AVAILABLE");
  });

  test("undo a loss or a sale at a closed outlet is refused; after a move it works", async () => {
    await db.specimen.update({ where: { id: coral.id }, data: { status: "UNAVAILABLE", unavailableReason: "LOST" } });
    ok(await closeOutlet(actorOf(owner), { id: YISHUN }));
    expect(await changeCoralStatus(actorOf(owner), { code: coral.code, action: "undoLost", note: "Found it" })).toEqual({
      ok: false,
      error: "Yishun is closed. Move it to an open outlet first.",
    });
    ok(await moveCoral(actorOf(staff), { code: coral.code, outletId: CHANGI_ROAD }));
    ok(await changeCoralStatus(actorOf(owner), { code: coral.code, action: "undoLost", note: "Found it" }));

    await db.specimen.update({ where: { id: coral.id }, data: { status: "SOLD", soldChannel: "IN_STORE", soldAt: new Date(), outletId: YISHUN } });
    expect(await changeCoralStatus(actorOf(owner), { code: coral.code, action: "undoSale", note: "Returned" })).toEqual({
      ok: false,
      error: "Yishun is closed. Move it to an open outlet first.",
    });
  });

  test("a paid cancel won't put a coral back on sale at a closed outlet", async () => {
    await db.specimen.update({ where: { id: coral.id }, data: { outletId: CHANGI_ROAD } });
    const r = await placeOrder(order(), CTX);
    if (!r.ok) throw new Error(r.error);
    await pay(r.number);
    await db.specimen.update({ where: { id: coral.id }, data: { outletId: YISHUN } });
    await closeYishun();
    expect(await cancelOrder(actorOf(owner), { number: r.number, reason: "Changed mind", notReturnable: [] })).toEqual({
      ok: false,
      error: `${coral.code} is at Yishun, which is closed. Move it to an open outlet first.`,
    });
    // Marked not returnable, the cancel goes through.
    ok(await cancelOrder(actorOf(owner), { number: r.number, reason: "Changed mind", notReturnable: [coral.code] }));
  });
});

describe("M1: a closed outlet takes no new stock", () => {
  test("receive needs an outlet; receiving or a return at a closed outlet is refused", async () => {
    expect(await receiveStock(actorOf(staff), { lines: [{ inventoryItemId: salt.changi, quantity: 1 }] })).toMatchObject({ ok: false });
    await db.specimen.update({ where: { id: coral.id }, data: { outletId: CHANGI_ROAD } });
    ok(await closeOutlet(actorOf(owner), { id: YISHUN }));
    expect(await adjustStock(actorOf(staff), { inventoryItemId: salt.yishun, reason: "received", quantity: 2 })).toEqual({
      ok: false,
      error: "Yishun is closed.",
    });
    expect(await adjustStock(actorOf(staff), { inventoryItemId: salt.yishun, reason: "return", quantity: 2 })).toEqual({
      ok: false,
      error: "Yishun is closed.",
    });
    expect(await receiveStock(actorOf(staff), { outletId: YISHUN, lines: [{ variantId: salt.variantId, quantity: 1 }] })).toEqual({
      ok: false,
      error: "Yishun is closed.",
    });
  });
});

describe("M2: collection hours are checked in the transaction; an hours edit warns about booked collections", () => {
  test("a booking made against hours that changed in the meantime is refused", async () => {
    await db.specimen.update({ where: { id: coral.id }, data: { outletId: CHANGI_ROAD } });
    // The shopper picked an evening window at Changi; the Owner has since closed Changi at 4pm (another process, cache).
    // A day after today, so the same-day cut-off can't refuse the date first (CI runs at any hour).
    const later = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS).at(-1)!;
    const input = order({ date: later.value });
    await db.outlet.update({
      where: { id: CHANGI_ROAD },
      data: { hours: Object.fromEntries(Object.keys(CHANGI_HOURS).map((d) => [d, { opens: "12:00", closes: "16:00" }])) },
    });
    expect(await placeOrder(input, CTX)).toMatchObject({ ok: false, error: "Please choose a time from the list." });
  });

  test("removing a day with collections booked warns, naming the orders, and still saves", async () => {
    await db.specimen.update({ where: { id: coral.id }, data: { outletId: CHANGI_ROAD } });
    const saturday = checkoutDates(new Date(), "COLLECTION", YISHUN_HOURS).find((d) => /Saturday/.test(d.label))!;
    const c = await db.customer.create({ data: { email: "c@example.com", name: "Pat" } });
    await db.order.create({
      data: {
        number: "CF-10500",
        customerId: c.id,
        contactEmail: c.email,
        contactName: c.name,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        fulfilmentMethod: "COLLECTION",
        collectionOutletId: YISHUN,
        scheduledDate: new Date(`${saturday.value}T00:00:00Z`),
        scheduledWindow: "16:00 – 19:00",
        subtotalCents: 100,
        totalCents: 100,
      },
    });
    const weekdays = Object.fromEntries(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"].map((d) => [d, { opens: "12:00", closes: "19:00" }]));
    const r = ok(
      await updateOutlet(actorOf(owner), {
        id: YISHUN,
        name: "Yishun",
        shortName: "Yishun",
        addressLines: "236 Yishun Ring Road",
        postalCode: "760236",
        hours: weekdays,
      }),
    );
    expect(r.warning).toBe("1 collection is booked at a time these hours no longer offer: CF-10500. Contact the customer to rearrange.");
    expect((await db.outlet.findUniqueOrThrow({ where: { id: YISHUN } })).hours).toEqual(weekdays);
  });
});

describe("M4: a late payment for a collection at a since-closed outlet is flagged", () => {
  test("the order is confirmed with a review reason", async () => {
    await db.specimen.update({ where: { id: coral.id }, data: { outletId: CHANGI_ROAD } });
    const [day] = checkoutDates(new Date(), "COLLECTION", YISHUN_HOURS);
    const r = await placeOrder(order({ collectionOutletId: YISHUN, date: day!.value, window: "16:00 – 19:00" }), CTX);
    if (!r.ok) throw new Error(r.error);
    await releaseOrder(r.number, "Hold expired", { type: "SYSTEM" });
    await closeYishun();
    await pay(r.number);
    const o = await db.order.findUniqueOrThrow({ where: { number: r.number } });
    expect(o).toMatchObject({ status: "CONFIRMED", needsReview: true });
    expect(o.reviewReason).toContain("Collection outlet closed since the order; arrange collection elsewhere");
  });
});

describe("M6: the orders outlet filter ignores released holds", () => {
  test("an expired delivery order that held Yishun stock isn't listed under Yishun", async () => {
    await db.inventoryItem.update({ where: { id: salt.yishun }, data: { onHand: 3 } });
    await db.inventoryItem.update({ where: { id: salt.changi }, data: { onHand: 0 } });
    const [d] = checkoutDates(new Date(), "DELIVERY");
    const r = await placeOrder(
      order({
        lines: [{ kind: "variant", variantId: salt.variantId, qty: 1 }],
        method: "DELIVERY",
        collectionOutletId: undefined,
        date: d!.value,
        address: { postalCode: "018956", street: "10 Bayfront Avenue" },
      }),
      CTX,
    );
    if (!r.ok) throw new Error(r.error);
    expect(ok(await listOrders(actorOf(owner), { tab: "all", outletIds: [YISHUN] })).orders.map((o) => o.number)).toEqual([r.number]);
    await releaseOrder(r.number, "Hold expired", { type: "SYSTEM" });
    expect(ok(await listOrders(actorOf(owner), { tab: "all", outletIds: [YISHUN] })).orders).toEqual([]);
  });
});
