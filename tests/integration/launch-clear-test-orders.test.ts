import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { actorOf, createUser, db, resetData, CHANGI_ROAD, CHANGI_HOURS } from "./helpers";

/**
 * Launch day on the one server (npm run launch:clear-test-orders): the test orders go, the catalogue, photos,
 * outlets, staff and audit log stay, and what the test orders did to corals and stock is put back. Orders come from
 * the real placeOrder with the fake HitPay in this process and are paid by the real webhook with signed bodies.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-launch-clear";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-launch-clear";
  return { port, apiKey: process.env.HITPAY_API_KEY, salt: process.env.HITPAY_WEBHOOK_SALT };
});

import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { handleHitPayWebhook } from "@/modules/payments/webhook";
import { cancelOrder } from "@/modules/orders/service";
import { countStock } from "@/modules/inventory/service";
import { isLiveHitPayUrl, isTestHitPayUrl } from "@/modules/launch/clear-test-orders";
import { main } from "../../scripts/launch-clear-test-orders";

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
type Fixture = { corals: { id: string; code: string }[]; salt: string; saltItem: string; owner: U };
let f: Fixture;
const owner = () => actorOf(f.owner);

async function fixtures(): Promise<Fixture> {
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });
  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame-acropora", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const made = [];
  for (let i = 0; i < 5; i++) {
    const code = `CF-SPS-${String(142 + i).padStart(4, "0")}`;
    const s = await db.specimen.create({
      data: {
        code,
        outletId: CHANGI_ROAD,
        productId: species.id,
        priceCents: 12_000,
        status: "AVAILABLE",
        publishedAt: new Date(),
        firstPublishedAt: new Date(),
      },
    });
    await db.productImage.create({ data: { specimenId: s.id, r2KeyBase: `specimens/${code}/a`, width: 1200, height: 1200, altText: code, isPrimary: true } });
    made.push(s);
  }
  const salt = await db.product.create({
    data: { categoryId: equipment.id, name: "Reef Salt", slug: "reef-salt", inventoryModel: "QUANTITY", status: "PUBLISHED" },
  });
  await db.productImage.create({ data: { productId: salt.id, r2KeyBase: "products/reef-salt/a", width: 1200, height: 1200, altText: "Reef Salt" } });
  const v = await db.productVariant.create({ data: { productId: salt.id, name: "20 kg", sku: "SKU-SALT", priceCents: 4_500 } });
  const item = await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: v.id, onHand: 50 } });
  const o = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
  await db.auditLog.create({ data: { actorType: "USER", actorUserId: o.id, action: "product.created", entityType: "product", entityId: salt.id } });
  await db.setting.create({ data: { key: "notificationRecipients", value: ["shop@example.test"] } });
  return { corals: made.map((c) => ({ id: c.id, code: c.code })), salt: v.id, saltItem: item.id, owner: o };
}

beforeEach(async () => {
  await resetData();
  f = await fixtures();
  await fetch(server.url + "/test/reset", { method: "POST" });
});

const [, , collectDay] = checkoutDates(new Date(), "COLLECTION", CHANGI_HOURS);
const coral = (i = 0) => ({ kind: "specimen" as const, code: f.corals[i]!.code });
const salt = (qty = 1) => ({ kind: "variant" as const, variantId: f.salt, qty });

let ip = 10;
async function place(lines: PlaceOrderInput["lines"], email = "shopper@example.com", extra: Partial<PlaceOrderInput> = {}) {
  const r = await placeOrder(
    {
      lines,
      email,
      name: "Sam Tan",
      phone: "8123 4567",
      method: "COLLECTION",
      date: collectDay!.value,
      window: "12:00 – 16:00",
      livestockTermsAccepted: true,
      idempotencyKey: randomUUID(),
      ...extra,
    },
    { ip: `203.0.113.${ip++}`, origin: "http://shop.test" },
  );
  if (!r.ok) throw new Error(r.error);
  const o = await db.order.findUniqueOrThrow({ where: { number: r.number }, include: { payments: true } });
  return {
    number: o.number,
    requestId: o.payments[0]!.providerPaymentRequestId,
    amount: `${Math.floor(o.totalCents / 100)}.${String(o.totalCents % 100).padStart(2, "0")}`,
  };
}

async function pay(p: { requestId: string; number: string; amount: string }) {
  const body = {
    id: p.requestId,
    name: "Sam Tan",
    amount: p.amount,
    currency: "SGD",
    status: "completed",
    reference_number: p.number,
    payments: [{ id: `pay_${randomUUID().slice(0, 8)}`, status: "succeeded", amount: p.amount, currency: "SGD", payment_type: "paynow_online" }],
  };
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const headers = new Headers({ "hitpay-signature": createHmac("sha256", FAKE.salt).update(raw).digest("hex"), "hitpay-event-type": "completed" });
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  expect((await handleHitPayWebhook(raw, headers)).status).toBe(200);
  info.mockRestore();
  warn.mockRestore();
}

const paid = async (lines: PlaceOrderInput["lines"], email?: string) => {
  const p = await place(lines, email);
  await pay(p);
  return p;
};

function ok<T extends object>(r: ({ ok: true } & T) | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error);
  return r;
}

/** Runs the script's main, collecting what it prints. */
async function run(argv: string[], hitpayApiBase = "https://api.sandbox.hit-pay.com") {
  const out: string[] = [];
  const code = await main(argv, { hitpayApiBase, log: (l) => out.push(l) });
  return { code, out: out.join("\n") };
}
const CONFIRM = ["--confirm", "--i-understand-these-are-test-orders"];

/** Everything the script could touch, for "nothing changed" checks. */
async function snapshot() {
  return {
    orders: await db.order.findMany({ orderBy: { id: "asc" } }),
    items: await db.orderItem.count(),
    payments: await db.payment.count(),
    events: await db.paymentEvent.count(),
    holds: await db.stockReservation.findMany({ orderBy: { id: "asc" } }),
    customers: await db.customer.count(),
    emails: await db.emailOutbox.count(),
    corals: await db.specimen.findMany({ orderBy: { id: "asc" } }),
    stock: await db.inventoryItem.findMany({ orderBy: { id: "asc" } }),
    movements: await db.inventoryMovement.count(),
    audit: await db.auditLog.count(),
  };
}

/** Test activity of every kind: paid, waiting for payment, paid then cancelled (one coral lost), expired-free. */
async function testActivity() {
  const sold = await paid([coral(0), salt(2)]);
  const cancelled = await paid([coral(2), coral(3), salt(1)], "second@example.com");
  ok(await cancelOrder(owner(), { number: cancelled.number, reason: "Test cancel", notReturnable: [f.corals[3]!.code] }));
  const waiting = await place([coral(1), salt(3)], "third@example.com");
  return { sold, cancelled, waiting };
}

describe("launch:clear-test-orders", () => {
  test("the dry run lists what would change and changes nothing", async () => {
    const t = await testActivity();
    const before = await snapshot();
    const r = await run([]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Dry run: nothing has changed.");
    expect(r.out).toContain(`3 orders (${[t.sold.number, t.cancelled.number, t.waiting.number].sort().join(", ")})`);
    expect(r.out).toContain(`${f.corals[0]!.code} (sold, ${t.sold.number})`);
    expect(r.out).toContain(`${f.corals[1]!.code} (reserved, ${t.waiting.number})`);
    expect(r.out).toContain(`${f.corals[3]!.code} (${t.cancelled.number})`); // lost on a test cancel: for the Owner to check
    expect(r.out).toContain("Reef Salt (20 kg) at ");
    expect(await snapshot()).toEqual(before);
  });

  test("--confirm alone is refused, and changes nothing", async () => {
    await testActivity();
    const before = await snapshot();
    const r = await run(["--confirm"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("--i-understand-these-are-test-orders");
    expect(await run(["--yes"])).toMatchObject({ code: 1 });
    expect(await snapshot()).toEqual(before);
  });

  test("refused while HITPAY_API_BASE is live HitPay, or when an order paid on live HitPay", async () => {
    const t = await testActivity();
    const before = await snapshot();
    const live = await run(CONFIRM, "https://api.hit-pay.com");
    expect(live.code).toBe(1);
    expect(live.out).toContain("HITPAY_API_BASE is HitPay's live service");
    expect(await snapshot()).toEqual(before);

    await db.payment.updateMany({
      where: { order: { number: t.sold.number } },
      data: { checkoutUrl: "https://securecheckout.hit-pay.com/payment-request/@coral-fanatics/abc/checkout" },
    });
    const realOrder = await run(CONFIRM);
    expect(realOrder.code).toBe(1);
    expect(realOrder.out).toContain(`${t.sold.number} has a payment on HitPay's live service`);
    expect(await db.order.count()).toBe(3);
    expect((await db.specimen.findUniqueOrThrow({ where: { id: f.corals[0]!.id } })).status).toBe("SOLD");
  });

  test("--confirm removes the test activity, puts corals and stock back, and keeps the catalogue, staff and audit log", async () => {
    const t = await testActivity();
    // Before: coral 0 sold, 1 held, 2 back on sale after the cancel, 3 lost on the cancel, 4 never touched.
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 48, reserved: 3 });
    await db.emailOutbox.create({ data: { to: "owner@example.test", template: "sign-in-alert", payload: { email: "owner@example.test" } } });
    const auditBefore = await db.auditLog.findMany({ select: { id: true } });
    const kept = {
      categories: await db.category.count(),
      products: await db.product.count(),
      variants: await db.productVariant.count(),
      photos: await db.productImage.count(),
      outlets: await db.outlet.findMany({ orderBy: { id: "asc" } }),
      users: await db.user.findMany({ orderBy: { id: "asc" } }),
      settings: await db.setting.findMany({ where: { key: "notificationRecipients" } }),
    };
    expect(await db.customer.count()).toBe(3);
    expect(await db.emailOutbox.count({ where: { template: { not: "sign-in-alert" } } })).toBeGreaterThan(0);

    const r = await run(CONFIRM);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Test orders cleared.");

    // Gone.
    expect(await db.order.count()).toBe(0);
    expect(await db.orderItem.count()).toBe(0);
    expect(await db.payment.count()).toBe(0);
    expect(await db.paymentEvent.count()).toBe(0);
    expect(await db.stockReservation.count()).toBe(0);
    expect(await db.orderStatusHistory.count()).toBe(0);
    expect(await db.customer.count()).toBe(0);
    expect(await db.address.count()).toBe(0);
    expect(await db.cart.count()).toBe(0);
    // The order emails go; other emails stay.
    expect((await db.emailOutbox.findMany()).map((e) => e.template)).toEqual(["sign-in-alert"]);

    // Put back.
    const coralRows = await db.specimen.findMany({ where: { id: { in: f.corals.map((c) => c.id) } } });
    const byId = new Map(coralRows.map((c) => [c.id, c]));
    for (const i of [0, 1, 2, 4])
      expect(byId.get(f.corals[i]!.id), f.corals[i]!.code).toMatchObject({
        status: "AVAILABLE",
        reservedOrderId: null,
        reservedUntil: null,
        soldOrderItemId: null,
        soldChannel: null,
        soldAt: null,
        soldPriceCents: null,
      });
    // Lost on the test cancel: left for the Owner's Undo.
    expect(byId.get(f.corals[3]!.id)).toMatchObject({ status: "UNAVAILABLE", unavailableReason: "LOST" });
    // 2 sold (paid), 1 sold then returned by the cancel, 3 held: the shelf is back at 50 with nothing held.
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 50, reserved: 0 });

    // Each change has its movement and its audit row; the test sales stay in the history (append-only).
    const back = await db.inventoryMovement.findMany({ where: { reason: { startsWith: "Test order cleared at launch" } }, orderBy: { createdAt: "asc" } });
    expect(back.filter((m) => m.inventoryItemId === f.saltItem)).toEqual([
      expect.objectContaining({ type: "RETURN", quantityDelta: 2, onHandAfter: 50, reference: "launch" }),
    ]);
    expect(back.filter((m) => m.specimenId).map((m) => [m.specimenId, m.type, m.fromStatus, m.toStatus])).toEqual(
      expect.arrayContaining([
        [f.corals[0]!.id, "REVERSAL", "SOLD", "AVAILABLE"],
        [f.corals[1]!.id, "STATUS_CHANGE", "RESERVED", "AVAILABLE"],
      ]),
    );
    expect(await db.inventoryMovement.count({ where: { type: "SALE_ONLINE", reference: t.sold.number } })).toBeGreaterThan(0);
    expect((await db.auditLog.findMany({ where: { action: "coral.test_order_cleared" } })).map((a) => a.entityId).sort()).toEqual(
      [f.corals[0]!.code, f.corals[1]!.code].sort(),
    );
    expect(await db.auditLog.count({ where: { action: "inventory.test_orders_cleared", entityId: f.saltItem } })).toBe(1);
    const summary = await db.auditLog.findFirstOrThrow({ where: { action: "launch.test_orders_cleared" } });
    expect(summary).toMatchObject({ actorType: "SYSTEM", after: expect.objectContaining({ orders: 3, customers: 3, lostToCheck: [f.corals[3]!.code] }) });

    // Kept.
    const auditAfter = new Set((await db.auditLog.findMany({ select: { id: true } })).map((a) => a.id));
    for (const a of auditBefore) expect(auditAfter.has(a.id)).toBe(true);
    expect({
      categories: await db.category.count(),
      products: await db.product.count(),
      variants: await db.productVariant.count(),
      photos: await db.productImage.count(),
      outlets: await db.outlet.findMany({ orderBy: { id: "asc" } }),
      users: await db.user.findMany({ orderBy: { id: "asc" } }),
      settings: await db.setting.findMany({ where: { key: "notificationRecipients" } }),
    }).toEqual(kept);
    expect(await db.specimen.count()).toBe(5);

    // A second run has nothing left to do.
    const again = await run(CONFIRM);
    expect(again.code).toBe(0);
    expect(again.out).toContain("0 orders");
  });

  test("memberships and their codes stay; their test orders go", async () => {
    const m = await db.membership.create({
      data: {
        code: "TAN88",
        name: "Tan Wei Ming",
        email: "wei.ming@example.com",
        ratePercent: 10,
        startsOn: new Date("2026-01-01T00:00:00Z"),
        endsOn: new Date("2099-12-31T00:00:00Z"),
        codes: { create: [{ code: "WEI01", retiredAt: new Date() }, { code: "TAN88" }] },
      },
    });
    // A paid test order and one still waiting for payment, both with the member code (the order points at the membership).
    const p = await place([coral(0), salt(1)], "shopper@example.com", { memberCode: "TAN88" });
    await pay(p);
    await place([coral(1)], "second@example.com", { memberCode: "tan88" });
    expect(await db.order.count({ where: { membershipId: m.id } })).toBe(2);
    const before = {
      membership: await db.membership.findUniqueOrThrow({ where: { id: m.id } }),
      codes: await db.membershipCode.findMany({ where: { membershipId: m.id }, orderBy: { code: "asc" } }),
    };

    // A membership made on the staging site to try the feature, already ended, and one whose details were removed.
    await db.membership.create({
      data: {
        code: "TEST01",
        name: "Trial Member",
        ratePercent: 50,
        startsOn: new Date("2026-12-01T00:00:00Z"),
        endsOn: new Date("2027-11-30T00:00:00Z"),
        codes: { create: { code: "TEST01" } },
      },
    });
    await db.membership.create({
      data: {
        code: "GONE22",
        ratePercent: 5,
        startsOn: new Date("2025-01-01T00:00:00Z"),
        endsOn: new Date("2025-12-31T00:00:00Z"),
        endedAt: new Date("2025-06-01T00:00:00Z"),
        endReason: "Moved away",
        detailsRemovedAt: new Date("2025-06-02T00:00:00Z"),
        codes: { create: { code: "GONE22" } },
      },
    });

    const dry = await run([]);
    expect(dry.out).toContain("3 memberships with their codes");
    // Each membership is listed under Kept, so the developer can spot test ones and end them before launch.
    expect(dry.out).toContain("Memberships kept (end any test membership in the admin before launch):");
    expect(dry.out).toContain("  TAN88, Tan Wei Ming, 1 Jan 2026 to 31 Dec 2099");
    expect(dry.out).toContain("  TEST01, Trial Member, 1 Dec 2026 to 30 Nov 2027");
    expect(dry.out).toContain("  GONE22, Details removed, 1 Jan 2025 to 31 Dec 2025, ended");
    // Never the email, phone or note.
    expect(dry.out).not.toContain("wei.ming@example.com");
    const r = await run(CONFIRM);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Test orders cleared.");
    expect(await db.order.count()).toBe(0);
    // The script never deletes a membership: test ones are ended by hand (docs/runbooks/launch-switch.md).
    expect(await db.membership.count()).toBe(3);
    expect({
      membership: await db.membership.findUniqueOrThrow({ where: { id: m.id } }),
      codes: await db.membershipCode.findMany({ where: { membershipId: m.id }, orderBy: { code: "asc" } }),
    }).toEqual(before);
  });

  test("a size counted after a test sale isn't restored, and is listed for a recount", async () => {
    await paid([salt(4)]);
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 46 });
    // Staff counted the shelf afterwards: the 4 test units were never really taken.
    ok(await countStock(owner(), { inventoryItemId: f.saltItem, counted: 50 }));

    const r = await run(CONFIRM);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Count again by hand");
    expect(r.out).toContain("Reef Salt (20 kg) at ");
    expect(await db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } })).toMatchObject({ onHand: 50, reserved: 0 });
    expect(await db.order.count()).toBe(0);
  });

  test("an empty database has nothing to clear", async () => {
    const r = await run(CONFIRM);
    expect(r.code).toBe(0);
    expect(r.out).toContain("0 orders");
  });
});

describe("HitPay addresses", () => {
  test("live, sandbox and the local fake", () => {
    expect(isLiveHitPayUrl("https://api.hit-pay.com")).toBe(true);
    expect(isLiveHitPayUrl("https://securecheckout.hit-pay.com/payment-request/@x/y")).toBe(true);
    expect(isLiveHitPayUrl("https://api.sandbox.hit-pay.com")).toBe(false);
    expect(isLiveHitPayUrl("https://securecheckout.sandbox.hit-pay.com/payment-request/@x/y")).toBe(false);
    expect(isLiveHitPayUrl("http://127.0.0.1:4010/checkout/1")).toBe(false);
    expect(isLiveHitPayUrl("https://hit-pay.com.example.net/")).toBe(false);
    expect(isLiveHitPayUrl(null)).toBe(false);
    expect(isTestHitPayUrl("https://securecheckout.sandbox.hit-pay.com/x")).toBe(true);
    expect(isTestHitPayUrl("http://localhost:4010/checkout/1")).toBe(true);
    expect(isTestHitPayUrl("https://securecheckout.hit-pay.com/x")).toBe(false);
    expect(isTestHitPayUrl(null)).toBe(false);
  });
});
