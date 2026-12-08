import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";

/**
 * Launch day on the one server (developer's plan, 7 Dec 2026): the pre-launch site at staging.coralfanatics.com.sg
 * becomes the live shop with the same database. The owner's catalogue, photos, outlets, staff accounts, memberships
 * (with their codes), settings and audit log stay; the test activity goes: every order with its lines, payments, webhook rows, holds, status history,
 * notes and emails, every cart, and every customer with their addresses (before launch customers only come from
 * checkout, so all of them are test customers).
 *
 * What the test orders did to the catalogue is put back, with a movement and an audit row each (CLAUDE.md, unique
 * specimens): a coral held or sold by a test order goes back to Available; counted stock sold by a test order comes
 * back on the shelf (RETURN) and stock held by one is released. Inventory movements are append-only (a database
 * trigger), so the test sales stay in each item's history, followed by the movement that undoes them. A size counted
 * after a test sale is not restored (the count already says what is on the shelf) but listed for a recount; a coral
 * marked lost when a test order was cancelled is listed for the Owner's Undo.
 *
 * Everything happens in one transaction: all of it or none of it.
 */

type Tx = Prisma.TransactionClient;

const ascending = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Whether an address is HitPay's live service: a hit-pay.com host without a "sandbox" label. The sandbox
 * (api.sandbox.hit-pay.com, securecheckout.sandbox.hit-pay.com) and the tests' fake (localhost) are not.
 */
export function isLiveHitPayUrl(u: string | null | undefined): boolean {
  if (!u || !URL.canParse(u)) return false;
  const host = new URL(u).hostname.toLowerCase();
  return (host === "hit-pay.com" || host.endsWith(".hit-pay.com")) && !host.split(".").includes("sandbox");
}

/** HitPay's sandbox or a local fake (tests, journeys): the only checkout addresses a pre-launch order should have. */
export function isTestHitPayUrl(u: string | null | undefined): boolean {
  if (!u || !URL.canParse(u)) return false;
  const host = new URL(u).hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return true;
  return (host === "hit-pay.com" || host.endsWith(".hit-pay.com")) && host.split(".").includes("sandbox");
}

export type CoralBack = { id: string; code: string; from: "RESERVED" | "SOLD"; orderId: string; number: string; lineId: string | null };
export type StockBack = {
  id: string;
  label: string;
  /** Units a test order sold that go back on the shelf (onHand). */
  restore: number;
  /** Units test orders still hold (reserved) that are released. */
  unreserve: number;
  numbers: string[];
};
export type StockToRecount = { id: string; label: string; sold: number; numbers: string[] };

export type ClearPlan = {
  orders: { id: string; number: string; status: string; paymentStatus: string }[];
  counts: {
    orderItems: number;
    payments: number;
    paymentEvents: number;
    reservations: number;
    history: number;
    notes: number;
    movesDone: number;
    customers: number;
    addresses: number;
    carts: number;
    emails: number;
  };
  coralsBack: CoralBack[];
  /** Marked lost when a test order was cancelled: left as they are, for the Owner's Undo if the coral is fine. */
  coralsLost: { code: string; number: string }[];
  stockBack: StockBack[];
  stockToRecount: StockToRecount[];
  /** Payments whose checkout address isn't recognised as HitPay's sandbox or the local fake. */
  unrecognisedPayments: string[];
  kept: { products: number; corals: number; photos: number; inboxPhotos: number; outlets: number; users: number; memberships: number; auditRows: number };
  /**
   * Every membership, kept: its code, name and days (never the email, phone or note), so the developer can spot one
   * made on the staging site to try the feature and end it in the admin before launch. The clear never deletes one.
   */
  memberships: KeptMembership[];
  refusals: string[];
  nextOrderNumber: number | null;
};

export type KeptMembership = { code: string; name: string | null; detailsRemoved: boolean; startsOn: Date; endsOn: Date; ended: boolean };

const labelOf = (i: { variant: { name: string; product: { name: string } }; outlet: { name: string } }) =>
  `${i.variant.product.name} (${i.variant.name}) at ${i.outlet.name}`;

/**
 * Reads what clearing would do. With `lock`, takes the locks the apply step needs first, in the shop's usual order
 * (ADR 0006): every order row, then the products on their lines (share), the stock rows and the corals (ascending id).
 */
export async function planClear(tx: Tx, opts: { hitpayApiBase: string; lock: boolean }): Promise<ClearPlan> {
  const refusals: string[] = [];
  if (isLiveHitPayUrl(opts.hitpayApiBase))
    refusals.push(
      `HITPAY_API_BASE is HitPay's live service (${new URL(opts.hitpayApiBase).host}). Clear the test orders before switching to live HitPay, never after: orders on live HitPay are real.`,
    );

  if (opts.lock) await tx.$queryRaw`SELECT id FROM "Order" ORDER BY id FOR UPDATE`;
  const orders = await tx.order.findMany({
    select: { id: true, number: true, status: true, paymentStatus: true },
    orderBy: { number: "asc" },
  });
  const ids = orders.map((o) => o.id);
  const numberOf = new Map(orders.map((o) => [o.id, o.number]));
  const inOrders = { orderId: { in: ids } };

  // The locks, before anything below is read (only on --confirm).
  const movementRows = await tx.inventoryMovement.findMany({
    where: { ...inOrders, inventoryItemId: { not: null } },
    select: { inventoryItemId: true, orderId: true, quantityDelta: true, type: true, createdAt: true },
  });
  const activeHolds = await tx.stockReservation.findMany({
    where: { ...inOrders, status: "ACTIVE" },
    select: { inventoryItemId: true, orderId: true, quantity: true },
  });
  const lines = await tx.orderItem.findMany({ where: inOrders, select: { id: true, orderId: true, specimenId: true } });
  if (opts.lock && ids.length) {
    await tx.$queryRaw`
      SELECT p.id FROM "Product" p WHERE p.id IN (SELECT "productId" FROM "OrderItem" WHERE "orderId" = ANY(${ids}::text[]))
      ORDER BY p.id FOR SHARE OF p`;
    const stockIds = [...new Set([...movementRows.map((m) => m.inventoryItemId!), ...activeHolds.map((h) => h.inventoryItemId)])].sort(ascending);
    for (const id of stockIds) await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id = ${id} FOR UPDATE`;
  }
  const lineSpecimens = lines.flatMap((l) => (l.specimenId ? [l.specimenId] : []));
  const reservedIds = (await tx.specimen.findMany({ where: { reservedOrderId: { in: ids } }, select: { id: true } })).map((s) => s.id);
  const specimenIds = [...new Set([...lineSpecimens, ...reservedIds])].sort(ascending);
  if (opts.lock) for (const id of specimenIds) await tx.$queryRaw`SELECT id FROM "Specimen" WHERE id = ${id} FOR UPDATE`;

  // Payments: a live one means this isn't a test order. The sandbox and the fake are recognised by their checkout address.
  const payments = await tx.payment.findMany({ where: inOrders, select: { id: true, orderId: true, checkoutUrl: true } });
  const live = payments.filter((p) => isLiveHitPayUrl(p.checkoutUrl));
  for (const p of live)
    refusals.push(
      `${numberOf.get(p.orderId)} has a payment on HitPay's live service (${new URL(p.checkoutUrl!).host}): it is a real order. Nothing was cleared.`,
    );
  const unrecognisedPayments = [
    ...new Set(payments.filter((p) => !isLiveHitPayUrl(p.checkoutUrl) && !isTestHitPayUrl(p.checkoutUrl)).map((p) => numberOf.get(p.orderId)!)),
  ].sort();

  // Corals: held for, or sold to, a test order go back to Available.
  const specimens = await tx.specimen.findMany({
    where: { id: { in: specimenIds } },
    select: { id: true, code: true, status: true, reservedOrderId: true, soldOrderItemId: true, outlet: { select: { name: true, active: true } } },
    orderBy: { id: "asc" },
  });
  const lineOf = new Map(lines.map((l) => [l.id, l]));
  const coralsBack: CoralBack[] = [];
  for (const s of specimens) {
    let back: CoralBack | null = null;
    if (s.status === "RESERVED" && s.reservedOrderId && numberOf.has(s.reservedOrderId))
      back = { id: s.id, code: s.code, from: "RESERVED", orderId: s.reservedOrderId, number: numberOf.get(s.reservedOrderId)!, lineId: null };
    else if (s.status === "SOLD" && s.soldOrderItemId && lineOf.has(s.soldOrderItemId)) {
      const line = lineOf.get(s.soldOrderItemId)!;
      back = { id: s.id, code: s.code, from: "SOLD", orderId: line.orderId, number: numberOf.get(line.orderId)!, lineId: line.id };
    } else if (s.soldOrderItemId && lineOf.has(s.soldOrderItemId))
      // A coral still tied to a test order line in another state: the shop's rules don't allow it, so stop rather than guess.
      refusals.push(`${s.code} is ${s.status.toLowerCase()} but still recorded as sold to a test order: check it before clearing.`);
    if (!back) continue;
    // Never back on sale at a closed outlet (the cancel rule, review I1).
    if (opts.lock) await tx.$queryRaw`SELECT o.id FROM "Specimen" s JOIN "Outlet" o ON o.id = s."outletId" WHERE s.id = ${s.id} FOR SHARE OF o`;
    if (!s.outlet.active)
      refusals.push(
        `${s.code} would go back on sale at ${s.outlet.name}, which is closed. Reopen it in Settings > Outlets, run this again, then move the coral and close the outlet again.`,
      );
    coralsBack.push(back);
  }
  const lostMoves = await tx.inventoryMovement.findMany({
    where: { ...inOrders, specimenId: { not: null }, type: "LIVESTOCK_LOSS" },
    select: { orderId: true, specimen: { select: { code: true, status: true, unavailableReason: true } } },
  });
  const coralsLost = lostMoves
    .filter((m) => m.specimen?.status === "UNAVAILABLE" && m.specimen.unavailableReason === "LOST")
    .map((m) => ({ code: m.specimen!.code, number: numberOf.get(m.orderId!)! }));

  // Counted stock: what the test orders' movements took off the shelf (sales less returns) comes back; holds are released.
  const perItem = new Map<string, { net: number; firstSaleAt: Date | null; numbers: Set<string> }>();
  const itemEntry = (id: string) => perItem.get(id) ?? perItem.set(id, { net: 0, firstSaleAt: null, numbers: new Set() }).get(id)!;
  for (const m of movementRows) {
    const e = itemEntry(m.inventoryItemId!);
    e.net += m.quantityDelta;
    e.numbers.add(numberOf.get(m.orderId!)!);
    if (m.quantityDelta < 0 && (!e.firstSaleAt || m.createdAt < e.firstSaleAt)) e.firstSaleAt = m.createdAt;
  }
  const unreserveOf = new Map<string, { qty: number; numbers: Set<string> }>();
  for (const h of activeHolds) {
    const u = unreserveOf.get(h.inventoryItemId) ?? { qty: 0, numbers: new Set<string>() };
    u.qty += h.quantity;
    u.numbers.add(numberOf.get(h.orderId)!);
    unreserveOf.set(h.inventoryItemId, u);
  }
  const itemIds = [...new Set([...perItem.keys(), ...unreserveOf.keys()])].sort(ascending);
  const items = new Map(
    (
      await tx.inventoryItem.findMany({
        where: { id: { in: itemIds } },
        select: { id: true, variant: { select: { name: true, product: { select: { name: true } } } }, outlet: { select: { name: true } } },
      })
    ).map((i) => [i.id, labelOf(i)]),
  );
  const stockBack: StockBack[] = [];
  const stockToRecount: StockToRecount[] = [];
  for (const id of itemIds) {
    const e = perItem.get(id);
    const u = unreserveOf.get(id);
    const sold = e && e.net < 0 ? -e.net : 0;
    // A count after the first test sale already set the shelf to what is really there: adding the sale back would count it twice.
    const counted =
      e?.firstSaleAt && (await tx.inventoryMovement.count({ where: { inventoryItemId: id, type: "ADJUSTMENT", createdAt: { gt: e.firstSaleAt } } })) > 0;
    const numbers = [...new Set([...(e?.numbers ?? []), ...(u?.numbers ?? [])])].sort();
    if (counted) stockToRecount.push({ id, label: items.get(id) ?? id, sold, numbers });
    const restore = counted ? 0 : sold;
    const unreserve = u?.qty ?? 0;
    if (restore || unreserve) stockBack.push({ id, label: items.get(id) ?? id, restore, unreserve, numbers });
  }

  const customerIds = (await tx.customer.findMany({ select: { id: true } })).map((c) => c.id);
  const numbers = orders.map((o) => o.number);
  const [emails] = await tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "EmailOutbox" WHERE payload->>'number' = ANY(${numbers}::text[])`;
  const sequence = await tx.orderSequence.findUnique({ where: { id: 1 } });

  return {
    orders: orders.map((o) => ({ id: o.id, number: o.number, status: o.status, paymentStatus: o.paymentStatus })),
    counts: {
      orderItems: lines.length,
      payments: payments.length,
      paymentEvents: await tx.paymentEvent.count(),
      reservations: await tx.stockReservation.count({ where: inOrders }),
      history: await tx.orderStatusHistory.count({ where: inOrders }),
      notes: await tx.orderNote.count({ where: inOrders }),
      movesDone: await tx.orderMoveDone.count({ where: inOrders }),
      customers: customerIds.length,
      addresses: await tx.address.count(),
      carts: await tx.cart.count(),
      emails: Number(emails?.n ?? 0),
    },
    coralsBack,
    coralsLost,
    stockBack,
    stockToRecount,
    unrecognisedPayments,
    kept: {
      products: await tx.product.count(),
      corals: await tx.specimen.count(),
      photos: await tx.productImage.count(),
      inboxPhotos: await tx.pendingUpload.count(),
      outlets: await tx.outlet.count(),
      users: await tx.user.count(),
      // Members are the shop's real customers, entered before launch with their codes: they stay (the orders that
      // point at them go first, so nothing blocks).
      memberships: await tx.membership.count(),
      auditRows: await tx.auditLog.count(),
    },
    memberships: (
      await tx.membership.findMany({
        select: { code: true, name: true, detailsRemovedAt: true, startsOn: true, endsOn: true, endedAt: true },
        orderBy: [{ startsOn: "asc" }, { code: "asc" }],
      })
    ).map((m) => ({
      code: m.code,
      name: m.name,
      detailsRemoved: m.detailsRemovedAt !== null,
      startsOn: m.startsOn,
      endsOn: m.endsOn,
      ended: m.endedAt !== null,
    })),
    refusals,
    nextOrderNumber: sequence?.nextValue ?? null,
  };
}

const REASON = "Test order cleared at launch";

/** Applies a plan made with `lock: true` in the same transaction. Throws (rolling everything back) if a row moved. */
export async function applyClear(tx: Tx, plan: ClearPlan): Promise<void> {
  if (plan.refusals.length) throw new Error("The plan has refusals: nothing was cleared.");
  const ids = plan.orders.map((o) => o.id);
  const numbers = plan.orders.map((o) => o.number);
  const inOrders = { orderId: { in: ids } };

  // 1. Corals back to Available, each with its movement and audit row.
  for (const c of plan.coralsBack) {
    const moved = await tx.specimen.updateMany({
      where: c.from === "RESERVED" ? { id: c.id, status: "RESERVED", reservedOrderId: c.orderId } : { id: c.id, status: "SOLD", soldOrderItemId: c.lineId },
      data: {
        status: "AVAILABLE",
        unavailableReason: null,
        reservedOrderId: null,
        reservedUntil: null,
        soldChannel: null,
        soldAt: null,
        soldPriceCents: null,
        soldOrderItemId: null,
      },
    });
    if (moved.count !== 1) throw new Error(`${c.code} changed while it was locked: nothing was cleared.`);
    await tx.inventoryMovement.create({
      data: {
        specimenId: c.id,
        type: c.from === "SOLD" ? "REVERSAL" : "STATUS_CHANGE",
        quantityDelta: 0,
        fromStatus: c.from,
        toStatus: "AVAILABLE",
        orderId: c.orderId,
        reference: c.number,
        reason: `${REASON} (${c.number})`,
      },
    });
    await writeAudit(
      {
        actorType: "SYSTEM",
        action: "coral.test_order_cleared",
        entityType: "coral",
        entityId: c.code,
        before: { status: c.from, order: c.number },
        after: { status: "AVAILABLE", order: c.number, note: REASON },
      },
      tx,
    );
  }

  // 2. Counted stock: sold units back on the shelf (RETURN), held units released.
  for (const s of plan.stockBack) {
    const [row] = await tx.$queryRaw<{ onHand: number; reserved: number }[]>`
      SELECT "onHand", "reserved" FROM "InventoryItem" WHERE id = ${s.id}`;
    const after = await tx.$queryRaw<{ onHand: number; reserved: number }[]>`
      UPDATE "InventoryItem" SET "onHand" = "onHand" + ${s.restore}, "reserved" = "reserved" - ${s.unreserve}, "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE id = ${s.id} AND "reserved" >= ${s.unreserve}
      RETURNING "onHand", "reserved"`;
    if (!row || after.length !== 1) throw new Error(`${s.label}: the stock row changed while it was locked. Nothing was cleared.`);
    if (s.restore)
      await tx.inventoryMovement.create({
        data: {
          inventoryItemId: s.id,
          type: "RETURN",
          quantityDelta: s.restore,
          onHandAfter: after[0]!.onHand,
          reference: "launch",
          reason: `${REASON} (${s.numbers.join(", ")})`.slice(0, 500),
        },
      });
    await writeAudit(
      {
        actorType: "SYSTEM",
        action: "inventory.test_orders_cleared",
        entityType: "inventory",
        entityId: s.id,
        before: { onHand: row.onHand, reserved: row.reserved },
        after: { onHand: after[0]!.onHand, reserved: after[0]!.reserved, item: s.label, orders: s.numbers },
      },
      tx,
    );
  }

  // 3. The test activity itself, children first.
  const payments = (await tx.payment.findMany({ where: inOrders, select: { id: true } })).map((p) => p.id);
  const counts = {
    movesDone: (await tx.orderMoveDone.deleteMany({ where: inOrders })).count,
    notes: (await tx.orderNote.deleteMany({ where: inOrders })).count,
    history: (await tx.orderStatusHistory.deleteMany({ where: inOrders })).count,
    // Every webhook row: the test payments' and the ones that matched no payment (before launch, all from the sandbox).
    paymentEvents: (await tx.paymentEvent.deleteMany({})).count,
    payments: (await tx.payment.deleteMany({ where: { id: { in: payments } } })).count,
    reservations: (await tx.stockReservation.deleteMany({ where: inOrders })).count,
    orderItems: (await tx.orderItem.deleteMany({ where: inOrders })).count,
    orders: (await tx.order.deleteMany({ where: { id: { in: ids } } })).count,
    emails: await tx.$executeRaw`DELETE FROM "EmailOutbox" WHERE payload->>'number' = ANY(${numbers}::text[])`,
    carts: (await tx.cart.deleteMany({})).count, // their lines go with them (ON DELETE CASCADE)
    addresses: (await tx.address.deleteMany({})).count,
    customers: (await tx.customer.deleteMany({})).count,
  };
  if (await tx.order.count()) throw new Error("An order was placed while clearing: nothing was cleared. Stop the app and run it again.");

  await writeAudit(
    {
      actorType: "SYSTEM",
      action: "launch.test_orders_cleared",
      entityType: "system",
      entityId: "launch",
      after: {
        ...counts,
        coralsBack: plan.coralsBack.map((c) => c.code),
        stockRestored: plan.stockBack.map((s) => ({ item: s.label, onHand: s.restore, released: s.unreserve })),
        toRecount: plan.stockToRecount.map((s) => s.label),
        lostToCheck: plan.coralsLost.map((c) => c.code),
        orderNumbers: numbers.slice(0, 500),
      },
    },
    tx,
  );
}

const TX = { maxWait: 15_000, timeout: 120_000 };

/** The dry run: everything is read inside a transaction that is always rolled back. */
export async function previewClear(opts: { hitpayApiBase: string }): Promise<ClearPlan> {
  const rollback = new Error("dry run");
  let plan: ClearPlan | undefined;
  await prisma
    .$transaction(async (tx) => {
      plan = await planClear(tx, { ...opts, lock: false });
      throw rollback;
    }, TX)
    .catch((e) => {
      if (e !== rollback) throw e;
    });
  return plan!;
}

/** Locks, plans again and applies, in one transaction. Returns the plan; with refusals nothing is changed. */
export async function runClear(opts: { hitpayApiBase: string }): Promise<ClearPlan> {
  return prisma.$transaction(async (tx) => {
    const plan = await planClear(tx, { ...opts, lock: true });
    if (!plan.refusals.length) await applyClear(tx, plan);
    return plan;
  }, TX);
}
