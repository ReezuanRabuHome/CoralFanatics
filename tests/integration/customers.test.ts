import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { actorOf, call, createUser, db, enableTwoFactor, headersFor, resetData, signIn, totp, CHANGI_ROAD, CHANGI_HOURS } from "./helpers";

/**
 * Customers and the PDPA tools (Phase 6 Task 3) against the real test database: the list's totals, what Staff see,
 * the Owner's data export and anonymise. Orders come from the real placeOrder with the fake HitPay in this process and
 * are paid by the real webhook with signed bodies; nothing touches the network.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-customers";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-customers-tests";
  return { port, apiKey: process.env.HITPAY_API_KEY, salt: process.env.HITPAY_WEBHOOK_SALT };
});

// The server actions run outside Next here: the signed-in actor is given by the test, and revalidation is a no-op.
const ACTION = vi.hoisted(() => ({ actor: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/modules/auth/session", async (real) => ({ ...(await real<object>()), requireActor: async () => ACTION.actor }));

import { GET as exportRoute } from "@/app/api/customers/[id]/export/route";
import { store } from "@/config/placeholders";
import { anonymiseCustomerAction } from "@/modules/customers/actions";
import { ANONYMISED_NAME, anonymisedEmail, scrubHitPayPayload } from "@/modules/customers/anonymise";
import { checkoutDates } from "@/modules/checkout/rules";
import { orderFromAccessCookie, placeOrder, releaseOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { handleHitPayWebhook, processPaymentEvent } from "@/modules/payments/webhook";
import { addOrderNote, advanceOrder, cancelOrder, recordRefund } from "@/modules/orders/service";
import { anonymiseCustomer, getCustomer, listCustomers, OPEN_ORDERS_REFUSAL, updateCustomerNotes } from "@/modules/customers/service";
import { exportCustomerData, exportCustomers } from "@/modules/customers/export";
import type { CustomerQuery } from "@/modules/customers/query";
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

type U = Awaited<ReturnType<typeof createUser>>;
type Fixture = { corals: { id: string; code: string }[]; salt: string; owner: U; staff: U; dev: U };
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
  await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: v.id, onHand: 50 } });
  return {
    corals: made.map((c) => ({ id: c.id, code: c.code })),
    salt: v.id,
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

type Who = { email: string; name: string; phone: string };
const ANA: Who = { email: "ana.lim@example.com", name: "Ana Lim", phone: "8123 4567" };
const BEN: Who = { email: "ben.goh@example.com", name: "Ben Goh", phone: "9876 5432" };
/** Phones as checkout stores them. */
const ANA_PHONE = "+6581234567";
const BEN_PHONE = "+6598765432";

async function place(
  who: Who,
  lines: PlaceOrderInput["lines"],
  method: "COLLECTION" | "DELIVERY" = "COLLECTION",
  address?: { postalCode: string; street: string },
) {
  const r = await placeOrder(
    {
      lines,
      email: who.email,
      name: who.name,
      phone: who.phone,
      method,
      date: method === "COLLECTION" ? collectDay!.value : deliveryDay!.value,
      window: "12:00 – 16:00",
      livestockTermsAccepted: true,
      idempotencyKey: randomUUID(),
      ...(method === "DELIVERY" ? { address: address ?? { postalCode: "018956", street: "10 Bayfront Avenue" } } : {}),
      note: `Please call ${who.name} first`,
    },
    CTX,
  );
  if (!r.ok) throw new Error(r.error);
  const o = await db.order.findUniqueOrThrow({ where: { number: r.number }, include: { payments: true } });
  return {
    number: o.number,
    orderId: o.id,
    customerId: o.customerId,
    totalCents: o.totalCents,
    accessToken: r.accessToken,
    requestId: o.payments[0]!.providerPaymentRequestId,
    amount: `${Math.floor(o.totalCents / 100)}.${String(o.totalCents % 100).padStart(2, "0")}`,
  };
}
type Placed = Awaited<ReturnType<typeof place>>;

/** HitPay's body for an event, with the buyer's name, email and phone as HitPay sends them ("completed" carries the payment). */
function hitPayBody(p: Placed, who: Who, status = "completed") {
  return {
    id: p.requestId,
    name: who.name,
    email: who.email,
    phone: who.phone,
    amount: p.amount,
    currency: "SGD",
    status,
    reference_number: p.number,
    ...(status === "completed"
      ? {
          payments: [
            {
              id: `pay_${randomUUID().slice(0, 8)}`,
              status: "succeeded",
              buyer_name: who.name,
              buyer_email: who.email,
              buyer_phone: who.phone,
              amount: p.amount,
              currency: "SGD",
              payment_type: "paynow_online",
              fees: "0.65",
            },
          ],
        }
      : {}),
  };
}

/** HitPay's signed event (completed by default), delivered to the real webhook. */
async function pay(p: Placed, who: Who, status = "completed") {
  const raw = Buffer.from(JSON.stringify(hitPayBody(p, who, status)), "utf8");
  const headers = new Headers({ "hitpay-signature": createHmac("sha256", FAKE.salt).update(raw).digest("hex"), "hitpay-event-type": status });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect((await handleHitPayWebhook(raw, headers)).status).toBe(200);
  info.mockRestore();
  warn.mockRestore();
}

async function paidOrder(who: Who, lines: PlaceOrderInput["lines"], method?: "COLLECTION" | "DELIVERY") {
  const p = await place(who, lines, method);
  await pay(p, who);
  return p;
}

/** Collects a paid collection order (Preparing → Ready → Collected), so it is finished. */
async function finish(number: string) {
  for (const to of ["PREPARING", "READY_FOR_COLLECTION", "COLLECTED"] as const) ok(await advanceOrder(staff(), { number, to, emailCustomer: true }));
}

function ok<T extends object>(r: ({ ok: true } & T) | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error);
  return r;
}

const ALL: CustomerQuery = {};
const rowOf = async (actor: ReturnType<typeof owner>, email: string, q: CustomerQuery = ALL) =>
  ok(await listCustomers(actor, q)).customers.find((c) => c.email === email || c.name === email);

describe("the list", () => {
  test("totals count paid orders minus refunds; an order refunded in full isn't counted as an order", async () => {
    // Ana: one paid order (S$210), one paid then partly refunded (S$45 − S$15), one refunded in full (S$45 − S$45), one unpaid.
    const a1 = await paidOrder(ANA, [coral(0), salt(2)]);
    const a2 = await paidOrder(ANA, [salt(1)]);
    ok(await recordRefund(owner(), { number: a2.number, amountCents: 1_500 }));
    const a3 = await paidOrder(ANA, [salt(1)]);
    ok(await recordRefund(owner(), { number: a3.number, amountCents: 4_500 }));
    const a4 = await place(ANA, [salt(1)]);
    // Ben: one unpaid order only.
    await place(BEN, [salt(1)]);

    const list = ok(await listCustomers(owner(), ALL));
    expect(list.total).toBe(2);
    const ana = list.customers.find((c) => c.email === ANA.email)!;
    // Orders: a1 (paid) and a2 (partly refunded). a3, refunded in full, isn't an order of theirs (the owner, 2 Dec).
    expect(ana).toMatchObject({ name: "Ana Lim", phone: ANA_PHONE, orders: 2, spentCents: 21_000 + 3_000, marketingConsent: false, anonymised: false });
    const a4row = await db.order.findUniqueOrThrow({ where: { number: a4.number } });
    expect(ana.lastOrderAt?.toISOString()).toBe(a4row.createdAt.toISOString());
    const ben = list.customers.find((c) => c.email === BEN.email)!;
    expect(ben).toMatchObject({ orders: 0, spentCents: 0 });
    expect(ben.lastOrderAt).not.toBeNull();

    // The detail agrees with the list.
    const detail = ok(await getCustomer(owner(), ana.id)).customer;
    expect(detail).toMatchObject({ orderCount: 2, spentCents: 24_000 });
    expect(detail.orders.map((o) => o.number)).toEqual([a4.number, a3.number, a2.number, a1.number]);

    // Filters and sorting read the same totals.
    expect(ok(await listCustomers(owner(), { spent: { from: 10_000 } })).customers.map((c) => c.email)).toEqual([ANA.email]);
    expect(ok(await listCustomers(owner(), { orders: { to: 0 } })).customers.map((c) => c.email)).toEqual([BEN.email]);
    expect(ok(await listCustomers(owner(), { sort: { key: "spent", dir: "asc" } })).customers.map((c) => c.email)).toEqual([BEN.email, ANA.email]);
    expect(ok(await listCustomers(owner(), { q: "ana.lim@" })).customers.map((c) => c.name)).toEqual(["Ana Lim"]);
  });

  test("staff see name and phone only", async () => {
    const p = await paidOrder(ANA, [salt(1)], "DELIVERY");
    await db.customer.update({ where: { id: p.customerId }, data: { notes: "Prefers WhatsApp", marketingConsent: true, consentAt: new Date() } });
    await db.address.create({
      data: { customerId: p.customerId, recipientName: "Ana Lim", phone: ANA.phone, postalCode: "238801", block: "1", street: "Orchard Turn" },
    });

    const row = (await rowOf(staff(), "Ana Lim"))!;
    expect(row).toMatchObject({ name: "Ana Lim", phone: ANA_PHONE, email: null, marketingConsent: null });
    // Their search doesn't match emails, and the consent filter is not theirs to use.
    expect(ok(await listCustomers(staff(), { q: "ana.lim@" })).customers).toEqual([]);
    expect(ok(await listCustomers(staff(), { consent: ["NO"] })).customers.map((c) => c.name)).toEqual(["Ana Lim"]);

    const seen = ok(await getCustomer(staff(), p.customerId)).customer;
    expect(seen).toMatchObject({ name: "Ana Lim", phone: ANA_PHONE, email: null, notes: null, marketingConsent: null, addresses: [] });
    expect(seen.can).toEqual({ viewFull: false, editNotes: false, pdpa: false });
    const text = JSON.stringify(seen);
    for (const hidden of [ANA.email, "Prefers WhatsApp", "Orchard Turn", "10 Bayfront Avenue", "238801"]) expect(text).not.toContain(hidden);
    // Orders are listed with their money, for everyone who sees customers.
    expect(seen.orders).toEqual([expect.objectContaining({ number: p.number, totalCents: p.totalCents, paymentStatus: "PAID" })]);

    // The Developer sees everything but the PDPA tools; the Owner sees it all.
    const full = ok(await getCustomer(dev(), p.customerId)).customer;
    expect(full).toMatchObject({ email: ANA.email, notes: "Prefers WhatsApp", marketingConsent: true });
    expect(full.addresses.map((a) => a.street)).toEqual(["Orchard Turn", "10 Bayfront Avenue"]);
    expect(full.can).toEqual({ viewFull: true, editNotes: true, pdpa: false });
    expect(ok(await getCustomer(owner(), p.customerId)).customer.can).toEqual({ viewFull: true, editNotes: true, pdpa: true });
  });

  test("the Excel export matches the list, and is the Owner's only", async () => {
    await paidOrder(ANA, [salt(2)]);
    const refunded = await paidOrder(ANA, [salt(1)]);
    ok(await recordRefund(owner(), { number: refunded.number, amountCents: 4_500 }));
    await paidOrder(BEN, [salt(1)]);
    const q: CustomerQuery = { sort: { key: "spent", dir: "desc" } };
    expect(await exportCustomers(dev(), q)).toEqual({ ok: false, error: "Only the Owner can export customer data." });
    expect(await exportCustomers(staff(), q)).toEqual({ ok: false, error: "Only the Owner can export customer data." });
    const listed = ok(await listCustomers(owner(), q)).customers;
    const r = ok(await exportCustomers(owner(), q));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.file as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    expect(ws.getRow(1).values).toEqual([undefined, "Name", "Email", "Phone", "Orders", "Total spent", "Last order", "Marketing consent"]);
    const names = ws.getColumn(1).values.slice(2);
    expect(names).toEqual(listed.map((c) => c.name));
    expect(ws.getRow(2).getCell(5).value).toBe(90);
    // Ana's order refunded in full isn't counted (the owner, 2 Dec).
    expect(ws.getRow(2).getCell(4).value).toBe(1);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "customer.exported" } });
    expect(audit.after).toMatchObject({ rows: 2, filters: [] });
  });
});

describe("the PDPA tools", () => {
  /** Ana: a finished order with notes, history, emails and a refund; Ben: an order of his own. */
  async function twoCustomers() {
    const a = await paidOrder(ANA, [coral(0), salt(1)], "DELIVERY");
    ok(await addOrderNote(staff(), { number: a.number, body: "Ana asked for extra bags" }));
    for (const to of ["PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const) ok(await advanceOrder(staff(), { number: a.number, to, emailCustomer: true }));
    ok(await recordRefund(owner(), { number: a.number, amountCents: 1_000, reference: "RF-ANA" }));
    const b = await paidOrder(BEN, [coral(1)]);
    ok(await addOrderNote(staff(), { number: b.number, body: "Ben collects on Saturdays" }));
    return { a, b };
  }

  test("PDPA export has everything about the customer and nothing about others", async () => {
    const { a, b } = await twoCustomers();
    await db.address.create({
      data: { customerId: a.customerId, recipientName: "Ana Lim", phone: ANA.phone, postalCode: "238801", block: "1", street: "Orchard Turn" },
    });
    // An order still waiting for payment keeps the visitor's limiter key; it is internal, never exported (re-review N3).
    await db.order.update({ where: { number: a.number }, data: { placedIpKey: "203.0.113.9" } });
    const now = new Date("2026-12-01T16:30:00Z");
    const r = ok(await exportCustomerData(owner(), a.customerId, { now }));
    expect(r.filename).toBe(`coral-fanatics-customer-${a.customerId}-2026-12-02.json`);
    const data = JSON.parse(r.json);

    expect(data.customer).toMatchObject({ id: a.customerId, email: ANA.email, name: "Ana Lim", phone: ANA_PHONE });
    expect(data.customer.addresses).toEqual([expect.objectContaining({ street: "Orchard Turn", postalCode: "238801" })]);
    expect(data.memberships).toEqual([]);
    expect(data.orders).toHaveLength(1);
    const o = data.orders[0];
    expect(o).toMatchObject({ number: a.number, contactEmail: ANA.email, deliveryStreet: "10 Bayfront Avenue", customerNote: "Please call Ana Lim first" });
    expect(o).not.toHaveProperty("placedIpKey");
    expect(o.items.map((i: { specimenCode: string | null }) => i.specimenCode)).toContain(f.corals[0]!.code);
    expect(o.payments).toEqual([expect.objectContaining({ providerPaymentRequestId: a.requestId, refundedCents: 1_000 })]);
    expect(o.history.map((h: { toValue: string }) => h.toValue)).toEqual(expect.arrayContaining(["PAID", "DELIVERED", "PARTIALLY_REFUNDED"]));
    expect(o.notes.map((n: { body: string }) => n.body)).toEqual(["Ana asked for extra bags"]);
    expect(data.emails.map((e: { template: string }) => e.template)).toEqual(expect.arrayContaining(["order-confirmation", "out-for-delivery"]));
    expect(data.emails.every((e: { payload: { number?: string } }) => e.payload.number === a.number)).toBe(true);
    expect(data.paymentEvents.length).toBeGreaterThan(0);
    expect(data.paymentEvents.every((e: { payload: { reference_number: string } }) => e.payload.reference_number === a.number)).toBe(true);
    expect(data.auditLog.map((x: { action: string }) => x.action)).toEqual(expect.arrayContaining(["order.paid", "order.advanced", "order.refund_recorded"]));

    // Nothing about Ben, or about the shop's staff beyond their role.
    for (const other of [
      BEN.email,
      "Ben Goh",
      BEN.phone,
      BEN_PHONE,
      b.number,
      b.requestId,
      "Ben collects on Saturdays",
      f.corals[1]!.code,
      "staff@example.test",
      f.staff.id,
    ])
      expect(r.json).not.toContain(other);
    // The shopper's own IP on the order they placed is theirs; staff rows carry none.
    expect(data.auditLog.find((x: { action: string }) => x.action === "order.placed")).toMatchObject({ actorType: "CUSTOMER", ip: "203.0.113.9" });
    expect(data.auditLog.filter((x: { actorType: string; ip?: string }) => x.actorType === "USER" && "ip" in x)).toEqual([]);

    // Who exported whom, with no personal data.
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "customer.data_exported" } });
    expect(audit).toMatchObject({ actorUserId: f.owner.id, entityType: "customer", entityId: a.customerId });
    expect(JSON.stringify(audit)).not.toContain(ANA.email);
    expect(JSON.stringify(audit)).not.toContain("Ana");
  });

  test("the PDPA export includes a membership with the same email", async () => {
    const { a } = await twoCustomers();
    const day = (d: string) => new Date(`${d}T00:00:00Z`);
    // Ana's membership (her email in another case: the admin stores it lower-cased, but match it either way), its code
    // changed once; and Ben's, which must not appear.
    const ana = await db.membership.create({
      data: {
        code: "LIM77",
        name: "Ana Lim",
        email: ANA.email.toUpperCase(),
        phone: ANA.phone,
        note: "Prefers SPS",
        ratePercent: 10,
        startsOn: day("2026-01-01"),
        endsOn: day("2026-12-31"),
        codes: { create: [{ code: "ANA01", issuedAt: new Date("2026-01-01T02:00:00Z"), retiredAt: new Date("2026-06-01T02:00:00Z") }, { code: "LIM77" }] },
      },
    });
    await db.membership.create({
      data: {
        code: "GOH55",
        name: "Ben Goh",
        email: BEN.email,
        ratePercent: 15,
        startsOn: day("2026-01-01"),
        endsOn: day("2026-12-31"),
        codes: { create: { code: "GOH55" } },
      },
    });
    const r = ok(await exportCustomerData(owner(), a.customerId));
    const data = JSON.parse(r.json);
    expect(data.memberships).toHaveLength(1);
    expect(data.memberships[0]).toMatchObject({ id: ana.id, code: "LIM77", name: "Ana Lim", note: "Prefers SPS", ratePercent: 10 });
    expect(data.memberships[0].codes.map((c: { code: string; retiredAt: string | null }) => [c.code, !!c.retiredAt])).toEqual([
      ["ANA01", true],
      ["LIM77", false],
    ]);
    expect(r.json).not.toContain("GOH55");
    expect(r.json).not.toContain(BEN.email);
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "customer.data_exported" } })).after).toMatchObject({ memberships: 1 });
  });

  test("export needs customers.pdpa and has no other customer's data", async () => {
    const { a } = await twoCustomers();
    expect(await exportCustomerData(staff(), a.customerId)).toEqual({ ok: false, error: "Only the Owner can use the PDPA tools." });
    expect(await exportCustomerData(dev(), a.customerId)).toEqual({ ok: false, error: "Only the Owner can use the PDPA tools." });
    expect(await exportCustomerData(owner(), "nope")).toEqual({ ok: false, error: "That customer doesn't exist." });

    // The route: not allowed looks like missing; the Owner gets a JSON download that isn't cached.
    const get = (headers: Headers, id = a.customerId) =>
      exportRoute(new Request(`http://localhost:3000/api/customers/${id}/export`, { headers }), { params: Promise.resolve({ id }) });
    expect((await get(headersFor((await signIn("staff@example.test")).cookie))).status).toBe(404);
    const secret = await enableTwoFactor("owner@example.test");
    const first = await signIn("owner@example.test");
    const done = await call("/two-factor/verify-totp", { body: { code: totp(secret) }, cookie: first.cookie });
    const res = await get(headersFor(done.cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    expect(res.headers.get("content-disposition")).toMatch(
      new RegExp(`^attachment; filename="coral-fanatics-customer-${a.customerId}-\\d{4}-\\d{2}-\\d{2}\\.json"$`),
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    expect(JSON.parse(text).customer.email).toBe(ANA.email);
    expect(text).not.toContain(BEN.email);
    expect((await get(headersFor(done.cookie), "nope")).status).toBe(404);
  });

  test("staff can't use the PDPA tools", async () => {
    const { a } = await twoCustomers();
    for (const actor of [staff(), dev()])
      expect(await anonymiseCustomer(actor, { id: a.customerId, email: ANA.email })).toEqual({ ok: false, error: "Only the Owner can use the PDPA tools." });
    expect(await db.customer.findUniqueOrThrow({ where: { id: a.customerId } })).toMatchObject({ email: ANA.email, anonymisedAt: null });
    expect(await db.auditLog.count({ where: { action: "customer.anonymised" } })).toBe(0);
  });

  test("anonymise is refused while an order is open", async () => {
    // Unpaid (still held): refused.
    const held = await place(ANA, [salt(1)]);
    expect(await anonymiseCustomer(owner(), { id: held.customerId, email: ANA.email })).toEqual({ ok: false, error: OPEN_ORDERS_REFUSAL });
    expect(OPEN_ORDERS_REFUSAL).toBe("Wait until open orders are finished or cancelled.");
    ok(await cancelOrder(owner(), { number: held.number, reason: "Customer asked" }));

    // Paid and not yet collected: refused. Collected: allowed.
    const paid = await paidOrder(ANA, [salt(1)]);
    expect(await anonymiseCustomer(owner(), { id: paid.customerId, email: ANA.email })).toEqual({ ok: false, error: OPEN_ORDERS_REFUSAL });
    await finish(paid.number);

    // The email must be typed exactly (any case, spaces around it don't matter).
    expect(await anonymiseCustomer(owner(), { id: paid.customerId, email: "ana@example.com" })).toEqual({
      ok: false,
      error: "Type the customer's email exactly as it is shown.",
    });
    expect(await db.customer.findUniqueOrThrow({ where: { id: paid.customerId } })).toMatchObject({ anonymisedAt: null });
    ok(await anonymiseCustomer(owner(), { id: paid.customerId, email: "  ANA.LIM@example.com " }));
    expect(await anonymiseCustomer(owner(), { id: paid.customerId, email: `anon-${paid.customerId}@invalid` })).toEqual({
      ok: false,
      error: "This customer is already anonymised.",
    });
  });

  test("anonymise removes personal data and keeps the money", async () => {
    const { a, b } = await twoCustomers();
    await db.customer.update({ where: { id: a.customerId }, data: { notes: "Regular SPS collector", marketingConsent: true, consentAt: new Date() } });
    await db.address.create({
      data: { customerId: a.customerId, recipientName: "Ana Lim", phone: ANA.phone, postalCode: "238801", block: "1", street: "Orchard Turn" },
    });
    const before = await db.order.findUniqueOrThrow({ where: { number: a.number }, include: { items: true, payments: true, history: true, notes: true } });
    expect(await orderFromAccessCookie(`${a.number}.${a.accessToken}`)).not.toBeNull();

    ok(await anonymiseCustomer(owner(), { id: a.customerId, email: ANA.email }));

    const c = await db.customer.findUniqueOrThrow({ where: { id: a.customerId }, include: { addresses: true } });
    expect(c).toMatchObject({
      name: "Anonymised customer",
      email: `anon-${a.customerId}@invalid`,
      phone: null,
      notes: null,
      marketingConsent: false,
      consentAt: null,
      addresses: [],
    });
    expect(c.anonymisedAt).toBeInstanceOf(Date);

    const o = await db.order.findUniqueOrThrow({ where: { number: a.number }, include: { items: true, payments: true, history: true, notes: true } });
    expect(o).toMatchObject({
      contactName: "Anonymised customer",
      contactEmail: `anon-${a.customerId}@invalid`,
      contactPhone: null,
      deliveryRecipient: null,
      deliveryPhone: null,
      deliveryPostalCode: null,
      deliveryBlock: null,
      deliveryStreet: null,
      deliveryBuilding: null,
      deliveryUnit: null,
      customerNote: null,
      accessTokenHash: null,
      requestHash: null,
    });
    // The money, items, statuses, history and staff notes stay.
    for (const k of ["number", "status", "paymentStatus", "fulfilmentStatus", "subtotalCents", "deliveryFeeCents", "totalCents", "scheduledDate"] as const)
      expect(o[k]).toEqual(before[k]);
    expect(o.items).toEqual(before.items);
    expect(o.payments).toEqual(before.payments);
    expect(o.history).toEqual(before.history);
    expect(o.notes).toEqual(before.notes);
    // Old order links stop working.
    expect(await orderFromAccessCookie(`${a.number}.${a.accessToken}`)).toBeNull();

    // Ben is untouched.
    expect(await db.order.findUniqueOrThrow({ where: { number: b.number } })).toMatchObject({ contactName: "Ben Goh", contactEmail: BEN.email });
    expect(await db.customer.findUniqueOrThrow({ where: { email: BEN.email } })).toMatchObject({ name: "Ben Goh", anonymisedAt: null });

    // One audit row, with counts and none of the old values.
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "customer.anonymised" } });
    expect(audit).toMatchObject({ actorUserId: f.owner.id, entityType: "customer", entityId: a.customerId, before: null });
    expect(audit.after).toMatchObject({ orders: 1, addresses: 1 });
    for (const old of [ANA.email, "Ana", ANA_PHONE, "Orchard Turn", "Bayfront", "Regular SPS"]) expect(JSON.stringify(audit)).not.toContain(old);

    // Still in the list, with the order counts.
    const row = (await rowOf(owner(), "Anonymised customer"))!;
    expect(row).toMatchObject({ id: a.customerId, orders: 1, spentCents: before.totalCents - 1_000, anonymised: true, phone: null });

    // Shopping again with the same real email makes a new customer.
    const again = await place(ANA, [salt(1)]);
    expect(again.customerId).not.toBe(a.customerId);
    expect(await db.customer.findUniqueOrThrow({ where: { id: again.customerId } })).toMatchObject({ email: ANA.email, anonymisedAt: null });
  });

  test("anonymise cancels pending emails and scrubs sent ones", async () => {
    const { a, b } = await twoCustomers();
    // Send what is queued so far (confirmation, owner's email, out for delivery), then queue one more for Ana's order.
    const sent: string[] = [];
    await sendDueEmails(new Date(Date.now() + 1000), {
      async send(m) {
        sent.push(m.to);
      },
    });
    expect(sent).toContain(ANA.email);
    const failed = await db.emailOutbox.create({
      data: { to: ANA.email, template: "order-confirmation", payload: { number: a.number, customer: { name: "Ana Lim" } }, status: "FAILED" },
    });
    const pending = await db.emailOutbox.create({
      data: { to: ANA.email, template: "order-cancelled", payload: { number: a.number, customer: { name: "Ana Lim", email: ANA.email } } },
    });
    const bens = await db.emailOutbox.create({
      data: { to: BEN.email, template: "ready-for-collection", payload: { number: b.number, customer: { name: "Ben Goh" } } },
    });

    ok(await anonymiseCustomer(owner(), { id: a.customerId, email: ANA.email }));

    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({
      status: "CANCELLED",
      to: "anonymised",
      payload: { number: a.number },
      lastError: "Customer anonymised; not sent",
    });
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: failed.id } })).toMatchObject({
      status: "FAILED",
      to: "anonymised",
      payload: { number: a.number },
    });
    const anas = await db.emailOutbox.findMany({ where: { payload: { path: ["number"], equals: a.number } } });
    expect(anas.length).toBeGreaterThanOrEqual(5);
    for (const row of anas) {
      expect(row.to).toBe("anonymised");
      expect(row.payload).toEqual({ number: a.number });
      expect(row.status).not.toBe("PENDING");
    }
    expect(JSON.stringify(await db.emailOutbox.findMany())).not.toContain(ANA.email);
    // Ben's email is untouched.
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: bens.id } })).toMatchObject({ status: "PENDING", to: BEN.email, payload: bens.payload });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "customer.anonymised" } });
    expect(audit.after).toMatchObject({ emailsCancelled: 1, emailsScrubbed: anas.length - 1 });
  });

  test("anonymise scrubs HitPay payloads but keeps the amounts", async () => {
    const { a, b } = await twoCustomers();
    const events = () => db.paymentEvent.findMany({ where: { payment: { order: { number: a.number } } }, orderBy: { receivedAt: "asc" } });
    const before = await events();
    expect(before.length).toBeGreaterThan(0);
    const bensBefore = await db.paymentEvent.findMany({ where: { payment: { order: { number: b.number } } } });

    ok(await anonymiseCustomer(owner(), { id: a.customerId, email: ANA.email }));

    const after = await events();
    expect(after.map((e) => e.dedupeKey)).toEqual(before.map((e) => e.dedupeKey));
    for (const e of after) {
      const p = e.payload as Record<string, unknown> & { payments: Record<string, unknown>[] };
      expect(p).toMatchObject({ id: a.requestId, amount: a.amount, currency: "SGD", status: "completed", reference_number: a.number });
      expect(p).toMatchObject({ name: "anonymised", email: "anonymised", phone: "anonymised" });
      expect(p.payments[0]).toMatchObject({ status: "succeeded", amount: a.amount, payment_type: "paynow_online", fees: "0.65" });
      expect(p.payments[0]).toMatchObject({ buyer_name: "anonymised", buyer_email: "anonymised", buyer_phone: "anonymised" });
      expect(JSON.stringify(p)).not.toContain("Ana");
      expect(JSON.stringify(p)).not.toContain(ANA.phone);
      expect(JSON.stringify(p)).not.toContain(ANA.email);
      expect(e).toMatchObject({ signatureValid: true, eventType: "completed" });
    }
    expect(await db.paymentEvent.findMany({ where: { payment: { order: { number: b.number } } } })).toEqual(bensBefore);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "customer.anonymised" } });
    expect(audit.after).toMatchObject({ paymentEvents: before.length });
  });
});

describe("fix round 1", () => {
  test("a HitPay event for an anonymised customer's order is stored scrubbed", async () => {
    // Ana's only order ran out unpaid; then she is anonymised.
    const p = await place(ANA, [salt(1)]);
    await releaseOrder(p.number, "Hold expired", { type: "SYSTEM" });
    ok(await anonymiseCustomer(owner(), { id: p.customerId, email: ANA.email }));

    // HitPay then reports the request expired, and later a payment that came in after all.
    await pay(p, ANA, "expired");
    await pay(p, ANA, "completed");
    const events = await db.paymentEvent.findMany({ where: { dedupeKey: { startsWith: `${p.requestId}:` } }, orderBy: { receivedAt: "asc" } });
    expect(events.map((e) => e.eventType)).toEqual(["expired", "completed"]);
    for (const e of events) {
      const body = e.payload as Record<string, unknown> & { payments?: Record<string, unknown>[] };
      expect(body).toMatchObject({
        id: p.requestId,
        name: "anonymised",
        email: "anonymised",
        phone: "anonymised",
        amount: p.amount,
        reference_number: p.number,
      });
      for (const pay of body.payments ?? [])
        expect(pay).toMatchObject({ buyer_name: "anonymised", buyer_email: "anonymised", amount: p.amount, status: "succeeded" });
      expect(JSON.stringify(body)).not.toContain(ANA.email);
      expect(e.processedAt).not.toBeNull();
    }
    // The late payment is still handled: paid, flagged for the Owner.
    const o = await db.order.findUniqueOrThrow({ where: { number: p.number }, include: { payments: true } });
    expect(o).toMatchObject({ paymentStatus: "PAID", needsReview: true, contactName: ANONYMISED_NAME });
    expect(o.reviewReason).toMatch(/Paid after the hold expired/);

    // A scrubbed stored copy can still be processed on its own (as a retry without the original bytes would be).
    const repeat = scrubHitPayPayload(hitPayBody(p, ANA, "completed")) as { payments: { id: string }[] };
    const stored = await db.paymentEvent.create({
      data: { dedupeKey: `${p.requestId}:completed:${repeat.payments[0]!.id}`, eventType: "completed", signatureValid: true, payload: repeat },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await processPaymentEvent(stored.id)).toMatchObject({ processed: true });
    warn.mockRestore();
    info.mockRestore();
  });

  test("a checkout racing an anonymise gets a fresh customer record", async () => {
    const first = await place(ANA, [salt(1)]);
    ok(await cancelOrder(owner(), { number: first.number, reason: "Customer asked" }));
    const id = first.customerId;
    // Anonymise holds the customer row (as anonymiseCustomer does) while a checkout with the same email starts.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let holding!: () => void;
    const held = new Promise<void>((r) => (holding = r));
    const anonymise = db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Customer" WHERE id = ${id} FOR UPDATE`;
        await tx.customer.update({ where: { id }, data: { name: ANONYMISED_NAME, email: anonymisedEmail(id), phone: null, anonymisedAt: new Date() } });
        holding();
        await gate;
      },
      { timeout: 20_000 },
    );
    await held;
    const placing = place(ANA, [salt(1)]);
    await new Promise((r) => setTimeout(r, 750));
    release();
    await anonymise;
    const again = await placing;
    expect(again.customerId).not.toBe(id);
    expect(await db.customer.findUniqueOrThrow({ where: { id: again.customerId } })).toMatchObject({ email: ANA.email, anonymisedAt: null });
    expect(await db.order.count({ where: { customerId: id } })).toBe(1);
  });

  test("a customer with the shop's own email only matches their own email rows", async () => {
    const b = await paidOrder(BEN, [salt(1)]);
    const shopRows = await db.emailOutbox.findMany({ where: { to: store.email } });
    expect(shopRows.length).toBeGreaterThan(0);
    // Someone's record uses the shop's notification address (an Owner's test order, say).
    const shop = await db.customer.create({ data: { email: store.email.toLowerCase(), name: "Shop Test" } });
    await db.order.create({
      data: {
        number: "CF-30001",
        customerId: shop.id,
        contactEmail: shop.email,
        contactName: "Shop Test",
        fulfilmentMethod: "COLLECTION",
        subtotalCents: 100,
        totalCents: 100,
        status: "CANCELLED",
        paymentStatus: "EXPIRED",
      },
    });
    const own = await db.emailOutbox.create({
      data: { to: store.email, template: "order-cancelled", payload: { number: "CF-30001", customer: { name: "Shop Test" } } },
    });

    const data = JSON.parse(ok(await exportCustomerData(owner(), shop.id)).json);
    expect(data.emails.map((e: { id: string }) => e.id)).toEqual([own.id]);
    const text = JSON.stringify(data);
    for (const other of [b.number, "Ben Goh", BEN.email]) expect(text).not.toContain(other);

    ok(await anonymiseCustomer(owner(), { id: shop.id, email: store.email }));
    expect(await db.emailOutbox.findMany({ where: { id: { in: shopRows.map((r) => r.id) } } })).toEqual(shopRows);
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: own.id } })).toMatchObject({ to: "anonymised", payload: { number: "CF-30001" } });
  });

  test("an email the worker had already claimed is marked as maybe sent", async () => {
    const p = await paidOrder(ANA, [salt(1)]);
    await finish(p.number);
    // The worker has claimed this one (its lease pushed sendAfter ten minutes ahead) and may be sending it now.
    const leased = await db.emailOutbox.create({
      data: { to: ANA.email, template: "order-cancelled", payload: { number: p.number }, sendAfter: new Date(Date.now() + 10 * 60_000) },
    });
    const due = await db.emailOutbox.create({ data: { to: ANA.email, template: "order-cancelled", payload: { number: p.number } } });
    ok(await anonymiseCustomer(owner(), { id: p.customerId, email: ANA.email }));
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: leased.id } })).toMatchObject({
      status: "PENDING",
      to: "anonymised",
      payload: { number: p.number },
      lastError: "Customer anonymised; may have been sent",
    });
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: due.id } })).toMatchObject({
      status: "CANCELLED",
      lastError: "Customer anonymised; not sent",
    });
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "customer.anonymised" } })).after).toMatchObject({ emailsInFlight: 1 });
  });

  test("the shop's own emails are stripped at anonymise and still go to the shop, even one already claimed", async () => {
    const p = await paidOrder(ANA, [salt(1)]);
    await finish(p.number);
    // The webhook queued the shop's new-order email; give it a deliverable shop address and put it in flight (leased).
    const [queued] = await db.emailOutbox.findMany({ where: { template: "order-new-owner", payload: { path: ["number"], equals: p.number } } });
    const lease = new Date(Date.now() + 10 * 60_000);
    const leased = await db.emailOutbox.update({ where: { id: queued!.id }, data: { to: "orders@shop.example", sendAfter: lease } });
    // A second shop email that is simply due, and a customer email that is due.
    const due = await db.emailOutbox.create({ data: { to: "olive@shop.example", template: "order-new-owner", payload: leased.payload as object } });
    const customerMail = await db.emailOutbox.create({ data: { to: ANA.email, template: "order-cancelled", payload: { number: p.number } } });

    ok(await anonymiseCustomer(owner(), { id: p.customerId, email: ANA.email }));

    for (const [row, to] of [
      [leased, "orders@shop.example"],
      [due, "olive@shop.example"],
    ] as const) {
      const after = await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });
      // Kept going to the shop, not cancelled or cut down; only the customer's details are gone.
      expect(after).toMatchObject({ status: "PENDING", to, lastError: null, template: "order-new-owner" });
      const text = JSON.stringify(after.payload);
      for (const personal of [ANA.name, ANA.email, ANA_PHONE]) expect(text, personal).not.toContain(personal);
      expect(after.payload).toMatchObject({ number: p.number, customer: { name: ANONYMISED_NAME, email: "", phone: null }, totalCents: p.totalCents });
    }
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: customerMail.id } })).toMatchObject({
      status: "CANCELLED",
      to: "anonymised",
      payload: { number: p.number },
      lastError: "Customer anonymised; not sent",
    });
    expect((await db.auditLog.findFirstOrThrow({ where: { action: "customer.anonymised" } })).after).toMatchObject({ shopEmailsStripped: 2 });

    // The worker sends both shop emails (the leased one once its lease ends), without the customer's details.
    const sent: { id: string; to: string; text: string; html: string }[] = [];
    const run = await sendDueEmails(new Date(lease.getTime() + 1000), { send: async (m) => void sent.push(m) });
    expect(run).toMatchObject({ sent: 2, failed: 0 });
    expect(sent.map((m) => m.to).sort()).toEqual(["olive@shop.example", "orders@shop.example"]);
    for (const m of sent) for (const personal of [ANA.name, ANA.email, ANA_PHONE, "8123"]) expect(m.text + m.html, personal).not.toContain(personal);
    expect((await db.emailOutbox.findUniqueOrThrow({ where: { id: leased.id } })).status).toBe("SENT");
  });

  test("an old shop email already cut to 'anonymised' is cancelled by the worker, never marked failed", async () => {
    const p = await paidOrder(ANA, [salt(1)]);
    await finish(p.number);
    ok(await anonymiseCustomer(owner(), { id: p.customerId, email: ANA.email }));
    // A row cut by the anonymise of before this change: address "anonymised", payload the number only, maybe sent.
    const old = await db.emailOutbox.create({
      data: { to: "anonymised", template: "order-new-owner", payload: { number: p.number }, lastError: "Customer anonymised; may have been sent" },
    });
    const run = await sendDueEmails(new Date(Date.now() + 1000), { send: async () => {} });
    expect(run.failed).toBe(0);
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: old.id } })).toMatchObject({ status: "CANCELLED", to: "anonymised" });
  });

  test("anonymise is refused while an order needs review", async () => {
    const p = await paidOrder(ANA, [salt(1)]);
    await finish(p.number);
    await db.order.update({ where: { number: p.number }, data: { needsReview: true, reviewReason: "Paid twice; one payment needs a refund" } });
    expect(await anonymiseCustomer(owner(), { id: p.customerId, email: ANA.email })).toEqual({ ok: false, error: OPEN_ORDERS_REFUSAL });
  });

  test("events found only by request id or order number are scrubbed too", async () => {
    const p = await paidOrder(ANA, [salt(1)]);
    await finish(p.number);
    const b = await paidOrder(BEN, [salt(1)]);
    const byId = await db.paymentEvent.create({
      data: {
        dedupeKey: `${p.requestId}:failed:-`,
        eventType: "failed",
        signatureValid: true,
        payload: { id: p.requestId, status: "failed", name: "Ana Lim", amount: p.amount },
      },
    });
    const byRef = await db.paymentEvent.create({
      data: {
        dedupeKey: "req_unknown:completed:-",
        eventType: "completed",
        signatureValid: true,
        payload: { id: "req_unknown", reference_number: p.number, email: ANA.email, amount: p.amount },
      },
    });
    const bens = await db.paymentEvent.create({
      data: {
        dedupeKey: "req_ben:failed:-",
        eventType: "failed",
        signatureValid: true,
        payload: { id: "req_ben", reference_number: b.number, email: BEN.email },
      },
    });
    ok(await anonymiseCustomer(owner(), { id: p.customerId, email: ANA.email }));
    expect((await db.paymentEvent.findUniqueOrThrow({ where: { id: byId.id } })).payload).toEqual({
      id: p.requestId,
      status: "failed",
      name: "anonymised",
      amount: p.amount,
    });
    expect((await db.paymentEvent.findUniqueOrThrow({ where: { id: byRef.id } })).payload).toEqual({
      id: "req_unknown",
      reference_number: p.number,
      email: "anonymised",
      amount: p.amount,
    });
    expect((await db.paymentEvent.findUniqueOrThrow({ where: { id: bens.id } })).payload).toEqual(bens.payload);
  });

  test("notes can't be edited once a customer is anonymised", async () => {
    const p = await paidOrder(ANA, [salt(1)]);
    await finish(p.number);
    ok(await updateCustomerNotes(owner(), { id: p.customerId, notes: "Regular" }));
    ok(await anonymiseCustomer(owner(), { id: p.customerId, email: ANA.email }));
    expect(await updateCustomerNotes(owner(), { id: p.customerId, notes: "Back again" })).toEqual({ ok: false, error: "This customer is already anonymised." });
    expect(await db.customer.findUniqueOrThrow({ where: { id: p.customerId } })).toMatchObject({ notes: null });
  });

  test("the anonymise action returns only ok", async () => {
    const p = await paidOrder(ANA, [salt(1)]);
    await finish(p.number);
    ACTION.actor = staff();
    expect(await anonymiseCustomerAction({ id: p.customerId, email: ANA.email })).toEqual({ ok: false, error: "Only the Owner can use the PDPA tools." });
    ACTION.actor = owner();
    expect(await anonymiseCustomerAction({ id: p.customerId, email: ANA.email })).toEqual({ ok: true });
  });

  test("total spent needs dashboard.revenue", async () => {
    await paidOrder(ANA, [salt(2)]);
    await paidOrder(BEN, [salt(1)]);
    const staffRows = ok(await listCustomers(staff(), {})).customers;
    expect(staffRows.map((c) => c.spentCents)).toEqual([null, null]);
    expect(staffRows.map((c) => c.orders).sort()).toEqual([1, 1]);
    // Sorting or filtering by it is ignored for them (it would reveal the order).
    const bySpent = ok(await listCustomers(staff(), { sort: { key: "spent", dir: "desc" }, spent: { from: 5_000 } })).customers;
    expect(bySpent.map((c) => c.id)).toEqual(staffRows.map((c) => c.id));
    const detail = ok(await getCustomer(staff(), staffRows[0]!.id)).customer;
    expect(detail.spentCents).toBeNull();
    expect(detail.orders).toHaveLength(1);
    expect(ok(await listCustomers(owner(), { sort: { key: "spent", dir: "desc" } })).customers.map((c) => c.spentCents)).toEqual([9_000, 4_500]);

    // The Owner lets Staff see revenue: they see it here too.
    await db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { viewRevenue: true } },
      create: { key: "staffPermissions", value: { viewRevenue: true } },
    });
    expect(ok(await listCustomers(staff(), { sort: { key: "spent", dir: "desc" } })).customers.map((c) => c.spentCents)).toEqual([9_000, 4_500]);
  });
});
