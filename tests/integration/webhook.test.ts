import { createHash, createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { store } from "@/config/placeholders";
import { actorOf, createUser, db, resetData, CHANGI_ROAD, CHANGI_HOURS } from "./helpers";

/**
 * The HitPay webhook against the real test database. Orders come from the real placeOrder, with the fake HitPay in this
 * process (never the network). Every event is a real body signed with HMAC-SHA256, as HitPay signs it.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-webhook";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-webhook-tests";
  return { port, apiKey: process.env.HITPAY_API_KEY, salt: process.env.HITPAY_WEBHOOK_SALT };
});

// The env is parsed once; this wrapper lets one test run with no webhook salt configured.
const saltless = vi.hoisted(() => ({ on: false }));
vi.mock("@/env", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/env")>();
  const env = new Proxy(real.env, { get: (t, k) => (k === "HITPAY_WEBHOOK_SALT" && saltless.on ? undefined : t[k as keyof typeof t]) });
  return { ...real, env };
});

import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, releaseOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { handleHitPayWebhook, processPaymentEvent } from "@/modules/payments/webhook";
import { POST } from "@/app/api/webhooks/hitpay/route";
import { formatPrice } from "@/lib/money";
import { anonymiseCustomer } from "@/modules/customers/service";
import { resolveReview } from "@/modules/orders/service";
import type { EmailMessage, EmailTransport } from "@/modules/email/transport";
import { updateNotifications } from "@/modules/settings/service";
import { sendDueEmails } from "@/modules/worker/outbox";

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

// ── Fixtures: corals, salt (50 in stock) ──

type Fixture = { corals: { id: string; code: string }[]; salt: string; saltItem: string };
let f: Fixture;

async function fixtures(coralCount = 3): Promise<Fixture> {
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });
  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame-acropora", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const made = [];
  for (let i = 0; i < coralCount; i++) {
    const code = `CF-SPS-${String(142 + i).padStart(4, "0")}`;
    made.push(
      await db.specimen.create({
        data: { code, outletId: CHANGI_ROAD, productId: species.id, priceCents: 12_000, status: "AVAILABLE", publishedAt: new Date() },
      }),
    );
  }
  const salt = await db.product.create({
    data: { categoryId: equipment.id, name: "Reef Salt", slug: "reef-salt", inventoryModel: "QUANTITY", status: "PUBLISHED" },
  });
  const v = await db.productVariant.create({ data: { productId: salt.id, name: "20 kg", sku: "SKU-SALT", priceCents: 4_500 } });
  const item = await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: v.id, onHand: 50 } });
  return { corals: made.map((c) => ({ id: c.id, code: c.code })), salt: v.id, saltItem: item.id };
}

beforeEach(async () => {
  await resetData();
  f = await fixtures();
  await fetch(server.url + "/test/reset", { method: "POST" });
});

const CTX = { ip: "203.0.113.9", origin: "http://shop.test" };
const [, , day] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);
const [, , deliveryDay] = checkoutDates(new Date(), "DELIVERY");

function input(lines: PlaceOrderInput["lines"], extra: Partial<PlaceOrderInput> = {}): PlaceOrderInput {
  return {
    lines,
    email: "shopper@example.com",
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
const coral = (i = 0) => ({ kind: "specimen" as const, code: f.corals[i]!.code });
const salt = (qty = 1) => ({ kind: "variant" as const, variantId: f.salt, qty });

type Placed = { number: string; orderId: string; requestId: string; totalCents: number; amount: string };

/** A real order, with its hold and HitPay payment request. */
async function place(lines: PlaceOrderInput["lines"] = [coral(), salt(2)], extra: Partial<PlaceOrderInput> = {}): Promise<Placed> {
  const r = await placeOrder(input(lines, extra), CTX);
  if (!r.ok) throw new Error(r.error);
  const o = await db.order.findUniqueOrThrow({ where: { number: r.number }, include: { payments: true } });
  const cents = o.totalCents;
  return {
    number: o.number,
    orderId: o.id,
    requestId: o.payments[0]!.providerPaymentRequestId,
    totalCents: cents,
    amount: `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`,
  };
}

/** The body HitPay sends for a payment request event. */
function event(p: Placed, status = "completed", extra: Record<string, unknown> = {}, paymentId = `pay_${randomUUID().slice(0, 8)}`) {
  return {
    id: p.requestId,
    email: "shopper@example.com",
    name: "Sam Tan",
    amount: p.amount,
    currency: "SGD",
    status,
    reference_number: p.number,
    payments:
      status === "completed"
        ? [{ id: paymentId, status: "succeeded", amount: p.amount, currency: "SGD", refunded_amount: "0.00", payment_type: "paynow_online", fees: "0.00" }]
        : [],
    ...extra,
  };
}

const sign = (raw: Buffer, salt = FAKE.salt) => createHmac("sha256", salt).update(raw).digest("hex");

function signed(body: unknown, opts: { salt?: string; signature?: string | null } = {}) {
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const headers = new Headers({ "content-type": "application/json", "user-agent": "HitPay v2.0", "hitpay-event-object": "payment_request" });
  const status = (body as { status?: unknown }).status;
  if (typeof status === "string") headers.set("hitpay-event-type", status);
  const signature = opts.signature === undefined ? sign(raw, opts.salt) : opts.signature;
  if (signature !== null) headers.set("hitpay-signature", signature);
  return { raw, headers };
}

const deliver = (body: unknown, opts: { salt?: string; signature?: string | null } = {}) => {
  const { raw, headers } = signed(body, opts);
  return handleHitPayWebhook(raw, headers);
};

const orderOf = (number: string) =>
  db.order.findUniqueOrThrow({
    where: { number },
    // Rows written in one transaction can share a millisecond; ORDER is always written before PAYMENT.
    include: { payments: true, reservations: { orderBy: { createdAt: "asc" } }, history: { orderBy: [{ createdAt: "asc" }, { field: "asc" }] }, items: true },
  });
const coralRow = (i = 0) => db.specimen.findUniqueOrThrow({ where: { id: f.corals[i]!.id } });
const saltRow = () => db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } });
const history = (o: { history: { field: string; fromValue: string | null; toValue: string; actorType: string }[] }) =>
  o.history.map((h) => [h.field, h.fromValue, h.toValue, h.actorType]);

const PLACED_HISTORY = [
  ["ORDER", null, "PENDING_PAYMENT", "CUSTOMER"],
  ["PAYMENT", "UNPAID", "PENDING", "SYSTEM"],
];

/** Checks a paid order is fully sold: corals SOLD online for this order, stock taken off, nothing left held. */
async function expectSold(number: string, coralIndexes: number[], saltQty: number, saltOnHandBefore = 50) {
  const o = await orderOf(number);
  expect(o).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
  for (const i of coralIndexes) {
    const c = await coralRow(i);
    const line = o.items.find((x) => x.specimenId === c.id)!;
    expect(c).toMatchObject({
      status: "SOLD",
      soldChannel: "ONLINE",
      soldPriceCents: line.unitPriceCents,
      soldOrderItemId: line.id,
      reservedOrderId: null,
      reservedUntil: null,
    });
    expect(c.soldAt).toBeInstanceOf(Date);
  }
  expect(await saltRow()).toMatchObject({ onHand: saltOnHandBefore - saltQty, reserved: 0 });
  expect(o.reservations.filter((r) => r.status === "ACTIVE")).toHaveLength(0);
  expect(o.reservations.filter((r) => r.status === "CONSUMED").reduce((n, r) => n + r.quantity, 0)).toBe(saltQty);
  expect(o.payments.filter((p) => p.status === "COMPLETED")).toHaveLength(1);
  // What HitPay took is recorded with the payment: the order total.
  expect(o.payments.find((p) => p.status === "COMPLETED")!.takenCents).toBe(o.totalCents);
  return o;
}

describe("HitPay webhook", () => {
  test("a valid completed event marks the order paid, sells the corals online and takes stock off", async () => {
    const p = await place([coral(), salt(2)]);
    expect((await db.order.findUniqueOrThrow({ where: { number: p.number } })).placedIpKey).toBe("203.0.113.9");
    const body = event(p, "completed", {}, "pay_first");
    expect(await deliver(body)).toEqual({ status: 200 });

    const o = await expectSold(p.number, [0], 2);
    // Re-review N3: the visitor's limiter key goes once the order stops waiting for payment.
    expect(o).toMatchObject({ needsReview: false, reviewReason: null, placedIpKey: null });
    expect(o.payments[0]).toMatchObject({ status: "COMPLETED", providerPaymentId: "pay_first", method: "paynow_online" });
    expect(o.payments[0]!.paidAt).toBeInstanceOf(Date);
    expect(o.reservations.map((r) => [r.status, r.quantity])).toEqual([["CONSUMED", 2]]);
    expect(o.reservations[0]!.resolvedAt).toBeInstanceOf(Date);
    expect(history(o)).toEqual([...PLACED_HISTORY, ["ORDER", "PENDING_PAYMENT", "CONFIRMED", "WEBHOOK"], ["PAYMENT", "PENDING", "PAID", "WEBHOOK"]]);

    // Stock and the coral each write an online-sale movement for the order.
    const saltMoves = await db.inventoryMovement.findMany({ where: { inventoryItemId: f.saltItem } });
    expect(saltMoves.map((m) => [m.type, m.quantityDelta, m.onHandAfter, m.orderId, m.amountCents])).toEqual([["SALE_ONLINE", -2, 48, o.id, 9_000]]);
    const coralMoves = await db.inventoryMovement.findMany({ where: { specimenId: f.corals[0]!.id }, orderBy: { createdAt: "asc" } });
    expect(coralMoves.map((m) => [m.type, m.fromStatus, m.toStatus, m.orderId, m.amountCents])).toEqual([
      ["STATUS_CHANGE", "AVAILABLE", "RESERVED", o.id, null],
      ["SALE_ONLINE", "RESERVED", "SOLD", o.id, 12_000],
    ]);

    // The event is stored, linked to its payment, and marked processed.
    const [ev] = await db.paymentEvent.findMany();
    expect(ev).toMatchObject({
      dedupeKey: `${p.requestId}:completed:pay_first`,
      eventType: "completed",
      signatureValid: true,
      paymentId: o.payments[0]!.id,
      processingError: null,
      note: "paid",
      attempts: 1,
    });
    expect(ev!.processedAt).toBeInstanceOf(Date);
    expect(ev!.payload).toEqual(body);
  });

  test("a bad signature is 401, stored as invalid, and changes nothing", async () => {
    const p = await place([coral(), salt(2)]);
    const body = event(p);
    const errors = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Signed with another salt, not signed at all, a body changed after signing, and junk.
    expect(await deliver(body, { salt: "not-the-salt" })).toEqual({ status: 401 });
    expect(await deliver(body, { signature: null })).toEqual({ status: 401 });
    expect(await deliver(body, { signature: "0".repeat(64) })).toEqual({ status: 401 });
    const good = signed(body);
    const tampered = Buffer.from(good.raw.toString("utf8").replace(p.amount, "1.00"));
    expect(await handleHitPayWebhook(tampered, good.headers)).toEqual({ status: 401 });
    expect(await handleHitPayWebhook(Buffer.from("not json at all"), new Headers({ "hitpay-signature": "abc" }))).toEqual({ status: 401 });
    errors.mockRestore();

    // Nothing changed.
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", needsReview: false });
    expect(o.payments[0]!.status).toBe("PENDING");
    expect(await coralRow()).toMatchObject({ status: "RESERVED", reservedOrderId: o.id });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 2 });
    expect(await db.emailOutbox.count()).toBe(0);

    // Stored for the System page, one row per distinct body, under keys a real event can't have.
    const raw = Buffer.from(JSON.stringify(body));
    const stored = await db.paymentEvent.findMany({ orderBy: { receivedAt: "asc" } });
    expect(stored).toHaveLength(3);
    const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
    expect(stored.map((e) => e.dedupeKey).sort()).toEqual(
      [`invalid:${sha(raw)}`, `invalid:${sha(tampered)}`, `invalid:${sha(Buffer.from("not json at all"))}`].sort(),
    );
    for (const e of stored) expect(e).toMatchObject({ signatureValid: false, paymentId: null });
    // Only the hash, the size and the first 256 bytes as plain text: never the parsed JSON.
    const kept = stored.find((e) => e.dedupeKey === `invalid:${sha(raw)}`)!.payload as Record<string, unknown>;
    expect(Object.keys(kept).sort()).toEqual(["bytes", "head", "sha256"]);
    expect(kept).toMatchObject({ sha256: sha(raw), bytes: raw.length });
    expect(kept.head).toBe(raw.subarray(0, 256).toString("utf8"));
    expect(stored.find((e) => e.dedupeKey === `invalid:${sha(Buffer.from("not json at all"))}`)!.payload).toEqual({
      sha256: sha(Buffer.from("not json at all")),
      bytes: 15,
      head: "not json at all",
    });

    // The same order still pays normally with a good signature.
    expect(await deliver(body)).toEqual({ status: 200 });
    expect((await orderOf(p.number)).paymentStatus).toBe("PAID");
  });

  test("with no webhook salt configured, every webhook is refused and nothing is stored", async () => {
    const p = await place([coral()]);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    saltless.on = true;
    try {
      expect(await deliver(event(p))).toEqual({ status: 401 });
    } finally {
      saltless.on = false;
    }
    expect(JSON.stringify(errors.mock.calls)).toContain("webhook salt not configured");
    expect(JSON.stringify(errors.mock.calls)).not.toContain(FAKE.salt);
    errors.mockRestore();
    expect(await db.paymentEvent.count()).toBe(0);
    expect((await orderOf(p.number)).paymentStatus).toBe("PENDING");
  });

  test("the same event twice is processed once", async () => {
    const p = await place([coral(), salt(2)]);
    const body = event(p, "completed", {}, "pay_dup");
    expect(await deliver(body)).toEqual({ status: 200 });
    expect(await deliver(body)).toEqual({ status: 200 });
    // And twice more at the same moment.
    expect(await Promise.all([deliver(body), deliver(body)])).toEqual([{ status: 200 }, { status: 200 }]);

    await expectSold(p.number, [0], 2);
    const o = await orderOf(p.number);
    expect(history(o)).toHaveLength(4);
    expect(await db.paymentEvent.count()).toBe(1);
    expect((await db.paymentEvent.findFirstOrThrow()).attempts).toBe(1);
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE" } })).toBe(2);
    expect(await db.emailOutbox.count()).toBe(2);
  });

  test("an order already paid ignores a further payment event", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await deliver(event(p, "completed", {}, "pay_one"))).toEqual({ status: 200 });
    // A completed event that names no new payment: the order is already paid, nothing changes.
    expect(await deliver({ ...event(p), payments: [] })).toEqual({ status: 200 });
    await expectSold(p.number, [0], 2);
    const again = await db.paymentEvent.findFirstOrThrow({ where: { dedupeKey: { endsWith: ":completed:-" } } });
    expect(again).toMatchObject({ note: "already paid", processingError: null });
    expect(again.processedAt).toBeInstanceOf(Date);
    expect((await orderOf(p.number)).needsReview).toBe(false);
    expect(await db.emailOutbox.count()).toBe(2);
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE" } })).toBe(2);
  });

  test("a second charge on the same payment request is flagged as paid twice", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await deliver(event(p, "completed", {}, "pay_one"))).toEqual({ status: 200 });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The same request reported with another payment id: the shopper was charged again.
    expect(await deliver(event(p, "completed", {}, "pay_two"))).toEqual({ status: 200 });
    warn.mockRestore();
    const o = await expectSold(p.number, [0], 2);
    expect(o).toMatchObject({ needsReview: true, reviewReason: "Paid twice; one payment needs a refund" });
    // The payment row keeps the first charge; the second is on its event.
    expect(o.payments[0]).toMatchObject({ providerPaymentId: "pay_one" });
    expect(await db.paymentEvent.findFirstOrThrow({ where: { dedupeKey: { endsWith: ":pay_two" } } })).toMatchObject({
      note: "already paid; this payment needs a refund",
      processingError: null,
    });
    // The order's two emails, and the owner's "needs a look" for the second charge.
    expect(await db.emailOutbox.count()).toBe(3);
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE" } })).toBe(2);
  });

  test("failed then completed: paid", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await deliver(event(p, "failed"))).toEqual({ status: 200 });
    let o = await orderOf(p.number);
    // Only the payment row records the failure; the hold and the order are untouched, so the shopper can try again.
    expect(o.payments[0]!.status).toBe("FAILED");
    expect(o).toMatchObject({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", needsReview: false });
    expect(history(o)).toEqual(PLACED_HISTORY);
    expect(await coralRow()).toMatchObject({ status: "RESERVED", reservedOrderId: o.id });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 2 });
    expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({ dedupeKey: `${p.requestId}:failed:-`, note: "payment failed" });
    // canceled is recorded the same way.
    expect(await deliver(event(p, "canceled"))).toEqual({ status: 200 });
    expect((await orderOf(p.number)).payments[0]!.status).toBe("FAILED");

    expect(await deliver(event(p, "completed"))).toEqual({ status: 200 });
    o = await expectSold(p.number, [0], 2);
    expect(o.payments[0]!.status).toBe("COMPLETED");
  });

  test("completed then failed: stays paid", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await deliver(event(p, "completed"))).toEqual({ status: 200 });
    expect(await deliver(event(p, "failed"))).toEqual({ status: 200 });
    expect(await deliver(event(p, "expired"))).toEqual({ status: 200 });
    const o = await expectSold(p.number, [0], 2);
    expect(o.payments[0]!.status).toBe("COMPLETED");
    expect(await db.paymentEvent.count({ where: { processedAt: { not: null } } })).toBe(3);
  });

  test("amount mismatch: flagged for review, nothing sold", async () => {
    const p = await place([coral(), salt(2)]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", { amount: "1.00" }, "pay_short"))).toEqual({ status: 200 });
    let o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "PENDING_PAYMENT", needsReview: true, reviewReason: "Paid amount doesn't match the order total" });
    expect(o.paymentStatus).not.toBe("PAID");
    // The payment is still recorded, so the owner can see what was taken. (Here the request says S$1.00 but its payment
    // took the full amount: HitPay's payment is what was taken.)
    expect(o.payments[0]).toMatchObject({ status: "COMPLETED", providerPaymentId: "pay_short", amountCents: p.totalCents, takenCents: p.totalCents });
    expect(o.payments[0]!.paidAt).toBeInstanceOf(Date);
    expect(await coralRow()).toMatchObject({ status: "RESERVED", reservedOrderId: o.id });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 2 });
    expect(o.reservations.map((r) => r.status)).toEqual(["ACTIVE"]);
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE" } })).toBe(0);
    // Only the owner hears of it (to give the money back); the customer gets no confirmation.
    expect((await db.emailOutbox.findMany()).map((m) => m.template)).toEqual(["order-new-owner"]);
    expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({ note: "amount mismatch", processingError: null });

    // The right amount in another currency is a mismatch too.
    const q = await place([coral(1)]);
    expect(await deliver(event(q, "completed", { currency: "USD" }))).toEqual({ status: 200 });
    o = await orderOf(q.number);
    expect(o).toMatchObject({ status: "PENDING_PAYMENT", needsReview: true, reviewReason: "Paid amount doesn't match the order total" });
    // The request says USD but its payment took the total in SGD: that is what is kept as taken.
    expect(o.payments[0]!.takenCents).toBe(q.totalCents);
    expect(await coralRow(1)).toMatchObject({ status: "RESERVED" });
    // Logged by order number only.
    expect(JSON.stringify(warn.mock.calls)).toContain(q.number);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("shopper@example.com");
    warn.mockRestore();
  });

  test("the payment's own amount and currency are checked too", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const [i, change] of [
      [0, { amount: "1.00" }],
      [1, { currency: "USD" }],
    ] as const) {
      const p = await place([coral(i)]);
      const body = event(p, "completed", {}, `pay_${i}`);
      // The request's amount is right; the payment HitPay actually took is not.
      body.payments = [{ ...body.payments[0]!, ...change }];
      expect(await deliver(body)).toEqual({ status: 200 });
      const o = await orderOf(p.number);
      expect(o).toMatchObject({ status: "PENDING_PAYMENT", needsReview: true, reviewReason: "Paid amount doesn't match the order total" });
      expect(o.paymentStatus).not.toBe("PAID");
      expect(await coralRow(i)).toMatchObject({ status: "RESERVED", reservedOrderId: o.id });
      // What HitPay took is kept beside the amount asked for: S$1.00, or nothing usable when it wasn't in SGD.
      expect(o.payments[0]).toMatchObject({ amountCents: p.totalCents, takenCents: i === 0 ? 100 : null });
    }
    warn.mockRestore();
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE" } })).toBe(0);
    expect((await db.emailOutbox.findMany()).map((m) => m.template)).toEqual(["order-new-owner", "order-new-owner"]);
  });

  test("review reasons add up, never overwrite one another, and never repeat", async () => {
    const p = await place([coral(), salt(2)]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A short payment, twice (two charges), then the hold expires, the coral goes to someone else, and the full payment arrives late.
    expect(await deliver(event(p, "completed", { amount: "1.00" }, "pay_short1"))).toEqual({ status: 200 });
    expect(await deliver(event(p, "completed", { amount: "1.00" }, "pay_short2"))).toEqual({ status: 200 });
    expect((await orderOf(p.number)).reviewReason).toBe("Paid amount doesn't match the order total");
    expect(await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    await place([coral()], { email: "other@example.com" });
    expect(await deliver(event(p, "completed", {}, "pay_full"))).toEqual({ status: 200 });
    const late = "Paid amount doesn't match the order total; Paid after the hold expired; some items were sold — refund needed";
    expect(await orderOf(p.number)).toMatchObject({ status: "EXPIRED", paymentStatus: "PAID", needsReview: true, reviewReason: late });
    // A later flag is added after it, so "refund needed" can't be hidden.
    expect(await deliver(event(p, "completed", {}, "pay_again"))).toEqual({ status: 200 });
    expect((await orderOf(p.number)).reviewReason).toBe(`${late}; Paid twice; one payment needs a refund`);
    warn.mockRestore();
  });

  test("paid after the hold expired with items still free: completed and flagged", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    expect(await coralRow()).toMatchObject({ status: "AVAILABLE" });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 0 });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p))).toEqual({ status: 200 });
    const o = await expectSold(p.number, [0], 2);
    expect(o).toMatchObject({ needsReview: true, reviewReason: "Paid after the hold expired; items were still available" });
    // The original hold stays RELEASED; the sale is its own CONSUMED row.
    expect(o.reservations.map((r) => r.status)).toEqual(["RELEASED", "CONSUMED"]);
    expect(history(o).slice(-2)).toEqual([
      ["ORDER", "EXPIRED", "CONFIRMED", "WEBHOOK"],
      ["PAYMENT", "EXPIRED", "PAID", "WEBHOOK"],
    ]);
    const coralMoves = await db.inventoryMovement.findMany({ where: { specimenId: f.corals[0]!.id }, orderBy: { createdAt: "asc" } });
    expect(coralMoves.map((m) => [m.type, m.fromStatus, m.toStatus])).toEqual([
      ["STATUS_CHANGE", "AVAILABLE", "RESERVED"],
      ["STATUS_CHANGE", "RESERVED", "AVAILABLE"],
      ["SALE_ONLINE", "AVAILABLE", "SOLD"],
    ]);
    expect(await db.emailOutbox.count()).toBe(2);

    // A cancelled order (the payment start failed) that is paid anyway is handled the same way.
    const q = await place([coral(1)]);
    expect(await releaseOrder(q.number, "Payment couldn't start", { type: "SYSTEM" }, { status: "CANCELLED" })).toEqual({ released: true });
    expect(await deliver(event(q))).toEqual({ status: 200 });
    expect(await orderOf(q.number)).toMatchObject({
      status: "CONFIRMED",
      paymentStatus: "PAID",
      needsReview: true,
      reviewReason: "Paid after the hold expired; items were still available",
    });
    expect(await coralRow(1)).toMatchObject({ status: "SOLD", soldChannel: "ONLINE" });
    warn.mockRestore();
  });

  test("paid after the hold expired with an item sold: paid, flagged refund needed", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    // Someone else holds the coral now. The salt is still free, but the order can't be completed without the coral.
    const other = await place([coral()], { email: "other@example.com" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_late"))).toEqual({ status: 200 });
    warn.mockRestore();

    const o = await orderOf(p.number);
    expect(o).toMatchObject({
      status: "EXPIRED",
      paymentStatus: "PAID",
      needsReview: true,
      reviewReason: "Paid after the hold expired; some items were sold — refund needed",
    });
    expect(o.payments[0]).toMatchObject({ status: "COMPLETED", providerPaymentId: "pay_late" });
    expect(history(o).slice(-1)).toEqual([["PAYMENT", "EXPIRED", "PAID", "WEBHOOK"]]);
    // Nothing was taken: the coral stays with the other order, and the free salt wasn't taken either.
    expect(await coralRow()).toMatchObject({ status: "RESERVED", reservedOrderId: other.orderId });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 0 });
    expect(o.reservations.map((r) => r.status)).toEqual(["RELEASED"]);
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE" } })).toBe(0);
    // No confirmation: the owner is told to refund it, and the shopper that it will be refunded.
    expect((await db.emailOutbox.findMany({ orderBy: { template: "asc" } })).map((m) => m.template)).toEqual(["order-new-owner", "order-paid-late"]);
    expect(await db.paymentEvent.findFirstOrThrow({ where: { dedupeKey: { endsWith: ":pay_late" } } })).toMatchObject({ note: "late payment, refund needed" });
    // A repeat changes nothing, and releasing a paid order is a no-op.
    expect(await deliver(event(p, "completed", {}, "pay_late"))).toEqual({ status: 200 });
    expect(await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: false });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 0 });
  });

  test("queued emails: confirmation and new-order", async () => {
    const p = await place([coral(), salt(2)], {
      method: "DELIVERY",
      date: deliveryDay!.value,
      address: { postalCode: "018956", street: "10 Bayfront Avenue", unit: "#12-01", building: "Bay Tower" },
      note: "Please call on arrival",
    });
    expect(await deliver(event(p))).toEqual({ status: 200 });
    const o = await orderOf(p.number);
    const emails = await db.emailOutbox.findMany({ orderBy: { template: "asc" } });
    expect(emails.map((e) => [e.template, e.to, e.status])).toEqual([
      ["order-confirmation", "shopper@example.com", "PENDING"],
      ["order-new-owner", store.email, "PENDING"],
    ]);
    const payload = {
      number: p.number,
      placedAt: o.createdAt.toISOString(),
      paidAt: o.payments[0]!.paidAt!.toISOString(),
      customer: { name: "Sam Tan", email: "shopper@example.com", phone: "+6581234567" },
      items: [
        { title: "Fox Flame Acropora", code: f.corals[0]!.code, size: null, qty: 1, unitCents: 12_000, lineCents: 12_000 },
        { title: "Reef Salt", code: null, size: "20 kg", qty: 2, unitCents: 4_500, lineCents: 9_000 },
      ],
      subtotalCents: 21_000,
      // S$210 of items: delivery is free from S$200 (owner, 2 Dec).
      deliveryFeeCents: 0,
      totalCents: 21_000,
      currency: "SGD",
      fulfilment: {
        method: "DELIVERY",
        date: deliveryDay!.value,
        window: "12:00 – 16:00",
        address: { recipient: "Sam Tan", phone: "+6581234567", postalCode: "018956", street: "10 Bayfront Avenue", building: "Bay Tower", unit: "#12-01" },
      },
      customerNote: "Please call on arrival",
      reviewReason: null,
      // The open outlets, one line each, as the email prints them.
      outlets: [
        "Changi Road (Hexacube): 160 Changi Road, #B1-04 Hexacube, Singapore 419728. Monday to Sunday, 12pm to 8pm.",
        "Yishun: 236 Yishun Ring Road, Singapore 760236. Monday to Saturday, 12pm to 7pm. Closed on Sunday.",
      ],
    };
    expect(emails[0]!.payload).toEqual(payload);
    expect(emails[1]!.payload).toEqual(payload);

    // Collection orders carry the date and window, no address.
    const q = await place([coral(1)]);
    expect(await deliver(event(q))).toEqual({ status: 200 });
    const [mail] = await db.emailOutbox.findMany({ where: { template: "order-confirmation", payload: { path: ["number"], equals: q.number } } });
    expect((mail!.payload as { fulfilment: unknown }).fulfilment).toEqual({ method: "COLLECTION", date: day!.value, window: "12:00 – 16:00" });
  });

  test("a review flag queues the owner's email once per order and reason", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const owner = (number: string) =>
      db.emailOutbox.findMany({ where: { template: "order-new-owner", payload: { path: ["number"], equals: number } }, orderBy: { createdAt: "asc" } });
    // Paid twice, then a third time: one "needs a look" email for "paid twice", beside the order's own new-order email.
    const p = await place([coral(), salt(2)]);
    expect(await deliver(event(p, "completed", {}, "pay_one"))).toEqual({ status: 200 });
    expect(await deliver(event(p, "completed", {}, "pay_two"))).toEqual({ status: 200 });
    expect(await deliver(event(p, "completed", {}, "pay_three"))).toEqual({ status: 200 });
    let mails = await owner(p.number);
    expect(mails.map((m) => (m.payload as { reviewFor?: string }).reviewFor ?? null)).toEqual([null, "Paid twice; one payment needs a refund"]);
    expect(mails[1]).toMatchObject({ to: store.email, status: "PENDING" });
    expect(mails[1]!.payload).toMatchObject({ number: p.number, reviewReason: "Paid twice; one payment needs a refund", paidCents: p.totalCents });

    // An amount that doesn't match, delivered twice (two charges): one email, saying what was actually taken.
    const q = await place([coral(1)]);
    expect(await deliver(event(q, "completed", { amount: "1.00" }, "pay_short1"))).toEqual({ status: 200 });
    expect(await deliver(event(q, "completed", { amount: "1.00" }, "pay_short2"))).toEqual({ status: 200 });
    mails = await owner(q.number);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.payload).toMatchObject({ reviewFor: "Paid amount doesn't match the order total", paidCents: 12_000 });
    // (The request said 1.00 but the payment itself took the full amount here; what the payment took is what is shown.)
    // The customer is never sent the owner's note.
    expect(await db.emailOutbox.count({ where: { template: "order-confirmation", payload: { path: ["number"], equals: q.number } } })).toBe(0);
    warn.mockRestore();
  });

  test("a late payment that can't be filled: the shopper is told it will be refunded, and the owner is told to look", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    await place([coral()], { email: "other@example.com" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_late"))).toEqual({ status: 200 });
    expect(await deliver(event(p, "completed", {}, "pay_late"))).toEqual({ status: 200 });
    warn.mockRestore();
    const mails = await db.emailOutbox.findMany({ where: { payload: { path: ["number"], equals: p.number } }, orderBy: { template: "asc" } });
    expect(mails.map((m) => [m.template, m.to])).toEqual([
      ["order-new-owner", store.email],
      ["order-paid-late", "shopper@example.com"],
    ]);
    expect(mails[0]!.payload).toMatchObject({ reviewFor: "Paid after the hold expired; some items were sold — refund needed", paidCents: p.totalCents });
    expect(mails[1]!.payload).toMatchObject({ reviewReason: null, paidCents: p.totalCents });
  });

  test("a cancelled order's open payment is closed with its hold, and a late payment for it still finds it", async () => {
    const p = await place([coral(), salt(2)]);
    expect(await releaseOrder(p.number, "Cancelled by the shopper", { type: "CUSTOMER" }, { status: "CANCELLED" })).toEqual({ released: true });
    let o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "CANCELLED", paymentStatus: "EXPIRED" });
    expect(o.payments.map((x) => x.status)).toEqual(["EXPIRED"]);
    expect(history(o).slice(-2)).toEqual([
      ["ORDER", "PENDING_PAYMENT", "CANCELLED", "CUSTOMER"],
      ["PAYMENT", "PENDING", "EXPIRED", "CUSTOMER"],
    ]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_after_cancel"))).toEqual({ status: 200 });
    warn.mockRestore();
    o = await expectSold(p.number, [0], 2);
    expect(o).toMatchObject({ needsReview: true, reviewReason: "Paid after the hold expired; items were still available" });
    expect(o.payments[0]).toMatchObject({ status: "COMPLETED", providerPaymentId: "pay_after_cancel" });
  });

  test("a webhook for an unknown order is stored and answered 200", async () => {
    const p = await place([coral()]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const unknown = { ...event(p), id: "no-such-request", reference_number: "CF-99999" };
    expect(await deliver(unknown)).toEqual({ status: 200 });
    const ev = await db.paymentEvent.findFirstOrThrow({ where: { dedupeKey: { startsWith: "no-such-request:" } } });
    expect(ev).toMatchObject({ signatureValid: true, processingError: "Unknown order", paymentId: null });
    expect(ev.processedAt).toBeInstanceOf(Date);
    // A repeat is a no-op.
    expect(await deliver(unknown)).toEqual({ status: 200 });
    expect(await db.paymentEvent.count()).toBe(1);

    // A status the shop doesn't handle is stored and answered 200 too, and changes nothing.
    expect(await deliver(event(p, "refunded"))).toEqual({ status: 200 });
    expect(await db.paymentEvent.findFirstOrThrow({ where: { dedupeKey: { endsWith: ":refunded:-" } } })).toMatchObject({
      processingError: "Unhandled status",
    });
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", needsReview: false });
    expect(o.payments[0]!.status).toBe("PENDING");
    // Logged by order number and status only.
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("CF-99999");
    expect(logged).not.toContain("shopper@example.com");
    warn.mockRestore();
    // A signed body that isn't a payment request at all is a 400.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await deliver({ hello: "world" })).toEqual({ status: 400 });
    errors.mockRestore();
  });

  test("a payment request that belongs to another order is flagged and nothing is sold", async () => {
    const a = await place([coral(0)]);
    const b = await place([coral(1)]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A's order number with B's payment request.
    expect(await deliver({ ...event(a), id: b.requestId })).toEqual({ status: 200 });
    warn.mockRestore();
    const oa = await orderOf(a.number);
    expect(oa).toMatchObject({ status: "PENDING_PAYMENT", needsReview: true, reviewReason: "The payment doesn't match this order's payment request" });
    expect(oa.paymentStatus).not.toBe("PAID");
    expect((await orderOf(b.number)).paymentStatus).toBe("PENDING");
    expect(await coralRow(0)).toMatchObject({ status: "RESERVED" });
    expect(await coralRow(1)).toMatchObject({ status: "RESERVED" });
    expect(await db.paymentEvent.findFirstOrThrow()).toMatchObject({ processingError: "Order and payment request don't match" });
  });

  test("a new flag doesn't carry review reasons that were already resolved", async () => {
    const owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
    const a = await place([coral(0)]);
    const b = await place([coral(1)]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(a, "completed", {}, "pay_a1"))).toEqual({ status: 200 });
    expect(await deliver(event(a, "completed", {}, "pay_a2"))).toEqual({ status: 200 });
    expect(await orderOf(a.number)).toMatchObject({ needsReview: true, reviewReason: "Paid twice; one payment needs a refund" });
    // The Owner resolves it (the reason stays on the order for the record).
    expect(await resolveReview(actorOf(owner), { number: a.number, outcome: "fulfil", note: "Second charge refunded in HitPay" })).toMatchObject({ ok: true });
    expect(await orderOf(a.number)).toMatchObject({ needsReview: false, reviewReason: "Paid twice; one payment needs a refund" });
    // A new, different problem: only it is shown.
    expect(await deliver({ ...event(a, "completed", {}, "pay_a3"), id: b.requestId })).toEqual({ status: 200 });
    warn.mockRestore();
    expect(await orderOf(a.number)).toMatchObject({ needsReview: true, reviewReason: "The payment doesn't match this order's payment request" });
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

  test("a signed completed event whose name contains the text \\u0000 still marks the order paid", async () => {
    // A shopper can type a backslash followed by u0000 into the name field; HitPay echoes the name back.
    const p = await place([coral(), salt(2)], { name: "Sam \\u0000 Tan" });
    const body = event(p, "completed", { name: "Sam \\u0000 Tan" });
    expect(Buffer.from(JSON.stringify(body)).toString("utf8")).toContain("\\\\u0000");
    expect(await deliver(body)).toEqual({ status: 200 });
    await expectSold(p.number, [0], 2);
    const ev = await db.paymentEvent.findFirstOrThrow();
    expect(ev).toMatchObject({ note: "paid", processingError: null });
    expect((ev.payload as { name: string }).name).toBe("Sam \\u0000 Tan");
  });

  test("a body with a real NUL in a string is still processed, with the NUL stripped from the stored copy", async () => {
    const p = await place([coral(), salt(2)]);
    const body = event(p, "completed", { name: "Sam \u0000 Tan" });
    expect(await deliver(body)).toEqual({ status: 200 });
    await expectSold(p.number, [0], 2);
    const ev = await db.paymentEvent.findFirstOrThrow();
    expect(ev).toMatchObject({ note: "paid", processingError: null });
    expect((ev.payload as { name: string }).name).toBe("Sam  Tan");
  });

  test("a signed event whose stored copy can't be read is retried, never marked processed", async () => {
    const p = await place([coral()]);
    const ev = await db.paymentEvent.create({
      data: { dedupeKey: `${p.requestId}:completed:pay_x`, eventType: "completed", signatureValid: true, payload: { unparsed: true, bytes: 10 } },
    });
    await expect(processPaymentEvent(ev.id)).rejects.toThrow(/can't be read/);
    expect(await db.paymentEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ processedAt: null });
    expect((await orderOf(p.number)).paymentStatus).toBe("PENDING");
    // HitPay's retry brings the verified bytes again, and the event is processed from those.
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_x"))).toEqual({ status: 200 });
    errors.mockRestore();
    await expectSold(p.number, [0], 0);
    expect(await db.paymentEvent.findUniqueOrThrow({ where: { id: ev.id } })).toMatchObject({ note: "paid", processingError: null, attempts: 1 });
  });

  test("bad-signature rows are capped per hour", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 4; i++)
      expect(await handleHitPayWebhook(Buffer.from(`junk ${i}`), new Headers({ "hitpay-signature": "0".repeat(64) }), { invalidPerHour: 2 })).toEqual({
        status: 401,
      });
    expect(await db.paymentEvent.count({ where: { signatureValid: false } })).toBe(2);
    expect(JSON.stringify(warn.mock.calls)).toContain("not stored");
    // Rows older than an hour don't count.
    await db.paymentEvent.updateMany({ data: { receivedAt: new Date(Date.now() - 2 * 3_600_000) } });
    expect(await handleHitPayWebhook(Buffer.from("junk 9"), new Headers({ "hitpay-signature": "0".repeat(64) }), { invalidPerHour: 2 })).toEqual({
      status: 401,
    });
    expect(await db.paymentEvent.count({ where: { signatureValid: false } })).toBe(3);
    warn.mockRestore();
  });

  test("a stored but unprocessed event is processed on retry", async () => {
    const p = await place([coral(), salt(2)]);
    const body = event(p);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    // Processing fails part-way (the email insert): HitPay is told to retry, and nothing is half done.
    expect(await failing("EmailOutbox", "true", () => deliver(body))).toEqual({ status: 500 });
    let ev = await db.paymentEvent.findFirstOrThrow();
    expect(ev).toMatchObject({ processedAt: null, attempts: 1, signatureValid: true });
    expect(ev.processingError).toBeTruthy();
    expect(ev.processingError).not.toContain("shopper@example.com");
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "PENDING_PAYMENT", paymentStatus: "PENDING" });
    expect(await coralRow()).toMatchObject({ status: "RESERVED" });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 2 });
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain(p.number);
    expect(logged).not.toContain("shopper@example.com");
    errors.mockRestore();

    // HitPay's retry of the same event processes it.
    expect(await deliver(body)).toEqual({ status: 200 });
    await expectSold(p.number, [0], 2);
    ev = await db.paymentEvent.findFirstOrThrow();
    expect(ev).toMatchObject({ attempts: 2, processingError: null, note: "paid" });
    expect(ev.processedAt).toBeInstanceOf(Date);
    expect(await db.paymentEvent.count()).toBe(1);
  });

  test("release and payment racing: exactly one consistent outcome", async () => {
    await resetData();
    f = await fixtures(20);
    const outcomes = { paidFirst: 0, releasedFirst: 0 };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 20; i++) {
      const p = await place([coral(i), salt(1)]);
      const { raw, headers } = signed(event(p));
      // Start the release a little later each time (0 to 30 ms), so both orders of arrival happen across the runs.
      const delay = [0, 3, 6, 10, 15, 20, 30][i % 7]!;
      const later = new Promise<void>((r) => setTimeout(r, delay)).then(() => releaseOrder(p.number, "Hold expired", { type: "SYSTEM" }));
      const [hook, release] = await Promise.all([handleHitPayWebhook(raw, headers), later]);
      expect(hook).toEqual({ status: 200 });

      const o = await orderOf(p.number);
      const c = await coralRow(i);
      // Never a sold coral on an unpaid order, never released stock on a paid one.
      expect(o.paymentStatus).toBe("PAID");
      expect(o.status).toBe("CONFIRMED");
      expect(c).toMatchObject({ status: "SOLD", soldChannel: "ONLINE", reservedOrderId: null });
      expect(o.reservations.filter((r) => r.status === "ACTIVE")).toHaveLength(0);
      expect(o.reservations.filter((r) => r.status === "CONSUMED").reduce((n, r) => n + r.quantity, 0)).toBe(1);
      if (release.released) {
        // The release won: the payment came "late" and re-took the still-free items.
        outcomes.releasedFirst++;
        expect(o).toMatchObject({ needsReview: true, reviewReason: "Paid after the hold expired; items were still available" });
        expect(o.reservations.map((r) => r.status).sort()).toEqual(["CONSUMED", "RELEASED"]);
      } else {
        outcomes.paidFirst++;
        expect(o).toMatchObject({ needsReview: false });
        expect(o.reservations.map((r) => r.status)).toEqual(["CONSUMED"]);
      }
    }
    warn.mockRestore();
    // Stock: 20 sold, nothing left reserved.
    expect(await saltRow()).toMatchObject({ onHand: 30, reserved: 0 });
    expect(await db.inventoryMovement.count({ where: { inventoryItemId: f.saltItem, type: "SALE_ONLINE" } })).toBe(20);
    expect(outcomes.paidFirst + outcomes.releasedFirst).toBe(20);
  }, 120_000);

  test("the route reads the raw bytes, checks the signature first and caps the size", async () => {
    const p = await place([coral(), salt(2)]);
    const url = "http://shop.test/api/webhooks/hitpay";
    const post = (raw: Buffer, headers: Headers) => POST(new Request(url, { method: "POST", body: new Uint8Array(raw), headers }));

    // The signature is over the exact bytes: re-serialising the JSON (spacing, key order) would break it.
    const spaced = Buffer.from(JSON.stringify(event(p), null, 2), "utf8");
    const headers = new Headers({ "content-type": "application/json", "hitpay-signature": sign(spaced), "hitpay-event-type": "completed" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await post(spaced, new Headers({ "hitpay-signature": sign(Buffer.from("other")) }))).status).toBe(401);
    warn.mockRestore();
    const ok = await post(spaced, headers);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    await expectSold(p.number, [0], 2);

    // Over 64 KB: refused before anything is checked or stored.
    const before = await db.paymentEvent.count();
    const huge = Buffer.alloc(64 * 1024 + 1, 0x20);
    expect((await post(huge, new Headers({ "hitpay-signature": sign(huge) }))).status).toBe(413);
    expect(await db.paymentEvent.count()).toBe(before);
    // A streamed body with no length is counted as it arrives.
    const chunks = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < 70; i++) c.enqueue(new Uint8Array(1024).fill(0x20));
        c.close();
      },
    });
    const streamed = await POST(
      new Request(url, { method: "POST", body: chunks, headers: new Headers({ "hitpay-signature": "0".repeat(64) }), duplex: "half" } as RequestInit),
    );
    expect(streamed.status).toBe(413);
    expect(await db.paymentEvent.count()).toBe(before);
  });

  // ── Task 5: who the Owner's emails go to, and the Owner's copy for an anonymised customer ──

  const recorder = () => {
    const sent: EmailMessage[] = [];
    const transport: EmailTransport = {
      async send(m) {
        sent.push(m);
      },
    };
    return { sent, transport };
  };

  test("owner emails go to the saved notification recipients", async () => {
    const owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
    expect(await updateNotifications(actorOf(owner), { recipients: ["orders@shop.example", "olive@shop.example"] })).toMatchObject({ ok: true });

    // A paid order: the customer's confirmation, and the new-order email to each saved address.
    const p = await place([coral(), salt(2)]);
    expect(await deliver(event(p))).toEqual({ status: 200 });
    const rows = await db.emailOutbox.findMany({ where: { payload: { path: ["number"], equals: p.number } }, orderBy: [{ template: "asc" }, { to: "asc" }] });
    expect(rows.map((r) => [r.template, r.to])).toEqual([
      ["order-confirmation", "shopper@example.com"],
      ["order-new-owner", "olive@shop.example"],
      ["order-new-owner", "orders@shop.example"],
    ]);
    // A review flag ("paid twice") goes to every saved address too, once each.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_second"))).toEqual({ status: 200 });
    expect(await deliver(event(p, "completed", {}, "pay_third"))).toEqual({ status: 200 });
    warn.mockRestore();
    const flags = await db.emailOutbox.findMany({
      where: { template: "order-new-owner", payload: { path: ["reviewFor"], equals: "Paid twice; one payment needs a refund" } },
    });
    expect(flags.map((r) => r.to).sort()).toEqual(["olive@shop.example", "orders@shop.example"]);
    expect(await db.emailOutbox.count({ where: { to: store.email } })).toBe(0);

    const { sent, transport } = recorder();
    expect(await sendDueEmails(new Date(Date.now() + 1000), transport)).toMatchObject({ sent: 5, failed: 0 });
    expect(
      sent
        .filter((m) => m.template === "order-new-owner")
        .map((m) => m.to)
        .sort(),
    ).toEqual(["olive@shop.example", "olive@shop.example", "orders@shop.example", "orders@shop.example"]);
  });

  test("a late payment on an anonymised customer's order still emails the Owner, without the customer's details", async () => {
    const owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
    // A deliverable shop address (the placeholder shop email isn't one).
    expect(await updateNotifications(actorOf(owner), { recipients: ["orders@shop.example"] })).toMatchObject({ ok: true });
    const p = await place([coral(), salt(2)], {
      method: "DELIVERY",
      date: deliveryDay!.value,
      address: { postalCode: "018956", street: "10 Bayfront Avenue", unit: "#12-01", building: "Bay Tower" },
      note: "Please call on arrival",
    });
    expect(await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    await place([coral()], { email: "other@example.com" }); // the coral sells to someone else meanwhile
    const order = await orderOf(p.number);
    expect(await anonymiseCustomer(actorOf(owner), { id: order.customerId, email: "shopper@example.com" })).toMatchObject({ ok: true });

    // HitPay's payment for the expired order arrives after the anonymise: refund needed, so the Owner must hear of it.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_late"))).toEqual({ status: 200 });
    warn.mockRestore();
    expect(await orderOf(p.number)).toMatchObject({ status: "EXPIRED", paymentStatus: "PAID", needsReview: true, reviewReason: ANON_LATE });

    const { sent, transport } = recorder();
    expect(await sendDueEmails(new Date(Date.now() + 1000), transport)).toEqual({ sent: 1, failed: 0, retrying: 0, cancelled: 0 });
    const [mail] = sent;
    expect(mail).toMatchObject({ to: "orders@shop.example", template: "order-new-owner", subject: `Order ${p.number} needs a look`, order: p.number });
    // The order number, amounts, items and the review reason stay; nothing personal does.
    for (const kept of [p.number, ANON_LATE, "Reef Salt", "Fox Flame Acropora", formatPrice(p.totalCents)]) expect(mail!.text, kept).toContain(kept);
    for (const personal of ["Sam Tan", "shopper@example.com", "8123", "4567", "Bayfront", "Bay Tower", "#12-01", "018956", "Please call on arrival", "anon-"]) {
      expect(mail!.text, personal).not.toContain(personal);
      expect(mail!.html, personal).not.toContain(personal);
    }
    // The customer's own "we'll refund you" email isn't queued at all: there is no address left to send it to.
    const rows = await db.emailOutbox.findMany({ where: { payload: { path: ["number"], equals: p.number } } });
    expect(rows.map((r) => [r.template, r.status]).sort()).toEqual([["order-new-owner", "SENT"]]);
    expect(JSON.stringify(rows)).not.toContain("Sam Tan");
  });

  test("a late payment on an anonymised customer's expired order is refund needed, even with every item still free", async () => {
    const owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
    const p = await place([coral(), salt(2)]);
    expect(await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" })).toEqual({ released: true });
    const order = await orderOf(p.number);
    expect(await anonymiseCustomer(actorOf(owner), { id: order.customerId, email: "shopper@example.com" })).toMatchObject({ ok: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_late_free"))).toEqual({ status: 200 });
    warn.mockRestore();
    // Not re-confirmed: there are no contact or delivery details to fulfil it with. Nothing is sold.
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "EXPIRED", paymentStatus: "PAID", needsReview: true, reviewReason: ANON_LATE });
    expect(await coralRow()).toMatchObject({ status: "AVAILABLE" });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 0 });
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE" } })).toBe(0);
    expect((await db.emailOutbox.findMany()).map((m) => m.template)).toEqual(["order-new-owner"]);
    expect(await db.paymentEvent.findFirstOrThrow({ where: { dedupeKey: { endsWith: ":pay_late_free" } } })).toMatchObject({
      note: "late payment, refund needed",
    });
  });

  test("a late payment on an order staff cancelled is refund needed, even with every item still free; a shopper's own cancel still re-confirms", async () => {
    const p = await place([coral(), salt(2)]);
    // Staff cancelled it from the admin (its fulfilment is Cancelled), as the orders service does.
    expect(await releaseOrder(p.number, "Shopper phoned", { type: "SYSTEM" }, { status: "CANCELLED" })).toEqual({ released: true });
    await db.order.update({ where: { id: p.orderId }, data: { fulfilmentStatus: "CANCELLED" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliver(event(p, "completed", {}, "pay_after_staff_cancel"))).toEqual({ status: 200 });
    warn.mockRestore();
    expect(await orderOf(p.number)).toMatchObject({
      status: "CANCELLED",
      paymentStatus: "PAID",
      needsReview: true,
      reviewReason: "Paid after the order was cancelled; refund needed",
    });
    expect(await coralRow()).toMatchObject({ status: "AVAILABLE" });
    const mails = await db.emailOutbox.findMany({ orderBy: { template: "asc" } });
    expect(mails.map((m) => m.template)).toEqual(["order-new-owner", "order-paid-late"]);
    expect(mails[1]!.payload).toMatchObject({ lateBecause: "cancelled", paidCents: p.totalCents });
  });
});

const ANON_LATE = "Paid after the hold expired; customer anonymised, refund needed";
