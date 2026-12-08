import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { db, resetData, CHANGI_ROAD, CHANGI_HOURS } from "./helpers";

/**
 * What a shopper can see and do with an order after checkout: the order status the return page polls, order
 * lookup by number and email, Try again, cancelling their own hold, and the confirmation view. Against the real
 * test database and the fake HitPay in this process (never the network). The fake is started without the app's
 * webhook address, so its Pay button changes the request's status at "HitPay" and sends nothing to the shop.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-order-access";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-order-access";
  return { port, apiKey: process.env.HITPAY_API_KEY };
});

// The actions read the request's headers and the order cookie through next/headers.
const jar = vi.hoisted(() => ({ ip: "198.51.100.20", cookie: undefined as string | undefined, set: [] as { name: string; value: string }[] }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": jar.ip }),
  cookies: async () => ({
    get: (name: string) => (name === "cf_order" && jar.cookie ? { name, value: jar.cookie } : undefined),
    set: (name: string, value: string) => jar.set.push({ name, value }),
  }),
}));

import { checkoutDates } from "@/modules/checkout/rules";
import { orderCookieValue, orderFromAccessCookie, placeOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { cancelOrderAction, lookupOrderAction, placeOrderAction, retryPaymentAction } from "@/modules/checkout/actions";
import { confirmationView, heldOrderView } from "@/modules/checkout/order-access";
import { lookupOrder } from "@/modules/checkout/lookup";
import { handleHitPayWebhook } from "@/modules/payments/webhook";
import { formatSgtExpiry } from "@/modules/payments/hitpay";
import { GET as statusRoute } from "@/app/api/orders/[number]/status/route";
import { POST as bagRoute } from "@/app/api/bag/resolve/route";

const fake = createRequire(import.meta.url)("../fakes/hitpay-server.cjs") as {
  start(o: { port?: number; salt: string; apiKey: string }): Promise<{ url: string; close(): Promise<void> }>;
};
let server: { url: string; close(): Promise<void> };
const paymentRequests = async () =>
  (
    (await (await fetch(server.url + "/test/requests")).json()) as { requests: { method: string; path: string; form?: Record<string, string> }[] }
  ).requests.filter((r) => r.method === "POST" && r.path === "/v1/payment-requests");

const deletes = async () =>
  ((await (await fetch(server.url + "/test/requests")).json()) as { requests: { method: string; path: string }[] }).requests
    .filter((r) => r.method === "DELETE")
    .map((r) => decodeURIComponent(r.path.split("/").pop()!));

beforeAll(async () => {
  server = await fake.start({ port: FAKE.port, salt: "unused", apiKey: FAKE.apiKey });
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

type Fixture = { coral: string; salt: string; saltItem: string };
let f: Fixture;

beforeEach(async () => {
  await resetData();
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
  const v = await db.productVariant.create({ data: { productId: salt.id, name: "20 kg", sku: "SKU-SALT", priceCents: 4_500 } });
  const i = await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: v.id, onHand: 10 } });
  f = { coral: coral.code, salt: v.id, saltItem: i.id };
  jar.cookie = undefined;
  jar.set = [];
  await fetch(server.url + "/test/reset", { method: "POST" });
});

const CTX = { ip: "203.0.113.9", origin: "http://shop.test" };
const [, , day] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);

function order(lines: PlaceOrderInput["lines"], extra: Partial<PlaceOrderInput> = {}): PlaceOrderInput {
  return {
    lines,
    email: "Shopper@Example.com",
    name: "Sam Tan",
    phone: "8123 4567",
    method: "COLLECTION",
    date: day!.value,
    window: "12:00 – 16:00",
    livestockTermsAccepted: true,
    idempotencyKey: crypto.randomUUID(),
    ...extra,
  };
}
const coralLine = () => ({ kind: "specimen" as const, code: f.coral });
const saltLine = (qty = 1) => ({ kind: "variant" as const, variantId: f.salt, qty });

/** Places an order and returns its number and the cookie value the browser would hold. */
async function placed(lines: PlaceOrderInput["lines"], extra: Partial<PlaceOrderInput> = {}) {
  const r = await placeOrder(order(lines, extra), CTX);
  if (!r.ok || !r.accessToken) throw new Error(r.ok ? "no token" : r.error);
  return { number: r.number, cookie: orderCookieValue(r.number, r.accessToken), checkoutUrl: r.checkoutUrl };
}

let ipCounter = 0;
async function status(number: string, opts: { cookie?: string; check?: boolean; ip?: string } = {}) {
  const url = `http://shop.test/api/orders/${encodeURIComponent(number)}/status${opts.check ? "?check=1" : ""}`;
  const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? `192.0.2.${++ipCounter % 250}` };
  if (opts.cookie !== undefined) headers.cookie = `cf_order=${opts.cookie}`;
  const res = await statusRoute(new NextRequest(url, { headers }), { params: Promise.resolve({ number }) });
  const text = await res.text();
  return { status: res.status, cache: res.headers.get("cache-control"), body: text ? (JSON.parse(text) as Record<string, unknown>) : null };
}

describe("the order status the return page polls", () => {
  test("order status needs the order cookie", async () => {
    const a = await placed([coralLine()]);
    const b = await placed([saltLine()]);
    const hold = await db.order.findUniqueOrThrow({ where: { number: a.number } });

    // No cookie, another order's cookie, a changed token, or a malformed cookie: a plain 404 that says nothing.
    const [, token] = a.cookie.split(".");
    // The changed token always differs from the real one (its last character becomes "A", or "B" when it already is "A").
    const changed = `${token!.slice(0, -1)}${token!.endsWith("A") ? "B" : "A"}`;
    for (const cookie of [undefined, b.cookie, `${a.number}.${changed}`, `${a.number}.${b.cookie.split(".")[1]}`, "junk", ""]) {
      const r = await status(a.number, { cookie });
      expect(r.status, String(cookie)).toBe(404);
      expect(r.cache).toBe("no-store");
      expect(r.body).toBeNull();
    }
    // The right cookie on another order's number is refused too.
    expect((await status(b.number, { cookie: a.cookie })).status).toBe(404);

    // With its cookie: the status words and when the hold ends, nothing else.
    const waiting = await status(a.number, { cookie: a.cookie });
    expect(waiting).toEqual({ status: 200, cache: "no-store", body: { status: "waiting", holdEndsAt: hold.reservationExpiresAt!.toISOString() } });

    // HitPay says it was paid but no webhook has come: only after the page has waited (check=1) is HitPay asked,
    // and then it says "confirming". The order is never marked paid by that check.
    const pr = await db.payment.findFirstOrThrow({ where: { orderId: hold.id } });
    await fetch(`${server.url}/checkout/${pr.providerPaymentRequestId}/pay`, { method: "POST", redirect: "manual" });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "waiting" });
    expect((await status(a.number, { cookie: a.cookie, check: true })).body).toMatchObject({ status: "confirming" });
    expect(await db.order.findUniqueOrThrow({ where: { id: hold.id } })).toMatchObject({ status: "PENDING_PAYMENT", paymentStatus: "PENDING" });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "RESERVED" });

    // A failed payment at HitPay, while the hold lasts: "failed" (Try again is offered).
    await db.payment.update({ where: { id: pr.id }, data: { status: "FAILED" } });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "failed" });
    // Failed with the hold run out (the worker hasn't released it yet): "expired".
    await db.order.update({ where: { id: hold.id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "expired" });

    // Paid (only the webhook does this): "paid". A late payment flagged for a refund still reads as paid.
    await db.order.update({ where: { id: hold.id }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "paid" });
    await db.order.update({ where: { id: hold.id }, data: { status: "EXPIRED", paymentStatus: "PAID" } });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "paid" });
    // Released: "expired".
    await db.order.update({ where: { number: b.number }, data: { status: "EXPIRED", paymentStatus: "EXPIRED" } });
    expect((await status(b.number, { cookie: b.cookie })).body).toMatchObject({ status: "expired" });

    // Limited to 60 a minute per visitor, cookie or not.
    for (let i = 0; i < 60; i++) expect((await status(a.number, { cookie: a.cookie, ip: "192.0.2.254" })).status).toBe(200);
    const limited = await status(a.number, { cookie: a.cookie, ip: "192.0.2.254" });
    expect(limited.status).toBe(429);
    expect(limited.cache).toBe("no-store");
    expect(limited.body).toBeNull();
  });
});

describe("order lookup", () => {
  test("lookup needs the matching email and is rate-limited", async () => {
    const a = await placed([coralLine(), saltLine(2)]);
    jar.ip = "198.51.100.30";
    const hit = await lookupOrderAction({ number: ` ${a.number.toLowerCase()} `, email: " SHOPPER@example.COM " });
    expect(hit.ok).toBe(true);
    if (!hit.ok) return;
    expect(hit.order).toMatchObject({
      number: a.number,
      status: "Waiting for payment",
      method: "COLLECTION",
      totalCents: 12_000 + 2 * 4_500,
      items: [
        { title: "Fox Flame Acropora", detail: "CF-SPS-0142", qty: 1, lineCents: 12_000 },
        { title: "Reef Salt", detail: "20 kg", qty: 2, lineCents: 9_000 },
      ],
    });
    expect(hit.order.placedOn).toMatch(/\d{1,2} \w+ \d{4}/);
    // Nothing for the owner's eyes, and no contact details, reach the page.
    const shown = JSON.stringify(hit);
    for (const secret of ["shopper@example.com", "8123", "needsReview", "reviewReason", "accessTokenHash", "Sam Tan"]) expect(shown).not.toContain(secret);

    // Paid orders read as paid.
    await db.order.update({ where: { number: a.number }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });
    const paid = await lookupOrderAction({ number: a.number, email: "shopper@example.com" });
    expect(paid.ok && paid.order.status).toBe("Paid, being prepared");

    // A wrong email, an unknown number, or junk: the same words, whichever field was wrong.
    const miss = { ok: false, error: "We couldn't find that order.", code: "NOT_FOUND" };
    expect(await lookupOrderAction({ number: a.number, email: "someone@example.com" })).toEqual(miss);
    expect(await lookupOrderAction({ number: "CF-99999", email: "shopper@example.com" })).toEqual(miss);
    expect(await lookupOrderAction({ number: "", email: "" })).toEqual(miss);
    expect(await lookupOrderAction({ number: "CF-10001' OR 1=1", email: 42 })).toEqual(miss);
    expect(await lookupOrderAction(null)).toEqual(miss);

    // 10 lookups per 15 minutes per visitor (this visitor has used 7): then refused even with the right details.
    for (let i = 0; i < 3; i++) expect((await lookupOrderAction({ number: a.number, email: "x@example.com" })).ok).toBe(false);
    expect(await lookupOrderAction({ number: a.number, email: "shopper@example.com" })).toEqual({
      ok: false,
      error: "Too many attempts. Please wait 15 minutes and try again.",
      code: "TOO_MANY",
    });
    // Another visitor is unaffected.
    jar.ip = "198.51.100.31";
    expect((await lookupOrderAction({ number: a.number, email: "shopper@example.com" })).ok).toBe(true);
  });
});

describe("Try again and cancel", () => {
  test("Try again makes a new payment request for the same order while the hold lasts, and needs the cookie", async () => {
    const a = await placed([coralLine()]);
    const o = await db.order.findUniqueOrThrow({ where: { number: a.number }, include: { payments: true } });
    jar.ip = "198.51.100.40";
    // While the first request is still open, Try again hands back the same page rather than opening a second one.
    jar.cookie = a.cookie;
    expect(await retryPaymentAction(a.number)).toMatchObject({ ok: true, checkoutUrl: a.checkoutUrl });
    expect(await paymentRequests()).toHaveLength(1);

    await db.payment.update({ where: { id: o.payments[0]!.id }, data: { status: "FAILED" } });
    jar.cookie = undefined;
    const noCookie = { ok: false, error: "We couldn't find that order on this device. Use order lookup.", code: "NO_ORDER" };
    expect(await retryPaymentAction(a.number)).toEqual(noCookie);
    jar.cookie = a.cookie;
    expect(await retryPaymentAction("CF-99999")).toEqual(noCookie);

    const again = await retryPaymentAction(a.number);
    expect(again).toMatchObject({ ok: true, holdEndsAt: o.reservationExpiresAt!.toISOString() });
    if (!again.ok) return;
    expect(again.checkoutUrl).not.toBe(a.checkoutUrl);
    const payments = await db.payment.findMany({ where: { orderId: o.id }, orderBy: { createdAt: "asc" } });
    expect(payments.map((p) => p.status)).toEqual(["FAILED", "PENDING"]);
    expect(payments[1]!.checkoutUrl).toBe(again.checkoutUrl);
    expect(payments[1]!.amountCents).toBe(12_000);
    const reqs = await paymentRequests();
    expect(reqs).toHaveLength(2);
    expect(reqs[1]!.form).toMatchObject({
      amount: "120.00",
      reference_number: a.number,
      redirect_url: `http://localhost:3000/checkout/return?order=${a.number}`,
    });
    // The same order, still held, never a second one.
    expect(await db.order.count()).toBe(1);
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "RESERVED", reservedOrderId: o.id });
    expect(await db.auditLog.count({ where: { action: "order.payment_retried", entityId: o.id } })).toBe(1);

    // Once the hold has ended, or once paid, there is nothing to try again (another visitor's address: the first has used 4 of 5).
    jar.ip = "198.51.100.42";
    await db.payment.updateMany({ where: { orderId: o.id }, data: { status: "FAILED" } });
    await db.order.update({ where: { id: o.id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    expect(await retryPaymentAction(a.number)).toEqual({
      ok: false,
      error: "This checkout has ended. Please check your bag and try again.",
      code: "CHECKOUT_ENDED",
    });
    await db.order.update({ where: { id: o.id }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });
    expect(await retryPaymentAction(a.number)).toEqual({ ok: false, error: "This order has already been paid.", code: "ALREADY_PAID" });
    expect(await paymentRequests()).toHaveLength(2);

    // Limited to 5 a minute per visitor, counting refusals.
    jar.ip = "198.51.100.41";
    for (let i = 0; i < 5; i++) await retryPaymentAction("CF-99999");
    expect(await retryPaymentAction(a.number)).toEqual({ ok: false, error: "Too many attempts. Please wait a minute and try again.", code: "TOO_MANY" });
  });

  test("cancelling releases the shopper's own hold, and only with the cookie", async () => {
    const a = await placed([coralLine(), saltLine(3)]);
    jar.ip = "198.51.100.50";
    expect(await cancelOrderAction(a.number)).toEqual({ ok: false, error: "We couldn't find that order on this device. Use order lookup.", code: "NO_ORDER" });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "RESERVED" });

    jar.cookie = a.cookie;
    expect(await cancelOrderAction(a.number)).toEqual({ ok: true });
    expect(await db.order.findUniqueOrThrow({ where: { number: a.number } })).toMatchObject({ status: "CANCELLED" });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "AVAILABLE", reservedOrderId: null });
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 10, reserved: 0 });
    const h = await db.orderStatusHistory.findFirstOrThrow({ where: { order: { number: a.number }, toValue: "CANCELLED" } });
    expect(h).toMatchObject({ actorType: "CUSTOMER", note: "Cancelled by the shopper" });
    // Twice is harmless; a paid order is never released.
    expect(await cancelOrderAction(a.number)).toEqual({ ok: true });
    const b = await placed([coralLine()]);
    await db.order.update({ where: { number: b.number }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });
    jar.cookie = b.cookie;
    expect(await cancelOrderAction(b.number)).toEqual({ ok: false, error: "This order has already been paid.", code: "ALREADY_PAID" });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "RESERVED" });
  });
});

describe("the confirmation and the held order", () => {
  test("the confirmation shows the real order only to the cookie, and only once paid", async () => {
    const a = await placed([coralLine(), saltLine(2)], {
      method: "DELIVERY",
      date: checkoutDates(new Date(), "DELIVERY")[1]!.value,
      address: { postalCode: "018956", street: "10 Bayfront Avenue", unit: "#12-34" },
    });
    expect(await confirmationView(undefined, a.number)).toBeNull();
    expect(await confirmationView(a.cookie, "CF-99999")).toBeNull();
    expect(await confirmationView(a.cookie, a.number)).toMatchObject({ state: "waiting", number: a.number });
    // The cookie alone (no number in the address) finds its order.
    expect(await confirmationView(a.cookie, undefined)).toMatchObject({ number: a.number });

    await db.order.update({ where: { number: a.number }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });
    const v = await confirmationView(a.cookie, a.number);
    expect(v).toMatchObject({
      state: "paid",
      number: a.number,
      firstName: "Sam",
      email: "shopper@example.com",
      method: "DELIVERY",
      address: "10 Bayfront Avenue, #12-34, Singapore 018956",
      subtotalCents: 21_000,
      // S$210 of items: delivery is free from S$200 (owner, 2 Dec).
      deliveryFeeCents: 0,
      totalCents: 21_000,
      bagKeys: ["s:CF-SPS-0142", `v:${f.salt}`],
    });
    expect(v?.items.map((i) => [i.title, i.detail, i.qty, i.lineCents, i.code])).toEqual([
      ["Fox Flame Acropora", "CF-SPS-0142", 1, 12_000, "CF-SPS-0142"],
      ["Reef Salt", "20 kg", 2, 9_000, null],
    ]);
    expect(JSON.stringify(v)).not.toMatch(/reviewReason|needsReview|accessToken/);
  });

  test("the confirmation and the lookup show the member discount", async () => {
    await db.membership.create({
      data: {
        code: "TAN88",
        name: "Tan Wei Ming",
        email: "wei.ming@example.com",
        phone: "+6591234567",
        ratePercent: 10,
        startsOn: new Date("2026-01-01T00:00:00Z"),
        endsOn: new Date("2099-12-31T00:00:00Z"),
        codes: { create: { code: "TAN88" } },
      },
    });
    const a = await placed([coralLine(), saltLine(2)], { memberCode: "tan88" });
    const b = await placed([saltLine(1)]);
    // The Held-for-you panel (checkout page and return page) shows the discount row above the total too.
    const held = await heldOrderView(a.cookie);
    expect(held).toMatchObject({ memberDiscount: { ratePercent: 10, cents: 2_100 }, totalCents: 18_900 });
    expect(JSON.stringify(held)).not.toMatch(/TAN88|Wei Ming|wei\.ming|91234567/);
    expect(await heldOrderView(b.cookie)).toMatchObject({ memberDiscount: null });
    await db.order.updateMany({ where: { number: { in: [a.number, b.number] } }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });

    const v = await confirmationView(a.cookie, a.number);
    // S$210 of items, 10% off: S$21. Free delivery is judged before the discount.
    expect(v).toMatchObject({ subtotalCents: 21_000, memberDiscount: { ratePercent: 10, cents: 2_100 }, totalCents: 18_900 });
    // The shopper's pages show the rate and the amount, never the code or the member's details.
    expect(JSON.stringify(v)).not.toMatch(/TAN88|Wei Ming|wei\.ming|91234567/);
    expect(await confirmationView(b.cookie, b.number)).toMatchObject({ memberDiscount: null });

    const found = await lookupOrder({ number: a.number, email: "shopper@example.com" });
    expect(found).toMatchObject({ ok: true, order: { memberDiscount: { ratePercent: 10, cents: 2_100 }, totalCents: 18_900 } });
    expect(JSON.stringify(found)).not.toMatch(/TAN88|Wei Ming|wei\.ming|91234567/);
    expect(await lookupOrder({ number: b.number, email: "shopper@example.com" })).toMatchObject({ ok: true, order: { memberDiscount: null } });
  });

  test("the checkout page finds the shopper's own order still on hold", async () => {
    const a = await placed([coralLine(), saltLine(2)]);
    expect(await heldOrderView(undefined)).toBeNull();
    const held = await heldOrderView(a.cookie);
    expect(held).toMatchObject({ number: a.number, mode: "pay", checkoutUrl: a.checkoutUrl, totalCents: 21_000 });
    expect(held?.items.map((i) => [i.title, i.detail, i.qty])).toEqual([
      ["Fox Flame Acropora", "CF-SPS-0142", 1],
      ["Reef Salt", "20 kg", 2],
    ]);
    await db.payment.updateMany({ where: { order: { number: a.number } }, data: { status: "FAILED" } });
    expect(await heldOrderView(a.cookie)).toMatchObject({ mode: "failed" });
    // Ended, cancelled or paid orders aren't offered again.
    await db.order.update({ where: { number: a.number }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    expect(await heldOrderView(a.cookie)).toBeNull();
  });
});

describe("placing again", () => {
  test("a lost answer repeated unchanged gets its order and a working cookie; a browser that has one keeps it", async () => {
    jar.ip = "198.51.100.60";
    const input = order([saltLine()]);
    const first = await placeOrderAction(input);
    if (!first.ok) throw new Error(first.error);
    expect(first).toMatchObject({ totalCents: 4_500 });
    expect(Math.abs(Date.parse(first.now) - Date.now())).toBeLessThan(5_000);
    const lost = jar.set[0]!.value;
    // The answer (and its cookie) never reached the browser, which repeats the same attempt.
    jar.set = [];
    const again = await placeOrderAction(input);
    expect(again).toMatchObject({ ok: true, number: first.number, checkoutUrl: first.checkoutUrl, holdEndsAt: first.holdEndsAt });
    expect(jar.set).toHaveLength(1);
    const fresh = jar.set[0]!.value;
    expect(fresh).not.toBe(lost);
    expect(await orderFromAccessCookie(fresh, first.number)).toMatchObject({ number: first.number });
    expect(await orderFromAccessCookie(lost)).toBeNull();
    // A browser that already holds a working cookie for the order isn't handed another.
    jar.cookie = fresh;
    jar.set = [];
    expect(await placeOrderAction(input)).toMatchObject({ ok: true, number: first.number });
    expect(jar.set).toHaveLength(0);
    expect(await orderFromAccessCookie(fresh)).toMatchObject({ number: first.number });
    expect(await db.order.count()).toBe(1);
  });
});

describe("the bag while an order is held", () => {
  test("the shopper's own hold stays in their bag (with its stock); nobody else's does", async () => {
    const a = await placed([coralLine(), saltLine(10)]);
    const bag = async (cookie?: string) => {
      const res = await bagRoute(
        new Request("http://shop.test/api/bag/resolve", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-forwarded-for": `192.0.2.${++ipCounter % 250}`,
            ...(cookie ? { cookie: `theme=dark; cf_order=${cookie}` } : {}),
          },
          body: JSON.stringify({ lines: [coralLine(), saltLine(10)] }),
        }),
      );
      return (await res.json()) as { lines: { key: string; qty: number; maxQty: number }[]; removed: number };
    };
    // The order's own browser still sees its coral and all ten bags of salt it holds.
    const mine = await bag(a.cookie);
    expect(mine.lines.map((l) => [l.key, l.qty, l.maxQty])).toEqual([
      ["s:CF-SPS-0142", 1, 1],
      [`v:${f.salt}`, 10, 10],
    ]);
    // Anyone else: the coral is held and the salt is gone.
    expect(await bag()).toMatchObject({ lines: [], removed: 2 });
    expect(await bag(`${a.number}.${"A".repeat(43)}`)).toMatchObject({ lines: [], removed: 2 });
    // Once the order is cancelled, it is ordinary stock again.
    jar.cookie = a.cookie;
    expect(await cancelOrderAction(a.number)).toEqual({ ok: true });
    expect((await bag()).lines).toHaveLength(2);
  });
});

describe("old HitPay pages are closed", () => {
  test("cancel and Try again close the order's earlier HitPay request; a failed close never blocks the shopper", async () => {
    jar.ip = "198.51.100.70";
    const a = await placed([coralLine()]);
    const first = await db.payment.findFirstOrThrow({ where: { order: { number: a.number } } });
    // Try again after a failure: the failed request is closed at HitPay before a new one is opened.
    await db.payment.update({ where: { id: first.id }, data: { status: "FAILED" } });
    jar.cookie = a.cookie;
    const again = await retryPaymentAction(a.number);
    expect(again.ok).toBe(true);
    expect(await deletes()).toEqual([first.providerPaymentRequestId]);
    // HitPay (the fake) now refuses to take money on the closed page.
    const pay = await fetch(`${server.url}/checkout/${first.providerPaymentRequestId}/pay`, { method: "POST", redirect: "manual" });
    expect(pay.status).toBe(409);
    // Cancel closes the open one.
    const second = await db.payment.findFirstOrThrow({ where: { order: { number: a.number }, status: "PENDING" } });
    expect(await cancelOrderAction(a.number)).toEqual({ ok: true });
    expect(await deletes()).toEqual([first.providerPaymentRequestId, second.providerPaymentRequestId]);
    expect(await db.order.findUniqueOrThrow({ where: { number: a.number } })).toMatchObject({ status: "CANCELLED" });

    // HitPay down: the cancel still releases the hold, and the failure is only logged (no email or key in it).
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const b = await placed([coralLine()]);
      await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "down" }) });
      jar.cookie = b.cookie;
      expect(await cancelOrderAction(b.number)).toEqual({ ok: true });
      expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "AVAILABLE" });
      const logged = error.mock.calls.flat().join(" ");
      expect(logged).toContain(`${b.number}: closing the HitPay request failed`);
      expect(logged).not.toContain("shopper@example.com");
      expect(logged).not.toContain("fake-api-key");
    } finally {
      error.mockRestore();
      await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "ok" }) });
    }
  });
});

describe("the bag route and odd cookies", () => {
  test("a malformed order cookie is ignored, never a server error", async () => {
    for (const cookie of ["cf_order=%E0%A4%A", "cf_order=%", "cf_order", "=x; cf_order=%ZZ"]) {
      const res = await bagRoute(
        new Request("http://shop.test/api/bag/resolve", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ipCounter % 250}`, cookie },
          body: JSON.stringify({ lines: [coralLine()] }),
        }),
      );
      expect(res.status, cookie).toBe(200);
      expect(((await res.json()) as { lines: unknown[] }).lines).toHaveLength(1);
    }
  });
});

// ── Races with the webhook, and the payment page's own end ──

/** HitPay's completed event for one of the order's payment requests, signed and delivered as HitPay would. */
async function payByWebhook(number: string, requestId: string) {
  const o = await db.order.findUniqueOrThrow({ where: { number } });
  const amount = `${Math.floor(o.totalCents / 100)}.${String(o.totalCents % 100).padStart(2, "0")}`;
  const body = {
    id: requestId,
    amount,
    currency: "SGD",
    status: "completed",
    reference_number: number,
    payments: [{ id: `pay_${crypto.randomUUID().slice(0, 8)}`, status: "succeeded", amount, currency: "SGD", payment_type: "paynow_online" }],
  };
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const headers = new Headers({
    "hitpay-signature": createHmac("sha256", process.env.HITPAY_WEBHOOK_SALT!).update(raw).digest("hex"),
    "hitpay-event-type": "completed",
  });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  try {
    expect(await handleHitPayWebhook(raw, headers)).toEqual({ status: 200 });
  } finally {
    info.mockRestore();
  }
}

/** Waits until `n` other sessions are waiting on a row lock in this database. */
async function lockWaiters(n: number) {
  for (let i = 0; i < 200; i++) {
    const [row] = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) >= n) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`fewer than ${n} sessions ever waited on a lock`);
}

describe("Try again and cancel racing the webhook", () => {
  test("Try again while the webhook pays the order answers already paid, never 'checkout ended'", async () => {
    const a = await placed([coralLine()]);
    const first = await db.payment.findFirstOrThrow({ where: { order: { number: a.number } } });
    await db.payment.update({ where: { id: first.id }, data: { status: "FAILED" } });
    jar.ip = "198.51.100.80";
    jar.cookie = a.cookie;
    // While Try again waits for HitPay to open the new request, the first request's late "completed" arrives.
    const realFetch = globalThis.fetch;
    let paid = false;
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (!paid && init?.method === "POST" && String(url).endsWith("/v1/payment-requests")) {
        paid = true;
        await payByWebhook(a.number, first.providerPaymentRequestId);
      }
      return realFetch(url, init);
    });
    try {
      expect(await retryPaymentAction(a.number)).toEqual({ ok: false, error: "This order has already been paid.", code: "ALREADY_PAID" });
    } finally {
      spy.mockRestore();
    }
    expect(paid).toBe(true);
    expect(await db.order.findUniqueOrThrow({ where: { number: a.number } })).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
  });

  test("a cancel that loses the race to the webhook says already paid, and leaves the paid HitPay request alone", async () => {
    const a = await placed([coralLine()]);
    const pr = await db.payment.findFirstOrThrow({ where: { order: { number: a.number } } });
    jar.ip = "198.51.100.81";
    jar.cookie = a.cookie;
    // Hold the order row, so the webhook queues for it first and the cancel (which has already read the order as unpaid) after it.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const holder = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Order" WHERE number = ${a.number} FOR UPDATE`;
        await gate;
      },
      { timeout: 30_000 },
    );
    await new Promise((r) => setTimeout(r, 100));
    const webhook = payByWebhook(a.number, pr.providerPaymentRequestId);
    await lockWaiters(1);
    const cancel = cancelOrderAction(a.number);
    await lockWaiters(2);
    release();
    await holder;
    await webhook;
    expect(await cancel).toEqual({ ok: false, error: "This order has already been paid.", code: "ALREADY_PAID" });
    expect(await db.order.findUniqueOrThrow({ where: { number: a.number } })).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "SOLD" });
    // The just-completed request was not closed at HitPay.
    expect(await deletes()).toEqual([]);
  });

  test("a cancel that releases the hold closes the open request; a second cancel closes nothing more", async () => {
    const a = await placed([coralLine()]);
    jar.ip = "198.51.100.82";
    jar.cookie = a.cookie;
    expect(await cancelOrderAction(a.number)).toEqual({ ok: true });
    expect(await deletes()).toHaveLength(1);
    expect(await cancelOrderAction(a.number)).toEqual({ ok: true });
    expect(await deletes()).toHaveLength(1);
  });
});

describe("an order whose payment is still starting", () => {
  test("reads as waiting, shows the hold without a payment button, and Try again doesn't open a second request", async () => {
    const a = await placed([coralLine()]);
    // Between the order's commit and HitPay's answer there is no Payment row yet.
    await db.payment.deleteMany({ where: { order: { number: a.number } } });
    await db.order.update({ where: { number: a.number }, data: { paymentStatus: "UNPAID" } });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "waiting" });
    expect(await heldOrderView(a.cookie)).toMatchObject({ number: a.number, mode: "pay", checkoutUrl: null });
    jar.ip = "198.51.100.83";
    jar.cookie = a.cookie;
    expect(await retryPaymentAction(a.number)).toEqual({
      ok: false,
      error: "We're still starting the payment for this order. Please try again in a moment.",
      code: "STILL_STARTING",
    });
    expect(await paymentRequests()).toHaveLength(1);
  });
});

describe("after the hold ends", () => {
  test("an ended order whose last request was open asks HitPay before it is called ended, and says confirming if HitPay took the money", async () => {
    const a = await placed([coralLine()]);
    const pr = await db.payment.findFirstOrThrow({ where: { order: { number: a.number } } });
    await fetch(`${server.url}/checkout/${pr.providerPaymentRequestId}/pay`, { method: "POST", redirect: "manual" });
    // The worker released the hold before the webhook came.
    await db.order.update({ where: { number: a.number }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    const { releaseOrder } = await import("@/modules/checkout/service");
    expect(await releaseOrder(a.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "expired" });
    expect((await status(a.number, { cookie: a.cookie, check: true })).body).toMatchObject({ status: "confirming" });
    // Still only the webhook marks it paid.
    expect(await db.order.findUniqueOrThrow({ where: { number: a.number } })).toMatchObject({ status: "EXPIRED" });
    // When HitPay can't be asked (down, or this order's checks used up for the minute), the answer is "waiting":
    // nobody knows yet, so the page never calls the order ended without HitPay's word.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "down" }) });
      expect((await status(a.number, { cookie: a.cookie, check: true })).body).toMatchObject({ status: "waiting" });
    } finally {
      error.mockRestore();
      await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "ok" }) });
    }
    for (let i = 0; i < 6; i++) await status(a.number, { cookie: a.cookie, check: true });
    expect((await status(a.number, { cookie: a.cookie, check: true })).body).toMatchObject({ status: "waiting" });
    expect((await status(a.number, { cookie: a.cookie })).body).toMatchObject({ status: "expired" });

    // A request that failed at HitPay can't have taken money: HitPay isn't asked.
    const b = await placed([saltLine()]);
    await db.payment.updateMany({ where: { order: { number: b.number } }, data: { status: "FAILED" } });
    await db.order.update({ where: { number: b.number }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    const asked = (await fetch(server.url + "/test/requests").then((r) => r.json())) as { requests: { method: string }[] };
    expect((await status(b.number, { cookie: b.cookie, check: true })).body).toMatchObject({ status: "expired" });
    const after = (await fetch(server.url + "/test/requests").then((r) => r.json())) as { requests: { method: string }[] };
    expect(after.requests.filter((r) => r.method === "GET").length).toBe(asked.requests.filter((r) => r.method === "GET").length);
  });

  test("HitPay's page closes 2 minutes before the hold ends, for the first request and for Try again", async () => {
    const a = await placed([coralLine()]);
    const o = await db.order.findUniqueOrThrow({ where: { number: a.number }, include: { payments: true } });
    const pageEnds = new Date(o.reservationExpiresAt!.getTime() - 120_000);
    expect((await paymentRequests())[0]!.form).toMatchObject({ expiry_date: formatSgtExpiry(pageEnds) });
    expect(o.payments[0]!.expiresAt).toEqual(pageEnds);
    await db.payment.updateMany({ where: { orderId: o.id }, data: { status: "FAILED" } });
    jar.ip = "198.51.100.84";
    jar.cookie = a.cookie;
    expect((await retryPaymentAction(a.number)).ok).toBe(true);
    expect((await paymentRequests())[1]!.form).toMatchObject({ expiry_date: formatSgtExpiry(pageEnds) });
    // Try again needs the page to stay open long enough to pay: under 15 seconds before it would close, the hold is
    // still on but too short to pay in. That has its own words (the hold hasn't ended, so not "checkout ended").
    await db.payment.updateMany({ where: { orderId: o.id }, data: { status: "FAILED" } });
    await db.order.update({ where: { id: o.id }, data: { reservationExpiresAt: new Date(Date.now() + 130_000) } });
    expect(await retryPaymentAction(a.number)).toEqual({
      ok: false,
      error: "There isn't enough time left on the hold to pay again. Your bag will still have the items when it ends.",
      code: "HOLD_ENDING",
    });
    expect(await paymentRequests()).toHaveLength(2);
  });
});
