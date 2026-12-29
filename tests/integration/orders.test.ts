import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { actorOf, createUser, db, resetData, CHANGI_ROAD, YISHUN, CHANGI_HOURS, YISHUN_HOURS } from "./helpers";

/**
 * The orders service (Phase 6 Task 1) against the real test database: fulfilment, cancelling, refunds, review,
 * tabs, the export and the outbox's anonymised-customer rule. Orders come from the real placeOrder with the fake
 * HitPay in this process and are paid by the real webhook with signed bodies; nothing touches the network.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-orders";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-orders-tests";
  return { port, apiKey: process.env.HITPAY_API_KEY, salt: process.env.HITPAY_WEBHOOK_SALT };
});

import { formatPrice } from "@/lib/money";
import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, releaseOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import type { EmailMessage, EmailTransport } from "@/modules/email/transport";
import { ORDER_CONFIRMATION_TEMPLATE } from "@/modules/checkout/order-email";
import { handleHitPayWebhook } from "@/modules/payments/webhook";
import { sendDueEmails } from "@/modules/worker/outbox";
import { advanceOrder, addOrderNote, cancelOrder, markMoveDone, recordRefund, resolveReview } from "@/modules/orders/service";
import { getOrder, listOrders } from "@/modules/orders/read";
import { exportOrders } from "@/modules/orders/export";
import { getCoral } from "@/modules/livestock/service";
import type { OrderQuery } from "@/modules/orders/query";
import { anonymiseCustomer } from "@/modules/customers/service";
import { needsAttention } from "@/modules/overview/service";
import { renderEmail } from "@/modules/email/templates";
import { DEFAULT_STORE_DETAILS } from "@/modules/store-details/rules";
import type { OrderEmailPayload } from "@/modules/checkout/order-email";

const CHANGED = "This order changed. Refresh and try again.";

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
type Fixture = { corals: { id: string; code: string }[]; salt: string; saltItem: string; owner: U; staff: U; dev: U };
let f: Fixture;
const owner = () => actorOf(f.owner);
const staff = () => actorOf(f.staff);
const dev = () => actorOf(f.dev);

async function fixtures(): Promise<Fixture> {
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });
  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame-acropora", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const made = [];
  for (let i = 0; i < 4; i++) {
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
  return {
    corals: made.map((c) => ({ id: c.id, code: c.code })),
    salt: v.id,
    saltItem: item.id,
    owner: await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" }),
    staff: await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" }),
    dev: await createUser({ email: "dev@example.test", role: "DEVELOPER", name: "Dee Dev" }),
  };
}

beforeEach(async () => {
  await resetData();
  f = await fixtures();
  await fetch(server.url + "/test/reset", { method: "POST" });
});

const CTX = { ip: "203.0.113.9", origin: "http://shop.test" };
const [, , collectDay] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);
const [, , deliveryDay] = checkoutDates(new Date(), "DELIVERY");

const coral = (i = 0) => ({ kind: "specimen" as const, code: f.corals[i]!.code });
const salt = (qty = 1) => ({ kind: "variant" as const, variantId: f.salt, qty });

async function place(
  lines: PlaceOrderInput["lines"] = [coral(), salt(2)],
  method: "COLLECTION" | "DELIVERY" = "COLLECTION",
  extra: Partial<PlaceOrderInput> = {},
) {
  const r = await placeOrder(
    {
      lines,
      email: "shopper@example.com",
      name: "Sam Tan",
      phone: "8123 4567",
      method,
      date: method === "COLLECTION" ? collectDay!.value : deliveryDay!.value,
      window: "12:00 – 16:00",
      livestockTermsAccepted: true,
      idempotencyKey: randomUUID(),
      ...(method === "DELIVERY" ? { address: { postalCode: "018956", street: "10 Bayfront Avenue" } } : {}),
      ...extra,
    },
    CTX,
  );
  if (!r.ok) throw new Error(r.error);
  const o = await db.order.findUniqueOrThrow({ where: { number: r.number }, include: { payments: true } });
  return {
    number: o.number,
    orderId: o.id,
    totalCents: o.totalCents,
    requestId: o.payments[0]!.providerPaymentRequestId,
    amount: `${Math.floor(o.totalCents / 100)}.${String(o.totalCents % 100).padStart(2, "0")}`,
  };
}
type Placed = Awaited<ReturnType<typeof place>>;

/** HitPay's signed "completed" event. `amount` overrides what was paid; `noPayment` sends no payments array (as some repeats do). */
async function pay(p: Pick<Placed, "requestId" | "number" | "amount">, opts: { amount?: string; noPayment?: boolean } = {}) {
  const amount = opts.amount ?? p.amount;
  const body = {
    id: p.requestId,
    name: "Sam Tan",
    amount,
    currency: "SGD",
    status: "completed",
    reference_number: p.number,
    ...(opts.noPayment
      ? {}
      : { payments: [{ id: `pay_${randomUUID().slice(0, 8)}`, status: "succeeded", amount, currency: "SGD", payment_type: "paynow_online" }] }),
  };
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const headers = new Headers({ "hitpay-signature": createHmac("sha256", FAKE.salt).update(raw).digest("hex"), "hitpay-event-type": "completed" });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect((await handleHitPayWebhook(raw, headers)).status).toBe(200);
  info.mockRestore();
  warn.mockRestore();
}

async function paidOrder(lines?: PlaceOrderInput["lines"], method?: "COLLECTION" | "DELIVERY") {
  const p = await place(lines, method);
  await pay(p);
  return p;
}

const orderOf = (number: string) =>
  db.order.findUniqueOrThrow({ where: { number }, include: { payments: true, history: { orderBy: { createdAt: "asc" } }, notes: true } });
const coralRow = (i = 0) => db.specimen.findUniqueOrThrow({ where: { id: f.corals[i]!.id } });
const saltRow = () => db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } });
const audits = (action: string) => db.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
const emails = (template: string) => db.emailOutbox.findMany({ where: { template }, orderBy: { createdAt: "asc" } });

function ok<T extends object>(r: ({ ok: true } & T) | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe("fulfilment", () => {
  test("advance writes history, audit and the customer email", async () => {
    const p = await paidOrder([coral(), salt(2)]);

    // Not paid yet, or a step out of order, is refused.
    const unpaid = await place([coral(1)]);
    expect(await advanceOrder(staff(), { number: unpaid.number, to: "PREPARING", emailCustomer: true })).toEqual({
      ok: false,
      error: "This order isn't paid yet.",
    });
    expect(await advanceOrder(staff(), { number: p.number, to: "OUT_FOR_DELIVERY", emailCustomer: true })).toEqual({
      ok: false,
      error: "That step isn't possible for a collection order.",
    });

    expect(ok(await advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }))).toMatchObject({
      fulfilmentStatus: "PREPARING",
      emailQueued: false,
    });
    expect(ok(await advanceOrder(staff(), { number: p.number, to: "READY_FOR_COLLECTION", emailCustomer: true }))).toMatchObject({
      fulfilmentStatus: "READY_FOR_COLLECTION",
      emailQueued: true,
    });
    // Skipping back or repeating a step is refused: someone else has moved it.
    expect(await advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true })).toEqual({ ok: false, error: CHANGED });

    const ready = await emails("ready-for-collection");
    expect(ready).toHaveLength(1);
    expect(ready[0]).toMatchObject({ to: "shopper@example.com", status: "PENDING" });
    expect(ready[0]!.payload).toMatchObject({ number: p.number, customer: { name: "Sam Tan" } });

    ok(await advanceOrder(staff(), { number: p.number, to: "COLLECTED", emailCustomer: true }));
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "COMPLETED", fulfilmentStatus: "COLLECTED", paymentStatus: "PAID" });
    const steps = o.history.filter((h) => h.field === "FULFILMENT").map((h) => [h.fromValue, h.toValue, h.actorType, h.userId]);
    expect(steps).toEqual([
      ["UNFULFILLED", "PREPARING", "USER", f.staff.id],
      ["PREPARING", "READY_FOR_COLLECTION", "USER", f.staff.id],
      ["READY_FOR_COLLECTION", "COLLECTED", "USER", f.staff.id],
    ]);
    expect(o.history.some((h) => h.field === "ORDER" && h.fromValue === "CONFIRMED" && h.toValue === "COMPLETED")).toBe(true);
    const a = await audits("order.advanced");
    expect(a).toHaveLength(3);
    expect(a.map((x) => [x.actorUserId, x.entityId, (x.after as { fulfilmentStatus: string }).fulfilmentStatus])).toEqual([
      [f.staff.id, p.orderId, "PREPARING"],
      [f.staff.id, p.orderId, "READY_FOR_COLLECTION"],
      [f.staff.id, p.orderId, "COLLECTED"],
    ]);
    // Collected sends nothing more.
    expect(await db.emailOutbox.count({ where: { to: "shopper@example.com", template: { not: ORDER_CONFIRMATION_TEMPLATE } } })).toBe(1);
    // A finished order has no next step.
    expect(await advanceOrder(staff(), { number: p.number, to: "COLLECTED", emailCustomer: true })).toEqual({ ok: false, error: CHANGED });
  });

  test('a delivery goes out and is delivered; "Don\'t email the customer" queues nothing', async () => {
    const p = await paidOrder([salt(1)], "DELIVERY");
    ok(await advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }));
    expect(await advanceOrder(staff(), { number: p.number, to: "READY_FOR_COLLECTION", emailCustomer: true })).toEqual({
      ok: false,
      error: "That step isn't possible for a delivery order.",
    });
    expect(ok(await advanceOrder(staff(), { number: p.number, to: "OUT_FOR_DELIVERY", emailCustomer: false })).emailQueued).toBe(false);
    expect(await emails("out-for-delivery")).toHaveLength(0);
    ok(await advanceOrder(staff(), { number: p.number, to: "DELIVERED", emailCustomer: true }));
    expect(await orderOf(p.number)).toMatchObject({ status: "COMPLETED", fulfilmentStatus: "DELIVERED" });

    const q = await paidOrder([salt(1)], "DELIVERY");
    ok(await advanceOrder(staff(), { number: q.number, to: "PREPARING", emailCustomer: true }));
    ok(await advanceOrder(staff(), { number: q.number, to: "OUT_FOR_DELIVERY", emailCustomer: true }));
    const out = await emails("out-for-delivery");
    expect(out).toHaveLength(1);
    expect(out[0]!.payload).toMatchObject({ number: q.number, fulfilment: { method: "DELIVERY" } });
  });

  test("two advances at once: one wins", async () => {
    const p = await paidOrder([coral(), salt(1)]);
    const results = await Promise.all([
      advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }),
      advanceOrder(owner(), { number: p.number, to: "PREPARING", emailCustomer: true }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, error: CHANGED }]);
    const o = await orderOf(p.number);
    expect(o.fulfilmentStatus).toBe("PREPARING");
    expect(o.history.filter((h) => h.field === "FULFILMENT")).toHaveLength(1);
    expect(await audits("order.advanced")).toHaveLength(1);
  });

  test("notes are kept on the order, with who wrote them", async () => {
    const p = await paidOrder([salt(1)]);
    ok(await addOrderNote(staff(), { number: p.number, body: "  Customer will send a friend to collect.  " }));
    expect(await addOrderNote(staff(), { number: p.number, body: "   " })).toMatchObject({ ok: false });
    const o = await orderOf(p.number);
    expect(o.notes.map((n) => [n.userId, n.body])).toEqual([[f.staff.id, "Customer will send a friend to collect."]]);
    expect(await audits("order.note_added")).toHaveLength(1);
    const detail = ok(await getOrder(staff(), p.number)).order;
    expect(detail.notes).toEqual([expect.objectContaining({ body: "Customer will send a friend to collect.", by: "Sam Staff" })]);
  });
});

describe("cancelling and refunds", () => {
  test("staff can't cancel a paid order or record a refund", async () => {
    const p = await paidOrder([coral(), salt(1)]);
    for (const actor of [staff(), dev()]) {
      expect(await cancelOrder(actor, { number: p.number, reason: "Customer changed mind", notReturnable: [] })).toEqual({
        ok: false,
        error: "Only an Owner can cancel a paid order.",
      });
      expect(await recordRefund(actor, { number: p.number, amountCents: 100, reference: "R1", note: "" })).toEqual({
        ok: false,
        error: "Only an Owner can record a refund.",
      });
      expect(await resolveReview(actor, { number: p.number, outcome: "fulfil", note: "ok" })).toEqual({
        ok: false,
        error: "Only an Owner can resolve a review.",
      });
    }
    expect(await orderOf(p.number)).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    expect((await coralRow(0)).status).toBe("SOLD");

    // An unpaid order: Staff may cancel it, which releases its hold exactly as the expiry does.
    const u = await place([coral(1), salt(2)]);
    expect((await saltRow()).reserved).toBe(2);
    ok(await cancelOrder(staff(), { number: u.number, reason: "Phoned to cancel", notReturnable: [] }));
    const o = await orderOf(u.number);
    expect(o).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED" });
    expect(await coralRow(1)).toMatchObject({ status: "AVAILABLE", reservedOrderId: null });
    expect(await saltRow()).toMatchObject({ reserved: 0, onHand: 49 });
    expect(o.history.find((h) => h.field === "ORDER" && h.toValue === "CANCELLED")).toMatchObject({
      actorType: "USER",
      userId: f.staff.id,
      note: "Phoned to cancel",
    });
    expect(o.history.find((h) => h.field === "FULFILMENT")).toMatchObject({ fromValue: "UNFULFILLED", toValue: "CANCELLED" });
    expect((await audits("order.cancelled")).map((a) => [a.actorUserId, a.entityId])).toEqual([[f.staff.id, u.orderId]]);
    const mail = await emails("order-cancelled");
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ to: "shopper@example.com" });
    expect(mail[0]!.payload).toMatchObject({ number: u.number, paidCents: 0 });
    // Twice is refused.
    expect(await cancelOrder(staff(), { number: u.number, reason: "Again", notReturnable: [] })).toEqual({ ok: false, error: "This order is already closed." });
  });

  test("cancelling a paid order returns stock with movements; not-returnable corals go to lost", async () => {
    const p = await paidOrder([coral(0), coral(1), salt(3)]);
    expect(await saltRow()).toMatchObject({ onHand: 47, reserved: 0 });
    ok(await advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }));

    expect(await cancelOrder(owner(), { number: p.number, reason: "Out of stock", notReturnable: [f.corals[3]!.code] })).toEqual({
      ok: false,
      error: `${f.corals[3]!.code} isn't a coral in this order.`,
    });
    expect(await cancelOrder(owner(), { number: p.number, reason: "", notReturnable: [] })).toMatchObject({ ok: false });

    const r = ok(await cancelOrder(owner(), { number: p.number, reason: "Coral died in holding", notReturnable: [f.corals[1]!.code] }));
    expect(r.refundableCents).toBe(p.totalCents);

    const back = await coralRow(0);
    expect(back).toMatchObject({ status: "AVAILABLE", soldChannel: null, soldAt: null, soldPriceCents: null, soldOrderItemId: null, unavailableReason: null });
    const lost = await coralRow(1);
    expect(lost).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "LOST", soldOrderItemId: null, soldChannel: null });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 0 });

    const moves = await db.inventoryMovement.findMany({ where: { orderId: p.orderId, userId: f.owner.id }, orderBy: { createdAt: "asc" } });
    expect(moves.map((m) => [m.type, m.inventoryItemId ?? m.specimenId, m.quantityDelta, m.fromStatus, m.toStatus, m.onHandAfter]).sort()).toEqual(
      [
        ["REVERSAL", f.corals[0]!.id, 0, "SOLD", "AVAILABLE", null],
        ["LIVESTOCK_LOSS", f.corals[1]!.id, 0, "SOLD", "UNAVAILABLE", null],
        ["RETURN", f.saltItem, 3, null, null, 50],
      ].sort(),
    );

    // The stock row's time is now, in the app's own UTC convention, whatever the database's time zone.
    expect(Math.abs((await saltRow()).updatedAt.getTime() - Date.now())).toBeLessThan(5 * 60_000);
    const o = await orderOf(p.number);
    // Cancelling never changes the payment: the Owner records the refund separately.
    expect(o).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED", paymentStatus: "PAID" });
    // Both rows are written in one transaction (same timestamp), so compare them as a set.
    const ended = o.history.filter((h) => h.toValue === "CANCELLED").map((h) => [h.field, h.fromValue, h.toValue, h.userId]);
    expect(ended.sort()).toEqual(
      [
        ["ORDER", "CONFIRMED", "CANCELLED", f.owner.id],
        ["FULFILMENT", "PREPARING", "CANCELLED", f.owner.id],
      ].sort(),
    );
    const [a] = await audits("order.cancelled");
    expect(a).toMatchObject({ actorUserId: f.owner.id, entityId: p.orderId });
    expect(a!.after).toMatchObject({ number: p.number, paid: true, returned: [f.corals[0]!.code], lost: [f.corals[1]!.code] });
    // The coral histories carry their own rows.
    expect((await db.auditLog.findMany({ where: { entityType: "coral" } })).map((x) => [x.entityId, x.action]).sort()).toEqual(
      [
        [f.corals[0]!.code, "coral.order_cancelled"],
        [f.corals[1]!.code, "coral.lost_on_cancel"],
      ].sort(),
    );
    expect((await emails("order-cancelled"))[0]!.payload).toMatchObject({ number: p.number, paidCents: p.totalCents, refundableCents: p.totalCents });
    expect(await advanceOrder(staff(), { number: p.number, to: "READY_FOR_COLLECTION", emailCustomer: true })).toEqual({
      ok: false,
      error: "This order is closed.",
    });
  });

  test("a refund can't exceed what was paid", async () => {
    const p = await paidOrder([coral(), salt(1)]);
    const total = p.totalCents;
    expect(await recordRefund(owner(), { number: p.number, amountCents: total + 1, reference: "HP-1", note: "" })).toEqual({
      ok: false,
      error: `A refund can't be more than what was paid and not yet refunded (${fmt(total)}).`,
    });
    expect(await recordRefund(owner(), { number: p.number, amountCents: 0, reference: "HP-1", note: "" })).toMatchObject({ ok: false });

    expect(ok(await recordRefund(owner(), { number: p.number, amountCents: 1_000, reference: "HP-1", note: "Damaged frag" }))).toMatchObject({
      paymentStatus: "PARTIALLY_REFUNDED",
      refundableCents: total - 1_000,
    });
    expect(await recordRefund(owner(), { number: p.number, amountCents: total, reference: "HP-2", note: "" })).toEqual({
      ok: false,
      error: `A refund can't be more than what was paid and not yet refunded (${fmt(total - 1_000)}).`,
    });
    expect(ok(await recordRefund(owner(), { number: p.number, amountCents: total - 1_000, reference: "HP-2", note: "" }))).toMatchObject({
      paymentStatus: "REFUNDED",
      refundableCents: 0,
    });
    expect(await recordRefund(owner(), { number: p.number, amountCents: 1, reference: "HP-3", note: "" })).toMatchObject({ ok: false });

    const o = await orderOf(p.number);
    expect(o.paymentStatus).toBe("REFUNDED");
    expect(o.payments.map((x) => [x.status, x.refundedCents])).toEqual([["REFUNDED", total]]);
    // A refund never touches stock or the order's fulfilment.
    expect(o).toMatchObject({ status: "CONFIRMED", fulfilmentStatus: "UNFULFILLED" });
    expect((await coralRow(0)).status).toBe("SOLD");
    expect(
      o.history
        .filter((h) => h.field === "PAYMENT")
        .slice(-2)
        .map((h) => [h.fromValue, h.toValue, h.userId]),
    ).toEqual([
      ["PAID", "PARTIALLY_REFUNDED", f.owner.id],
      ["PARTIALLY_REFUNDED", "REFUNDED", f.owner.id],
    ]);
    expect((await audits("order.refund_recorded")).map((a) => a.after)).toEqual([
      expect.objectContaining({ amountCents: 1_000, reference: "HP-1", note: "Damaged frag" }),
      expect.objectContaining({ amountCents: total - 1_000, reference: "HP-2" }),
    ]);
    // An order still awaiting payment has nothing to refund here: that goes through Needs review.
    const u = await place([coral(1)]);
    expect(await recordRefund(owner(), { number: u.number, amountCents: 100, reference: "", note: "" })).toEqual({
      ok: false,
      error: "This order hasn't been paid yet. Use Needs review once the payment is sorted out.",
    });
    // A closed order that never took money has nothing to refund.
    ok(await cancelOrder(staff(), { number: u.number, reason: "Shopper phoned" }));
    expect(await recordRefund(owner(), { number: u.number, amountCents: 100, reference: "", note: "" })).toEqual({
      ok: false,
      error: "Nothing paid on this order is left to refund.",
    });
  });
});

const fmt = formatPrice;

describe("cancelling across outlets (outlets design)", () => {
  test("a cancel returns each unit to the outlet it was sold from; kept-off-shelf units return nowhere", async () => {
    // 3 at Yishun and 2 left at Changi: a line of 4 collected at Changi Road (the first outlet) takes Changi's 2 first,
    // then 2 from Yishun.
    const yishun = await db.inventoryItem.create({ data: { variantId: f.salt, outletId: YISHUN, onHand: 3 } });
    await db.inventoryItem.update({ where: { id: f.saltItem }, data: { onHand: 2 } });
    const p = await paidOrder([salt(4)]);
    expect([(await saltRow()).onHand, (await db.inventoryItem.findUniqueOrThrow({ where: { id: yishun.id } })).onHand]).toEqual([0, 1]);
    const sold = await db.inventoryMovement.findMany({ where: { orderId: p.orderId, type: "SALE_ONLINE" } });
    expect(sold.map((m) => [m.inventoryItemId, m.quantityDelta]).sort()).toEqual(
      [
        [f.saltItem, -2],
        [yishun.id, -2],
      ].sort(),
    );
    ok(await cancelOrder(owner(), { number: p.number, reason: "Customer changed their mind", notReturnable: [] }));
    expect([(await saltRow()).onHand, (await db.inventoryItem.findUniqueOrThrow({ where: { id: yishun.id } })).onHand]).toEqual([2, 3]);
    const back = await db.inventoryMovement.findMany({ where: { orderId: p.orderId, type: "RETURN" } });
    expect(back.map((m) => [m.inventoryItemId, m.quantityDelta, m.onHandAfter]).sort()).toEqual(
      [
        [f.saltItem, 2, 2],
        [yishun.id, 2, 3],
      ].sort(),
    );

    // Handed over already: nothing comes back anywhere.
    const q = await paidOrder([salt(2)]);
    for (const to of ["PREPARING", "READY_FOR_COLLECTION", "COLLECTED"] as const)
      ok(await advanceOrder(staff(), { number: q.number, to, emailCustomer: false }));
    ok(await cancelOrder(owner(), { number: q.number, reason: "x", notReturnable: [], keepOffShelf: [f.salt], fulfilmentStatus: "COLLECTED" }));
    expect(await db.inventoryMovement.count({ where: { orderId: q.orderId, type: "RETURN" } })).toBe(0);
  });
});

describe("collection at a chosen outlet (outlets design, decision 5)", () => {
  /** A paid collection order at Yishun: a coral (at Changi Road) and 4 salt (3 held at Yishun, 1 at Changi Road). */
  async function atYishun() {
    await db.inventoryItem.create({ data: { variantId: f.salt, outletId: YISHUN, onHand: 3 } });
    await db.inventoryItem.update({ where: { id: f.saltItem }, data: { onHand: 2 } });
    const [, day] = checkoutDates(new Date(), "COLLECTION", YISHUN_HOURS);
    const r = await placeOrder(
      {
        lines: [coral(), salt(4)],
        email: "shopper@example.com",
        name: "Sam Tan",
        phone: "8123 4567",
        method: "COLLECTION",
        collectionOutletId: YISHUN,
        date: day!.value,
        window: "16:00 – 19:00",
        livestockTermsAccepted: true,
        idempotencyKey: randomUUID(),
      },
      CTX,
    );
    if (!r.ok) throw new Error(r.error);
    const o = await db.order.findUniqueOrThrow({ where: { number: r.number }, include: { payments: true } });
    const p = { number: o.number, orderId: o.id, requestId: o.payments[0]!.providerPaymentRequestId, amount: (o.totalCents / 100).toFixed(2) };
    await pay(p);
    return p;
  }

  test("the order names its outlet; stock is taken from that outlet first", async () => {
    const p = await atYishun();
    expect((await db.order.findUniqueOrThrow({ where: { id: p.orderId } })).collectionOutletId).toBe(YISHUN);
    const sold = await db.inventoryMovement.findMany({ where: { orderId: p.orderId, type: "SALE_ONLINE", inventoryItemId: { not: null } } });
    expect(sold.map((m) => [m.inventoryItemId === f.saltItem ? "Changi" : "Yishun", m.quantityDelta]).sort()).toEqual([
      ["Changi", -1],
      ["Yishun", -3],
    ]);
  });

  test("the order page says where each line is held and what to move to the collection outlet", async () => {
    const p = await atYishun();
    const o = ok(await getOrder(owner(), p.number)).order;
    expect(o.collectFrom).toMatchObject({ name: "Yishun", address: "236 Yishun Ring Road, Singapore 760236" });
    const lines = Object.fromEntries(o.items.map((i) => [i.code ?? i.size, i.heldAt]));
    expect(lines[f.corals[0]!.code]).toEqual([{ outlet: "Changi Road (Hexacube)", quantity: 1 }]);
    expect(lines["20 kg"]).toEqual([
      { outlet: "Changi Road (Hexacube)", quantity: 1 },
      { outlet: "Yishun", quantity: 3 },
    ]);
    expect(o.moves).toEqual([
      `Move ${f.corals[0]!.code} from Changi Road (Hexacube) to Yishun`,
      "Move 1 × Reef Salt (20 kg) from Changi Road (Hexacube) to Yishun",
    ]);
    // Once staff move the coral, its line is no longer a move.
    await db.specimen.update({ where: { id: f.corals[0]!.id }, data: { outletId: YISHUN } });
    expect(ok(await getOrder(owner(), p.number)).order.moves).toEqual(["Move 1 × Reef Salt (20 kg) from Changi Road (Hexacube) to Yishun"]);
  });

  test("staff tick a move as done: it is recorded and audited, and the packing slip's to-do drops it (review M11)", async () => {
    const p = await atYishun();
    const [first, second] = ok(await getOrder(owner(), p.number)).order.moves;
    expect(await markMoveDone(actorOf({ ...f.staff, status: "DISABLED" }), { number: p.number, move: first })).toMatchObject({ ok: false });
    expect(await markMoveDone(staff(), { number: p.number, move: "Move something else" })).toEqual({
      ok: false,
      error: "That move isn't on this order any more.",
    });
    ok(await markMoveDone(staff(), { number: p.number, move: first }));
    ok(await markMoveDone(staff(), { number: p.number, move: first })); // twice is fine
    const o = ok(await getOrder(owner(), p.number)).order;
    expect(o.moves).toEqual([first, second]);
    expect(o.movesDone).toEqual([{ move: first, by: "Sam Staff" }]);
    expect(await db.auditLog.count({ where: { action: "order.move_done" } })).toBe(1);
  });

  test("a delivery order says where each line comes from, with no moves", async () => {
    const p = await paidOrder([coral(1), salt(2)], "DELIVERY");
    const o = ok(await getOrder(owner(), p.number)).order;
    expect(o.collectFrom).toBeNull();
    expect(o.moves).toEqual([]);
    expect(o.items.every((i) => i.heldAt.length === 1 && i.heldAt[0]!.outlet === "Changi Road (Hexacube)")).toBe(true);
  });

  test("Yishun takes no Sunday collection and nothing after 7pm; a closed outlet takes none", async () => {
    const base = {
      lines: [salt(1)],
      email: "shopper@example.com",
      name: "Sam Tan",
      phone: "8123 4567",
      method: "COLLECTION" as const,
      collectionOutletId: YISHUN,
      livestockTermsAccepted: true,
    };
    const sunday = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS).find((d) => /Sunday/.test(d.label));
    if (sunday)
      expect(await placeOrder({ ...base, date: sunday.value, window: "12:00 – 16:00", idempotencyKey: randomUUID() }, CTX)).toEqual({
        ok: false,
        error: "Please choose a date from the list.",
      });
    const [day] = checkoutDates(new Date(), "COLLECTION", YISHUN_HOURS);
    expect(await placeOrder({ ...base, date: day!.value, window: "16:00 – 20:00", idempotencyKey: randomUUID() }, CTX)).toEqual({
      ok: false,
      error: "Please choose a time from the list.",
    });
    await db.outlet.update({ where: { id: YISHUN }, data: { active: false } });
    expect(await placeOrder({ ...base, date: day!.value, window: "16:00 – 19:00", idempotencyKey: randomUUID() }, CTX)).toEqual({
      ok: false,
      error: "Please choose the outlet you'll collect from.",
    });
  });

  test("the confirmation email names the outlet, its address and hours; no 'to be confirmed'", async () => {
    const p = await atYishun();
    const [mail] = await db.emailOutbox.findMany({ where: { template: ORDER_CONFIRMATION_TEMPLATE } });
    const r = renderEmail(ORDER_CONFIRMATION_TEMPLATE, mail!.payload as never, DEFAULT_STORE_DETAILS);
    for (const part of [r.text, r.html]) {
      expect(part).toContain("Yishun");
      expect(part).toContain("236 Yishun Ring Road, Singapore 760236");
      expect(part).toContain("Monday to Saturday, 12pm to 7pm");
      expect(part).not.toMatch(/Store to be confirmed/);
    }
    expect(p.number).toMatch(/^CF-/);
  });

  test("the list filters by outlet, and Today's collections can be narrowed to one outlet", async () => {
    const p = await atYishun();
    const q = await paidOrder([salt(1)]);
    const yishun = ok(await listOrders(owner(), { tab: "all", outletIds: [YISHUN] })).orders.map((o) => o.number);
    expect(yishun).toEqual([p.number]);
    const changi = ok(await listOrders(owner(), { tab: "all", outletIds: [CHANGI_ROAD] })).orders.map((o) => o.number);
    expect(changi).toContain(q.number);
    const rows = ok(await listOrders(owner(), { tab: "all" })).orders;
    expect(rows.find((o) => o.number === p.number)!.collectionOutlet).toBe("Yishun");
  });
});

describe("needs review", () => {
  /** A payment that arrives after the hold ended. `gone`: the coral sold in store meanwhile, so the order can't be had. */
  async function latePayment(gone: boolean, i: number) {
    const p = await place([coral(i), salt(1)]);
    await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" });
    if (gone) await db.specimen.update({ where: { id: f.corals[i]!.id }, data: { status: "SOLD", soldChannel: "IN_STORE", soldAt: new Date() } });
    await pay(p);
    return p;
  }

  test("needs review resolution", async () => {
    // Items gone: paid, but expired. It can't be fulfilled, only refunded.
    const gone = await latePayment(true, 0);
    expect(await orderOf(gone.number)).toMatchObject({ status: "EXPIRED", paymentStatus: "PAID", needsReview: true });
    expect(await resolveReview(owner(), { number: gone.number, outcome: "fulfil", note: "Try anyway" })).toEqual({
      ok: false,
      error: "This order's items weren't sold to it, so it can't be fulfilled. Refund it instead.",
    });
    ok(await resolveReview(owner(), { number: gone.number, outcome: "refunded", note: "Refunded in HitPay", reference: "HP-9" }));
    const g = await orderOf(gone.number);
    expect(g).toMatchObject({ status: "EXPIRED", paymentStatus: "REFUNDED", needsReview: false });
    expect(g.payments.map((x) => [x.status, x.refundedCents])).toEqual([["REFUNDED", gone.totalCents]]);
    // Its coral stays sold in store: nothing to return.
    expect((await coralRow(0)).soldChannel).toBe("IN_STORE");

    // Items still free: confirmed and sold, but flagged. Staff can't advance or resolve it.
    const free = await latePayment(false, 1);
    expect(await orderOf(free.number)).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID", needsReview: true });
    expect(await advanceOrder(staff(), { number: free.number, to: "PREPARING", emailCustomer: true })).toEqual({
      ok: false,
      error: "This order needs review. Ask the Owner to resolve it first.",
    });
    expect(await resolveReview(owner(), { number: free.number, outcome: "fulfil", note: "" })).toMatchObject({ ok: false });
    ok(await resolveReview(owner(), { number: free.number, outcome: "fulfil", note: "Customer still wants it" }));
    const fr = await orderOf(free.number);
    expect(fr).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID", needsReview: false });
    expect(fr.history.at(-1)).toMatchObject({ userId: f.owner.id, note: expect.stringContaining("Customer still wants it") });
    expect(await resolveReview(owner(), { number: free.number, outcome: "fulfil", note: "again" })).toEqual({
      ok: false,
      error: "This order doesn't need review.",
    });
    ok(await advanceOrder(staff(), { number: free.number, to: "PREPARING", emailCustomer: true }));

    // "Refunded in HitPay" on a confirmed order records the refund and cancels it, returning the stock.
    await db.order.update({ where: { id: free.orderId }, data: { needsReview: true, reviewReason: "Paid twice; one payment needs a refund" } });
    const before = await saltRow();
    ok(await resolveReview(owner(), { number: free.number, outcome: "refunded", note: "Refunded the lot" }));
    const fc = await orderOf(free.number);
    expect(fc).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED", paymentStatus: "REFUNDED", needsReview: false });
    expect((await saltRow()).onHand).toBe(before.onHand + 1);
    expect(await coralRow(1)).toMatchObject({ status: "AVAILABLE", soldOrderItemId: null });

    expect((await audits("order.review_resolved")).map((a) => (a.after as { outcome: string }).outcome)).toEqual(["refunded", "fulfil", "refunded"]);
  });
});

describe("cancelling: the harder cases", () => {
  test("refunded on an order still awaiting payment releases the hold, records the refund and clears the flag", async () => {
    const p = await place([coral(0), salt(2)]);
    // HitPay took a different amount: the payment is recorded, the order flagged, the hold kept.
    await pay(p, { amount: "1.00" });
    const flagged = await orderOf(p.number);
    expect(flagged).toMatchObject({ status: "PENDING_PAYMENT", needsReview: true });
    expect(flagged.payments.map((x) => x.status)).toEqual(["COMPLETED"]);

    ok(await resolveReview(owner(), { number: p.number, outcome: "refunded", note: "Refunded the odd payment", reference: "HP-77" }));
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED", paymentStatus: "REFUNDED", needsReview: false });
    // What HitPay took (S$1.00) is what goes back, not the order total it asked for.
    expect(o.payments.map((x) => [x.status, x.refundedCents])).toEqual([["REFUNDED", 100]]);
    expect(await coralRow(0)).toMatchObject({ status: "AVAILABLE", reservedOrderId: null });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 0 });
    expect((await audits("order.review_resolved")).map((a) => a.after)).toEqual([expect.objectContaining({ outcome: "refunded" })]);
    expect((await audits("order.refund_recorded")).map((a) => a.after)).toEqual([expect.objectContaining({ amountCents: 100, reference: "HP-77" })]);
    expect((await audits("order.cancelled")).map((a) => a.actorUserId)).toEqual([f.owner.id]);
  });

  test("an unpaid order that took money or needs review is cancelled by the Owner only", async () => {
    const p = await place([coral(0)]);
    await pay(p, { amount: "1.00" });
    expect(await orderOf(p.number)).toMatchObject({ status: "PENDING_PAYMENT", needsReview: true });
    for (const actor of [staff(), dev()])
      expect(await cancelOrder(actor, { number: p.number, reason: "Mistake", notReturnable: [] })).toEqual({
        ok: false,
        error: "Only an Owner can cancel an order that took a payment or needs review.",
      });
    expect(ok(await getOrder(staff(), p.number)).order.can.cancel).toBe(false);
    expect(ok(await getOrder(owner(), p.number)).order.can.cancel).toBe(true);
    // What HitPay took (S$1.00) is left to refund, and the order stays in Needs review until it is recorded.
    expect(ok(await cancelOrder(owner(), { number: p.number, reason: "Refunding in HitPay", notReturnable: [] })).refundableCents).toBe(100);
    expect(await orderOf(p.number)).toMatchObject({
      status: "CANCELLED",
      needsReview: true,
      reviewReason: "Paid amount doesn't match the order total; Cancelled after payment: refund to record",
    });
  });

  test("a coral changed since the sale is left alone and listed as notSoldToThisOrder", async () => {
    const p = await paidOrder([coral(0), coral(1)]);
    // Someone moved coral 1 after the sale (restored and marked unavailable, say).
    await db.specimen.update({
      where: { id: f.corals[1]!.id },
      data: { status: "UNAVAILABLE", unavailableReason: "QUARANTINE", soldOrderItemId: null, soldChannel: null, soldAt: null },
    });
    ok(await cancelOrder(owner(), { number: p.number, reason: "Customer cancelled", notReturnable: [] }));
    expect(await coralRow(0)).toMatchObject({ status: "AVAILABLE" });
    expect(await coralRow(1)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "QUARANTINE" });
    const moves = await db.inventoryMovement.findMany({ where: { orderId: p.orderId, userId: f.owner.id } });
    expect(moves.map((m) => m.specimenId)).toEqual([f.corals[0]!.id]);
    const [a] = await audits("order.cancelled");
    expect(a!.after).toMatchObject({ returned: [f.corals[0]!.code], lost: [], notSoldToThisOrder: [f.corals[1]!.code] });
  });

  test("counted items already handed over can be kept off the shelf", async () => {
    const p = await paidOrder([coral(0), salt(3)]);
    for (const to of ["PREPARING", "READY_FOR_COLLECTION", "COLLECTED"] as const)
      ok(await advanceOrder(staff(), { number: p.number, to, emailCustomer: false }));
    expect(await saltRow()).toMatchObject({ onHand: 47 });
    expect(
      await cancelOrder(owner(), { number: p.number, reason: "x", notReturnable: [], keepOffShelf: ["not-a-line"], fulfilmentStatus: "COLLECTED" }),
    ).toEqual({
      ok: false,
      error: "That item isn't in this order.",
    });
    ok(
      await cancelOrder(owner(), {
        number: p.number,
        reason: "Collected, then disputed",
        notReturnable: [f.corals[0]!.code],
        keepOffShelf: [f.salt],
        fulfilmentStatus: "COLLECTED",
      }),
    );
    expect(await saltRow()).toMatchObject({ onHand: 47 });
    expect(await db.inventoryMovement.count({ where: { orderId: p.orderId, type: "RETURN" } })).toBe(0);
    const [a] = await audits("order.cancelled");
    expect(a!.after).toMatchObject({ stock: [], keptOffShelf: [{ item: "SKU-SALT", qty: 3 }], lost: [f.corals[0]!.code] });
    expect(await orderOf(p.number)).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED" });
    // Only for a paid order: an unpaid one holds no stock off the shelf.
    const u = await place([salt(1)]);
    expect(await cancelOrder(staff(), { number: u.number, reason: "x", notReturnable: [], keepOffShelf: [f.salt] })).toEqual({
      ok: false,
      error: "Only items from a paid order can be kept off the shelf.",
    });
  });

  test("a cancel racing an advance: one wins, the other is told the order changed or closed", async () => {
    for (let round = 0; round < 3; round++) {
      await db.inventoryItem.update({ where: { id: f.saltItem }, data: { onHand: 50 } });
      const p = await paidOrder([salt(1)]);
      const [cancel, advance] = await Promise.all([
        cancelOrder(owner(), { number: p.number, reason: "Race", notReturnable: [], fulfilmentStatus: "UNFULFILLED" }),
        advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }),
      ]);
      expect([cancel.ok, advance.ok].filter(Boolean)).toHaveLength(1);
      const o = await orderOf(p.number);
      if (cancel.ok) {
        expect(advance).toEqual({ ok: false, error: "This order is closed." });
        expect(o).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED" });
        expect((await saltRow()).onHand).toBe(50);
      } else {
        expect(cancel).toEqual({ ok: false, error: CHANGED });
        expect(o).toMatchObject({ status: "CONFIRMED", fulfilmentStatus: "PREPARING" });
        expect((await saltRow()).onHand).toBe(49);
      }
    }
    // Both orders, one after the other, so each branch is pinned whichever won the race above.
    const first = await paidOrder([salt(1)]);
    ok(await advanceOrder(staff(), { number: first.number, to: "PREPARING", emailCustomer: true }));
    expect(await cancelOrder(owner(), { number: first.number, reason: "Stale", notReturnable: [], fulfilmentStatus: "UNFULFILLED" })).toEqual({
      ok: false,
      error: CHANGED,
    });
    ok(await cancelOrder(owner(), { number: first.number, reason: "Fresh", notReturnable: [], fulfilmentStatus: "PREPARING" }));
    expect(await advanceOrder(staff(), { number: first.number, to: "READY_FOR_COLLECTION", emailCustomer: true })).toEqual({
      ok: false,
      error: "This order is closed.",
    });
  });

  test("the coral page names the cancel in its history", async () => {
    const p = await paidOrder([coral(0), coral(1)]);
    ok(await cancelOrder(owner(), { number: p.number, reason: "Customer cancelled", notReturnable: [f.corals[1]!.code] }));
    const back = ok(await getCoral(owner(), f.corals[0]!.code)).coral.history.map((h) => h.label);
    const lost = ok(await getCoral(owner(), f.corals[1]!.code)).coral.history.map((h) => h.label);
    expect(back).toContain(`Order ${p.number} cancelled: back on sale`);
    expect(lost).toContain(`Not returnable after order ${p.number} was cancelled: lost`);
  });
});

describe("the webhook after a refund", () => {
  test("a repeat of the same charge after a partial refund doesn't flag the order", async () => {
    const p = await paidOrder([coral(0), salt(1)]);
    ok(await recordRefund(owner(), { number: p.number, amountCents: 1_000, reference: "HP-1", note: "" }));
    // The same charge again, delivered without its payment id (so it isn't a duplicate of the stored event).
    await pay(p, { noPayment: true });
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "CONFIRMED", paymentStatus: "PARTIALLY_REFUNDED", needsReview: false });
    expect(await audits("order.review_flagged")).toHaveLength(0);

    // A refunded payment row stays refunded, with its payment id, when a genuine second charge arrives; that charge is flagged.
    ok(await recordRefund(owner(), { number: p.number, amountCents: p.totalCents - 1_000, reference: "HP-2", note: "" }));
    const before = (await orderOf(p.number)).payments[0]!;
    await pay(p);
    const o2 = await orderOf(p.number);
    expect(o2.payments).toHaveLength(1);
    expect(o2.payments[0]).toMatchObject({ status: "REFUNDED", refundedCents: p.totalCents, providerPaymentId: before.providerPaymentId });
    expect(o2).toMatchObject({ paymentStatus: "REFUNDED", needsReview: true, reviewReason: "Paid twice; one payment needs a refund" });
  });
});

describe("the list", () => {
  /** A bare order row for tab tests: no lines needed. `scheduled` is a Singapore day. */
  let seq = 20_000;
  async function bare(o: {
    status?: "PENDING_PAYMENT" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "EXPIRED";
    payment?: "UNPAID" | "PENDING" | "PAID" | "EXPIRED" | "REFUNDED" | "PARTIALLY_REFUNDED";
    fulfilment?: "UNFULFILLED" | "PREPARING" | "READY_FOR_COLLECTION" | "OUT_FOR_DELIVERY" | "COLLECTED" | "DELIVERED" | "CANCELLED";
    method?: "COLLECTION" | "DELIVERY";
    scheduled?: string;
    review?: boolean;
    createdAt?: Date;
    name?: string;
    total?: number;
  }) {
    const email = `c${seq}@example.com`;
    const customer = await db.customer.create({ data: { email, name: o.name ?? "Pat Lim" } });
    const number = `CF-${seq++}`;
    await db.order.create({
      data: {
        number,
        customerId: customer.id,
        contactEmail: email,
        contactName: o.name ?? "Pat Lim",
        status: o.status ?? "CONFIRMED",
        paymentStatus: o.payment ?? "PAID",
        fulfilmentStatus: o.fulfilment ?? "UNFULFILLED",
        fulfilmentMethod: o.method ?? "COLLECTION",
        scheduledDate: o.scheduled ? new Date(`${o.scheduled}T00:00:00Z`) : null,
        subtotalCents: o.total ?? 5_000,
        totalCents: o.total ?? 5_000,
        needsReview: o.review ?? false,
        ...(o.createdAt ? { createdAt: o.createdAt } : {}),
      },
    });
    return number;
  }

  // 00:30 on 2 Dec in Singapore is still 1 Dec in UTC.
  const NOW = new Date("2026-12-01T16:30:00Z");
  const numbers = async (tab: OrderQuery["tab"], q: Partial<OrderQuery> = {}) =>
    ok(await listOrders(staff(), { tab, ...q }, { now: NOW })).orders.map((o) => o.number);

  test("tabs show the right orders on Singapore days", async () => {
    const todayCollect = await bare({ scheduled: "2026-12-02" });
    const todayPreparing = await bare({ scheduled: "2026-12-02", fulfilment: "READY_FOR_COLLECTION" });
    const utcToday = await bare({ scheduled: "2026-12-01" }); // yesterday in Singapore
    const collected = await bare({ scheduled: "2026-12-02", status: "COMPLETED", fulfilment: "COLLECTED" });
    const cancelled = await bare({ scheduled: "2026-12-02", status: "CANCELLED", fulfilment: "CANCELLED" });
    const todayDeliver = await bare({ scheduled: "2026-12-02", method: "DELIVERY", fulfilment: "OUT_FOR_DELIVERY" });
    const delivered = await bare({ scheduled: "2026-12-02", method: "DELIVERY", status: "COMPLETED", fulfilment: "DELIVERED" });
    const awaiting = await bare({ status: "PENDING_PAYMENT", payment: "PENDING", scheduled: "2026-12-02" });
    const expired = await bare({ status: "EXPIRED", payment: "EXPIRED" });
    const lateGone = await bare({ status: "EXPIRED", payment: "PAID", review: true });
    const flagged = await bare({ scheduled: "2026-12-05", review: true });
    const partly = await bare({ scheduled: "2026-12-06", payment: "PARTIALLY_REFUNDED" });

    expect(new Set(await numbers("fulfil"))).toEqual(new Set([todayCollect, todayPreparing, utcToday, todayDeliver, flagged, partly]));
    expect(new Set(await numbers("collections-today"))).toEqual(new Set([todayCollect, todayPreparing]));
    expect(await numbers("deliveries-today")).toEqual([todayDeliver]);
    expect(await numbers("awaiting-payment")).toEqual([awaiting]);
    expect(new Set(await numbers("review"))).toEqual(new Set([lateGone, flagged]));
    expect(await numbers("all")).toHaveLength(12);
    // Finished, cancelled and expired orders are in All only.
    for (const tab of ["fulfil", "collections-today", "deliveries-today", "awaiting-payment"] as const)
      for (const n of [collected, cancelled, delivered, expired]) expect(await numbers(tab), `${n} in ${tab}`).not.toContain(n);

    // To fulfil runs soonest first; All runs newest first.
    expect((await numbers("fulfil")).at(0)).toBe(utcToday);
    expect((await numbers("all")).at(0)).toBe(partly);

    // The counts for every tab come with the list.
    const r = ok(await listOrders(staff(), { tab: "all" }, { now: NOW }));
    expect(r.counts).toEqual({ fulfil: 6, "collections-today": 2, "deliveries-today": 1, "pre-orders": 0, "awaiting-payment": 1, review: 2, all: 12 });
    // Just after midnight UTC on 2 Dec it is 08:xx in Singapore: still 2 Dec.
    expect(new Set(ok(await listOrders(staff(), { tab: "collections-today" }, { now: new Date("2026-12-02T01:00:00Z") })).orders.map((o) => o.number))).toEqual(
      new Set([todayCollect, todayPreparing]),
    );
  });

  test("filters, search and the Staff view of contact details", async () => {
    const a = await bare({ name: "Alice Wong", total: 12_000, createdAt: new Date("2026-11-30T17:00:00Z") }); // 1 Dec SGT
    const b = await bare({ name: "Bob Tan", total: 3_000, createdAt: new Date("2026-11-30T15:00:00Z"), method: "DELIVERY" }); // 30 Nov SGT
    expect(await numbers("all", { q: "alice" })).toEqual([a]);
    expect(await numbers("all", { q: b.slice(-5) })).toEqual([b]);
    expect(await numbers("all", { total: { from: 10_000 } })).toEqual([a]);
    expect(await numbers("all", { method: ["DELIVERY"] })).toEqual([b]);
    const day = await import("@/modules/shared/table-query");
    expect(await numbers("all", { placed: day.parseDayRange("2026-12-01~2026-12-01") })).toEqual([a]);
    expect(await numbers("all", { sort: { key: "total", dir: "asc" } })).toEqual([b, a]);

    // Staff see name and phone, not the email (Deliverable 6 §10); the Owner sees all.
    const staffRow = ok(await listOrders(staff(), { tab: "all" }, { now: NOW })).orders[0]!;
    expect(staffRow.email).toBeNull();
    expect(ok(await listOrders(owner(), { tab: "all" }, { now: NOW })).orders[0]!.email).toMatch(/@example\.com$/);
    expect(await numbers("all", { q: "@example.com" })).toEqual([]);
  });

  test("export matches the list", async () => {
    const p = await paidOrder([coral(0), salt(2)]);
    await bare({ name: "Bob Tan", total: 3_000 });
    await bare({ name: "Cara Ng", total: 9_000, status: "PENDING_PAYMENT", payment: "UNPAID" });
    await bare({ name: "Dan =SUM(A1)", total: 7_000 });
    for (const q of [{ tab: "all" }, { tab: "fulfil", sort: { key: "total", dir: "desc" } }, { tab: "all", q: "tan" }] as OrderQuery[]) {
      const listed = ok(await listOrders(owner(), q));
      const r = ok(await exportOrders(owner(), q));
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(r.file as unknown as ArrayBuffer);
      const ws = wb.worksheets[0]!;
      const sheetNumbers: string[] = [];
      for (let i = 2; i <= ws.rowCount; i++) sheetNumbers.push(String(ws.getRow(i).getCell(1).value));
      expect(sheetNumbers, JSON.stringify(q)).toEqual(listed.orders.map((o) => o.number));
      expect(r.rows).toBe(listed.orders.length);
    }
    const r = ok(await exportOrders(owner(), { tab: "all" }));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.file as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    const headers = (ws.getRow(1).values as unknown[]).slice(1);
    const rowOf = (n: string) => {
      for (let i = 2; i <= ws.rowCount; i++) if (ws.getRow(i).getCell(1).value === n) return ws.getRow(i);
      throw new Error(n);
    };
    const cell = (n: string, h: string) => rowOf(n).getCell(headers.indexOf(h) + 1).value;
    expect(cell(p.number, "Total")).toBe(p.totalCents / 100);
    expect(cell(p.number, "Payment")).toBe("Paid");
    expect(cell(p.number, "Fulfilment")).toBe("Unfulfilled");
    expect(cell(p.number, "Items")).toBe(3);
    // Text is never a formula.
    const dan = (await db.order.findFirstOrThrow({ where: { contactName: "Dan =SUM(A1)" } })).number;
    expect(cell(dan, "Customer")).toBe("Dan =SUM(A1)");
    expect(r.filename).toMatch(/^coral-fanatics-orders-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect((await audits("order.exported")).length).toBe(4);
  });

  test("only the Owner's export carries customer contact details, and the audit row holds no search text", async () => {
    await bare({ name: "Bob Tan", total: 3_000 });
    const headersOf = async (actor: ReturnType<typeof owner>) => {
      const r = ok(await exportOrders(actor, { tab: "all", q: "Bob Tan" }, { now: NOW }));
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(r.file as unknown as ArrayBuffer);
      const ws = wb.worksheets[0]!;
      const about = wb.getWorksheet("About this export")!;
      const aboutText = JSON.stringify(about.getSheetValues());
      return { r, ws, headers: (ws.getRow(1).values as unknown[]).slice(1), aboutText, values: JSON.stringify(ws.getSheetValues()) };
    };
    for (const actor of [staff(), dev()]) {
      const { headers, values } = await headersOf(actor);
      expect(headers).not.toContain("Customer");
      expect(headers).not.toContain("Email");
      expect(headers).not.toContain("Phone");
      expect(headers).toContain("Order");
      expect(headers).toContain("Total");
      expect(values).not.toContain("Bob Tan");
    }
    const o = await headersOf(owner());
    expect(o.headers.slice(2, 5)).toEqual(["Customer", "Email", "Phone"]);
    expect(o.values).toContain("Bob Tan");
    // The header and the filename use the given clock: 00:30 on 2 Dec in Singapore.
    expect(o.r.filename).toBe("coral-fanatics-orders-2026-12-02.xlsx");
    expect(o.aboutText).toContain("2 Dec 2026");
    // The audit row names the filters used, never the search words (they can be a customer's name or phone).
    const rows = await audits("order.exported");
    expect(rows).toHaveLength(3);
    for (const a of rows) {
      expect(JSON.stringify(a.after)).not.toContain("Bob");
      expect(a.after).toMatchObject({ tab: "all", filters: ["q"] });
    }
  });

  test("the list pages its rows; the export holds every page, up to its limit", async () => {
    const made = [];
    for (let i = 0; i < 5; i++) made.push(await bare({ createdAt: new Date(Date.UTC(2026, 10, 20 + i)) }));
    const newestFirst = [...made].reverse();
    const page = async (skip: number, take: number) => ok(await listOrders(staff(), { tab: "all" }, { now: NOW, skip, take }));
    expect((await page(0, 2)).orders.map((o) => o.number)).toEqual(newestFirst.slice(0, 2));
    expect((await page(2, 2)).orders.map((o) => o.number)).toEqual(newestFirst.slice(2, 4));
    expect((await page(4, 2)).orders.map((o) => o.number)).toEqual(newestFirst.slice(4));
    // The counts cover the whole tab, whichever page is shown.
    expect((await page(2, 2)).counts.all).toBe(5);

    const all = ok(await exportOrders(owner(), { tab: "all" }, { now: NOW, limit: 5 }));
    expect(all.rows).toBe(5);
    expect(await exportOrders(owner(), { tab: "all" }, { now: NOW, limit: 4 })).toEqual({
      ok: false,
      error: "This export would hold more than 4 orders. Narrow the filters (a date range, say) and try again.",
    });
    // A narrower filter fits again.
    expect(ok(await exportOrders(owner(), { tab: "all", placed: { from: new Date("2026-11-22T00:00:00+08:00") } }, { now: NOW, limit: 4 })).rows).toBe(3);
  });

  test("Staff see a delivery's address (they deliver it) but not the email; the Owner sees both", async () => {
    const p = await paidOrder([salt(1)], "DELIVERY");
    const s = ok(await getOrder(staff(), p.number)).order;
    expect(s.delivery).toMatchObject({ recipient: "Sam Tan", postalCode: "018956", street: "10 Bayfront Avenue" });
    expect(s.customer.email).toBeNull();
    expect(JSON.stringify(s)).not.toContain("shopper@example.com");
    expect(s).not.toHaveProperty("addressHidden");
    const o = ok(await getOrder(owner(), p.number)).order;
    expect(o.delivery).toMatchObject({ postalCode: "018956", street: "10 Bayfront Avenue" });
    expect(o.customer.email).toBe("shopper@example.com");
    // The counted line carries its size id, which the cancel dialog's "Keep off the shelf" sends.
    expect(o.items[0]).toMatchObject({ code: null, variantId: f.salt, quantity: 1 });
    const c = ok(await getOrder(owner(), (await paidOrder([coral(1)])).number)).order;
    expect(c.delivery).toBeNull();
    expect(c.items[0]).toMatchObject({ code: f.corals[1]!.code, variantId: null });
  });

  test("getOrder shows the detail and what the viewer may do", async () => {
    const p = await paidOrder([coral(0), salt(2)]);
    ok(await advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }));
    const s = ok(await getOrder(staff(), p.number)).order;
    expect(s).toMatchObject({
      number: p.number,
      paymentStatus: "PAID",
      fulfilmentStatus: "PREPARING",
      nextStep: "READY_FOR_COLLECTION",
      customer: { name: "Sam Tan", email: null, phone: expect.any(String) },
      can: { advance: true, cancel: false, refund: false, resolveReview: false },
      refundableCents: p.totalCents,
    });
    expect(s.items.map((i) => [i.code, i.quantity])).toEqual([
      [f.corals[0]!.code, 1],
      [null, 2],
    ]);
    expect(s.timeline.at(-1)).toMatchObject({ field: "FULFILMENT", to: "PREPARING", by: "Sam Staff" });
    const o = ok(await getOrder(owner(), p.number)).order;
    expect(o).toMatchObject({ customer: { email: "shopper@example.com" }, can: { advance: true, cancel: true, refund: true } });
    expect(await getOrder(staff(), "CF-99999")).toEqual({ ok: false, error: "That order doesn't exist." });
  });
});

describe("the outbox", () => {
  test("emails to anonymised customers are skipped", async () => {
    // The shop's emails go to a deliverable address (the placeholder shop email isn't one).
    await db.setting.create({ data: { key: "notifications", value: { recipients: ["orders@shop.example"] } } });
    const p = await paidOrder([salt(1)]);
    const other = await paidOrder([salt(1)]);
    ok(await advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }));
    ok(await advanceOrder(staff(), { number: p.number, to: "READY_FOR_COLLECTION", emailCustomer: true }));
    const pending = await db.emailOutbox.findMany({ where: { payload: { path: ["number"], equals: p.number } } });
    expect(pending.length).toBe(3); // confirmation, owner's new order, ready for collection

    // The customer is anonymised before the worker runs.
    const order = await db.order.findUniqueOrThrow({ where: { number: p.number } });
    await db.customer.update({ where: { id: order.customerId }, data: { anonymisedAt: new Date() } });
    // The other order shares the customer: anonymising covers every order of theirs.
    const otherOrder = await db.order.findUniqueOrThrow({ where: { number: other.number } });
    expect(otherOrder.customerId).toBe(order.customerId);

    const sent: EmailMessage[] = [];
    const transport: EmailTransport = {
      async send(m) {
        sent.push(m);
      },
    };
    const unrelated = await db.customer.create({ data: { email: "kim@example.com", name: "Kim" } });
    await db.order.create({
      data: {
        number: "CF-30001",
        customerId: unrelated.id,
        contactEmail: unrelated.email,
        contactName: "Kim",
        fulfilmentMethod: "COLLECTION",
        subtotalCents: 100,
        totalCents: 100,
      },
    });
    const keep = await db.emailOutbox.create({
      data: { to: "kim@example.com", template: ORDER_CONFIRMATION_TEMPLATE, payload: { ...(pending[0]!.payload as object), number: "CF-30001" } },
    });
    const run = await sendDueEmails(new Date(Date.now() + 1000), transport);
    // The customer's emails (two confirmations, one "ready") are skipped; the Owner's two new-order emails still go to
    // the shop, without the customer's details (Task 5).
    expect(run).toEqual({ sent: 3, failed: 0, retrying: 0, cancelled: 3 });
    const owners = await db.emailOutbox.findMany({ where: { template: "order-new-owner" }, orderBy: { createdAt: "asc" } });
    expect(sent.map((m) => m.id).sort()).toEqual([keep.id, ...owners.map((o) => o.id)].sort());
    for (const m of sent.filter((x) => x.id !== keep.id)) {
      expect(m.to).toBe("orders@shop.example");
      for (const personal of ["Sam Tan", "shopper@example.com", "8123", "4567"]) {
        expect(m.html, personal).not.toContain(personal);
        expect(m.text, personal).not.toContain(personal);
      }
      expect(m.text).toContain("Anonymised customer");
      expect(m.text).toContain("Reef Salt"); // the items and amounts stay
    }
    for (const row of owners) {
      expect(row.status).toBe("SENT");
      expect(JSON.stringify(row.payload)).not.toContain("Sam Tan");
      expect(JSON.stringify(row.payload)).not.toContain("shopper@example.com");
    }
    const skipped = await db.emailOutbox.findMany({ where: { status: "CANCELLED" } });
    expect(skipped).toHaveLength(3);
    for (const row of skipped) {
      expect(row.template).not.toBe("order-new-owner");
      expect(row.lastError).toBe("Customer anonymised; not sent");
      // Nothing personal is left in a row that will never be sent.
      expect(row.to).toBe("anonymised");
      expect(Object.keys(row.payload as object)).toEqual(["number"]);
    }
  });
});

// ── Phase 6 final review fixes ──

const REFUND_OWED = "Cancelled after payment: refund to record";
const PAID_TWICE = "Paid twice; one payment needs a refund";
const SAY_WHAT_COMES_BACK = "This order has left the shop. Refresh the page and choose which items come back before closing it.";

/** A second HitPay payment request for an order (a Try again, say), as the shop records it: open, for the order total. */
async function secondRequest(p: Placed, id = `req_second_${randomUUID().slice(0, 8)}`) {
  await db.payment.create({ data: { orderId: p.orderId, providerPaymentRequestId: id, amountCents: p.totalCents, currency: "SGD", status: "PENDING" } });
  return { ...p, requestId: id };
}

/** The customer's cancelled email for an order, rendered as the worker would. */
async function cancelledText(number: string) {
  const row = (await emails("order-cancelled")).find((m) => (m.payload as { number: string }).number === number)!;
  return renderEmail("order-cancelled", row.payload as unknown as OrderEmailPayload, DEFAULT_STORE_DETAILS).text;
}

const fakeRequests = async () => ((await (await fetch(server.url + "/test/requests")).json()) as { requests: { method: string; path: string }[] }).requests;

describe("Refunded in HitPay on a sold order (I1)", () => {
  test("refunded on a completed order never puts a handed-over coral back on sale", async () => {
    const p = await paidOrder([coral(0), salt(2)]);
    for (const to of ["PREPARING", "READY_FOR_COLLECTION", "COLLECTED"] as const)
      ok(await advanceOrder(staff(), { number: p.number, to, emailCustomer: false }));
    // A second charge arrives after the customer collected the order: flagged "paid twice".
    await pay(p);
    expect(await orderOf(p.number)).toMatchObject({ status: "COMPLETED", fulfilmentStatus: "COLLECTED", needsReview: true, reviewReason: PAID_TWICE });
    const onHand = (await saltRow()).onHand;

    // Without saying what comes back (an old screen, or a hand-made request), nothing is refunded and nothing moves.
    expect(await resolveReview(owner(), { number: p.number, outcome: "refunded", note: "Refunded all" })).toEqual({ ok: false, error: SAY_WHAT_COMES_BACK });
    // A screen that showed an earlier step is told the order changed.
    expect(
      await resolveReview(owner(), {
        number: p.number,
        outcome: "refunded",
        note: "Refunded all",
        notReturnable: [],
        keepOffShelf: [],
        fulfilmentStatus: "PREPARING",
      }),
    ).toEqual({ ok: false, error: CHANGED });
    expect(await coralRow(0)).toMatchObject({ status: "SOLD" });
    expect(await audits("order.refund_recorded")).toHaveLength(0);

    // The review panel's choices, pre-ticked as handed over: the coral is lost, the salt stays off the shelf.
    ok(
      await resolveReview(owner(), {
        number: p.number,
        outcome: "refunded",
        note: "Disputed after collection; refunded in HitPay",
        reference: "HP-55",
        notReturnable: [f.corals[0]!.code],
        keepOffShelf: [f.salt],
        fulfilmentStatus: "COLLECTED",
      }),
    );
    expect(await coralRow(0)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "LOST", soldOrderItemId: null });
    expect((await saltRow()).onHand).toBe(onHand);
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED", paymentStatus: "REFUNDED", needsReview: false });
    // Everything paid was refunded first, so the customer is told it was refunded, and no refund is left owed.
    expect(await cancelledText(p.number)).toContain(`We've refunded ${fmt(p.totalCents)}.`);
    expect(await cancelledText(p.number)).not.toContain("We'll refund");
    expect(o.reviewReason).not.toContain(REFUND_OWED);

    // On its way counts as left the shop too.
    const d = await paidOrder([coral(1)], "DELIVERY");
    for (const to of ["PREPARING", "OUT_FOR_DELIVERY"] as const) ok(await advanceOrder(staff(), { number: d.number, to, emailCustomer: false }));
    await db.order.update({ where: { id: d.orderId }, data: { needsReview: true, reviewReason: PAID_TWICE } });
    expect(await resolveReview(owner(), { number: d.number, outcome: "refunded", note: "x" })).toEqual({ ok: false, error: SAY_WHAT_COMES_BACK });
    // The van came back with it: the Owner unticks it, and it goes back on sale.
    ok(
      await resolveReview(owner(), {
        number: d.number,
        outcome: "refunded",
        note: "Came back",
        notReturnable: [],
        keepOffShelf: [],
        fulfilmentStatus: "OUT_FOR_DELIVERY",
      }),
    );
    expect(await coralRow(1)).toMatchObject({ status: "AVAILABLE" });
  });

  test("refunded the extra payment refunds only the duplicate and keeps the order", async () => {
    const p = await paidOrder([coral(0), salt(2)]);
    // The shopper paid again on a second payment request.
    await pay(await secondRequest(p));
    expect(await orderOf(p.number)).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID", needsReview: true, reviewReason: PAID_TWICE });
    const detail = ok(await getOrder(owner(), p.number)).order;
    expect(detail).toMatchObject({ paidCents: 2 * p.totalCents, refundableCents: 2 * p.totalCents, extraCents: p.totalCents });
    const onHand = (await saltRow()).onHand;

    ok(
      await resolveReview(owner(), {
        number: p.number,
        outcome: "refundedExtra",
        note: "Refunded the second charge",
        reference: "HP-2X",
        fulfilmentStatus: "UNFULFILLED",
      }),
    );
    const o = await orderOf(p.number);
    // The order and its stock are untouched; only the second payment is refunded.
    expect(o).toMatchObject({ status: "CONFIRMED", fulfilmentStatus: "UNFULFILLED", paymentStatus: "PARTIALLY_REFUNDED", needsReview: false });
    const byCreated = [...o.payments].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    expect(byCreated.map((x) => [x.status, x.refundedCents])).toEqual([
      ["COMPLETED", 0],
      ["REFUNDED", p.totalCents],
    ]);
    expect(await coralRow(0)).toMatchObject({ status: "SOLD", soldChannel: "ONLINE" });
    expect((await saltRow()).onHand).toBe(onHand);
    expect(await db.inventoryMovement.count({ where: { orderId: p.orderId, type: { in: ["RETURN", "REVERSAL", "LIVESTOCK_LOSS"] } } })).toBe(0);
    expect(await emails("order-cancelled")).toHaveLength(0);
    expect((await audits("order.refund_recorded")).map((a) => a.after)).toEqual([expect.objectContaining({ amountCents: p.totalCents, reference: "HP-2X" })]);
    expect((await audits("order.review_resolved")).map((a) => (a.after as { outcome: string }).outcome)).toEqual(["refundedExtra"]);
    expect(o.history.at(-1)!.note).toContain("Review resolved: refunded the extra payment.");
    expect(ok(await getOrder(owner(), p.number)).order).toMatchObject({ refundableCents: p.totalCents, extraCents: 0 });
    // It can be prepared now.
    ok(await advanceOrder(staff(), { number: p.number, to: "PREPARING", emailCustomer: true }));

    // Flagged again with nothing extra left: refused, nothing recorded.
    await db.order.update({ where: { id: p.orderId }, data: { needsReview: true } });
    expect(await resolveReview(owner(), { number: p.number, outcome: "refundedExtra", note: "again" })).toEqual({
      ok: false,
      error: "Nothing was paid over the order total, or it has been refunded already.",
    });
    expect(await audits("order.refund_recorded")).toHaveLength(1);
    // Only for an order that was supplied: a late payment whose items had gone is refunded in full instead.
    const late = await place([coral(1)]);
    await releaseOrder(late.number, "Hold expired", { type: "SYSTEM" });
    await db.specimen.update({ where: { id: f.corals[1]!.id }, data: { status: "SOLD", soldChannel: "IN_STORE", soldAt: new Date() } });
    await pay(late);
    expect(await resolveReview(owner(), { number: late.number, outcome: "refundedExtra", note: "x" })).toEqual({
      ok: false,
      error: "This order wasn't supplied, so everything paid goes back. Use Refunded in HitPay.",
    });
  });
});

describe("refund owed after a paid cancel (I2, I3)", () => {
  test("a paid cancel with money left is flagged until the refund is recorded, and the email says what is still to come", async () => {
    const p = await paidOrder([coral(0), salt(2)]);
    ok(await recordRefund(owner(), { number: p.number, amountCents: 1_000, reference: "HP-1", note: "Damaged bag" }));
    ok(await cancelOrder(owner(), { number: p.number, reason: "Customer changed their mind", notReturnable: [] }));
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "CANCELLED", paymentStatus: "PARTIALLY_REFUNDED", needsReview: true, reviewReason: REFUND_OWED });
    expect((await audits("order.cancelled"))[0]!.after).toMatchObject({ refundOwedCents: p.totalCents - 1_000 });
    // The email: what was refunded, and the rest still to come.
    expect((await emails("order-cancelled"))[0]!.payload).toMatchObject({ paidCents: p.totalCents, refundableCents: p.totalCents - 1_000 });
    const text = await cancelledText(p.number);
    expect(text).toContain(`We've refunded ${fmt(1_000)}. We'll refund the remaining ${fmt(p.totalCents - 1_000)}.`);

    // It shows in Needs review and on the Overview.
    expect(ok(await listOrders(owner(), { tab: "review" })).orders.map((x) => x.number)).toEqual([p.number]);
    expect(ok(await needsAttention(owner())).needsReview).toBe(1);
    // Anonymise waits for the refund.
    expect(await anonymiseCustomer(owner(), { id: o.customerId, email: "shopper@example.com" })).toEqual({
      ok: false,
      error: "Wait until open orders are finished or cancelled.",
    });

    // "Refunded in HitPay" on the cancelled order refunds what is left, clears the flag and touches no stock.
    const stock = await saltRow();
    const moves = await db.inventoryMovement.count();
    const coralNow = await coralRow(0);
    ok(await resolveReview(owner(), { number: p.number, outcome: "refunded", note: "Refunded the rest", reference: "HP-2" }));
    expect(await orderOf(p.number)).toMatchObject({ status: "CANCELLED", paymentStatus: "REFUNDED", needsReview: false });
    expect(await saltRow()).toMatchObject({ onHand: stock.onHand, reserved: stock.reserved });
    expect(await coralRow(0)).toMatchObject({ status: coralNow.status });
    expect(await db.inventoryMovement.count()).toBe(moves);
    expect((await audits("order.refund_recorded")).at(-1)!.after).toMatchObject({ amountCents: p.totalCents - 1_000, reference: "HP-2" });
    expect(ok(await needsAttention(owner())).needsReview).toBe(0);
    ok(await anonymiseCustomer(owner(), { id: o.customerId, email: "shopper@example.com" }));
  });

  test("recording the last of an owed refund clears the flag; a cancel with nothing left to refund isn't flagged", async () => {
    const p = await paidOrder([salt(1)]);
    ok(await cancelOrder(owner(), { number: p.number, reason: "Out of stock after all", notReturnable: [] }));
    expect(await orderOf(p.number)).toMatchObject({ needsReview: true, reviewReason: REFUND_OWED });
    expect(await cancelledText(p.number)).toContain(`We'll refund the ${fmt(p.totalCents)} you paid.`);
    ok(await recordRefund(owner(), { number: p.number, amountCents: 500, reference: "", note: "" }));
    expect(await orderOf(p.number)).toMatchObject({ needsReview: true }); // some still owed
    ok(await recordRefund(owner(), { number: p.number, amountCents: p.totalCents - 500, reference: "", note: "" }));
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ paymentStatus: "REFUNDED", needsReview: false });
    expect(o.history.at(-1)!.note).toContain("Review resolved: refunded in HitPay. Refund recorded.");

    // Refunded in full first, then cancelled: nothing owed, no flag, and the email says it was refunded.
    const q = await paidOrder([salt(1)]);
    ok(await recordRefund(owner(), { number: q.number, amountCents: q.totalCents, reference: "", note: "" }));
    ok(await cancelOrder(owner(), { number: q.number, reason: "Refunded first", notReturnable: [] }));
    expect(await orderOf(q.number)).toMatchObject({ status: "CANCELLED", needsReview: false });
    expect(await cancelledText(q.number)).toContain(`We've refunded ${fmt(q.totalCents)}.`);
    // An unpaid cancel says nothing about refunds.
    const u = await place([salt(1)]);
    ok(await cancelOrder(staff(), { number: u.number, reason: "Shopper phoned" }));
    expect(await cancelledText(u.number)).toContain("It wasn't paid, so nothing was charged.");
    expect(await cancelledText(u.number)).not.toMatch(/refund/i);
    expect(await orderOf(u.number)).toMatchObject({ needsReview: false });
  });
});

describe("refund owed after a review that was already resolved (re-review)", () => {
  test("a cancel after a resolved paid-twice flags only the refund owed, and recording it clears the flag", async () => {
    const p = await paidOrder([salt(1)]);
    await pay(await secondRequest(p));
    expect(await orderOf(p.number)).toMatchObject({ needsReview: true, reviewReason: PAID_TWICE });
    ok(await resolveReview(owner(), { number: p.number, outcome: "refundedExtra", note: "Refunded the second charge" }));
    expect(await orderOf(p.number)).toMatchObject({ needsReview: false });

    ok(await cancelOrder(owner(), { number: p.number, reason: "Customer cancelled", notReturnable: [] }));
    // The old, settled "paid twice" isn't shown again as if a payment were still owed.
    expect(await orderOf(p.number)).toMatchObject({ status: "CANCELLED", needsReview: true, reviewReason: REFUND_OWED });
    ok(await recordRefund(owner(), { number: p.number, amountCents: p.totalCents, reference: "HP-3", note: "" }));
    expect(await orderOf(p.number)).toMatchObject({ paymentStatus: "REFUNDED", needsReview: false });
  });
});

describe("cancelling an order that has left the shop (re-review)", () => {
  test("a cancel without saying what comes back is refused once the order is out for delivery, collected or delivered", async () => {
    const p = await paidOrder([coral(0), salt(1)], "DELIVERY");
    for (const to of ["PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const) ok(await advanceOrder(staff(), { number: p.number, to, emailCustomer: false }));
    const onHand = (await saltRow()).onHand;
    // A bare call (no choices, no step): refused, nothing moves.
    expect(await cancelOrder(owner(), { number: p.number, reason: "Disputed" })).toEqual({ ok: false, error: SAY_WHAT_COMES_BACK });
    expect(await cancelOrder(owner(), { number: p.number, reason: "Disputed", notReturnable: [], keepOffShelf: [] })).toEqual({
      ok: false,
      error: SAY_WHAT_COMES_BACK,
    });
    expect(await coralRow(0)).toMatchObject({ status: "SOLD" });
    expect((await saltRow()).onHand).toBe(onHand);
    expect(await orderOf(p.number)).toMatchObject({ status: "COMPLETED", fulfilmentStatus: "DELIVERED" });
    // With the dialog's choices it goes through.
    ok(
      await cancelOrder(owner(), {
        number: p.number,
        reason: "Disputed",
        notReturnable: [f.corals[0]!.code],
        keepOffShelf: [f.salt],
        fulfilmentStatus: "DELIVERED",
      }),
    );
    expect(await coralRow(0)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "LOST" });
    expect((await saltRow()).onHand).toBe(onHand);
  });
});

describe("payments that took money while the order awaits payment (M3, M2)", () => {
  test("a manual refund is refused while the order awaits payment, and a correct payment later still sells it", async () => {
    const p = await place([coral(0), salt(1)]);
    await pay(p, { amount: "1.00" });
    expect(await orderOf(p.number)).toMatchObject({ status: "PENDING_PAYMENT", needsReview: true });
    // HitPay's own amount is kept beside the amount asked for.
    expect((await orderOf(p.number)).payments[0]).toMatchObject({ status: "COMPLETED", amountCents: p.totalCents, takenCents: 100 });
    expect(await recordRefund(owner(), { number: p.number, amountCents: 100, reference: "", note: "" })).toEqual({
      ok: false,
      error: "This order hasn't been paid yet. Use Needs review once the payment is sorted out.",
    });
    expect(ok(await getOrder(owner(), p.number)).order).toMatchObject({ paidCents: 100, refundableCents: 100, can: { refund: false } });

    // The right amount on a second request: the order is sold, not taken for a repeat.
    await pay(await secondRequest(p));
    const o = await orderOf(p.number);
    expect(o).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID", needsReview: true, reviewReason: "Paid amount doesn't match the order total" });
    expect(await coralRow(0)).toMatchObject({ status: "SOLD", soldChannel: "ONLINE" });
    expect(ok(await getOrder(owner(), p.number)).order).toMatchObject({ paidCents: p.totalCents + 100, extraCents: 100 });

    // Refunding the extra gives back the S$1.00 payment, not part of the right one.
    ok(await resolveReview(owner(), { number: p.number, outcome: "refundedExtra", note: "Refunded the S$1 payment" }));
    const after = await orderOf(p.number);
    expect(after.payments.map((x) => [x.takenCents, x.status, x.refundedCents]).sort()).toEqual(
      [
        [100, "REFUNDED", 100],
        [p.totalCents, "COMPLETED", 0],
      ].sort(),
    );
    expect(after).toMatchObject({ status: "CONFIRMED", paymentStatus: "PARTIALLY_REFUNDED", needsReview: false });
  });
});

describe("staff cancelling an unpaid order (M4)", () => {
  test("its HitPay page is closed, and a payment that still arrives is refund needed, never a sale", async () => {
    const p = await place([coral(0), salt(1)]);
    ok(await cancelOrder(staff(), { number: p.number, reason: "Shopper phoned to cancel" }));
    // The release happened, then the open request was closed at (the fake) HitPay.
    expect((await fakeRequests()).filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([`/v1/payment-requests/${p.requestId}`]);
    expect(await coralRow(0)).toMatchObject({ status: "AVAILABLE" });

    // A payment that was already under way still arrives.
    await pay(p);
    const o = await orderOf(p.number);
    expect(o).toMatchObject({
      status: "CANCELLED",
      fulfilmentStatus: "CANCELLED",
      paymentStatus: "PAID",
      needsReview: true,
      reviewReason: "Paid after the order was cancelled; refund needed",
    });
    // Never re-confirmed: nothing sold, no confirmation; the customer is told it will be refunded.
    expect(await coralRow(0)).toMatchObject({ status: "AVAILABLE" });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 0 });
    expect(await emails(ORDER_CONFIRMATION_TEMPLATE)).toHaveLength(0);
    const late = await emails("order-paid-late");
    expect(late).toHaveLength(1);
    expect(late[0]!.payload).toMatchObject({ lateBecause: "cancelled" });
    // Refunded in HitPay settles it, with no stock change.
    ok(await resolveReview(owner(), { number: p.number, outcome: "refunded", note: "Refunded" }));
    expect(await orderOf(p.number)).toMatchObject({ status: "CANCELLED", paymentStatus: "REFUNDED", needsReview: false });
  });

  test("closing the HitPay page is best effort: a failure is logged without secrets and never blocks the cancel", async () => {
    const p = await place([coral(0)]);
    await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "down" }), headers: { "content-type": "application/json" } });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      ok(await cancelOrder(staff(), { number: p.number, reason: "Shopper phoned" }));
    } finally {
      await fetch(server.url + "/test/mode", { method: "POST", body: JSON.stringify({ mode: "ok" }), headers: { "content-type": "application/json" } });
    }
    const logged = JSON.stringify(error.mock.calls);
    error.mockRestore();
    expect(logged).toContain(`${p.number}: closing the HitPay request failed`);
    expect(logged).not.toContain(FAKE.apiKey);
    expect(logged).not.toContain("shopper@example.com");
    expect(await orderOf(p.number)).toMatchObject({ status: "CANCELLED", fulfilmentStatus: "CANCELLED" });
    expect(await coralRow(0)).toMatchObject({ status: "AVAILABLE" });
  });
});

/** Memberships (memberships design, "On the order"): the order's snapshot of the member code, on the order and the export. */
describe("member codes on orders", () => {
  async function member(code: string, ratePercent: number) {
    return db.membership.create({
      data: {
        code,
        name: "Tan Wei Ming",
        email: "wei.ming@example.com",
        phone: "+6591234567",
        ratePercent,
        startsOn: new Date("2026-01-01T00:00:00Z"),
        endsOn: new Date("2099-12-31T00:00:00Z"),
        codes: { create: { code } },
      },
    });
  }

  test("the order view carries the member code and links to the member", async () => {
    const m = await member("TAN88", 10);
    const p = await place([coral(), salt(2)], "COLLECTION", { memberCode: "TAN88" });
    await pay(p);
    const plain = await paidOrder([coral(1)]);
    for (const actor of [owner(), staff()]) {
      const o = ok(await getOrder(actor, p.number)).order;
      expect(o.member).toEqual({ id: m.id, code: "TAN88", ratePercent: 10 });
      expect(o).toMatchObject({ subtotalCents: 21_000, discountCents: 2_100, totalCents: 18_900 });
      expect(ok(await getOrder(actor, plain.number)).order.member).toBeNull();
    }
    // The snapshot, not the membership as it is now: a later rate change doesn't alter the old order.
    await db.membership.update({ where: { id: m.id }, data: { ratePercent: 20 } });
    expect(ok(await getOrder(owner(), p.number)).order.member).toEqual({ id: m.id, code: "TAN88", ratePercent: 10 });
  });

  test("the export has Discount and Member code", async () => {
    await member("TAN88", 10);
    const p = await place([coral(), salt(2)], "COLLECTION", { memberCode: "tan88" });
    await pay(p);
    const plain = await paidOrder([coral(1)]);
    for (const actor of [owner(), staff()]) {
      const r = ok(await exportOrders(actor, { tab: "all" }));
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(r.file as unknown as ArrayBuffer);
      const ws = wb.worksheets[0]!;
      const headers = (ws.getRow(1).values as unknown[]).slice(1);
      expect(headers.indexOf("Discount")).toBe(headers.indexOf("Total") + 1);
      expect(headers.indexOf("Member code")).toBe(headers.indexOf("Total") + 2);
      const cell = (n: string, h: string) => {
        for (let i = 2; i <= ws.rowCount; i++) if (ws.getRow(i).getCell(1).value === n) return ws.getRow(i).getCell(headers.indexOf(h) + 1).value;
        throw new Error(n);
      };
      expect(cell(p.number, "Total")).toBe(189);
      expect(cell(p.number, "Discount")).toBe(21);
      expect(cell(p.number, "Member code")).toBe("TAN88");
      expect(cell(plain.number, "Discount")).toBe(0);
      expect(cell(plain.number, "Member code")).toBeNull();
    }
  });
});
