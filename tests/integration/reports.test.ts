import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { actorOf, call, createUser, db, enableTwoFactor, headersFor, resetData, signIn, totp, CHANGI_ROAD } from "./helpers";
import { GET as exportRoute } from "@/app/api/reports/export/route";
import { exportReport } from "@/modules/reports/export";
import { paymentMethodLabel } from "@/modules/payments/method-label";
import { livestockReport } from "@/modules/reports/livestock";
import { paymentsReconciliation } from "@/modules/reports/reconciliation";
import type { ReportQuery } from "@/modules/reports/range";
import { salesBySection, salesReport } from "@/modules/reports/sales";
import { inventoryValuation } from "@/modules/reports/valuation";

/**
 * Reports (Phase 6 Task 4) on a fixed data set with exact expected numbers. The range is 1 Nov – 1 Dec 2026 in
 * Singapore, which in UTC runs from 16:00 on 31 Oct to 15:59:59.999 on 1 Dec, so orders paid either side of Singapore
 * midnight pin the day, week and month buckets and the range edges.
 */

afterAll(async () => {
  await db.$disconnect();
});

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U, dev: U;
const RANGE = { from: "2026-11-01", to: "2026-12-01" };
const q = (over: Partial<ReportQuery> = {}): ReportQuery => ({ report: "sales", group: "day", ...RANGE, ...over });
const at = (iso: string) => new Date(iso);

/** The fixed data set. Customer names are set so the tests can show they never reach a report. */
async function fixtures() {
  owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
  dev = await createUser({ email: "dev@example.test", role: "DEVELOPER", name: "Dee Dev" });

  const cat = (name: string, slug: string, parentId?: string, extra: object = {}) => db.category.create({ data: { name, slug, parentId, ...extra } });
  const corals = await cat("Corals", "corals", undefined, { isLivestock: true });
  const sps = await cat("SPS", "sps", corals.id, { isLivestock: true, specimenCode: "SPS" });
  const marine = await cat("Marine life", "marine-life");
  const fish = await cat("Fish", "fish", marine.id);
  const inverts = await cat("Invertebrates", "invertebrates", marine.id);
  const equipment = await cat("Equipment", "equipment");
  const additives = await cat("Additives", "additives");
  const pumps = await cat("Pumps", "pumps", equipment.id); // a deeper category still belongs to its section
  const clearance = await cat("Clearance", "clearance", additives.id, { status: "HIDDEN" }); // hidden: still Additives
  const gifts = await cat("Gift cards", "gift-cards"); // in no shop section: "Other"

  const product = (categoryId: string, name: string, slug: string, inventoryModel: "QUANTITY" | "SPECIMEN" = "QUANTITY") =>
    db.product.create({ data: { categoryId, name, slug, inventoryModel, status: "PUBLISHED" } });
  const species = await product(sps.id, "Fox Flame Acropora", "fox-flame", "SPECIMEN");
  const clown = await product(fish.id, "Ocellaris Clownfish", "clown");
  const shrimp = await product(inverts.id, "Cleaner Shrimp", "shrimp");
  const pump = await product(pumps.id, "Return Pump", "pump");
  const salt = await product(additives.id, "Reef Salt", "salt");
  const mandarin = await product(fish.id, "Mandarin Dragonet", "mandarin", "SPECIMEN"); // unique fish, with their own IDs
  // For the section mapping (January order): filed directly under section roots, in a hidden category, in no section.
  const fragPack = await product(corals.id, "Mixed Frag Pack", "frag-pack");
  const heater = await product(equipment.id, "Titanium Heater", "heater");
  const oldSalt = await product(clearance.id, "Old Salt", "old-salt");
  const giftCard = await product(gifts.id, "Gift Card", "gift-card");

  const variant = async (
    productId: string,
    name: string,
    sku: string,
    priceCents: number,
    costCents: number | null,
    onHand: number | null,
    archived = false,
  ) => {
    const v = await db.productVariant.create({ data: { productId, name, sku, priceCents, costCents, status: archived ? "ARCHIVED" : "ACTIVE" } });
    if (onHand !== null) await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: v.id, onHand } });
    return v;
  };
  const vClown = await variant(clown.id, "Each", "SKU-CLOWN", 3_500, 1_500, 6);
  const vShrimp = await variant(shrimp.id, "Each", "SKU-SHRIMP", 2_500, null, 5);
  const vPump = await variant(pump.id, "DC 6000", "SKU-PUMP", 25_000, 18_000, 3);
  const vDoser = await variant(pump.id, "Doser", "SKU-DOSER", 9_000, 5_000, null); // a cost but no stock record yet
  const vSalt20 = await variant(salt.id, "20 kg", "SKU-SALT20", 4_500, 3_000, 10);
  const vSalt10 = await variant(salt.id, "10 kg", "SKU-SALT10", 2_500, null, 4);
  await variant(salt.id, "5 kg", "SKU-SALT5", 1_500, 1_000, 7, true); // archived: not counted anywhere
  // The January products' sizes are archived since, so valuation doesn't see them.
  const [vFrag, vHeater, vOld, vGift] = [
    await variant(fragPack.id, "Pack", "SKU-FRAG", 3_000, null, null, true),
    await variant(heater.id, "300 W", "SKU-HEATER", 4_000, null, null, true),
    await variant(oldSalt.id, "Bag", "SKU-OLD", 1_000, null, null, true),
    await variant(giftCard.id, "S$50", "SKU-GIFT", 5_000, null, null, true),
  ];

  // ── Corals ──
  const coral = (n: number, data: object) =>
    db.specimen.create({
      data: { code: `CF-SPS-${String(n).padStart(4, "0")}`, outletId: CHANGI_ROAD, productId: species.id, priceCents: 12_000, status: "AVAILABLE", ...data },
    });
  const c1 = await coral(1, {
    firstPublishedAt: at("2026-10-20T02:00:00Z"),
    status: "SOLD",
    soldChannel: "ONLINE",
    soldAt: at("2026-11-02T03:00:00Z"),
    soldPriceCents: 12_000,
  });
  await coral(2, {
    firstPublishedAt: at("2026-11-05T00:00:00Z"),
    status: "SOLD",
    soldChannel: "IN_STORE",
    soldAt: at("2026-11-08T12:00:00Z"),
    soldPriceCents: 9_000,
  });
  await coral(3, { firstPublishedAt: at("2026-11-10T00:00:00Z") });
  const c4 = await coral(4, { firstPublishedAt: at("2026-11-12T00:00:00Z"), status: "UNAVAILABLE", unavailableReason: "LOST" });
  const c5 = await coral(5, { firstPublishedAt: at("2026-09-01T00:00:00Z"), status: "UNAVAILABLE", unavailableReason: "LOST" });
  const c6 = await coral(6, { firstPublishedAt: at("2026-08-01T00:00:00Z") }); // lost in the range, then the loss was undone
  // Published 00:30 on 30 Nov and sold 00:30 on 1 Dec, Singapore time (both the day before in UTC).
  await coral(7, {
    firstPublishedAt: at("2026-11-29T16:30:00Z"),
    status: "SOLD",
    soldChannel: "IN_STORE",
    soldAt: at("2026-11-30T16:30:00Z"),
    soldPriceCents: 15_000,
  });
  await coral(8, {
    firstPublishedAt: at("2026-11-20T00:00:00Z"),
    status: "SOLD",
    soldChannel: "ONLINE",
    soldAt: at("2026-12-01T16:00:00Z"),
    soldPriceCents: 12_000,
  }); // 2 Dec
  await coral(9, { status: "SOLD", soldChannel: "IN_STORE", soldAt: at("2026-11-15T00:00:00Z"), soldPriceCents: 5_000 }); // never published here
  const loss = (specimenId: string, createdAt: string, type: "LIVESTOCK_LOSS" | "REVERSAL" = "LIVESTOCK_LOSS") =>
    db.inventoryMovement.create({ data: { specimenId, type, quantityDelta: 0, createdAt: at(createdAt) } });
  await loss(c4.id, "2026-11-25T05:00:00Z");
  await loss(c5.id, "2026-10-15T05:00:00Z");
  await loss(c6.id, "2026-11-15T05:00:00Z");
  await loss(c6.id, "2026-11-16T05:00:00Z", "REVERSAL");
  // Unique fish: one published and sold online, one published and lost, both in the range.
  const fishSpecimen = (n: number, data: object) =>
    db.specimen.create({
      data: { code: `CF-FSH-${String(n).padStart(4, "0")}`, outletId: CHANGI_ROAD, productId: mandarin.id, priceCents: 8_000, status: "AVAILABLE", ...data },
    });
  await fishSpecimen(1, {
    firstPublishedAt: at("2026-11-03T00:00:00Z"),
    status: "SOLD",
    soldChannel: "ONLINE",
    soldAt: at("2026-11-05T12:00:00Z"),
    soldPriceCents: 8_000,
  });
  const f2 = await fishSpecimen(2, { firstPublishedAt: at("2026-11-04T00:00:00Z"), status: "UNAVAILABLE", unavailableReason: "LOST" });
  await loss(f2.id, "2026-11-06T00:00:00Z");

  // ── Orders ──
  let n = 10_000;
  const customer = await db.customer.create({ data: { email: "ana.lim@example.com", name: "Ana Lim", phone: "+6581234567" } });
  type Line = { productId: string; variantId?: string; specimenId?: string; name: string; price: number; qty?: number };
  type Pay = {
    amount: number;
    /** What HitPay actually took, when it differs from what was asked for (an amount mismatch). */
    taken?: number;
    paidAt?: string;
    status?: "COMPLETED" | "REFUNDED" | "CREATED";
    refunded?: number;
    fee?: unknown;
    method?: string;
  };
  async function order(o: {
    status?: "PENDING_PAYMENT" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "EXPIRED";
    fulfilment?: "UNFULFILLED" | "CANCELLED";
    paymentStatus: "UNPAID" | "PAID" | "PARTIALLY_REFUNDED" | "REFUNDED" | "EXPIRED";
    delivery?: number;
    discount?: number;
    lines: Line[];
    pays: Pay[];
  }) {
    n += 1;
    const number = `CF-${n}`;
    const subtotal = o.lines.reduce((s, l) => s + l.price * (l.qty ?? 1), 0);
    const made = await db.order.create({
      data: {
        number,
        customerId: customer.id,
        contactEmail: customer.email,
        contactName: customer.name,
        contactPhone: customer.phone,
        status: o.status ?? "CONFIRMED",
        paymentStatus: o.paymentStatus,
        fulfilmentStatus: o.fulfilment ?? "UNFULFILLED",
        fulfilmentMethod: o.delivery ? "DELIVERY" : "COLLECTION",
        subtotalCents: subtotal,
        deliveryFeeCents: o.delivery ?? 0,
        discountCents: o.discount ?? 0,
        totalCents: subtotal + (o.delivery ?? 0) - (o.discount ?? 0),
        items: {
          create: o.lines.map((l) => ({
            productId: l.productId,
            variantId: l.variantId,
            specimenId: l.specimenId,
            productName: l.name,
            unitPriceCents: l.price,
            quantity: l.qty ?? 1,
            lineTotalCents: l.price * (l.qty ?? 1),
          })),
        },
      },
    });
    for (const [i, p] of o.pays.entries()) {
      const pay = await db.payment.create({
        data: {
          orderId: made.id,
          providerPaymentRequestId: `req-${n}-${i}`,
          providerPaymentId: p.status === "CREATED" ? null : `pay-${n}-${i}`,
          amountCents: p.amount,
          takenCents: p.taken ?? null,
          status: p.status ?? "COMPLETED",
          method: p.status === "CREATED" ? null : (p.method ?? "paynow_online"),
          paidAt: p.paidAt ? at(p.paidAt) : null,
          refundedCents: p.refunded ?? 0,
        },
      });
      if (p.fee !== undefined) {
        // HitPay's completed event, as stored after verification, carrying the fee for this payment (and a decoy for another).
        await db.paymentEvent.create({
          data: {
            paymentId: pay.id,
            dedupeKey: `${pay.providerPaymentRequestId}:completed:${pay.providerPaymentId}`,
            eventType: "completed",
            signatureValid: true,
            payload: {
              id: pay.providerPaymentRequestId,
              status: "completed",
              name: customer.name,
              payments: [
                { id: "pay-someone-else", status: "failed", fees: "8.88" },
                { id: pay.providerPaymentId, status: "succeeded", fees: p.fee },
              ],
            },
          },
        });
      }
    }
    return made;
  }

  const coralLine = (specimenId: string): Line => ({ productId: species.id, specimenId, name: "Fox Flame Acropora", price: 12_000 });
  // CF-10001: paid 11:00 on 2 Nov; a coral and delivery. Fee S$0.47, plus a bad-signature copy claiming S$9.99.
  const a = await order({
    paymentStatus: "PAID",
    delivery: 1_500,
    lines: [coralLine(c1.id)],
    pays: [{ amount: 13_500, paidAt: "2026-11-02T03:00:00Z", fee: "0.47" }],
  });
  const aPay = await db.payment.findFirstOrThrow({ where: { orderId: a.id } });
  await db.paymentEvent.create({
    data: {
      paymentId: aPay.id,
      dedupeKey: "invalid:abc",
      eventType: "completed",
      signatureValid: false,
      payload: { payments: [{ id: aPay.providerPaymentId, fees: "9.99" }] },
    },
  });
  // CF-10002: paid 23:59:59 on 30 Nov (Singapore), S$20 refunded.
  await order({
    paymentStatus: "PARTIALLY_REFUNDED",
    lines: [{ productId: salt.id, variantId: vSalt20.id, name: "Reef Salt", price: 4_500, qty: 2 }],
    pays: [{ amount: 9_000, paidAt: "2026-11-30T15:59:59Z", refunded: 2_000, fee: "0.30" }],
  });
  // CF-10003: paid 00:00 on 1 Dec (Singapore; still 30 Nov in UTC), cancelled after payment (its stock came back) and
  // refunded in full: not supplied.
  await order({
    paymentStatus: "REFUNDED",
    status: "CANCELLED",
    fulfilment: "CANCELLED",
    delivery: 1_500,
    lines: [
      { productId: pump.id, variantId: vPump.id, name: "Return Pump", price: 25_000 },
      { productId: clown.id, variantId: vClown.id, name: "Ocellaris Clownfish", price: 3_500, qty: 2 },
    ],
    pays: [{ amount: 33_500, paidAt: "2026-11-30T16:00:00Z", status: "REFUNDED", refunded: 33_500, fee: "1.10", method: "card" }],
  });
  // CF-10004: paid twice for one S$35 order (needs review). The second event's fee can't be read.
  await order({
    paymentStatus: "PAID",
    delivery: 1_000,
    lines: [{ productId: shrimp.id, variantId: vShrimp.id, name: "Cleaner Shrimp", price: 2_500 }],
    pays: [
      { amount: 3_500, paidAt: "2026-11-10T02:00:00Z", fee: "0.20" },
      { amount: 3_500, paidAt: "2026-11-10T02:05:00Z", fee: "abc" },
    ],
  });
  // CF-10005: still awaiting payment.
  await order({
    status: "PENDING_PAYMENT",
    paymentStatus: "UNPAID",
    lines: [{ productId: clown.id, variantId: vClown.id, name: "Ocellaris Clownfish", price: 3_500 }],
    pays: [{ amount: 3_500, status: "CREATED" }],
  });
  // CF-10006: paid after its hold expired (EXPIRED but PAID), its items not sold to it: money was taken, so it counts in
  // Sales, but the shop didn't supply it.
  await order({
    status: "EXPIRED",
    paymentStatus: "PAID",
    lines: [{ productId: clown.id, variantId: vClown.id, name: "Ocellaris Clownfish", price: 3_500 }],
    pays: [{ amount: 3_500, paidAt: "2026-11-20T04:00:00Z" }],
  });
  // CF-10007: paid 23:59 on 31 Oct (Singapore): before the range.
  await order({
    paymentStatus: "PAID",
    lines: [{ productId: salt.id, variantId: vSalt10.id, name: "Reef Salt", price: 2_500 }],
    pays: [{ amount: 2_500, paidAt: "2026-10-31T15:59:00Z" }],
  });
  // CF-10008: paid 00:00 on 1 Nov (Singapore; 31 Oct in UTC): inside the range.
  await order({
    paymentStatus: "PAID",
    lines: [{ productId: salt.id, variantId: vSalt10.id, name: "Reef Salt", price: 2_500 }],
    pays: [{ amount: 2_500, paidAt: "2026-10-31T16:00:00Z" }],
  });
  // CF-10009: cancelled by the shopper before paying (fulfilment left UNFULFILLED).
  await order({
    status: "CANCELLED",
    paymentStatus: "EXPIRED",
    lines: [{ productId: clown.id, variantId: vClown.id, name: "Ocellaris Clownfish", price: 3_500 }],
    pays: [{ amount: 3_500, status: "CREATED" }],
  });
  // CF-10010: paid on 10 Jan 2027 (outside the main range), for the section mapping. Products filed directly under
  // Corals and Equipment, one in a hidden category, one in no section; and a S$10 discount (unused by checkout today).
  await order({
    paymentStatus: "PAID",
    discount: 1_000,
    lines: [
      { productId: fragPack.id, variantId: vFrag.id, name: "Mixed Frag Pack", price: 3_000, qty: 2 },
      { productId: heater.id, variantId: vHeater.id, name: "Titanium Heater", price: 4_000 },
      { productId: oldSalt.id, variantId: vOld.id, name: "Old Salt", price: 1_000 },
      { productId: giftCard.id, variantId: vGift.id, name: "Gift Card", price: 5_000 },
    ],
    pays: [{ amount: 15_000, paidAt: "2027-01-10T04:00:00Z" }],
  });
  // CF-10011: HitPay took S$1.00 of a S$35 order at 10:00 on 15 Nov (an amount that didn't match), then the hold
  // expired and the review isn't resolved yet. Never a paid order, so not in Sales; but the money is in HitPay's payout.
  await order({
    status: "EXPIRED",
    paymentStatus: "EXPIRED",
    lines: [{ productId: clown.id, variantId: vClown.id, name: "Ocellaris Clownfish", price: 3_500 }],
    pays: [{ amount: 3_500, taken: 100, paidAt: "2026-11-15T02:00:00Z" }],
  });
  void vDoser;
}

beforeEach(async () => {
  await resetData();
  await fixtures();
});

const ok = <T extends object>(r: ({ ok: true } & T) | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe("sales", () => {
  test("by Singapore day, with every day of the range listed", async () => {
    const r = ok(await salesReport(actorOf(owner), q()));
    expect(r.capped).toBe(false);
    expect(r.rows).toHaveLength(31);
    expect(r.rows[0]!.key).toBe("2026-11-01");
    expect(r.rows.at(-1)!.key).toBe("2026-12-01");
    const busy = r.rows
      .filter((x) => x.orders > 0)
      .map(({ key, orders, grossCents, refundsCents, netCents, averageCents }) => ({ key, orders, grossCents, refundsCents, netCents, averageCents }));
    expect(busy).toEqual([
      { key: "2026-11-01", orders: 1, grossCents: 2_500, refundsCents: 0, netCents: 2_500, averageCents: 2_500 },
      { key: "2026-11-02", orders: 1, grossCents: 13_500, refundsCents: 0, netCents: 13_500, averageCents: 13_500 },
      { key: "2026-11-10", orders: 1, grossCents: 7_000, refundsCents: 0, netCents: 7_000, averageCents: 7_000 },
      { key: "2026-11-20", orders: 1, grossCents: 3_500, refundsCents: 0, netCents: 3_500, averageCents: 3_500 },
      { key: "2026-11-30", orders: 1, grossCents: 9_000, refundsCents: 2_000, netCents: 7_000, averageCents: 7_000 },
      { key: "2026-12-01", orders: 1, grossCents: 33_500, refundsCents: 33_500, netCents: 0, averageCents: 0 },
    ]);
    const quiet = r.rows.find((x) => x.key === "2026-11-03")!;
    expect(quiet).toMatchObject({ label: "Tue 3 Nov 2026", orders: 0, grossCents: 0, averageCents: null });
    expect(r.total).toEqual({ orders: 6, grossCents: 69_000, refundsCents: 35_500, netCents: 33_500, averageCents: 5_583 });
  });

  test("weeks start on Monday and months follow the Singapore calendar", async () => {
    const weeks = ok(await salesReport(actorOf(owner), q({ group: "week" })));
    expect(weeks.rows.map((x) => [x.key, x.orders, x.grossCents, x.refundsCents, x.netCents, x.averageCents])).toEqual([
      ["2026-10-26", 1, 2_500, 0, 2_500, 2_500], // Sunday 1 Nov belongs to the week starting Monday 26 Oct
      ["2026-11-02", 1, 13_500, 0, 13_500, 13_500],
      ["2026-11-09", 1, 7_000, 0, 7_000, 7_000],
      ["2026-11-16", 1, 3_500, 0, 3_500, 3_500],
      ["2026-11-23", 0, 0, 0, 0, null],
      ["2026-11-30", 2, 42_500, 35_500, 7_000, 3_500],
    ]);
    expect(weeks.rows[0]!.label).toBe("Week of Mon 26 Oct 2026");
    const months = ok(await salesReport(actorOf(owner), q({ group: "month" })));
    // CF-10003, paid at Singapore midnight on 1 Dec (30 Nov in UTC), is December's.
    expect(months.rows.map((x) => [x.label, x.orders, x.grossCents, x.refundsCents, x.netCents, x.averageCents])).toEqual([
      ["Nov 2026", 5, 35_500, 2_000, 33_500, 6_700],
      ["Dec 2026", 1, 33_500, 33_500, 0, 0],
    ]);
    expect(weeks.total).toEqual(months.total);
  });

  test("a range with no paid orders: zero totals and no average", async () => {
    const r = ok(await salesReport(actorOf(owner), q({ from: "2027-01-01", to: "2027-01-03" }))); // CF-10010 is on 10 Jan
    expect(r.rows.map((x) => x.orders)).toEqual([0, 0, 0]);
    expect(r.total).toEqual({ orders: 0, grossCents: 0, refundsCents: 0, netCents: 0, averageCents: null });
  });

  test("by section: item lines of supplied orders per section, delivery fees, not supplied, and totals equal to the sales gross and net", async () => {
    const r = ok(await salesBySection(actorOf(owner), q({ report: "sections" })));
    // Supplied (confirmed): CF-10001 (coral, S$15 delivery), CF-10002 (2 × 20 kg salt), CF-10004 (shrimp, S$10
    // delivery), CF-10008 (10 kg salt). Not supplied: CF-10003 (cancelled after payment, S$335) and CF-10006 (paid too
    // late, items not sold to it, S$35): S$370.
    expect(r.rows.map((x) => [x.key, x.label, x.quantity, x.amountCents])).toEqual([
      ["corals", "Corals", 1, 12_000],
      ["fish", "Fish", 0, 0],
      ["invertebrates", "Invertebrates", 1, 2_500],
      ["equipment", "Equipment", 0, 0],
      ["additives", "Additives", 3, 11_500],
      ["delivery", "Delivery fees", null, 2_500],
      ["notSupplied", "Not supplied (refund due or made)", null, 37_000],
      // CF-10004 was paid twice: the second S$35 is in the gross but in no order total.
      ["difference", "Paid more or less than the order total", null, 3_500],
    ]);
    // 12,000 + 2,500 + 11,500 + 2,500 + 37,000 + 3,500 = 69,000, the gross; less 35,500 refunded (CF-10002's S$20 and
    // CF-10003's S$335) = 33,500, the net.
    expect(r.rows.reduce((n, x) => n + x.amountCents, 0)).toBe(69_000);
    expect([r.totalCents, r.refundsCents, r.netCents]).toEqual([69_000, 35_500, 33_500]);
    // January: a product directly under Corals is a coral, directly under Equipment is equipment, a hidden category
    // keeps its section, a category in no section is "Other"; the discount has its own row, and nothing was overpaid.
    const jan = ok(await salesBySection(actorOf(owner), q({ from: "2027-01-01", to: "2027-01-31" })));
    expect(jan.rows.map((x) => [x.key, x.label, x.quantity, x.amountCents])).toEqual([
      ["corals", "Corals", 2, 6_000],
      ["fish", "Fish", 0, 0],
      ["invertebrates", "Invertebrates", 0, 0],
      ["equipment", "Equipment", 1, 4_000],
      ["additives", "Additives", 1, 1_000],
      ["other", "Other", 1, 5_000],
      ["delivery", "Delivery fees", null, 0],
      ["discounts", "Discounts", null, -1_000],
    ]);
    expect([jan.totalCents, jan.refundsCents, jan.netCents]).toEqual([15_000, 0, 15_000]);
    // The two reports agree, for this range and for a narrower one, on gross, refunds and net.
    for (const range of [RANGE, { from: "2026-11-30", to: "2026-11-30" }, { from: "2027-01-01", to: "2027-01-31" }, { from: "2026-10-01", to: "2027-02-28" }]) {
      const sales = ok(await salesReport(actorOf(owner), q(range)));
      const sections = ok(await salesBySection(actorOf(owner), q(range)));
      expect([sections.totalCents, sections.refundsCents, sections.netCents], JSON.stringify(range)).toEqual([
        sales.total.grossCents,
        sales.total.refundsCents,
        sales.total.netCents,
      ]);
      expect(
        sections.rows.reduce((n, x) => n + x.amountCents, 0),
        JSON.stringify(range),
      ).toBe(sections.totalCents);
    }
  });
});

describe("member discounts (memberships design, Reports)", () => {
  test("discounts land in the Discounts row and orders with a member code are counted", async () => {
    const customer = await db.customer.findFirstOrThrow();
    const salt = await db.productVariant.findFirstOrThrow({ where: { product: { slug: "salt" }, priceCents: 4_500 } });
    const m = await db.membership.create({
      data: {
        code: "TAN88",
        name: "Tan Wei Ming",
        email: "wei.ming@example.com",
        ratePercent: 10,
        startsOn: new Date("2027-01-01T00:00:00Z"),
        endsOn: new Date("2027-12-31T00:00:00Z"),
        codes: { create: { code: "TAN88" } },
      },
    });
    // Two paid, supplied orders in February 2027: 4 × S$40.75 of salt (S$163) with 10% off (S$16.30), and S$45 without a code.
    for (const [number, qty, discount] of [
      ["CF-20001", 4, 1_630],
      ["CF-20002", 1, 0],
    ] as const) {
      const subtotal = 4_500 * qty - (qty === 4 ? 1_700 : 0);
      const o = await db.order.create({
        data: {
          number,
          customerId: customer.id,
          contactEmail: customer.email,
          contactName: customer.name,
          status: "CONFIRMED",
          paymentStatus: "PAID",
          fulfilmentStatus: "UNFULFILLED",
          fulfilmentMethod: "COLLECTION",
          subtotalCents: subtotal,
          discountCents: discount,
          totalCents: subtotal - discount,
          ...(discount ? { membershipId: m.id, memberCode: "TAN88", memberRatePercent: 10, memberCovers: { all: true } } : {}),
          items: {
            create: [
              {
                productId: salt.productId,
                variantId: salt.id,
                productName: "Reef Salt",
                unitPriceCents: subtotal / qty,
                quantity: qty,
                lineTotalCents: subtotal,
              },
            ],
          },
        },
      });
      await db.payment.create({
        data: {
          orderId: o.id,
          providerPaymentRequestId: `req-${number}`,
          providerPaymentId: `pay-${number}`,
          amountCents: subtotal - discount,
          status: "COMPLETED",
          method: "paynow_online",
          paidAt: new Date("2027-02-10T04:00:00Z"),
        },
      });
    }
    const feb = q({ report: "sections", from: "2027-02-01", to: "2027-02-28" });
    const r = ok(await salesBySection(actorOf(owner), feb));
    expect(r.rows.find((x) => x.key === "discounts")).toEqual({ key: "discounts", label: "Discounts", quantity: null, amountCents: -1_630 });
    expect(r.rows.find((x) => x.key === "difference")).toBeUndefined();
    // The rows still add up to the gross, which matches the Sales report.
    expect(r.rows.reduce((n, x) => n + x.amountCents, 0)).toBe(r.totalCents);
    expect(r.totalCents).toBe(16_300 - 1_630 + 4_500);
    expect(r.totalCents).toBe(ok(await salesReport(actorOf(owner), { from: feb.from, to: feb.to, group: "day" })).total.grossCents);
    expect(r.memberCodeOrders).toBe(1);
    // The main range has none.
    expect(ok(await salesBySection(actorOf(owner), q({ report: "sections" }))).memberCodeOrders).toBe(0);

    const file = ok(await exportReport(actorOf(owner), feb, { now: new Date("2027-03-01T04:00:00Z") })).file;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    const rows: unknown[][] = [];
    wb.getWorksheet("Sales by section")!.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
    expect(rows).toContainEqual(["Discounts", undefined, -16.3]);
    // A quantity, with the amount cell left empty.
    expect(rows.at(-1)).toEqual(["Orders with a member code", 1]);
  });
});

describe("livestock, valuation and payments", () => {
  test("livestock: all unique livestock, by section: listed, sold by channel, average days to sell and losses", async () => {
    const r = ok(await livestockReport(actorOf(owner), q({ report: "livestock" })));
    const figures = (f: (typeof r)["total"]) => [f.listed, f.sold, f.soldOnline, f.soldInStore, f.averageDaysToSell, f.losses, f.soldValueCents];
    // Corals: listed 2, 3, 4, 8 and 7 (published 00:30 on 30 Nov in Singapore, 29 Nov in UTC); sold 1 online, 2, 9 and 7
    // (sold 00:30 on 1 Dec in Singapore) in store, 8 (2 Dec) is outside; average (13 days 1 hour + 3.5 + 1) / 3 = 5.85,
    // coral 9 was never published here; lost 4 (5 was lost in October, 6's loss was undone).
    // Fish: both listed, 1 sold online after 2.5 days, 1 lost.
    expect(r.sections.map((x) => [x.key, x.label, ...figures(x)])).toEqual([
      ["corals", "Corals", 5, 4, 1, 3, 5.8, 1, 41_000],
      ["fish", "Fish", 2, 1, 1, 0, 2.5, 1, 8_000],
    ]);
    // All of them: (13.04 + 3.5 + 1 + 2.5) / 4 = 5.01.
    expect(figures(r.total)).toEqual([7, 5, 2, 3, 5.0, 2, 49_000]);
    expect(r.items.map((c) => [c.code, c.section, c.species, c.channel, c.priceCents, c.daysToSell])).toEqual([
      ["CF-SPS-0001", "Corals", "Fox Flame Acropora", "ONLINE", 12_000, 13.0],
      ["CF-FSH-0001", "Fish", "Mandarin Dragonet", "ONLINE", 8_000, 2.5],
      ["CF-SPS-0002", "Corals", "Fox Flame Acropora", "IN_STORE", 9_000, 3.5],
      ["CF-SPS-0009", "Corals", "Fox Flame Acropora", "IN_STORE", 5_000, null],
      ["CF-SPS-0007", "Corals", "Fox Flame Acropora", "IN_STORE", 15_000, 1.0],
    ]);
    expect(r.capped).toBe(false);
  });

  test("inventory valuation: active sizes with a cost price, at cost, and a count of those without", async () => {
    const r = ok(await inventoryValuation(actorOf(owner)));
    // One row per size and outlet (all at Changi Road here); a size no outlet has held is listed with none, outlet "—".
    expect(r.rows.map((x) => [x.product, x.size, x.sku, x.outlet, x.onHand, x.costCents, x.valueCents])).toEqual([
      ["Return Pump", "DC 6000", "SKU-PUMP", "Changi Road (Hexacube)", 3, 18_000, 54_000],
      ["Reef Salt", "20 kg", "SKU-SALT20", "Changi Road (Hexacube)", 10, 3_000, 30_000],
      ["Ocellaris Clownfish", "Each", "SKU-CLOWN", "Changi Road (Hexacube)", 6, 1_500, 9_000],
      ["Return Pump", "Doser", "SKU-DOSER", "—", 0, 5_000, 0],
    ]);
    expect(r.byOutlet).toEqual([{ outlet: "Changi Road (Hexacube)", units: 19, valueCents: 93_000 }]);
    expect(r.totalCents).toBe(93_000);
    expect(r.units).toBe(19);
    expect(r.noCost).toBe(2); // the shrimp and the 10 kg salt; the archived 5 kg isn't counted at all
  });

  test("payments reconciliation: each payment that took money in the range, with HitPay's references, fees and refunds", async () => {
    const r = ok(await paymentsReconciliation(actorOf(owner), q({ report: "payments" })));
    expect(
      r.rows.map((x) => [
        x.number,
        x.paidAt.toISOString(),
        x.amountCents,
        x.requestId,
        x.paymentId,
        x.method,
        x.feeCents,
        x.refundedCents,
        x.paymentStatus,
        x.orderStatus,
      ]),
    ).toEqual([
      ["CF-10008", "2026-10-31T16:00:00.000Z", 2_500, "req-10008-0", "pay-10008-0", "paynow_online", null, 0, "PAID", "CONFIRMED"],
      ["CF-10001", "2026-11-02T03:00:00.000Z", 13_500, "req-10001-0", "pay-10001-0", "paynow_online", 47, 0, "PAID", "CONFIRMED"],
      ["CF-10004", "2026-11-10T02:00:00.000Z", 3_500, "req-10004-0", "pay-10004-0", "paynow_online", 20, 0, "PAID", "CONFIRMED"],
      ["CF-10004", "2026-11-10T02:05:00.000Z", 3_500, "req-10004-1", "pay-10004-1", "paynow_online", null, 0, "PAID", "CONFIRMED"],
      // Money taken on an order that never became paid (then expired): in HitPay's payout, so listed, at what HitPay took.
      ["CF-10011", "2026-11-15T02:00:00.000Z", 100, "req-10011-0", "pay-10011-0", "paynow_online", null, 0, "EXPIRED", "EXPIRED"],
      ["CF-10006", "2026-11-20T04:00:00.000Z", 3_500, "req-10006-0", "pay-10006-0", "paynow_online", null, 0, "PAID", "EXPIRED"],
      ["CF-10002", "2026-11-30T15:59:59.000Z", 9_000, "req-10002-0", "pay-10002-0", "paynow_online", 30, 2_000, "PARTIALLY_REFUNDED", "CONFIRMED"],
      ["CF-10003", "2026-11-30T16:00:00.000Z", 33_500, "req-10003-0", "pay-10003-0", "card", 110, 33_500, "REFUNDED", "CANCELLED"],
    ]);
    // 69,000 of paid orders (the Sales gross) and CF-10011's S$1.00.
    expect(r.total).toEqual({ payments: 8, amountCents: 69_100, feeCents: 207, feesKnown: 4, refundedCents: 35_500 });
    // Sales leaves CF-10011 out: it isn't a paid order.
    expect(ok(await salesReport(actorOf(owner), q())).total.grossCents).toBe(69_000);
    expect(JSON.stringify(r)).not.toMatch(/Ana Lim|ana\.lim/);
  });

  test("lists are capped, with the totals still over the whole range", async () => {
    const r = ok(await paymentsReconciliation(actorOf(owner), q({ report: "payments" }), { limit: 3 }));
    expect(r.capped).toBe(true);
    expect(r.rows.map((x) => x.number)).toEqual(["CF-10008", "CF-10001", "CF-10004"]);
    expect(r.total.amountCents).toBe(69_100);
    const l = ok(await livestockReport(actorOf(owner), q({ report: "livestock" }), { limit: 2 }));
    expect([l.capped, l.items.length, l.total.sold, l.total.soldValueCents]).toEqual([true, 2, 5, 49_000]);
    const v = ok(await inventoryValuation(actorOf(owner), { limit: 1 }));
    expect([v.capped, v.rows.length, v.totalCents]).toEqual([true, 1, 93_000]);
    const s = ok(await salesReport(actorOf(owner), q(), { limit: 10 }));
    expect([s.capped, s.rows.length, s.total.grossCents]).toEqual([true, 10, 69_000]);
  });
});

describe("permissions and exports", () => {
  test("staff without reports.view are refused", async () => {
    const refused = { ok: false, error: "Only the Owner and the Developer can see reports." };
    expect(await salesReport(actorOf(staff), q())).toEqual(refused);
    expect(await salesBySection(actorOf(staff), q())).toEqual(refused);
    expect(await livestockReport(actorOf(staff), q())).toEqual(refused);
    expect(await inventoryValuation(actorOf(staff))).toEqual(refused);
    expect(await paymentsReconciliation(actorOf(staff), q())).toEqual(refused);
    expect(await exportReport(actorOf(staff), q())).toEqual(refused);
    // The Developer may.
    expect((await salesReport(actorOf(dev), q())).ok).toBe(true);

    // The route: Staff get a 404 like a missing page; the Owner gets an Excel file that isn't cached.
    const get = (headers: Headers, search = "report=sales&from=2026-11-01&to=2026-12-01&group=week") =>
      exportRoute(new Request(`http://localhost:3000/api/reports/export?${search}`, { headers }));
    expect((await get(new Headers())).status).toBe(404);
    expect((await get(headersFor((await signIn("staff@example.test")).cookie))).status).toBe(404);
    const secret = await enableTwoFactor("owner@example.test");
    const first = await signIn("owner@example.test");
    const done = await call("/two-factor/verify-totp", { body: { code: totp(secret) }, cookie: first.cookie });
    const res = await get(headersFor(done.cookie));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="coral-fanatics-sales-2026-11-01-to-2026-12-01.xlsx"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Sales", "About this export"]);
    expect(wb.worksheets[0]!.rowCount).toBe(1 + 6 + 1); // header, six weeks, total
  });

  async function sheetRows(file: Buffer, name: string): Promise<unknown[][]> {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file as unknown as ArrayBuffer);
    const ws = wb.getWorksheet(name);
    if (!ws) throw new Error(`no sheet ${name}: ${wb.worksheets.map((w) => w.name).join(", ")}`);
    const rows: unknown[][] = [];
    ws.eachRow((row) => rows.push((row.values as unknown[]).slice(1)));
    return rows;
  }
  const $ = (cents: number | null) => (cents === null ? undefined : cents / 100);
  const NOW = new Date("2026-12-01T04:00:00Z");

  test("exports match", async () => {
    const actor = actorOf(owner);
    const file = async (query: ReportQuery) => {
      const r = ok(await exportReport(actor, query, { now: NOW }));
      return r;
    };

    // Sales: one row per bucket, then the total, the same figures as the screen.
    const sales = ok(await salesReport(actor, q({ group: "month" })));
    const salesFile = await file(q({ group: "month" }));
    expect(salesFile.filename).toBe("coral-fanatics-sales-2026-11-01-to-2026-12-01.xlsx");
    expect(await sheetRows(salesFile.file, "Sales")).toEqual([
      ["Period", "Orders", "Gross", "Refunds", "Net", "Average order"],
      ...sales.rows.map((x) => [x.label, x.orders, $(x.grossCents), $(x.refundsCents), $(x.netCents), $(x.averageCents)]),
      ["Total", 6, 690, 355, 335, 55.83],
    ]);
    // Refunds count in the period of the first payment: the file says a closed period can change.
    expect(await sheetRows(salesFile.file, "About this export")).toContainEqual([
      "Refunds",
      "Refunds count in the day, week or month of the order's first payment, so a period you have already closed can change when a refund is recorded later.",
    ]);

    // Sales by section.
    const sections = ok(await salesBySection(actor, q()));
    expect(await sheetRows((await file(q({ report: "sections" }))).file, "Sales by section")).toEqual([
      ["Section", "Quantity", "Amount"],
      ...sections.rows.map((x) => (x.quantity === null ? [x.label, undefined, $(x.amountCents)] : [x.label, x.quantity, $(x.amountCents)])),
      ["Total (gross)", undefined, 690],
      ["Refunds", undefined, -355],
      ["Net", undefined, 335],
      // Memberships: the count of paid orders that used a member code (none in this data set), quantity only.
      ["Orders with a member code", 0],
    ]);

    // Livestock: the summary, the sections and the livestock sold.
    const livestockFile = (await file(q({ report: "livestock" }))).file;
    expect(await sheetRows(livestockFile, "Livestock")).toEqual([
      ["Measure", "Number"],
      ["Listed", 7],
      ["Sold", 5],
      ["Sold online", 2],
      ["Sold in store", 3],
      ["Average days to sell", 5],
      ["Losses", 2],
    ]);
    expect(await sheetRows(livestockFile, "By section")).toEqual([
      ["Section", "Listed", "Sold online", "Sold in store", "Average days to sell", "Losses", "Sold value"],
      ["Corals", 5, 1, 3, 5.8, 1, 410],
      ["Fish", 2, 1, 0, 2.5, 1, 80],
      ["Total", 7, 2, 3, 5, 2, 490],
    ]);
    const sold = await sheetRows(livestockFile, "Livestock sold");
    expect(sold[0]).toEqual(["ID", "Section", "Species", "Channel", "Sold", "Price", "Days to sell"]);
    expect(sold.slice(1).map((r) => [r[0], r[1], r[2], r[3], r[5], r[6]])).toEqual([
      ["CF-SPS-0001", "Corals", "Fox Flame Acropora", "Online", 120, 13],
      ["CF-FSH-0001", "Fish", "Mandarin Dragonet", "Online", 80, 2.5],
      ["CF-SPS-0002", "Corals", "Fox Flame Acropora", "In store", 90, 3.5],
      ["CF-SPS-0009", "Corals", "Fox Flame Acropora", "In store", 50, undefined],
      ["CF-SPS-0007", "Corals", "Fox Flame Acropora", "In store", 150, 1],
      ["Total", undefined, undefined, undefined, 490, 5],
    ]);
    expect(await sheetRows(livestockFile, "About this export")).toContainEqual([
      "Counts",
      "Unique livestock: corals, fish and invertebrates with their own ID. Listed means first published in the range.",
    ]);

    // Inventory valuation (a snapshot: no range in the name).
    const valuationFile = await file(q({ report: "valuation" }));
    expect(valuationFile.filename).toBe("coral-fanatics-inventory-valuation-2026-12-01.xlsx");
    expect(await sheetRows(valuationFile.file, "Inventory valuation")).toEqual([
      ["Product", "Size", "SKU", "Outlet", "On hand", "Cost", "Value"],
      ["Return Pump", "DC 6000", "SKU-PUMP", "Changi Road (Hexacube)", 3, 180, 540],
      ["Reef Salt", "20 kg", "SKU-SALT20", "Changi Road (Hexacube)", 10, 30, 300],
      ["Ocellaris Clownfish", "Each", "SKU-CLOWN", "Changi Road (Hexacube)", 6, 15, 90],
      ["Return Pump", "Doser", "SKU-DOSER", "—", 0, 50, 0],
      ["Total at Changi Road (Hexacube)", undefined, undefined, "Changi Road (Hexacube)", 19, undefined, 930],
      ["Total", undefined, undefined, undefined, 19, undefined, 930],
    ]);
    const about = await sheetRows(valuationFile.file, "About this export");
    expect(about).toContainEqual(["Not counted", "2 sizes have no cost price and aren't counted."]);

    // Payments reconciliation.
    const pay = ok(await paymentsReconciliation(actor, q()));
    const payRows = await sheetRows((await file(q({ report: "payments" }))).file, "Payments");
    expect(payRows[0]).toEqual([
      "Order",
      "Paid",
      "Amount",
      "HitPay payment request",
      "HitPay payment",
      "Method",
      "Fee",
      "Refunded",
      "Payment status",
      "Order status",
    ]);
    expect(payRows.slice(1).map((r) => [r[0], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9]])).toEqual([
      ...pay.rows.map((x) => [
        x.number,
        $(x.amountCents),
        x.requestId,
        x.paymentId,
        paymentMethodLabel(x.method) ?? undefined,
        $(x.feeCents),
        $(x.refundedCents),
        expect.any(String),
        expect.any(String),
      ]),
      ["Total", 691, undefined, undefined, undefined, 2.07, 355, undefined, undefined],
    ]);
    expect([payRows[5]![0], payRows[5]![8], payRows[5]![9]]).toEqual(["CF-10011", "Expired", "Expired"]);
    expect([payRows[8]![8], payRows[8]![9]]).toEqual(["Refunded", "Cancelled"]);
    const payAbout = await sheetRows((await file(q({ report: "payments" }))).file, "About this export");
    expect(payAbout).toContainEqual(["Fee total", "S$2.07 (fees known for 4 of 8 payments)"]);
    expect(payAbout).toContainEqual([
      "Which payments",
      "Each payment is listed on the day HitPay took it, including money taken on an order that never became paid (its order status shows this). So the total can differ from the Sales gross.",
    ]);

    // Each export is audited with the report and range, and nothing personal.
    const audits = await db.auditLog.findMany({ where: { action: "report.exported" }, orderBy: { createdAt: "asc" } });
    expect(audits.map((a) => [a.entityType, a.entityId, a.actorUserId])).toEqual(
      ["sales", "sections", "livestock", "valuation", "payments", "payments"].map((r) => ["report", r, owner.id]),
    );
    expect(audits[0]!.after).toEqual({ report: "sales", from: "2026-11-01", to: "2026-12-01", group: "month", rows: 2 });
    expect(audits[3]!.after).toEqual({ report: "valuation", rows: 4 });
    expect(JSON.stringify(audits)).not.toMatch(/Ana Lim|ana\.lim|owner@example|Olive/);
    // No customer name in any file.
    for (const r of ["sales", "sections", "livestock", "valuation", "payments"] as const) {
      const f = (await file(q({ report: r }))).file;
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(f as unknown as ArrayBuffer);
      const text = JSON.stringify(wb.worksheets.filter((w) => w.name !== "About this export").map((w) => w.getSheetValues()));
      expect(text, r).not.toMatch(/Ana Lim|ana\.lim/);
    }
  });
});
