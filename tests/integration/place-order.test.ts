import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { livestockTermsAccepted } from "@/modules/policies/content";
import { db, resetData, CHANGI_ROAD, CHANGI_HOURS } from "./helpers";

/**
 * placeOrder against the real test database and the fake HitPay (in this process, never the network).
 * The env is read once, on first use, so the fake's address is fixed before anything imports it.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-place-order";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-place-order";
  return { port, apiKey: process.env.HITPAY_API_KEY };
});

// The server action reads the request's headers and sets the order cookie through next/headers.
const jar = vi.hoisted(() => ({ set: [] as { name: string; value: string; options: Record<string, unknown> }[], ip: "198.51.100.10" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": jar.ip }),
  cookies: async () => ({ set: (name: string, value: string, options: Record<string, unknown>) => jar.set.push({ name, value, options }) }),
}));

// The env is parsed once; this wrapper lets one test run checkout with no HitPay key configured.
const keyless = vi.hoisted(() => ({ on: false }));
vi.mock("@/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/env")>();
  const env = new Proxy(real.env, { get: (t, k) => (k === "HITPAY_API_KEY" && keyless.on ? undefined : t[k as keyof typeof t]) });
  return { ...real, env };
});

import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, priceOrder, releaseOrder, orderFromAccessCookie, type PlaceOrderInput } from "@/modules/checkout/service";
import { isVisibleSpecimen, visibleSpecimenWhere } from "@/modules/storefront/visibility";
import { placeOrderAction } from "@/modules/checkout/actions";

const fake = createRequire(import.meta.url)("../fakes/hitpay-server.cjs") as {
  start(o: { port?: number; salt: string; apiKey: string }): Promise<{ url: string; close(): Promise<void> }>;
};
let server: { url: string; close(): Promise<void> };
const fakeJson = async (path: string, init?: RequestInit) => (await fetch(server.url + path, init)).json();
const paymentRequests = async () =>
  ((await fakeJson("/test/requests")) as { requests: { method: string; path: string; form?: Record<string, string> }[] }).requests.filter(
    (r) => r.method === "POST" && r.path === "/v1/payment-requests",
  );

beforeAll(async () => {
  server = await fake.start({ port: FAKE.port, salt: "unused", apiKey: FAKE.apiKey });
});
afterAll(async () => {
  await server.close();
  await db.$disconnect();
});

// ── Fixtures: one coral, a fish with a limit, salt (5 in stock), a collection-only heater ──

type Fixture = { coral: string; coralId: string; fish: string; salt: string; saltItem: string; heater: string; fishItem: string };
let f: Fixture;

async function fixtures(): Promise<Fixture> {
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const life = await db.category.create({ data: { name: "Marine life", slug: "marine-life", isLivestock: true } });
  const fishCat = await db.category.create({ data: { name: "Fish", slug: "fish", parentId: life.id, isLivestock: true } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });

  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame-acropora", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const coral = await db.specimen.create({
    data: { code: "CF-SPS-0142", outletId: CHANGI_ROAD, productId: species.id, priceCents: 12_000, status: "AVAILABLE", publishedAt: new Date() },
  });

  const counted = async (categoryId: string, name: string, slug: string, priceCents: number, onHand: number, extra: Record<string, unknown> = {}) => {
    const p = await db.product.create({ data: { categoryId, name, slug, inventoryModel: "QUANTITY", status: "PUBLISHED", ...extra } });
    const v = await db.productVariant.create({ data: { productId: p.id, name: "Standard", sku: `SKU-${slug}`, priceCents } });
    const i = await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: v.id, onHand } });
    return { variant: v.id, item: i.id };
  };
  const fish = await counted(fishCat.id, "Royal Gramma", "royal-gramma", 3_500, 10, { isLivestock: true, maxPerOrder: 2 });
  const salt = await counted(equipment.id, "Reef Salt", "reef-salt", 4_500, 5);
  const heater = await counted(equipment.id, "Titanium Heater", "titanium-heater", 8_900, 3, { collectionOnly: true });
  return { coral: coral.code, coralId: coral.id, fish: fish.variant, fishItem: fish.item, salt: salt.variant, saltItem: salt.item, heater: heater.variant };
}

beforeEach(async () => {
  await resetData();
  f = await fixtures();
  jar.set = [];
  await fetch(server.url + "/test/reset", { method: "POST" });
});

const CTX = { ip: "203.0.113.9", origin: "http://shop.test" };
const [, , day] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);
const [, , deliveryDay] = checkoutDates(new Date(), "DELIVERY");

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
    idempotencyKey: randomUUID(),
    ...extra,
  };
}
const coralLine = () => ({ kind: "specimen" as const, code: f.coral });
const variantLine = (variantId: string, qty = 1) => ({ kind: "variant" as const, variantId, qty });

describe("placeOrder", () => {
  test("prices come from the database; a price sent by the browser is ignored", async () => {
    const tampered = {
      ...order([
        { ...coralLine(), priceCents: 1, unitCents: 1 },
        { ...variantLine(f.salt, 2), priceCents: 1, unitCents: 1 },
      ] as unknown as PlaceOrderInput["lines"]),
      subtotalCents: 2,
      totalCents: 2,
      deliveryFeeCents: 0,
    };
    const r = await placeOrder(tampered, CTX);
    expect(r).toMatchObject({ ok: true, number: "CF-10001" });
    const o = await db.order.findUniqueOrThrow({ where: { number: "CF-10001" }, include: { items: { orderBy: { unitPriceCents: "desc" } } } });
    expect(o.subtotalCents).toBe(12_000 + 2 * 4_500);
    expect(o.totalCents).toBe(21_000);
    expect(o.gstCents).toBe(0);
    expect(o.items.map((i) => [i.productName, i.unitPriceCents, i.quantity, i.lineTotalCents])).toEqual([
      ["Fox Flame Acropora", 12_000, 1, 12_000],
      ["Reef Salt", 4_500, 2, 9_000],
    ]);
    expect(o.items[0]!.specimenCode).toBe("CF-SPS-0142");
    // HitPay was asked for the database total, in dollars, with the order number as the reference.
    const [req] = await paymentRequests();
    expect(req!.form).toMatchObject({ amount: "210.00", currency: "SGD", reference_number: "CF-10001", email: "shopper@example.com" });
    expect(req!.form!.redirect_url).toBe("http://shop.test/checkout/return?order=CF-10001");
    // Delivery adds the configured fee, from the server.
    const d = await placeOrder(
      {
        ...order([variantLine(f.salt)], { method: "DELIVERY", date: deliveryDay!.value, address: { postalCode: "018956", street: "10 Bayfront Avenue" } }),
        deliveryFeeCents: 0,
      },
      CTX,
    );
    expect(d.ok).toBe(true);
    const o2 = await db.order.findUniqueOrThrow({ where: { number: "CF-10002" } });
    expect(o2).toMatchObject({
      fulfilmentMethod: "DELIVERY",
      deliveryFeeCents: 1_500,
      totalCents: 6_000,
      deliveryPostalCode: "018956",
      deliveryStreet: "10 Bayfront Avenue",
    });
  });

  test("delivery is free when the items total S$200.00 or more, and HitPay is asked for the total without a fee", async () => {
    await db.inventoryItem.update({ where: { id: f.saltItem }, data: { onHand: 10 } });
    const free = await placeOrder(
      order([variantLine(f.salt, 5)], { method: "DELIVERY", date: deliveryDay!.value, address: { postalCode: "018956", street: "10 Bayfront Avenue" } }),
      CTX,
    );
    expect(free.ok).toBe(true);
    expect(await db.order.findUniqueOrThrow({ where: { number: "CF-10001" } })).toMatchObject({
      subtotalCents: 22_500,
      deliveryFeeCents: 0,
      totalCents: 22_500,
    });
    const [req] = await paymentRequests();
    expect(req!.form).toMatchObject({ amount: "225.00" });
  });

  test("twenty orders for one coral at once: exactly one wins, the others are told it was just bought", async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => placeOrder(order([coralLine()], { email: `buyer${i}@example.com` }), CTX)));
    const won = results.filter((r) => r.ok);
    const lost = results.filter((r) => !r.ok);
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(19);
    for (const r of lost) {
      expect(r).toEqual({ ok: false, error: "CF-SPS-0142 was just bought by someone else.", gone: { codes: ["CF-SPS-0142"], variants: [] } });
    }
    // The database agrees: one order, the coral reserved for it, and no order number used up by the losers.
    const orders = await db.order.findMany();
    expect(orders).toHaveLength(1);
    const coral = await db.specimen.findUniqueOrThrow({ where: { code: f.coral } });
    expect(coral).toMatchObject({ status: "RESERVED", reservedOrderId: orders[0]!.id });
    expect(coral.reservedUntil!.getTime()).toBe(orders[0]!.reservationExpiresAt!.getTime());
    expect((await db.orderSequence.findUniqueOrThrow({ where: { id: 1 } })).nextValue).toBe(10_002);
    expect(await db.orderItem.count()).toBe(1);
    expect(await paymentRequests()).toHaveLength(1);
  });

  test("a coral's sellability and the reason it can't be had come from one read of its row", async () => {
    // Each state of the coral, priced on its own: the message follows the row as read.
    const words = async () => (await db.$transaction((tx) => priceOrder(tx, [coralLine()], "COLLECTION"))).unavailable.map((u) => u.message);
    expect(await words()).toEqual([]);
    const held = await placeOrder(order([coralLine()]), CTX);
    if (!held.ok) throw new Error(held.error);
    expect(await words()).toEqual(["CF-SPS-0142 was just bought by someone else."]);
    await releaseOrder(held.number, "Hold expired", { type: "SYSTEM" });
    await db.specimen.update({
      where: { code: f.coral },
      data: { status: "SOLD", soldAt: new Date(), soldChannel: "IN_STORE", soldPriceCents: 12_000 },
    });
    expect(await words()).toEqual(["CF-SPS-0142 was just bought by someone else."]);
    await db.specimen.update({ where: { code: f.coral }, data: { status: "AVAILABLE", soldAt: null, soldChannel: null, soldPriceCents: null } });
    await db.specimen.create({
      data: {
        code: "CF-SPS-0150",
        outletId: CHANGI_ROAD,
        productId: (await db.product.findUniqueOrThrow({ where: { slug: "fox-flame-acropora" } })).id,
        priceCents: 1,
        status: "DRAFT",
      },
    });
    await db.product.update({ where: { slug: "fox-flame-acropora" }, data: { status: "ARCHIVED" } });
    expect(await words()).toEqual(["CF-SPS-0142 is no longer available."]);

    // The row rule (isVisibleSpecimen) is the shop's own rule (visibleSpecimenWhere): the same corals pass both.
    for (const [archived, closed] of [
      [true, false],
      [false, false],
      [false, true],
    ] as const) {
      if (!archived) await db.product.update({ where: { slug: "fox-flame-acropora" }, data: { status: "PUBLISHED" } });
      // An outlet's closing hides its corals too (review I1).
      await db.outlet.update({ where: { id: CHANGI_ROAD }, data: { active: !closed } });
      const rows = await db.specimen.findMany({
        select: { id: true, status: true, product: { select: { status: true } }, outlet: { select: { active: true } } },
      });
      const byWhere = new Set((await db.specimen.findMany({ where: visibleSpecimenWhere, select: { id: true } })).map((r) => r.id));
      expect(rows.length).toBe(2);
      for (const r of rows) expect(isVisibleSpecimen(r), `${r.status}/${r.product.status}/${r.outlet.active}`).toBe(byWhere.has(r.id));
      // Only sold pieces stay visible at a closed outlet (owner's ruling, 3 Dec); none of these two is sold.
      if (closed) expect(byWhere.size).toBe(0);
    }
  });

  test("a coral sold by someone else in the middle of pricing is never called 'no longer available'", async () => {
    // Another checkout's sale commits right after pricing reads the coral (read committed: later reads in the same
    // transaction would see it). Whatever pricing decides must come from that one read, so the coral is still priced
    // as on sale here, and the conditional UPDATE that follows is what turns it into "just bought".
    // The first coral read is answered, then the sale commits; any other coral read waits for the sale first.
    let injected = false;
    let calls = 0;
    let sold!: () => void;
    const saleDone = new Promise<void>((r) => (sold = r));
    const priced = await db.$transaction(async (tx) => {
      const spied = new Proxy(tx, {
        get(t, k) {
          if (k !== "specimen") return t[k as keyof typeof t];
          return new Proxy(t.specimen, {
            get(sp, m) {
              if (m !== "findMany") return sp[m as keyof typeof sp];
              return async (...args: unknown[]) => {
                const first = ++calls === 1;
                if (!first) await saleDone;
                const rows = await (sp.findMany as (...a: unknown[]) => Promise<unknown>)(...args);
                if (first) {
                  await db.specimen.update({
                    where: { code: f.coral },
                    data: { status: "SOLD", soldAt: new Date(), soldChannel: "IN_STORE", soldPriceCents: 1 },
                  });
                  injected = true;
                  sold();
                }
                return rows;
              };
            },
          });
        },
      }) as typeof tx;
      return priceOrder(spied, [coralLine()], "COLLECTION");
    });
    expect(injected).toBe(true);
    expect(priced.unavailable.map((u) => u.message)).toEqual([]);
    expect(priced.items.map((i) => i.key)).toEqual([`s:${f.coral}`]);
    // And the whole checkout, now that it is sold, says it was just bought.
    expect(await placeOrder(order([coralLine()]), CTX)).toMatchObject({ ok: false, error: "CF-SPS-0142 was just bought by someone else." });
  });

  test("twenty orders of 1 against a stock of 5: exactly five win, stock is never oversold", async () => {
    // Twenty shoppers (each visitor and email may hold only two orders at once).
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        placeOrder(order([variantLine(f.salt)], { email: `buyer${i}@example.com` }), { ...CTX, ip: `203.0.113.${100 + i}` }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    for (const r of results.filter((r) => !r.ok)) {
      expect(r).toEqual({ ok: false, error: "Reef Salt is sold out.", gone: { codes: [], variants: [{ variantId: f.salt, available: 0 }] } });
    }
    const item = await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } });
    expect(item).toMatchObject({ onHand: 5, reserved: 5 });
    expect(await db.stockReservation.count({ where: { inventoryItemId: f.saltItem, status: "ACTIVE", quantity: 1 } })).toBe(5);
    expect(await db.order.count()).toBe(5);
    expect((await db.order.findMany({ orderBy: { number: "asc" } })).map((o) => o.number)).toEqual([
      "CF-10001",
      "CF-10002",
      "CF-10003",
      "CF-10004",
      "CF-10005",
    ]);
    // Reserving doesn't change what's on the shelf, so it writes no stock movement.
    expect(await db.inventoryMovement.count({ where: { inventoryItemId: f.saltItem } })).toBe(0);
  });

  test("a short line names how many are left, and nothing is kept when any line fails", async () => {
    const r = await placeOrder(order([coralLine(), variantLine(f.salt, 2), variantLine(f.fish, 1)]), CTX);
    expect(r.ok).toBe(true);
    const again = await placeOrder(order([variantLine(f.salt, 4), variantLine(f.fish, 1), coralLine()]), CTX);
    expect(again).toEqual({
      ok: false,
      error: "Only 3 left of Reef Salt. CF-SPS-0142 was just bought by someone else.",
      gone: { codes: ["CF-SPS-0142"], variants: [{ variantId: f.salt, available: 3 }] },
    });
    // The fish line could have been held, but the failed order kept nothing.
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.fishItem } })).toMatchObject({ reserved: 1 });
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ reserved: 2 });
    expect(await db.order.count()).toBe(1);
    // Hidden, archived and unknown things are gone too.
    await db.product.update({ where: { slug: "royal-gramma" }, data: { status: "ARCHIVED" } });
    const hidden = await placeOrder(order([variantLine(f.fish), { kind: "specimen", code: "CF-SPS-9999" }]), CTX);
    expect(hidden).toEqual({
      ok: false,
      error: "Royal Gramma is no longer available. CF-SPS-9999 is no longer available.",
      gone: { codes: ["CF-SPS-9999"], variants: [{ variantId: f.fish, available: 0 }] },
    });
  });

  test("the same idempotency key returns the same order", async () => {
    const input = order([coralLine(), variantLine(f.salt)]);
    const first = await placeOrder(input, CTX);
    // The same key with the same request (lines in another order, email in other letters) is the same order.
    const second = await placeOrder({ ...input, lines: [variantLine(f.salt), coralLine()], email: "SHOPPER@example.com" }, CTX);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second).toEqual({
      ok: true,
      number: first.number,
      checkoutUrl: first.checkoutUrl,
      holdEndsAt: first.holdEndsAt,
      totalCents: first.totalCents,
      accessToken: null,
    });
    expect(first.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The same key with a different bag, time or address is refused, so nobody pays for an old bag.
    const changed = { ok: false, error: "Your bag changed. Please try again.", code: "BAG_CHANGED" };
    expect(await placeOrder({ ...input, lines: [variantLine(f.salt, 3)] }, CTX)).toEqual(changed);
    expect(await placeOrder({ ...input, lines: [coralLine()] }, CTX)).toEqual(changed);
    expect(await placeOrder({ ...input, window: "16:00 – 20:00" }, CTX)).toEqual(changed);
    expect(await placeOrder({ ...input, email: "someone.else@example.com" }, CTX)).toEqual(changed);
    expect(
      await placeOrder({ ...input, method: "DELIVERY", date: deliveryDay!.value, address: { postalCode: "018956", street: "10 Bayfront Avenue" } }, CTX),
    ).toEqual(changed);
    expect(await db.order.count()).toBe(1);
    // Two identical requests at the same moment still make one order.
    const key = randomUUID();
    const pair = await Promise.all([
      placeOrder(order([variantLine(f.salt)], { idempotencyKey: key }), CTX),
      placeOrder(order([variantLine(f.salt)], { idempotencyKey: key }), CTX),
    ]);
    expect(pair.every((r) => r.ok)).toBe(true);
    if (!pair[0].ok || !pair[1].ok) return;
    expect(pair[0].number).toBe(pair[1].number);
    expect(pair[0].checkoutUrl).toBe(pair[1].checkoutUrl);
    expect([pair[0].accessToken, pair[1].accessToken].filter(Boolean)).toHaveLength(1);
    expect(await db.order.count()).toBe(2);
    expect(await paymentRequests()).toHaveLength(2);
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ reserved: 2 });
  });

  test("max per order and collection-only are enforced", async () => {
    expect(await placeOrder(order([variantLine(f.fish, 3)]), CTX)).toEqual({ ok: false, error: "You can buy up to 2 of Royal Gramma per order." });
    // Two lines for the same size count together.
    expect(await placeOrder(order([variantLine(f.fish, 2), variantLine(f.fish, 1)]), CTX)).toMatchObject({
      ok: false,
      error: "You can buy up to 2 of Royal Gramma per order.",
    });
    const delivery = { method: "DELIVERY" as const, date: deliveryDay!.value, address: { postalCode: "018956", street: "10 Bayfront Avenue" } };
    expect(await placeOrder(order([variantLine(f.heater), variantLine(f.salt)], delivery), CTX)).toEqual({
      ok: false,
      error: "Some items can only be collected in store.",
    });
    expect(await db.order.count()).toBe(0);
    expect((await placeOrder(order([variantLine(f.fish, 2)]), CTX)).ok).toBe(true);
    expect((await placeOrder(order([variantLine(f.heater), variantLine(f.salt)]), CTX)).ok).toBe(true);
    // Delivery needs a 6-digit postal code; the date and window are checked on the server.
    expect(await placeOrder(order([variantLine(f.salt)], { ...delivery, address: { postalCode: "18956", street: "10 Bayfront Avenue" } }), CTX)).toEqual({
      ok: false,
      error: "Please enter a 6-digit postal code.",
    });
    expect(await placeOrder(order([variantLine(f.salt)], { date: "2020-01-01" }), CTX)).toEqual({ ok: false, error: "Please choose a date from the list." });
    expect(await placeOrder(order([variantLine(f.salt)], { window: "03:00 – 04:00" }), CTX)).toEqual({
      ok: false,
      error: "Please choose a time from the list.",
    });
    expect(await placeOrder(order([variantLine(f.salt)], { phone: "1234 5678" }), CTX)).toEqual({
      ok: false,
      error: "Please enter an 8-digit Singapore phone number.",
    });
  });

  test("livestock terms must be accepted for livestock", async () => {
    const refused = { ok: false, error: "Please accept the livestock terms to continue." };
    expect(await placeOrder(order([coralLine()], { livestockTermsAccepted: false }), CTX)).toEqual(refused);
    expect(await placeOrder(order([variantLine(f.fish)], { livestockTermsAccepted: false }), CTX)).toEqual(refused);
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "AVAILABLE", reservedOrderId: null });
    // Dry goods alone don't need them.
    const dry = await placeOrder(order([variantLine(f.salt)], { livestockTermsAccepted: false }), CTX);
    expect(dry.ok).toBe(true);
    expect(await db.order.findFirstOrThrow()).toMatchObject({ containsLivestock: false, livestockTermsVersion: null, termsAcceptedAt: null });
    const live = await placeOrder(order([coralLine()]), CTX);
    expect(live.ok).toBe(true);
    const o = await db.order.findUniqueOrThrow({ where: { number: "CF-10002" } });
    expect(o.containsLivestock).toBe(true);
    expect(o.livestockTermsVersion).toBe(createHash("sha256").update(livestockTermsAccepted()).digest("hex").slice(0, 12));
    expect(o.termsAcceptedAt).toBeInstanceOf(Date);
  });

  test("if HitPay can't be reached, the hold is released and nothing stays reserved", async () => {
    await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "down" }) });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await placeOrder(order([coralLine(), variantLine(f.salt, 2)]), CTX);
    expect(r).toEqual({ ok: false, error: "We couldn't start the payment. Nothing was charged. Please try again." });
    // Logged on the server, without the key.
    expect(errors).toHaveBeenCalled();
    expect(JSON.stringify(errors.mock.calls)).not.toContain(FAKE.apiKey);
    errors.mockRestore();

    const o = await db.order.findUniqueOrThrow({
      where: { number: "CF-10001" },
      include: { reservations: true, payments: true, history: { orderBy: { createdAt: "asc" } } },
    });
    expect(o.status).toBe("CANCELLED");
    expect(o.payments).toHaveLength(0);
    expect(o.reservations.map((x) => x.status)).toEqual(["RELEASED"]);
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({
      status: "AVAILABLE",
      reservedOrderId: null,
      reservedUntil: null,
    });
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 5, reserved: 0 });
    expect(o.history.map((h) => [h.field, h.fromValue, h.toValue, h.actorType])).toEqual([
      ["ORDER", null, "PENDING_PAYMENT", "CUSTOMER"],
      ["ORDER", "PENDING_PAYMENT", "CANCELLED", "SYSTEM"],
    ]);
    expect(o.history[1]!.note).toBe("Payment couldn't start");
    // The coral's own history shows it was held and returned.
    const moves = await db.inventoryMovement.findMany({ where: { specimenId: f.coralId }, orderBy: { createdAt: "asc" } });
    expect(moves.map((m) => [m.type, m.fromStatus, m.toStatus, m.orderId])).toEqual([
      ["STATUS_CHANGE", "AVAILABLE", "RESERVED", o.id],
      ["STATUS_CHANGE", "RESERVED", "AVAILABLE", o.id],
    ]);
    // Releasing again changes nothing; the shop can sell the coral at once.
    expect(await releaseOrder("CF-10001", "Hold expired", { type: "SYSTEM" })).toEqual({ released: false });
    await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "ok" }) });
    expect((await placeOrder(order([coralLine()]), CTX)).ok).toBe(true);
  });

  test("an order writes history and an access token hash, never the token", async () => {
    const r = await placeOrder(order([coralLine(), variantLine(f.salt)]), CTX);
    if (!r.ok) throw new Error(r.error);
    expect(r.accessToken).toBeTruthy();
    const token = r.accessToken!;
    const o = await db.order.findUniqueOrThrow({
      where: { number: r.number },
      include: { payments: true, history: { orderBy: { createdAt: "asc" } }, reservations: true },
    });
    expect(o.accessTokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(o).toMatchObject({
      status: "PENDING_PAYMENT",
      paymentStatus: "PENDING",
      contactEmail: "shopper@example.com",
      contactPhone: "+6581234567",
      scheduledWindow: "12:00 – 16:00",
    });
    expect(o.scheduledDate!.toISOString().slice(0, 10)).toBe(day!.value);
    expect(o.reservationExpiresAt!.getTime()).toBe(r.holdEndsAt.getTime());
    expect(r.holdEndsAt.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(o.reservations).toMatchObject([{ status: "ACTIVE", quantity: 1, expiresAt: r.holdEndsAt }]);
    expect(o.payments).toHaveLength(1);
    // HitPay's page closes 2 minutes before the hold ends (the Payment row keeps HitPay's expiry).
    expect(o.payments[0]).toMatchObject({
      status: "PENDING",
      amountCents: o.totalCents,
      checkoutUrl: r.checkoutUrl,
      expiresAt: new Date(r.holdEndsAt.getTime() - 120_000),
    });
    expect(r.checkoutUrl).toBe(`${server.url}/checkout/${o.payments[0]!.providerPaymentRequestId}`);
    expect(o.history.map((h) => [h.field, h.fromValue, h.toValue, h.actorType])).toEqual([
      ["ORDER", null, "PENDING_PAYMENT", "CUSTOMER"],
      ["PAYMENT", "UNPAID", "PENDING", "SYSTEM"],
    ]);
    expect(await db.customer.findUniqueOrThrow({ where: { email: "shopper@example.com" } })).toMatchObject({ name: "Sam Tan", phone: "+6581234567" });
    // The token is nowhere in the database.
    const everything = await db.$queryRawUnsafe<{ t: string }[]>(
      `SELECT (SELECT json_agg(o)::text FROM "Order" o) || (SELECT json_agg(a)::text FROM "AuditLog" a) || (SELECT json_agg(h)::text FROM "OrderStatusHistory" h) || (SELECT json_agg(p)::text FROM "Payment" p) AS t`,
    );
    expect(everything[0]!.t).not.toContain(token);
    // The cookie value opens this order only.
    expect(await orderFromAccessCookie(`${r.number}.${token}`)).toMatchObject({ number: r.number });
    expect(await orderFromAccessCookie(`CF-10002.${token}`)).toBeNull();
    expect(await orderFromAccessCookie(`${r.number}.${token.slice(1)}`)).toBeNull();
    for (const bad of [undefined, "", "CF-10001", `${r.number}.`]) expect(await orderFromAccessCookie(bad)).toBeNull();
  });

  test("releasing is a no-op once the order is paid, and expiry is the default outcome", async () => {
    const r = await placeOrder(order([coralLine(), variantLine(f.salt, 2)]), CTX);
    if (!r.ok) throw new Error(r.error);
    // The webhook got there first.
    await db.order.update({ where: { number: r.number }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });
    expect(await releaseOrder(r.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: false });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "RESERVED" });
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ reserved: 2 });

    const second = await placeOrder(order([variantLine(f.salt, 3)]), CTX);
    if (!second.ok) throw new Error(second.error);
    expect(await releaseOrder(second.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    expect(await releaseOrder(second.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: false });
    const o = await db.order.findUniqueOrThrow({ where: { number: second.number }, include: { reservations: true, payments: true } });
    expect(o).toMatchObject({ status: "EXPIRED", paymentStatus: "EXPIRED" });
    expect(o.reservations.map((x) => x.status)).toEqual(["RELEASED"]);
    expect(o.payments.map((p) => p.status)).toEqual(["EXPIRED"]);
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 5, reserved: 2 });
    expect(await releaseOrder("CF-99999", "Hold expired", { type: "SYSTEM" })).toEqual({ released: false });
  });

  test("the action sets the order cookie, never hands the token to the page, and is rate limited", async () => {
    jar.ip = "198.51.100.77";
    const r = (await placeOrderAction(order([variantLine(f.salt)]))) as Record<string, unknown>;
    expect(r).toMatchObject({ ok: true, number: "CF-10001" });
    expect(r).not.toHaveProperty("accessToken");
    expect(jar.set).toHaveLength(1);
    const c = jar.set[0]!;
    expect(c.name).toBe("cf_order");
    expect(c.value).toMatch(/^CF-10001\.[A-Za-z0-9_-]{43}$/);
    expect(c.options).toEqual({ httpOnly: true, sameSite: "lax", secure: false, path: "/", maxAge: 7 * 24 * 60 * 60 });
    expect(await orderFromAccessCookie(c.value)).toMatchObject({ number: "CF-10001" });
    for (let i = 0; i < 9; i++) await placeOrderAction({});
    expect(await placeOrderAction(order([variantLine(f.salt)]))).toEqual({
      ok: false,
      error: "Too many attempts. Please wait a minute and try again.",
      code: "TOO_MANY",
    });
    expect(await db.order.count()).toBe(1);
  });
  test("a lost response retried after the window has closed still gets its order", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // 13:59:30 in Singapore: the 12:00 – 16:00 window can still be chosen for today, until 14:00.
      vi.setSystemTime(new Date("2026-12-15T13:59:30+08:00"));
      const input = order([variantLine(f.salt)], { date: "2026-12-15", window: "12:00 – 16:00" });
      const first = await placeOrder(input, CTX);
      if (!first.ok) throw new Error(first.error);
      // A minute later the window has closed for new orders, but the retry finds the order it already placed.
      vi.setSystemTime(new Date("2026-12-15T14:00:30+08:00"));
      expect(await placeOrder(order([variantLine(f.salt)], { date: "2026-12-15", window: "12:00 – 16:00" }), CTX)).toEqual({
        ok: false,
        error: "Please choose a time from the list.",
      });
      expect(await placeOrder(input, CTX)).toEqual({
        ok: true,
        number: first.number,
        checkoutUrl: first.checkoutUrl,
        holdEndsAt: first.holdEndsAt,
        totalCents: first.totalCents,
        accessToken: null,
      });
      expect(await db.order.count()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("with no HitPay key, checkout fails before holding anything", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    keyless.on = true;
    try {
      expect(await placeOrder(order([coralLine(), variantLine(f.salt)]), CTX)).toEqual({
        ok: false,
        error: "We couldn't start the payment. Nothing was charged. Please try again.",
      });
    } finally {
      keyless.on = false;
    }
    expect(errors).toHaveBeenCalled();
    expect(JSON.stringify(errors.mock.calls)).not.toContain("shopper@example.com");
    errors.mockRestore();
    expect(await db.order.count()).toBe(0);
    expect((await db.orderSequence.findUniqueOrThrow({ where: { id: 1 } })).nextValue).toBe(10_001);
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "AVAILABLE", reservedOrderId: null });
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ reserved: 0 });
    expect(await paymentRequests()).toHaveLength(0);
  });

  /** Makes inserts into `table` fail while `run` runs (a real database error, not a mock). */
  async function failing<T>(table: string, when: string, run: () => Promise<T>): Promise<T> {
    await db.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION test_fail_insert() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'injected failure'; END; $$ LANGUAGE plpgsql`,
    );
    await db.$executeRawUnsafe(`CREATE TRIGGER test_fail_insert BEFORE INSERT ON "${table}" FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION test_fail_insert()`);
    try {
      return await run();
    } finally {
      await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS test_fail_insert ON "${table}"`);
      await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS test_fail_insert()`);
    }
  }

  test("a failure after the commit gives the shopper the payment message, never a raw error", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const PAYMENT = { ok: false, error: "We couldn't start the payment. Nothing was charged. Please try again." };
    // Storing the Payment row fails after HitPay answered: refused, and the hold is released at once.
    expect(await failing("Payment", "true", () => placeOrder(order([coralLine(), variantLine(f.salt)]), CTX))).toEqual(PAYMENT);
    expect(await db.order.findUniqueOrThrow({ where: { number: "CF-10001" } })).toMatchObject({ status: "CANCELLED" });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "AVAILABLE" });
    // HitPay is down and releasing the hold fails too: still the payment message; the hold stays for the worker to end.
    await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "down" }) });
    expect(await failing("OrderStatusHistory", `NEW."toValue" = 'CANCELLED'`, () => placeOrder(order([coralLine(), variantLine(f.salt)]), CTX))).toEqual(
      PAYMENT,
    );
    const held = await db.order.findUniqueOrThrow({ where: { number: "CF-10002" } });
    expect(held).toMatchObject({ status: "PENDING_PAYMENT" });
    expect(await db.specimen.findUniqueOrThrow({ where: { code: f.coral } })).toMatchObject({ status: "RESERVED", reservedOrderId: held.id });
    // The worker's release (Task 5) then returns everything.
    expect(await releaseOrder("CF-10002", "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ reserved: 0 });
    // The logs name the order, never the shopper.
    expect(errors).toHaveBeenCalled();
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain("CF-10002");
    expect(logged).not.toContain("shopper@example.com");
    expect(logged).not.toContain("Sam Tan");
    errors.mockRestore();
  });
});

/**
 * Security review M1: one visitor can't hold the board. At most two open holds (unpaid orders whose hold hasn't ended)
 * per visitor and per email, counted under advisory locks so parallel checkouts can't all slip under. There is no cap
 * on the unique pieces in one order (the owner's decision, 2 Dec).
 */
describe("open holds", () => {
  const HOLDS = "You already have two orders waiting for payment. Please pay for or cancel one of them first, or try again in a few minutes.";
  const salt = () => [variantLine(f.salt)];
  const reservedSalt = async () => (await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).reserved;

  test("a third open hold from one visitor is refused, whatever the email; nothing is held for it", async () => {
    expect((await placeOrder(order(salt(), { email: "one@example.com" }), CTX)).ok).toBe(true);
    expect((await placeOrder(order(salt(), { email: "two@example.com" }), CTX)).ok).toBe(true);
    expect(await placeOrder(order(salt(), { email: "three@example.com" }), CTX)).toEqual({ ok: false, error: HOLDS });
    expect(await db.order.count()).toBe(2);
    expect(await reservedSalt()).toBe(2);
    expect(await paymentRequests()).toHaveLength(2);
    // Another visitor is unaffected.
    expect((await placeOrder(order(salt(), { email: "three@example.com" }), { ...CTX, ip: "198.51.100.77" })).ok).toBe(true);
    expect((await db.order.findFirstOrThrow({ where: { contactEmail: "one@example.com" } })).placedIpKey).toBe("203.0.113.9");
  });

  test("a third open hold for one email is refused, from any address", async () => {
    expect((await placeOrder(order(salt()), { ...CTX, ip: "192.0.2.1" })).ok).toBe(true);
    expect((await placeOrder(order(salt()), { ...CTX, ip: "192.0.2.2" })).ok).toBe(true);
    expect(await placeOrder(order(salt(), { email: " SHOPPER@example.com " }), { ...CTX, ip: "192.0.2.3" })).toEqual({ ok: false, error: HOLDS });
    expect(await db.order.count()).toBe(2);
  });

  test("addresses inside one IPv6 /64 are one visitor", async () => {
    for (const [i, ip] of ["2001:db8:1:2::1", "2001:db8:1:2::2"].entries())
      expect((await placeOrder(order(salt(), { email: `v6-${i}@example.com` }), { ...CTX, ip })).ok).toBe(true);
    expect(await placeOrder(order(salt(), { email: "v6-3@example.com" }), { ...CTX, ip: "2001:db8:1:2:ffff::3" })).toEqual({ ok: false, error: HOLDS });
    expect((await db.order.findFirstOrThrow({ where: { contactEmail: "v6-0@example.com" } })).placedIpKey).toBe("2001:db8:1:2::/64");
  });

  test("holds that have ended, been paid or been cancelled don't count", async () => {
    const a = await placeOrder(order(salt()), CTX);
    const b = await placeOrder(order(salt()), CTX);
    if (!a.ok || !b.ok) throw new Error("setup failed");
    // a: paid. b: its hold ran out (the worker hasn't swept it yet).
    await db.order.update({ where: { number: a.number }, data: { status: "CONFIRMED", paymentStatus: "PAID" } });
    await db.order.update({ where: { number: b.number }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    const c = await placeOrder(order(salt()), CTX);
    expect(c.ok).toBe(true);
    const d = await placeOrder(order(salt()), CTX);
    expect(d.ok).toBe(true);
    // Two open again (c and d): the next is refused; once d is cancelled it goes through.
    expect(await placeOrder(order(salt()), CTX)).toEqual({ ok: false, error: HOLDS });
    if (!d.ok) throw new Error("setup failed");
    await releaseOrder(d.number, "Cancelled by the shopper", { type: "CUSTOMER" }, { status: "CANCELLED" });
    expect((await placeOrder(order(salt()), CTX)).ok).toBe(true);
  });

  test("the visitor's key is cleared when the order stops waiting for payment (re-review N3)", async () => {
    const a = await placeOrder(order(salt()), CTX);
    const b = await placeOrder(order(salt(), { email: "other@example.com" }), CTX);
    if (!a.ok || !b.ok) throw new Error("setup failed");
    const key = async (number: string) => (await db.order.findUniqueOrThrow({ where: { number } })).placedIpKey;
    expect(await key(a.number)).toBe("203.0.113.9");
    await releaseOrder(a.number, "Hold expired", { type: "SYSTEM" });
    await releaseOrder(b.number, "Cancelled by the shopper", { type: "CUSTOMER" }, { status: "CANCELLED" });
    expect([await key(a.number), await key(b.number)]).toEqual([null, null]);
  });

  test("parallel checkouts from one visitor can't slip past the limit", async () => {
    expect((await placeOrder(order(salt(), { email: "first@example.com" }), CTX)).ok).toBe(true);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => placeOrder(order(salt(), { email: `p${i}@example.com` }), CTX)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    for (const r of results.filter((r) => !r.ok)) expect(r).toEqual({ ok: false, error: HOLDS });
    expect(await db.order.count({ where: { status: "PENDING_PAYMENT" } })).toBe(2);
  });

  test("a visitor with no known address is limited by email only", async () => {
    for (let i = 0; i < 3; i++) expect((await placeOrder(order(salt(), { email: `anon${i}@example.com` }), { ...CTX, ip: "unknown" })).ok).toBe(true);
    expect((await db.order.findFirstOrThrow({ where: { contactEmail: "anon0@example.com" } })).placedIpKey).toBeNull();
  });

  test("any number of unique pieces fits in one order (the owner's decision, 2 Dec: no cap)", async () => {
    const species = await db.specimen.findUniqueOrThrow({ where: { code: f.coral } });
    const codes = [f.coral];
    for (let n = 143; codes.length < 15; n++) {
      const s = await db.specimen.create({
        data: { code: `CF-SPS-0${n}`, outletId: CHANGI_ROAD, productId: species.productId, priceCents: 5_000, status: "AVAILABLE", publishedAt: new Date() },
      });
      codes.push(s.code);
    }
    const lines = codes.map((code) => ({ kind: "specimen" as const, code }));
    // The same coral twice is still one piece.
    expect((await placeOrder(order([...lines, lines[0]!]), CTX)).ok).toBe(true);
    expect(await db.specimen.count({ where: { status: "RESERVED" } })).toBe(15);
  });
});
