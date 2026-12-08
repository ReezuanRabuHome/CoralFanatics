import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Actor } from "@/modules/auth/session";
import { actorOf, createUser, db, resetData, CHANGI_ROAD } from "./helpers";

// The Overview page checks its own permission through requirePermission; here it is handed the actor under test.
const PAGE = vi.hoisted(() => ({ actor: null as unknown as Actor }));
vi.mock("@/modules/auth/session", async (real) => ({ ...(await real<object>()), requirePermission: async () => PAGE.actor }));
// Every role that sees the Overview sees customers today; this takes customers.view away to test the line's guard.
const DENY = vi.hoisted(() => ({ customersView: false }));
vi.mock("@/modules/auth/permissions", async (real) => {
  const m = await real<typeof import("@/modules/auth/permissions")>();
  return { ...m, can: (...a: Parameters<typeof m.can>) => (DENY.customersView && a[1] === "customers.view" ? false : m.can(...a)) };
});

import AdminOverview from "@/app/admin/(app)/page";
import { AWAITING_MINUTES, needsAttention, revenueCards, workerAttention } from "@/modules/overview/service";
import { recordHeartbeat } from "@/modules/worker/heartbeat";
import { sgDay } from "@/modules/shared/table-query";
import { listOrders } from "@/modules/orders/read";
import { describeOrderFilters, orderQueryToParams, parseOrderQuery } from "@/modules/orders/query";
import { revenueFigures, salesReport } from "@/modules/reports/sales";

/**
 * The Overview (Phase 6 Task 5, spec Goal 7): Needs attention counts from the database, and revenue cards that use the
 * Sales report's own numbers, only for those with dashboard.revenue. "Now" is 11:00 on Tue 1 Dec 2026 in Singapore.
 */

afterAll(async () => {
  await db.$disconnect();
});

const NOW = new Date("2026-12-01T03:00:00Z");
const TODAY = new Date("2026-12-01T00:00:00Z"); // a DATE column holds the Singapore day as midnight UTC
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U, dev: U;
let n = 20_000;

async function base() {
  owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
  dev = await createUser({ email: "dev@example.test", role: "DEVELOPER", name: "Dee Dev" });
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true } });
  const sps = await db.category.create({ data: { name: "SPS", slug: "sps", parentId: corals.id, isLivestock: true, specimenCode: "SPS" } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment" } });
  const species = await db.product.create({
    data: { categoryId: sps.id, name: "Fox Flame Acropora", slug: "fox-flame", inventoryModel: "SPECIMEN", isLivestock: true, status: "PUBLISHED" },
  });
  const customer = await db.customer.create({ data: { email: "ana.lim@example.com", name: "Ana Lim", phone: "+6581234567" } });
  return { equipment, species, customer };
}

const photo = (target: { productId?: string; specimenId?: string }) =>
  db.productImage.create({ data: { ...target, r2KeyBase: `uploads/${Math.random().toString(36).slice(2)}`, width: 800, height: 600, altText: "" } });

beforeEach(async () => {
  await resetData();
});

describe("Overview", () => {
  test("needs attention counts", async () => {
    const { equipment, species, customer } = await base();

    // ── Orders ──
    const order = (data: Record<string, unknown>) => {
      n += 1;
      return db.order.create({
        data: {
          number: `CF-${n}`,
          customerId: customer.id,
          contactEmail: customer.email,
          contactName: customer.name,
          fulfilmentMethod: "COLLECTION",
          subtotalCents: 5_000,
          totalCents: 5_000,
          ...data,
        },
      });
    };
    const paidToday = { status: "CONFIRMED", paymentStatus: "PAID", scheduledDate: TODAY };
    // Today's collections to prepare: two open, plus one already collected and one for tomorrow (neither counts).
    await order({ ...paidToday, fulfilmentStatus: "UNFULFILLED" });
    await order({ ...paidToday, fulfilmentStatus: "READY_FOR_COLLECTION" });
    await order({ ...paidToday, fulfilmentStatus: "COLLECTED", status: "COMPLETED" });
    await order({ ...paidToday, scheduledDate: new Date("2026-12-02T00:00:00Z") });
    // Today's deliveries to prepare: one partly refunded and out for delivery (still to finish); one cancelled doesn't count.
    await order({ ...paidToday, fulfilmentMethod: "DELIVERY", paymentStatus: "PARTIALLY_REFUNDED", fulfilmentStatus: "OUT_FOR_DELIVERY" });
    await order({ ...paidToday, fulfilmentMethod: "DELIVERY", status: "CANCELLED", fulfilmentStatus: "CANCELLED" });
    // Needs review: two flagged orders (one paid, one expired with a late payment).
    await order({ ...paidToday, needsReview: true, reviewReason: "Paid twice" });
    await order({ status: "EXPIRED", paymentStatus: "PAID", needsReview: true, reviewReason: "Paid after the hold expired" });
    // Awaiting payment past 10 minutes: placed 11 and 45 minutes ago count; 9 minutes ago doesn't yet.
    await order({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", createdAt: minutesAgo(AWAITING_MINUTES + 1) });
    await order({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", createdAt: minutesAgo(45) });
    await order({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", createdAt: minutesAgo(AWAITING_MINUTES - 1) });

    // ── Stock: published sizes only ──
    const product = async (
      slug: string,
      status: "DRAFT" | "PUBLISHED" | "ARCHIVED",
      stock: { onHand: number; threshold?: number; variant?: "ACTIVE" | "ARCHIVED" } | null,
      withPhoto = false,
    ) => {
      const p = await db.product.create({ data: { categoryId: equipment.id, name: slug, slug, inventoryModel: "QUANTITY", status } });
      if (stock) {
        const v = await db.productVariant.create({
          data: { productId: p.id, name: "One", sku: `SKU-${slug}`, priceCents: 1_000, status: stock.variant ?? "ACTIVE" },
        });
        await db.inventoryItem.create({ data: { outletId: CHANGI_ROAD, variantId: v.id, onHand: stock.onHand, lowStockThreshold: stock.threshold ?? 0 } });
      }
      if (withPhoto) await photo({ productId: p.id });
      return p;
    };
    await product("plenty", "PUBLISHED", { onHand: 20, threshold: 5 }, true);
    await product("low", "PUBLISHED", { onHand: 3, threshold: 5 }, true);
    await product("out", "PUBLISHED", { onHand: 0 }, true);
    await product("draft-out", "DRAFT", { onHand: 0 }); // a draft: not a shortage, and not "published without photos"
    // Published counted products without photos: all three count, as the Products list's "Photos: Missing" filter
    // shows them (the link goes there); archived and draft ones don't.
    await product("no-photo-1", "PUBLISHED", { onHand: 9 });
    await product("no-photo-2", "PUBLISHED", { onHand: 9 });
    await product("no-photo-archived-size", "PUBLISHED", { onHand: 9, variant: "ARCHIVED" });
    await product("archived-no-photo", "ARCHIVED", { onHand: 9 });

    // ── Corals on sale without photos: available and reserved ones count; sold, draft and unavailable don't ──
    const holder = await order({ status: "PENDING_PAYMENT", paymentStatus: "PENDING", createdAt: minutesAgo(2) }); // holds the reserved coral
    const coral = async (code: string, status: "AVAILABLE" | "RESERVED" | "SOLD" | "DRAFT" | "UNAVAILABLE", withPhoto = false) => {
      const held = status === "RESERVED" ? { reservedOrderId: holder.id, reservedUntil: new Date(NOW.getTime() + 600_000) } : {};
      const extra =
        status === "SOLD"
          ? { soldChannel: "IN_STORE" as const, soldAt: NOW, soldPriceCents: 9_000 }
          : status === "UNAVAILABLE"
            ? { unavailableReason: "HOLD" as const }
            : {};
      const s = await db.specimen.create({
        data: {
          code,
          outletId: CHANGI_ROAD,
          productId: species.id,
          priceCents: 9_000,
          status,
          publishedAt: status === "DRAFT" ? null : NOW,
          ...held,
          ...extra,
        },
      });
      if (withPhoto) await photo({ specimenId: s.id });
    };
    await coral("CF-SPS-0001", "AVAILABLE", true);
    await coral("CF-SPS-0002", "AVAILABLE");
    await coral("CF-SPS-0003", "AVAILABLE");
    await coral("CF-SPS-0004", "RESERVED");
    await coral("CF-SPS-0005", "SOLD");
    await coral("CF-SPS-0006", "DRAFT");
    await coral("CF-SPS-0007", "UNAVAILABLE");

    for (const who of [owner, staff, dev]) {
      const r = await needsAttention(actorOf(who), NOW);
      expect(r.ok, who.email).toBe(true);
      if (!r.ok) return;
      expect(r).toMatchObject({
        collectionsToday: 3, // the two open collections, and the paid one flagged for review (scheduled today, still to prepare)
        deliveriesToday: 1,
        needsReview: 2,
        awaitingPayment: 2,
        missingPhotos: { corals: 3, products: 3 },
      });
      expect(r.lowStock).toMatchObject({ low: 1, out: 1 });
      expect(r.lowStock!.items.map((i) => i.name)).toEqual(["out", "low"]);
    }
    // The links go to the matching filtered lists.
    const r = await needsAttention(actorOf(staff), NOW);
    if (!r.ok) throw new Error(r.error);
    // Each orders link lists exactly the orders its line counts (awaiting payment: only those past 10 minutes).
    for (const [key, n] of [
      ["collectionsToday", r.collectionsToday],
      ["deliveriesToday", r.deliveriesToday],
      ["needsReview", r.needsReview],
      ["awaitingPayment", r.awaitingPayment],
    ] as const) {
      const sp = Object.fromEntries(new URL(r.links[key], "http://x").searchParams);
      const listed = await listOrders(actorOf(staff), parseOrderQuery(sp), { now: NOW });
      if (!listed.ok) throw new Error(listed.error);
      expect(listed.orders.length, key).toBe(n);
    }
    expect(describeOrderFilters(parseOrderQuery({ waiting: "10" }))).toEqual([{ param: "waiting", text: "Placed over 10 minutes ago" }]);
    expect(parseOrderQuery({ waiting: "0" }).waiting).toBeUndefined();
    expect(parseOrderQuery({ waiting: "abc" }).waiting).toBeUndefined();
    expect(orderQueryToParams(parseOrderQuery({ waiting: "10" })).get("waiting")).toBe("10");
    expect(r.links).toEqual({
      collectionsToday: "/admin/orders?tab=collections-today",
      deliveriesToday: "/admin/orders?tab=deliveries-today",
      needsReview: "/admin/orders?tab=review",
      awaitingPayment: "/admin/orders?tab=awaiting-payment&waiting=10&sort=placed&dir=asc",
      lowStock: "/admin/inventory?state=low,out&published=1",
      coralsWithoutPhotos: "/admin/livestock?status=AVAILABLE,RESERVED&photos=missing&view=table",
      productsWithoutPhotos: "/admin/products?status=PUBLISHED&photos=missing",
      membersEndingSoon: "/admin/customers/members?status=ENDING_SOON",
    });
  });

  test("memberships ending in the next 14 days are counted, for those who can see customers", async () => {
    await base();
    // The real day: the page and the Members list read the clock themselves.
    const now = new Date();
    const today = new Date(`${sgDay(now)}T00:00:00Z`);
    const day = (offset: number) => new Date(today.getTime() + offset * 86_400_000);
    let k = 0;
    const member = (startsOn: Date, endsOn: Date, extra: Record<string, unknown> = {}) => {
      const code = `MEM${String(++k).padStart(2, "0")}`;
      return db.membership.create({
        data: { code, name: "Tan Wei Ming", phone: "+6591234567", ratePercent: 10, startsOn, endsOn, ...extra, codes: { create: { code } } },
      });
    };
    await member(day(-300), day(0)); // ends today: counted
    await member(day(-300), day(13)); // its last day is 13 days away: counted
    await member(day(-300), day(14)); // 14 days away: not yet
    await member(day(-300), day(5), { endedAt: now, endReason: "Moved away" }); // ended with End now
    await member(day(-300), day(-1)); // ended yesterday
    await member(day(3), day(10)); // hasn't started: "Starts later", not ending soon
    for (const who of [owner, staff, dev]) {
      const r = await needsAttention(actorOf(who), now);
      if (!r.ok) throw new Error(r.error);
      expect(r.membersEndingSoon, who.email).toBe(2);
    }
    // The link lists exactly what the line counts.
    const { listMembers } = await import("@/modules/memberships/service");
    const { parseMemberQuery } = await import("@/modules/memberships/query");
    const link = new URL("/admin/customers/members?status=ENDING_SOON", "http://x");
    const listed = await listMembers(actorOf(owner), parseMemberQuery(Object.fromEntries(link.searchParams)));
    if (!listed.ok) throw new Error(listed.error);
    expect(listed.total).toBe(2);

    PAGE.actor = actorOf(staff);
    let html = renderToStaticMarkup(await AdminOverview());
    expect(html).toContain("2 memberships end in the next 14 days");
    expect(html).toMatch(/data-attention="members"[^>]*><a[^>]*href="\/admin\/customers\/members\?status=ENDING_SOON"/);
    await db.membership.update({ where: { code: "MEM01" }, data: { endedAt: now, endReason: "Moved away" } });
    html = renderToStaticMarkup(await AdminOverview());
    expect(html).toContain("1 membership ends in the next 14 days");

    // Without customers.view: no count, and no line.
    DENY.customersView = true;
    try {
      const r = await needsAttention(actorOf(staff), now);
      expect(r).toMatchObject({ ok: true, membersEndingSoon: null });
      expect(renderToStaticMarkup(await AdminOverview())).not.toContain('data-attention="members"');
    } finally {
      DENY.customersView = false;
    }
    // None ending soon: no line at all.
    await db.membership.updateMany({ data: { endedAt: now, endReason: "Moved away" } });
    expect(renderToStaticMarkup(await AdminOverview())).not.toContain('data-attention="members"');
  });

  test("revenue cards only with dashboard.revenue", async () => {
    const { equipment, customer } = await base();
    const salt = await db.product.create({
      data: { categoryId: equipment.id, name: "Reef Salt", slug: "salt", inventoryModel: "QUANTITY", status: "PUBLISHED" },
    });
    const v = await db.productVariant.create({ data: { productId: salt.id, name: "20 kg", sku: "SKU-SALT", priceCents: 1_000 } });
    // Paid orders, each paid at a Singapore time: today, 3 days ago, the 7-day edge (25 Nov), 20 days ago and 31 days
    // ago (outside 30 days). One today is partly refunded; an unpaid order and a failed payment take nothing.
    const paid = async (
      total: number,
      paidAt: string,
      opts: { refunded?: number; paymentStatus?: "PAID" | "PARTIALLY_REFUNDED" | "UNPAID"; status?: "COMPLETED" | "FAILED" } = {},
    ) => {
      n += 1;
      const o = await db.order.create({
        data: {
          number: `CF-${n}`,
          customerId: customer.id,
          contactEmail: customer.email,
          contactName: customer.name,
          status: "CONFIRMED",
          paymentStatus: opts.paymentStatus ?? (opts.refunded ? "PARTIALLY_REFUNDED" : "PAID"),
          fulfilmentMethod: "COLLECTION",
          subtotalCents: total,
          totalCents: total,
          items: { create: [{ productId: salt.id, variantId: v.id, productName: "Reef Salt", unitPriceCents: total, quantity: 1, lineTotalCents: total }] },
        },
      });
      await db.payment.create({
        data: {
          orderId: o.id,
          providerPaymentRequestId: `pr-${n}`,
          amountCents: total,
          refundedCents: opts.refunded ?? 0,
          status: opts.status ?? "COMPLETED",
          paidAt: new Date(paidAt),
        },
      });
    };
    await paid(10_000, "2026-11-30T16:30:00Z"); // 00:30 today in Singapore (still the day before in UTC)
    await paid(4_000, "2026-12-01T02:00:00Z", { refunded: 1_500 }); // today
    await paid(7_000, "2026-11-28T05:00:00Z"); // 3 days ago
    await paid(2_000, "2026-11-24T16:00:00Z"); // 00:00 on 25 Nov in Singapore: the first of the 7 days
    await paid(3_000, "2026-11-24T15:59:00Z"); // 23:59 on 24 Nov: 30 days, not 7
    await paid(5_000, "2026-11-11T05:00:00Z"); // 20 days ago
    await paid(9_000, "2026-11-01T05:00:00Z"); // 30 days ago: outside (the 30 days start on 2 Nov)
    await paid(6_000, "2026-12-01T01:00:00Z", { paymentStatus: "UNPAID", status: "FAILED" });

    // Staff without the "view revenue" toggle: refused, and nothing computed.
    const refused = await revenueCards(actorOf(staff), NOW);
    expect(refused).toEqual({ ok: false, error: "You don't have permission to see revenue." });
    // The Sales figures behind the cards are only reachable through a permission check.
    expect(await revenueFigures(actorOf(staff), { from: "2026-11-01", to: "2026-12-01", group: "day" })).toEqual(refused);
    expect(Object.keys(await import("@/modules/reports/sales"))).not.toContain("salesFigures");

    const r = await revenueCards(actorOf(owner), NOW);
    if (!r.ok) throw new Error(r.error);
    expect(r.today).toMatchObject({ orders: 2, grossCents: 14_000, refundsCents: 1_500, netCents: 12_500 });
    expect(r.week).toMatchObject({ orders: 4, grossCents: 23_000, refundsCents: 1_500, netCents: 21_500 });
    expect(r.month).toMatchObject({ orders: 6, grossCents: 31_000, refundsCents: 1_500, netCents: 29_500 });
    expect(r.ranges).toEqual({
      today: { from: "2026-12-01", to: "2026-12-01" },
      week: { from: "2026-11-25", to: "2026-12-01" },
      month: { from: "2026-11-02", to: "2026-12-01" },
    });
    // The same numbers as the Sales report over the same Singapore days.
    for (const key of ["today", "week", "month"] as const) {
      const report = await salesReport(actorOf(owner), { ...r.ranges[key], group: "day" });
      if (!report.ok) throw new Error(report.error);
      expect(r[key], key).toEqual(report.total);
    }
    // The last 14 days, oldest first, for the chart.
    expect(r.days).toHaveLength(14);
    expect(r.days.at(-1)).toMatchObject({ key: "2026-12-01", netCents: 12_500 });
    expect(r.days[0]!.key).toBe("2026-11-18");

    // The Developer has dashboard.revenue; Staff once the Owner turns on "view revenue".
    expect((await revenueCards(actorOf(dev), NOW)).ok).toBe(true);
    await db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { viewRevenue: true, publish: true, changePrices: false } },
      create: { key: "staffPermissions", value: { viewRevenue: true, publish: true, changePrices: false } },
    });
    const allowed = await revenueCards(actorOf(staff), NOW);
    expect(allowed.ok && allowed.today.netCents).toBe(12_500);
  });

  test("the Overview page leaves revenue out of the HTML for Staff, and shows it to the Owner", async () => {
    const { equipment, customer } = await base();
    const salt = await db.product.create({
      data: { categoryId: equipment.id, name: "Reef Salt", slug: "salt", inventoryModel: "QUANTITY", status: "PUBLISHED" },
    });
    const v = await db.productVariant.create({ data: { productId: salt.id, name: "20 kg", sku: "SKU-SALT", priceCents: 1_000 } });
    const o = await db.order.create({
      data: {
        number: "CF-30001",
        customerId: customer.id,
        contactEmail: customer.email,
        contactName: customer.name,
        status: "CONFIRMED",
        paymentStatus: "PAID",
        fulfilmentMethod: "COLLECTION",
        subtotalCents: 12_345,
        totalCents: 12_345,
        items: { create: [{ productId: salt.id, variantId: v.id, productName: "Reef Salt", unitPriceCents: 12_345, quantity: 1, lineTotalCents: 12_345 }] },
      },
    });
    await db.payment.create({ data: { orderId: o.id, providerPaymentRequestId: "pr-page", amountCents: 12_345, status: "COMPLETED", paidAt: new Date() } });

    PAGE.actor = actorOf(staff);
    const staffHtml = renderToStaticMarkup(await AdminOverview());
    expect(staffHtml).toContain("Needs attention");
    expect(staffHtml).toContain("CF-30001"); // recent orders, without their totals
    expect(staffHtml).not.toContain("data-revenue");
    expect(staffHtml).not.toContain("S$");
    expect(staffHtml).not.toContain("data-prototype-screen");

    PAGE.actor = actorOf(owner);
    const ownerHtml = renderToStaticMarkup(await AdminOverview());
    expect(ownerHtml).toContain("data-revenue");
    expect(ownerHtml).toContain("S$123.45");
    expect(ownerHtml).not.toContain("sample data");
  });

  test("Needs attention warns the Owner and the Developer when the worker is late or has never run, never Staff", async () => {
    await base();
    const render = async (who: U) => {
      PAGE.actor = actorOf(who);
      return renderToStaticMarkup(await AdminOverview());
    };
    const LATE = "The worker hasn&#x27;t run for 9 minutes: holds won&#x27;t expire and emails won&#x27;t send.";
    // No heartbeat yet.
    expect(await render(owner)).toContain('data-attention="worker"');
    expect(await render(owner)).toContain("The worker hasn&#x27;t recorded a run yet");
    expect(await render(staff)).not.toContain('data-attention="worker"');
    expect(await workerAttention(actorOf(staff))).toEqual({ ok: false, error: "Only the Owner and the Developer can see the System page." });

    // On time: no line at all.
    await recordHeartbeat({ at: new Date(Date.now() - 60_000), ok: true, released: 0, sent: 0, failedSteps: [] }, db);
    expect(await render(owner)).not.toContain('data-attention="worker"');
    expect(await render(dev)).not.toContain('data-attention="worker"');

    // Late: the warning, linking to System, for the Owner and the Developer.
    await recordHeartbeat({ at: new Date(Date.now() - 9 * 60_000), ok: true, released: 0, sent: 0, failedSteps: [] }, db);
    for (const who of [owner, dev]) {
      const page = await render(who);
      expect(page).toContain(LATE);
      expect(page).toMatch(/data-attention="worker"[^>]*><a[^>]*href="\/admin\/system"/);
    }
    expect(await render(staff)).not.toContain("The worker");
  });
});
