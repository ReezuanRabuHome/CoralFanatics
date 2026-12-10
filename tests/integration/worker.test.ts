import { createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, resetData, CHANGI_ROAD, CHANGI_HOURS } from "./helpers";

/**
 * The background worker against the real test database: hold expiry (including racing a payment), the advisory lock,
 * the email outbox with its backoff, and pruning. Orders come from the real placeOrder with the fake HitPay in this
 * process; the webhook is called with real signed bodies. Nothing here touches the network.
 */
const FAKE = vi.hoisted(() => {
  const port = 41_000 + Math.floor(Math.random() * 20_000);
  process.env.HITPAY_API_BASE = `http://127.0.0.1:${port}`;
  process.env.HITPAY_API_KEY = "fake-api-key-for-worker";
  process.env.HITPAY_WEBHOOK_SALT = "fake-webhook-salt-for-worker-tests";
  return { port, apiKey: process.env.HITPAY_API_KEY, salt: process.env.HITPAY_WEBHOOK_SALT };
});

import { checkoutDates } from "@/modules/checkout/rules";
import { placeOrder, type PlaceOrderInput } from "@/modules/checkout/service";
import { handleHitPayWebhook } from "@/modules/payments/webhook";
import { limitRequest } from "@/modules/auth/rate-limit";
import { releaseExpiredOrders } from "@/modules/worker/expiry";
import { sendDueEmails } from "@/modules/worker/outbox";
import { clearEndedHoldKeys, pruneBadSignatureEvents, pruneLoginFailures, pruneRequestLimits } from "@/modules/worker/prune";
import { withWorkerLock } from "@/modules/worker/lock";
import { HEARTBEAT_KEY, readHeartbeat, recordHeartbeat, workerState } from "@/modules/worker/heartbeat";
import { logTransport, type EmailMessage, type EmailTransport } from "@/modules/email/transport";
import { STORE_KEY } from "@/modules/store-details/rules";
import { ORDER_CONFIRMATION_TEMPLATE, type OrderEmailPayload } from "@/modules/checkout/order-email";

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

function input(lines: PlaceOrderInput["lines"]): PlaceOrderInput {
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
  };
}
const coral = (i = 0) => ({ kind: "specimen" as const, code: f.corals[i]!.code });
const salt = (qty = 1) => ({ kind: "variant" as const, variantId: f.salt, qty });

/** `shopper` picks another visitor and email: each may hold only two unpaid orders at once (security review M1). */
async function place(lines: PlaceOrderInput["lines"] = [coral(), salt(2)], shopper = 0) {
  const who = shopper ? { email: `shopper${shopper}@example.com` } : {};
  const r = await placeOrder({ ...input(lines), ...who }, shopper ? { ...CTX, ip: `203.0.113.${10 + shopper}` } : CTX);
  if (!r.ok) throw new Error(r.error);
  const o = await db.order.findUniqueOrThrow({ where: { number: r.number }, include: { payments: true } });
  return {
    number: o.number,
    orderId: o.id,
    requestId: o.payments[0]!.providerPaymentRequestId,
    amount: `${Math.floor(o.totalCents / 100)}.${String(o.totalCents % 100).padStart(2, "0")}`,
  };
}
type Placed = Awaited<ReturnType<typeof place>>;

/** Makes the hold end `minutesAgo` minutes before `now`. */
const expireHold = (orderId: string, now: Date, minutesAgo = 1) =>
  db.order.update({ where: { id: orderId }, data: { reservationExpiresAt: new Date(now.getTime() - minutesAgo * 60_000) } });

const orderOf = (number: string) =>
  db.order.findUniqueOrThrow({ where: { number }, include: { reservations: true, payments: true, history: { orderBy: { createdAt: "asc" } } } });
const coralRow = (i = 0) => db.specimen.findUniqueOrThrow({ where: { id: f.corals[i]!.id } });
const saltRow = () => db.inventoryItem.findUniqueOrThrow({ where: { id: f.saltItem } });

function signedCompleted(p: Placed, name = "Sam Tan") {
  const body = {
    id: p.requestId,
    name,
    amount: p.amount,
    currency: "SGD",
    status: "completed",
    reference_number: p.number,
    payments: [{ id: `pay_${randomUUID().slice(0, 8)}`, status: "succeeded", amount: p.amount, currency: "SGD", payment_type: "paynow_online" }],
  };
  const raw = Buffer.from(JSON.stringify(body), "utf8");
  const headers = new Headers({ "hitpay-signature": createHmac("sha256", FAKE.salt).update(raw).digest("hex"), "hitpay-event-type": "completed" });
  return { raw, headers };
}

describe("hold expiry", () => {
  test("an expired hold releases corals and stock and marks the order expired", async () => {
    const now = new Date();
    const a = await place([coral(0), salt(2)]);
    const live = await place([coral(1), salt(1)]); // still inside its hold
    await expireHold(a.orderId, now);
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 3 });

    expect(await releaseExpiredOrders(now)).toEqual({ skipped: false, released: 1, failed: 0 });

    const o = await orderOf(a.number);
    expect(o).toMatchObject({ status: "EXPIRED", paymentStatus: "EXPIRED" });
    expect(o.reservations.map((r) => r.status)).toEqual(["RELEASED"]);
    expect(o.payments.map((p) => p.status)).toEqual(["EXPIRED"]);
    expect(await coralRow(0)).toMatchObject({ status: "AVAILABLE", reservedOrderId: null });
    expect(await saltRow()).toMatchObject({ onHand: 50, reserved: 1 });
    expect(o.history.at(-1)).toMatchObject({ actorType: "SYSTEM" });
    // The other hold is untouched, and a second run finds nothing.
    expect(await orderOf(live.number)).toMatchObject({ status: "PENDING_PAYMENT" });
    expect(await coralRow(1)).toMatchObject({ status: "RESERVED" });
    expect(await releaseExpiredOrders(now)).toEqual({ skipped: false, released: 0, failed: 0 });
  });

  test("an order is picked by its own state: no payment row needed, a paid order is left alone", async () => {
    const now = new Date();
    const noPayment = await place([coral(0)]);
    await db.payment.deleteMany({ where: { orderId: noPayment.orderId } });
    const paid = await place([coral(1)]);
    expect(await handleHitPayWebhook(...(Object.values(signedCompleted(paid)) as [Buffer, Headers]))).toEqual({ status: 200 });
    await expireHold(noPayment.orderId, now);
    await expireHold(paid.orderId, now); // the paid order's old time must not matter

    expect(await releaseExpiredOrders(now)).toMatchObject({ released: 1 });
    expect(await orderOf(noPayment.number)).toMatchObject({ status: "EXPIRED" });
    expect(await orderOf(paid.number)).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    expect(await coralRow(1)).toMatchObject({ status: "SOLD" });
  });

  test("the oldest holds go first, in batches, and one order's error does not stop the rest", async () => {
    const now = new Date();
    await resetData();
    f = await fixtures(4);
    const ps = [await place([coral(0)]), await place([coral(1)], 1), await place([coral(2)], 2), await place([coral(3)], 3)];
    // p2 expired longest ago, then p0, p3, p1
    await expireHold(ps[2]!.orderId, now, 40);
    await expireHold(ps[0]!.orderId, now, 30);
    await expireHold(ps[3]!.orderId, now, 20);
    await expireHold(ps[1]!.orderId, now, 10);

    const seen: string[] = [];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = (await import("@/modules/checkout/service")).releaseOrder;
    const flaky: typeof real = async (n, r, a, o) => {
      seen.push(n);
      if (n === ps[0]!.number) throw Object.assign(new Error("boom: shopper@example.com"), { name: "SomeError" });
      return real(n, r, a, o);
    };
    expect(await releaseExpiredOrders(now, { release: flaky, batch: 3 })).toEqual({ skipped: false, released: 2, failed: 1 });
    expect(seen).toEqual([ps[2]!.number, ps[0]!.number, ps[3]!.number]);
    const logged = error.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain(ps[0]!.number);
    expect(logged).toContain("SomeError");
    expect(logged).not.toContain("shopper@example.com");
    error.mockRestore();
    expect(await orderOf(ps[0]!.number)).toMatchObject({ status: "PENDING_PAYMENT" });
    expect(await orderOf(ps[1]!.number)).toMatchObject({ status: "PENDING_PAYMENT" }); // beyond the batch of 3
    // The next run takes the rest, including the one that failed.
    expect(await releaseExpiredOrders(now)).toMatchObject({ released: 2, failed: 0 });
  });

  test("expiry racing a payment: exactly one outcome", async () => {
    await resetData();
    f = await fixtures(20);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const outcomes = { paidFirst: 0, releasedFirst: 0 };
    for (let i = 0; i < 20; i++) {
      const now = new Date();
      const p = await place([coral(i), salt(1)]);
      await expireHold(p.orderId, now);
      const { raw, headers } = signedCompleted(p);
      // A spread from "the webhook starts up to 80 ms late" to "the release starts up to 40 ms late", so both orders of
      // arrival happen (the release opens its own lock connection first, so it starts a little behind at 0).
      const shift = [-80, -60, -40, -25, -10, 0, 5, 10, 20, 40][i % 10]!;
      const after = <T>(ms: number, fn: () => Promise<T>) => new Promise<void>((r) => setTimeout(r, ms)).then(fn);
      const [hook, run] = await Promise.all([
        after(Math.max(0, -shift), () => handleHitPayWebhook(raw, headers)),
        after(Math.max(0, shift), () => releaseExpiredOrders(now)),
      ]);
      expect(hook).toEqual({ status: 200 });
      expect(run).toMatchObject({ skipped: false, failed: 0 });

      const o = await orderOf(p.number);
      const c = await coralRow(i);
      // The payment is never lost: the order ends paid, whichever side got there first.
      expect(o.paymentStatus).toBe("PAID");
      expect(o.status).toBe("CONFIRMED");
      // Never a sold coral on an unpaid order, never released stock on a paid one.
      expect(c).toMatchObject({ status: "SOLD", soldChannel: "ONLINE", reservedOrderId: null });
      expect(o.reservations.filter((r) => r.status === "ACTIVE")).toHaveLength(0);
      expect(o.reservations.filter((r) => r.status === "CONSUMED").reduce((n, r) => n + r.quantity, 0)).toBe(1);
      if ((run as { released: number }).released) {
        // The release won, so the payment came late: it re-took the free items and the order is flagged for the owner.
        outcomes.releasedFirst++;
        expect(o).toMatchObject({ needsReview: true, reviewReason: "Paid after the hold expired; items were still available" });
      } else {
        outcomes.paidFirst++;
        expect(o).toMatchObject({ needsReview: false });
      }
    }
    warn.mockRestore();
    expect(await saltRow()).toMatchObject({ onHand: 30, reserved: 0 });
    expect(outcomes.paidFirst + outcomes.releasedFirst).toBe(20);
    // Both orders of arrival were exercised, so both paths above were checked.
    expect(outcomes.paidFirst).toBeGreaterThan(0);
    expect(outcomes.releasedFirst).toBeGreaterThan(0);
  }, 120_000);

  test("two workers never process the same run", async () => {
    const now = new Date();
    await resetData();
    f = await fixtures(3);
    const ps = [await place([coral(0)]), await place([coral(1)], 1), await place([coral(2)], 2)];
    for (const p of ps) await expireHold(p.orderId, now);
    const real = (await import("@/modules/checkout/service")).releaseOrder;
    let calls = 0;
    const slow: typeof real = async (n, r, a, o) => {
      calls++;
      await new Promise((res) => setTimeout(res, 150)); // keeps the first run inside its lock while the second tries
      return real(n, r, a, o);
    };
    const runs = await Promise.all([releaseExpiredOrders(now, { release: slow }), releaseExpiredOrders(now, { release: slow })]);
    expect(runs.filter((r) => r.skipped)).toHaveLength(1);
    expect(runs.filter((r) => !r.skipped)).toEqual([{ skipped: false, released: 3, failed: 0 }]);
    expect(calls).toBe(3);

    // The lock is released after a run, and after a run that throws.
    expect(await releaseExpiredOrders(now)).toMatchObject({ skipped: false });
    await expect(
      withWorkerLock(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await withWorkerLock(async () => 7)).toEqual({ skipped: false, value: 7 });
  });

  test("a worker that dies leaves no lock behind", async () => {
    const { Client } = await import("pg");
    const { WORKER_LOCK } = await import("@/modules/worker/lock");
    const dying = new Client({ connectionString: process.env.DATABASE_URL });
    await dying.connect();
    await dying.query("SELECT pg_advisory_lock($1, $2)", [...WORKER_LOCK]);
    expect(await withWorkerLock(async () => 1)).toEqual({ skipped: true });
    await dying.end(); // what a crashed process amounts to: its connection is gone
    await vi.waitFor(async () => expect(await withWorkerLock(async () => 1)).toEqual({ skipped: false, value: 1 }), { timeout: 3000 });
  });
});

// ── The outbox ──

const PAYLOAD: OrderEmailPayload = {
  number: "CF-10043",
  placedAt: "2026-12-01T03:00:00.000Z",
  paidAt: "2026-12-01T03:05:00.000Z",
  customer: { name: "Sam Tan", email: "sam@example.com", phone: null },
  items: [{ title: "Reef Salt", code: null, size: "20 kg", qty: 1, unitCents: 4_500, lineCents: 4_500 }],
  subtotalCents: 4_500,
  deliveryFeeCents: 0,
  totalCents: 4_500,
  currency: "SGD",
  fulfilment: { method: "COLLECTION", date: "2026-12-03", window: "12:00 – 16:00" },
  customerNote: null,
  reviewReason: null,
};
const queue = (over: { to?: string; template?: string; sendAfter?: Date } = {}) =>
  db.emailOutbox.create({
    data: {
      to: over.to ?? "sam@example.com",
      template: over.template ?? ORDER_CONFIRMATION_TEMPLATE,
      payload: PAYLOAD,
      ...(over.sendAfter ? { sendAfter: over.sendAfter } : { sendAfter: new Date(Date.now() - 60_000) }),
    },
  });

const recording = (fail?: (m: EmailMessage) => Error | null) => {
  const sent: EmailMessage[] = [];
  const transport: EmailTransport = {
    async send(m) {
      const e = fail?.(m);
      if (e) throw e;
      sent.push(m);
    },
  };
  return { sent, transport };
};

describe("email outbox", () => {
  test("the failed sign-ins email to the Owner is sent like the order emails", async () => {
    const now = new Date();
    const row = await db.emailOutbox.create({
      data: {
        to: "owner@example.com",
        template: "sign-in-alert",
        payload: { role: "Staff", account: "s***@example.com", failures: 10, minutes: 15, at: now.toISOString() },
        sendAfter: new Date(now.getTime() - 1000),
      },
    });
    const { sent, transport } = recording();
    expect(await sendDueEmails(now, transport)).toEqual({ sent: 1, failed: 0, retrying: 0, cancelled: 0 });
    expect(sent[0]).toMatchObject({
      id: row.id,
      to: "owner@example.com",
      subject: "Several failed sign-ins for the Staff account s***@example.com",
      order: "account",
    });
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "SENT" });
  });

  test("a due email is rendered, sent once and marked sent", async () => {
    const now = new Date();
    const row = await queue();
    const future = await queue({ sendAfter: new Date(now.getTime() + 60_000) });
    const { sent, transport } = recording();
    expect(await sendDueEmails(now, transport)).toEqual({ sent: 1, failed: 0, retrying: 0, cancelled: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: row.id, to: "sam@example.com", subject: "Your order CF-10043 is confirmed", order: "CF-10043" });
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "SENT", attempts: 0, lastError: null, sentAt: now });
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: future.id } })).toMatchObject({ status: "PENDING" });
    expect(await sendDueEmails(now, transport)).toEqual({ sent: 0, failed: 0, retrying: 0, cancelled: 0 });
  });

  test("order emails carry the saved phone", async () => {
    // The Owner's Store details (owner-controls Task 7): the worker reads them once a run and puts them in each email.
    await db.setting.create({ data: { key: STORE_KEY, value: { phone: "+65 6123 4567" } } });
    await queue();
    const dir = mkdtempSync(join(tmpdir(), "cf-worker-emails-"));
    expect(await sendDueEmails(new Date(), logTransport({ dir }))).toEqual({ sent: 1, failed: 0, retrying: 0, cancelled: 0 });
    const [file] = readdirSync(dir).filter((n) => n.endsWith(".txt"));
    const text = readFileSync(join(dir, file!), "utf8");
    expect(text).toContain("Phone: +65 6123 4567");
    expect(text).toContain("Email: Email to be confirmed");
  });

  test("emails retry with backoff and stop at five", async () => {
    const t0 = new Date("2026-12-01T10:00:00Z");
    const row = await queue({ sendAfter: t0 });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { transport } = recording(() => Object.assign(new Error("Resend answered 500"), { name: "EmailSendError" }));
    const at = (min: number) => new Date(t0.getTime() + min * 60_000);
    const state = () => db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } });

    let now = t0;
    // After attempts 1 to 4 the wait is 1, 5, 15 and 60 minutes.
    for (const [attempts, wait] of [
      [1, 1],
      [2, 5],
      [3, 15],
      [4, 60],
    ] as const) {
      expect(await sendDueEmails(now, transport)).toEqual({ sent: 0, failed: 0, retrying: 1, cancelled: 0 });
      const s = await state();
      expect(s).toMatchObject({ status: "PENDING", attempts, lastError: "EmailSendError: Resend answered 500" });
      expect(s.sendAfter).toEqual(new Date(now.getTime() + wait * 60_000));
      // Not due a second early.
      expect(await sendDueEmails(new Date(s.sendAfter.getTime() - 1000), transport)).toEqual({ sent: 0, failed: 0, retrying: 0, cancelled: 0 });
      now = s.sendAfter;
    }
    expect(now).toEqual(at(1 + 5 + 15 + 60));
    // The fifth failure ends it.
    expect(await sendDueEmails(now, transport)).toEqual({ sent: 0, failed: 1, retrying: 0, cancelled: 0 });
    expect(await state()).toMatchObject({ status: "FAILED", attempts: 5 });
    expect(await sendDueEmails(at(10_000), transport)).toEqual({ sent: 0, failed: 0, retrying: 0, cancelled: 0 });
    error.mockRestore();
  });

  test("a retry that works marks the row sent and clears the error", async () => {
    const t0 = new Date();
    const row = await queue({ sendAfter: t0 });
    let fail = true;
    const { transport } = recording(() => (fail ? new Error("down") : null));
    expect(await sendDueEmails(t0, transport)).toMatchObject({ retrying: 1, cancelled: 0 });
    fail = false;
    const later = new Date(t0.getTime() + 61_000);
    expect(await sendDueEmails(later, transport)).toMatchObject({ sent: 1 });
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "SENT", attempts: 1, lastError: null });
  });

  test("an address that isn't an email fails at once, with no retry and no send", async () => {
    const now = new Date();
    const row = await queue({ to: "Email to be confirmed" });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { sent, transport } = recording();
    expect(await sendDueEmails(now, transport)).toEqual({ sent: 0, failed: 1, retrying: 0, cancelled: 0 });
    expect(sent).toHaveLength(0);
    expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      status: "FAILED",
      attempts: 1,
      lastError: "Recipient isn't a valid email address",
    });
    const logged = error.mock.calls.map((c) => c.join(" ")).join("\n");
    expect(logged).toContain("order-confirmation");
    expect(logged).toContain("CF-10043");
    error.mockRestore();
  });

  test("an unknown template or a broken payload fails at once", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const a = await queue({ template: "mystery" });
    const b = await db.emailOutbox.create({ data: { to: "sam@example.com", template: ORDER_CONFIRMATION_TEMPLATE, payload: { number: "CF-10044" } } });
    const { sent, transport } = recording();
    expect(await sendDueEmails(new Date(), transport)).toEqual({ sent: 0, failed: 2, retrying: 0, cancelled: 0 });
    expect(sent).toHaveLength(0);
    for (const r of [a, b]) expect(await db.emailOutbox.findUniqueOrThrow({ where: { id: r.id } })).toMatchObject({ status: "FAILED" });
    error.mockRestore();
  });

  test("two workers never send the same email, and at most 20 are taken at a time", async () => {
    const now = new Date();
    for (let i = 0; i < 25; i++) await queue();
    let sentCount = 0;
    const transport: EmailTransport = {
      async send() {
        sentCount++;
        await new Promise((r) => setTimeout(r, 5));
      },
    };
    const [a, b] = await Promise.all([sendDueEmails(now, transport), sendDueEmails(now, transport)]);
    expect(a.sent + b.sent).toBe(25);
    expect(sentCount).toBe(25);
    expect(await db.emailOutbox.count({ where: { status: "SENT" } })).toBe(25);

    // A single run takes 20.
    for (let i = 0; i < 25; i++) await queue();
    expect((await sendDueEmails(now, transport)).sent).toBe(20);
  });

  test("a row claimed by a worker that died comes due again after ten minutes", async () => {
    const now = new Date();
    const row = await queue();
    // Simulate the claim alone: sendAfter moves ten minutes ahead.
    await db.$executeRaw`UPDATE "EmailOutbox" SET "sendAfter" = ${new Date(now.getTime() + 10 * 60_000)} WHERE id = ${row.id}`;
    const { sent, transport } = recording();
    expect((await sendDueEmails(new Date(now.getTime() + 9 * 60_000), transport)).sent).toBe(0);
    expect((await sendDueEmails(new Date(now.getTime() + 10 * 60_000 + 1000), transport)).sent).toBe(1);
    expect(sent).toHaveLength(1);
  });
});

describe("pruning", () => {
  test("an order that has stopped waiting for payment loses the visitor's key, whatever ended it (re-review N3)", async () => {
    const open = await place([coral(0)]);
    const ended = await place([coral(1)], 1);
    // Ended some other way than the webhook or a release (a staff fix in the database, say): the key is still there.
    await db.order.update({ where: { id: ended.orderId }, data: { status: "CANCELLED" } });
    expect((await db.order.findUniqueOrThrow({ where: { id: ended.orderId } })).placedIpKey).not.toBeNull();
    expect(await clearEndedHoldKeys()).toBe(1);
    expect((await db.order.findUniqueOrThrow({ where: { id: ended.orderId } })).placedIpKey).toBeNull();
    expect((await db.order.findUniqueOrThrow({ where: { id: open.orderId } })).placedIpKey).toBe("203.0.113.9");
    expect(await clearEndedHoldKeys()).toBe(0);
  });

  test("login failures older than 30 days go, at most 1,000 a run; newer ones stay (security review L7)", async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 31 * 86_400_000);
    const recent = new Date(now.getTime() - 29 * 86_400_000);
    await db.loginFailure.createMany({
      data: [
        ...Array.from({ length: 1_003 }, (_, i) => ({ key: `pair:10.0.0.${i % 250}|a@example.com`, createdAt: old })),
        ...Array.from({ length: 4 }, () => ({ key: "ip:10.0.0.1", createdAt: recent })),
      ],
    });
    expect(await pruneLoginFailures(now)).toBe(1_000);
    expect(await pruneLoginFailures(now)).toBe(3);
    expect(await pruneLoginFailures(now)).toBe(0);
    expect(await db.loginFailure.count()).toBe(4);
  });

  test("request limits whose window ended over a day ago go, at most 1,000 a run; open and recent ones stay", async () => {
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const day = 86_400_000;
    await db.requestLimit.createMany({
      data: [
        // Started 2 days ago: whatever its window (an hour at most), it ended over a day ago.
        ...Array.from({ length: 1_002 }, (_, i) => ({ key: `checkout:10.0.${i >> 8}.${i & 255}`, windowStart: ago(2 * day), count: 3 })),
        // Started a day and a minute ago: a window of the longest length (an hour) would have ended under a day ago, so it stays.
        { key: "lookup:10.9.0.1", windowStart: ago(day + 60_000), count: 1 },
        // Open right now.
        { key: "bag:10.9.0.2", windowStart: ago(10_000), count: 5 },
      ],
    });
    expect(await pruneRequestLimits(now)).toBe(1_000);
    expect(await pruneRequestLimits(now)).toBe(2);
    expect(await pruneRequestLimits(now)).toBe(0);
    expect((await db.requestLimit.findMany({ orderBy: { key: "asc" } })).map((r) => r.key)).toEqual(["bag:10.9.0.2", "lookup:10.9.0.1"]);
  });

  test("an open window keeps counting after a prune (limitRequest)", async () => {
    expect((await limitRequest("retry:10.9.0.3", 2, 60_000)).ok).toBe(true);
    await pruneRequestLimits(new Date());
    expect((await limitRequest("retry:10.9.0.3", 2, 60_000)).ok).toBe(true);
    expect((await limitRequest("retry:10.9.0.3", 2, 60_000)).ok).toBe(false);
    // A key whose row was pruned starts a new window.
    await db.requestLimit.update({ where: { key: "retry:10.9.0.3" }, data: { windowStart: new Date(Date.now() - 2 * 86_400_000) } });
    expect(await pruneRequestLimits(new Date())).toBe(1);
    expect((await limitRequest("retry:10.9.0.3", 2, 60_000)).ok).toBe(true);
  });

  test("bad-signature events older than 30 days go, at most 1,000 a run; signed ones stay", async () => {
    const now = new Date();
    const old = new Date(now.getTime() - 31 * 86_400_000);
    const recent = new Date(now.getTime() - 5 * 86_400_000);
    const rows = (n: number, signatureValid: boolean, receivedAt: Date, tag: string) =>
      Array.from({ length: n }, (_, i) => ({ dedupeKey: `${tag}:${i}`, eventType: "x", signatureValid, payload: {}, receivedAt }));
    await db.paymentEvent.createMany({
      data: [...rows(1_005, false, old, "old-bad"), ...rows(3, false, recent, "recent-bad"), ...rows(3, true, old, "old-good")],
    });
    expect(await pruneBadSignatureEvents(now)).toBe(1_000);
    expect(await pruneBadSignatureEvents(now)).toBe(5);
    expect(await pruneBadSignatureEvents(now)).toBe(0);
    expect(await db.paymentEvent.count({ where: { signatureValid: false } })).toBe(3);
    expect(await db.paymentEvent.count({ where: { signatureValid: true } })).toBe(3);
  });
});

describe("webhook bodies the database can't hold", () => {
  test("a signed completed event with a lone surrogate in the name ends with the order paid", async () => {
    const p = await place([coral(0), salt(1)]);
    const { raw, headers } = signedCompleted(p, "Sam \ud800 Tan");
    expect(raw.toString("utf8")).toContain("\\ud800");
    expect(await handleHitPayWebhook(raw, headers)).toEqual({ status: 200 });
    expect(await orderOf(p.number)).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });
    const ev = await db.paymentEvent.findFirstOrThrow({ where: { signatureValid: true } });
    expect(ev.processedAt).not.toBeNull();
  });

  test("an amount that arrives as a JSON number is read; an odd one is a mismatch", async () => {
    const send = async (p: Placed, amount: unknown) => {
      const body = {
        id: p.requestId,
        amount,
        currency: "SGD",
        status: "completed",
        reference_number: p.number,
        payments: [{ id: `pay_${randomUUID().slice(0, 6)}`, amount, currency: "SGD", payment_type: "paynow_online" }],
      };
      const raw = Buffer.from(JSON.stringify(body), "utf8");
      return handleHitPayWebhook(
        raw,
        new Headers({ "hitpay-signature": createHmac("sha256", FAKE.salt).update(raw).digest("hex"), "hitpay-event-type": "completed" }),
      );
    };
    // coral 12000 + salt 4500 = 165 dollars, no fee for collection
    const good = await place([coral(0), salt(1)]);
    expect(good.amount).toBe("165.00");
    expect(await send(good, 165)).toEqual({ status: 200 });
    expect(await orderOf(good.number)).toMatchObject({ status: "CONFIRMED", paymentStatus: "PAID" });

    const odd = await place([coral(1), salt(1)]);
    expect(await send(odd, 165.001)).toEqual({ status: 200 });
    expect(await orderOf(odd.number)).toMatchObject({
      status: "PENDING_PAYMENT",
      needsReview: true,
      reviewReason: "Paid amount doesn't match the order total",
    });
    expect(await coralRow(1)).toMatchObject({ status: "RESERVED" });
  });
});

describe("the worker script", () => {
  test("starts, runs, sends a queued email, and stops cleanly on SIGTERM", async () => {
    await queue();
    const now = new Date();
    const a = await place([coral(0)]);
    await expireHold(a.orderId, now);
    const out: string[] = [];
    const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "--require", "./scripts/server-only-shim.cjs", "scripts/worker.ts"], {
      env: { ...process.env, WORKER_INTERVAL_SECONDS: "1", EMAIL_TRANSPORT: "log" },
    });
    child.stdout.on("data", (d: Buffer) => out.push(d.toString()));
    child.stderr.on("data", (d: Buffer) => out.push(d.toString()));
    const exited = new Promise<number | null>((r) => child.on("exit", (c) => r(c)));
    await vi.waitFor(() => expect(out.join("")).toMatch(/released 1; emails sent 1/), { timeout: 20_000, interval: 200 });
    child.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(out.join("")).toContain("[worker] stopped");
    expect(await orderOf(a.number)).toMatchObject({ status: "EXPIRED" });
    expect(await db.emailOutbox.count({ where: { status: "SENT" } })).toBe(1);
    // Each run leaves its heartbeat: when, and what it did (the run that did the work, or a later one with nothing to do).
    const beat = await readHeartbeat(db);
    expect(beat).not.toBeNull();
    expect(beat!.ok).toBe(true);
    expect(Math.abs(Date.now() - beat!.at.getTime())).toBeLessThan(30_000);
    expect(workerState(beat, new Date())).toBe("ok");
  }, 40_000);

  test("the heartbeat is one Setting row, replaced by each run", async () => {
    expect(await readHeartbeat(db)).toBeNull();
    const first = new Date("2026-12-03T04:00:00Z");
    await recordHeartbeat({ at: first, ok: true, released: 1, sent: 2, failedSteps: [] }, db);
    await recordHeartbeat({ at: new Date(first.getTime() + 30_000), ok: false, released: 0, sent: 0, failedSteps: ["emails"] }, db);
    expect(await db.setting.count({ where: { key: HEARTBEAT_KEY } })).toBe(1);
    expect(await readHeartbeat(db)).toEqual({ at: new Date(first.getTime() + 30_000), ok: false, released: 0, sent: 0, failedSteps: ["emails"] });
  });

  test("a run is skipped whole while another worker holds the run lock", async () => {
    const { Client } = await import("pg");
    const { WORKER_RUN_LOCK } = await import("@/modules/worker/lock");
    await queue();
    const a = await place([coral(0)]);
    await expireHold(a.orderId, new Date());
    // Another worker is mid-run: it holds the run lock on its own connection.
    const other = new Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    await other.query("SELECT pg_advisory_lock($1, $2)", [...WORKER_RUN_LOCK]);
    const out: string[] = [];
    const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "--require", "./scripts/server-only-shim.cjs", "scripts/worker.ts"], {
      env: { ...process.env, WORKER_INTERVAL_SECONDS: "1", EMAIL_TRANSPORT: "log" },
    });
    child.stdout.on("data", (d: Buffer) => out.push(d.toString()));
    child.stderr.on("data", (d: Buffer) => out.push(d.toString()));
    const exited = new Promise<number | null>((r) => child.on("exit", (c) => r(c)));
    try {
      await vi.waitFor(() => expect(out.join("").match(/run skipped: another worker is running/g)?.length ?? 0).toBeGreaterThanOrEqual(2), {
        timeout: 20_000,
        interval: 200,
      });
      // Nothing was done while skipped: the hold is still there and the email still queued.
      expect(await orderOf(a.number)).toMatchObject({ status: "PENDING_PAYMENT" });
      expect(await db.emailOutbox.count({ where: { status: "SENT" } })).toBe(0);
      expect(out.join("")).not.toMatch(/run done/);
      // Once the other worker lets go, the next run does the work.
      await other.end();
      await vi.waitFor(() => expect(out.join("")).toMatch(/released 1; emails sent 1/), { timeout: 20_000, interval: 200 });
    } finally {
      child.kill("SIGTERM");
      await other.end().catch(() => {});
    }
    expect(await exited).toBe(0);
    expect(await orderOf(a.number)).toMatchObject({ status: "EXPIRED" });
  }, 60_000);
});
