import "server-only";
import { z } from "zod";
import type { ActorType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { formatPrice } from "@/lib/money";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { ORDER_CANCELLED_TEMPLATE, OUT_FOR_DELIVERY_TEMPLATE, PRE_ORDER_ARRIVED_TEMPLATE, READY_FOR_COLLECTION_TEMPLATE } from "@/modules/checkout/order-email";
import { sgDay } from "@/modules/shared/table-query";
import { withDeadlockRetry } from "@/lib/db-retry";
import { closeOpenRequests, paymentsForClosing } from "@/modules/checkout/order-access";
import { ascending, releaseOrder } from "@/modules/checkout/service";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { allows, moneyPayments, NOT_FOUND, orderNumber as number, paidOf, refundableOf, refundedOf } from "./common";
import { queueCustomerEmail } from "./email";
import { getOrder } from "./read";
import {
  addReviewReason,
  cancelPermission,
  FULFILMENT_STATUSES,
  isPaidStatus,
  LEFT_THE_SHOP,
  isPlainUnpaid,
  previousFulfilment,
  type CancelFlags,
  type FulfilmentMethod,
  type FulfilmentStatus,
  type OrderStatus,
  type PaymentStatus,
} from "./fulfilment";

/**
 * The orders service (Phase 6 spec, Goals 1 to 4, Decisions 1 to 3 and 9): fulfilment, cancelling, refunds,
 * review and notes. The list and the detail are in read.ts.
 *
 * Every change locks the Order row FOR UPDATE first (as releaseOrder and the payment webhook do), decides on the
 * locked row, and writes with a conditional update whose row count is checked, so two people pressing at once can't
 * both succeed: the second is told "This order changed. Refresh and try again." Each change writes
 * OrderStatusHistory and an AuditLog row in the same transaction; stock changes write InventoryMovement.
 *
 * Lock order (ADR 0006), after the order row: product share locks (ascending, through the order's lines), then stock
 * rows (ascending id), then corals (ascending id), then the inserts. Cancelling an unpaid order goes through
 * releaseOrder, exactly as the expiry worker does. Like the other system writers, returning a paid order's items
 * succeeds on archived sizes and species: a customer's order is never stranded.
 *
 * Payment status is set only by the webhook, except the Owner's "Record refund" here, which is audited.
 */

type Tx = Prisma.TransactionClient;
const TX = { maxWait: 15_000, timeout: 30_000 };

export const CHANGED = "This order changed. Refresh and try again.";
const NO_FULFIL = "You don't have permission to fulfil orders.";
const OWNER_CANCEL = "Only an Owner can cancel a paid order.";
const OWNER_CANCEL_FLAGGED = "Only an Owner can cancel an order that took a payment or needs review.";
const OWNER_REFUND = "Only an Owner can record a refund.";
const OWNER_REVIEW = "Only an Owner can resolve a review.";
const NEEDS_REVIEW = "This order needs review. Ask the Owner to resolve it first.";
const NO_REVIEW = "This order doesn't need review.";
const CLOSED = "This order is already closed.";
const NOT_IN_ORDER = "That item isn't in this order.";
const NOTHING_TO_REFUND = "Nothing paid on this order is left to refund.";
const CANT_FULFIL = "This order's items weren't sold to it, so it can't be fulfilled. Refund it instead.";
const NOT_PAID_YET = "This order hasn't been paid yet. Use Needs review once the payment is sorted out.";
const SAY_WHAT_COMES_BACK = "This order has left the shop. Refresh the page and choose which items come back before closing it.";
const NO_EXTRA = "Nothing was paid over the order total, or it has been refunded already.";
const EXTRA_NOT_SOLD = "This order wasn't supplied, so everything paid goes back. Use Refunded in HitPay.";

/** The review reason a paid order gets when it is cancelled with money still to give back (until the refund is recorded). */
export const REFUND_OWED = "Cancelled after payment: refund to record";

const coralCode = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^CF-[A-Z]{3}-\d{4,}$/, "That isn't a coral ID.");

/** A conditional update that changed nothing: someone else got there first. */
const changedUnless = (count: number) => {
  if (count !== 1) refuse(CHANGED);
};

// ── The locked order ──

type LockedOrder = {
  id: string;
  number: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfilmentStatus: FulfilmentStatus;
  fulfilmentMethod: FulfilmentMethod;
  needsReview: boolean;
  reviewReason: string | null;
  customerId: string;
  contactEmail: string;
  totalCents: number;
  hasPreOrder: boolean;
  preOrderArrivedAt: Date | null;
};

/** The Order row, FOR UPDATE: whoever holds it decides (releaseOrder and the webhook take it first too). */
async function lockOrder(tx: Tx, orderNumber: string): Promise<LockedOrder | null> {
  const rows = await tx.$queryRaw<LockedOrder[]>`
    SELECT id, number, "status"::text AS status, "paymentStatus"::text AS "paymentStatus",
      "fulfilmentStatus"::text AS "fulfilmentStatus", "fulfilmentMethod"::text AS "fulfilmentMethod",
      "needsReview", "reviewReason", "customerId", "contactEmail", "totalCents", "hasPreOrder", "preOrderArrivedAt"
    FROM "Order" WHERE number = ${orderNumber} FOR UPDATE`;
  return rows[0] ?? null;
}

const user = (actor: Actor) => ({ actorType: "USER" as ActorType, userId: actor.id });

const audit = (tx: Tx, actor: Actor, action: string, o: { id: string }, before: unknown, after: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "order", entityId: o.id, before, after }, tx);

// ── Money ──

/**
 * Records a refund the Owner made in HitPay's dashboard (spec Decision 2): spread over the order's payments oldest
 * first, each up to what it took; a payment given back in full becomes REFUNDED. For the extra payment of a "paid
 * twice" (`extra`), the payment left with exactly that amount goes first (the odd one when an amount didn't match,
 * the newest when two were the same), then the others newest first. The order's payment status becomes REFUNDED when
 * everything paid has gone back, otherwise PARTIALLY_REFUNDED. Never touches stock. `o` is locked.
 */
async function refundTx(
  tx: Tx,
  actor: Actor,
  o: LockedOrder,
  r: { amountCents: number; reference: string; note: string },
  opts: { extra?: boolean } = {},
): Promise<{ left: number }> {
  const oldestFirst = await moneyPayments(tx, o.id);
  const exact = (p: (typeof oldestFirst)[number]) => p.amountCents - p.refundedCents === r.amountCents;
  const newestFirst = [...oldestFirst].reverse();
  const payments = opts.extra ? [...newestFirst.filter(exact), ...newestFirst.filter((p) => !exact(p))] : oldestFirst;
  const left = refundableOf(payments);
  if (left <= 0) refuse(NOTHING_TO_REFUND);
  if (r.amountCents > left) refuse(`A refund can't be more than what was paid and not yet refunded (${formatPrice(left)}).`);

  let rest = r.amountCents;
  for (const p of payments) {
    const take = Math.min(rest, p.amountCents - p.refundedCents);
    if (take <= 0) continue;
    const full = p.refundedCents + take === p.amountCents;
    const changed = await tx.payment.updateMany({
      where: { id: p.id, refundedCents: p.refundedCents },
      data: { refundedCents: { increment: take }, ...(full ? { status: "REFUNDED" as const } : {}) },
    });
    changedUnless(changed.count);
    rest -= take;
  }

  const to: PaymentStatus = r.amountCents === left ? "REFUNDED" : "PARTIALLY_REFUNDED";
  changedUnless((await tx.order.updateMany({ where: { id: o.id, paymentStatus: o.paymentStatus }, data: { paymentStatus: to } })).count);
  const words = [`Refund of ${formatPrice(r.amountCents)} recorded`, r.reference ? ` (HitPay reference ${r.reference})` : "", r.note ? `: ${r.note}` : ""].join(
    "",
  );
  await tx.orderStatusHistory.create({ data: { orderId: o.id, field: "PAYMENT", fromValue: o.paymentStatus, toValue: to, ...user(actor), note: words } });
  await audit(
    tx,
    actor,
    "order.refund_recorded",
    o,
    { paymentStatus: o.paymentStatus },
    { number: o.number, amountCents: r.amountCents, reference: r.reference, note: r.note, paymentStatus: to },
  );
  o.paymentStatus = to;
  return { left: left - r.amountCents };
}

// ── Advance ──

/** Keep in step with CUSTOMER_EMAIL_STEPS (fulfilment.ts), which the Advance dialog reads. */
const STEP_EMAIL: Partial<Record<FulfilmentStatus, string>> = {
  READY_FOR_COLLECTION: READY_FOR_COLLECTION_TEMPLATE,
  OUT_FOR_DELIVERY: OUT_FOR_DELIVERY_TEMPLATE,
};

const advanceSchema = z.object({
  number,
  to: z.enum(FULFILMENT_STATUSES as [FulfilmentStatus, ...FulfilmentStatus[]], { error: "Choose the next step." }),
  emailCustomer: z.boolean().default(true),
});

/**
 * Moves fulfilment one step (spec Goal 3). `to` is the step the screen offered; it must follow the order's current
 * step, so a second press (or a second person) is told the order changed. Ready for collection and Out for delivery
 * email the customer unless `emailCustomer` is false. Collected and Delivered complete the order.
 */
export function advanceOrder(actor: Actor, input: unknown): Promise<Result<{ fulfilmentStatus: FulfilmentStatus; emailQueued: boolean }>> {
  return run(async () => {
    await requireCan(actor, "orders.fulfil", NO_FULFIL);
    const d = parse(advanceSchema, input);
    return withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
        const from = previousFulfilment(o.fulfilmentMethod, d.to);
        if (!from) refuse(`That step isn't possible for a ${o.fulfilmentMethod === "COLLECTION" ? "collection" : "delivery"} order.`);
        if (o.status === "PENDING_PAYMENT") refuse("This order isn't paid yet.");
        if (o.status === "CANCELLED" || o.status === "EXPIRED") refuse("This order is closed.");
        if (o.paymentStatus === "REFUNDED") refuse("This order was refunded in full, so it can't be fulfilled.");
        if (o.paymentStatus !== "PAID" && o.paymentStatus !== "PARTIALLY_REFUNDED") refuse("This order isn't paid yet.");
        if (o.needsReview) refuse(NEEDS_REVIEW);
        if (o.hasPreOrder && !o.preOrderArrivedAt) refuse(PRE_ORDER_WAITING);
        if (o.fulfilmentStatus !== from) refuse(CHANGED);

        const finishing = d.to === "COLLECTED" || d.to === "DELIVERED";
        const moved = await tx.order.updateMany({
          where: { id: o.id, status: o.status, fulfilmentStatus: from!, needsReview: false },
          data: { fulfilmentStatus: d.to, ...(finishing ? { status: "COMPLETED" as const } : {}) },
        });
        changedUnless(moved.count);
        await tx.orderStatusHistory.create({ data: { orderId: o.id, field: "FULFILMENT", fromValue: from, toValue: d.to, ...user(actor) } });
        if (finishing && o.status !== "COMPLETED")
          await tx.orderStatusHistory.create({ data: { orderId: o.id, field: "ORDER", fromValue: o.status, toValue: "COMPLETED", ...user(actor) } });

        const template = STEP_EMAIL[d.to];
        const emailQueued = !!template && d.emailCustomer && (await queueCustomerEmail(tx, o, template));
        await audit(tx, actor, "order.advanced", o, { fulfilmentStatus: from }, { number: o.number, fulfilmentStatus: d.to, emailed: emailQueued });
        return { fulfilmentStatus: d.to, emailQueued };
      }, TX),
    );
  });
}

// ── Pre-orders (pre-order design) ──

const PRE_ORDER_WAITING = "This order is waiting for its pre-order item. Mark it arrived first.";

/** Paid, open, and holding a pre-order line: the only orders the two pre-order actions apply to. */
function openPreOrder(o: LockedOrder) {
  if (!o.hasPreOrder) refuse("This order has no pre-order item.");
  if (o.status !== "CONFIRMED" || (o.paymentStatus !== "PAID" && o.paymentStatus !== "PARTIALLY_REFUNDED")) refuse("This order isn't open and paid.");
  if (o.needsReview) refuse(NEEDS_REVIEW);
}

/**
 * The pre-order item came in: the order stops waiting and joins To fulfil, and the customer is emailed to arrange the
 * day (unless `emailCustomer` is false). A second press is told the order changed.
 */
export function markPreOrderArrived(actor: Actor, input: unknown): Promise<Result<{ emailQueued: boolean }>> {
  return run(async () => {
    await requireCan(actor, "orders.fulfil", NO_FULFIL);
    const d = parse(z.object({ number, emailCustomer: z.boolean().default(true) }), input);
    return withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
        openPreOrder(o);
        if (o.preOrderArrivedAt) refuse(CHANGED);
        const now = new Date();
        changedUnless((await tx.order.updateMany({ where: { id: o.id, preOrderArrivedAt: null }, data: { preOrderArrivedAt: now } })).count);
        await tx.orderStatusHistory.create({
          data: { orderId: o.id, field: "ORDER", fromValue: o.status, toValue: o.status, ...user(actor), note: "Pre-order item arrived" },
        });
        const emailQueued = d.emailCustomer && (await queueCustomerEmail(tx, o, PRE_ORDER_ARRIVED_TEMPLATE));
        await audit(tx, actor, "order.pre_order_arrived", o, { preOrderArrivedAt: null }, { number: o.number, emailed: emailQueued });
        return { emailQueued };
      }, TX),
    );
  });
}

const daySchema = z.object({
  number,
  date: z.string({ error: "Choose the day." }).regex(/^\d{4}-\d{2}-\d{2}$/, "Choose the day."),
  window: z.string().trim().max(40, "Keep the time under 40 characters.").default(""),
});

/**
 * The day agreed with the customer for an arrived pre-order: it then shows in the Today tabs and on the packing slip.
 * Today or later (Singapore day); can be changed until the order is handed over.
 */
export function setOrderDay(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "orders.fulfil", NO_FULFIL);
    const d = parse(daySchema, input);
    const day = new Date(`${d.date}T00:00:00Z`);
    if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== d.date) refuse("Choose the day.");
    if (d.date < sgDay(new Date())) refuse("Choose today or a later day.");
    return withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
        openPreOrder(o);
        if (!o.preOrderArrivedAt) refuse(PRE_ORDER_WAITING);
        if (LEFT_THE_SHOP.includes(o.fulfilmentStatus)) refuse("This order has left the shop.");
        await tx.order.update({ where: { id: o.id }, data: { scheduledDate: day, scheduledWindow: d.window || null } });
        const when = `${day.toLocaleDateString("en-SG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}${d.window ? `, ${d.window}` : ""}`;
        await tx.orderStatusHistory.create({
          data: { orderId: o.id, field: "ORDER", fromValue: o.status, toValue: o.status, ...user(actor), note: `Day arranged: ${when}` },
        });
        await audit(tx, actor, "order.day_set", o, {}, { number: o.number, scheduledDate: d.date, scheduledWindow: d.window || null });
        return {};
      }, TX),
    );
  });
}

// ── Cancel ──

/** Coral IDs from the order that can't go back on sale (died, or already handed over): they go to Unavailable, Lost. */
const notReturnableSchema = z.array(coralCode).max(100);
/**
 * Size (variant) ids of counted lines already handed over: they don't go back on the shelf (no onHand change), and
 * the audit row lists them. The default is that everything sold comes back.
 */
const keepOffShelfSchema = z.array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, NOT_IN_ORDER)).max(100);
/** The fulfilment step the screen showed. If the order has moved on since, the action is refused as changed. */
const shownStepSchema = z.enum(FULFILMENT_STATUSES as [FulfilmentStatus, ...FulfilmentStatus[]]).optional();

const cancelSchema = z.object({
  number,
  reason: z
    .string({ error: "Say why the order is cancelled." })
    .trim()
    .min(1, "Say why the order is cancelled.")
    .max(300, "Keep the reason under 300 characters."),
  /** Optional, but required (even empty) with `fulfilmentStatus` once the order has left the shop: see keepChosen. */
  notReturnable: notReturnableSchema.optional(),
  keepOffShelf: keepOffShelfSchema.optional(),
  fulfilmentStatus: shownStepSchema,
});

/**
 * Whether the screen said what comes back: both lists (even empty) and the step it showed. Cancel and "Refunded in
 * HitPay" insist on it once the order has left the shop (LEFT_THE_SHOP), so a handed-over coral never goes back on
 * sale by default.
 */
const keepChosen = (d: { notReturnable?: string[]; keepOffShelf?: string[]; fulfilmentStatus?: FulfilmentStatus }) =>
  d.notReturnable !== undefined && d.keepOffShelf !== undefined && d.fulfilmentStatus !== undefined;

/**
 * What else, besides a paid status, makes cancelling the Owner's call: any payment that took money (an amount HitPay
 * took that didn't match, on an order still awaiting payment) or a review flag.
 */
async function cancelFlags(tx: Tx | typeof prisma, o: { id: string; needsReview: boolean }): Promise<CancelFlags> {
  return { moneyTaken: (await moneyPayments(tx, o.id)).length > 0, needsReview: o.needsReview };
}

const cancelRefusal = (paymentStatus: PaymentStatus, flags: CancelFlags) =>
  isPaidStatus(paymentStatus) ? OWNER_CANCEL : isPlainUnpaid(paymentStatus, flags) ? NO_FULFIL : OWNER_CANCEL_FLAGGED;

/**
 * The unpaid side of cancelling, inside releaseOrder's transaction (the hold is already released): fulfilment
 * Cancelled, history, audit and the customer's email.
 */
async function afterUnpaidCancel(tx: Tx, actor: Actor, o: LockedOrder, reason: string): Promise<void> {
  // An order awaiting payment can still have taken money (an amount that didn't match): that refund is tracked too.
  const money = refundMoney(await moneyPayments(tx, o.id));
  const owed = owedFlag(o, money);
  changedUnless(
    (await tx.order.updateMany({ where: { id: o.id, fulfilmentStatus: o.fulfilmentStatus }, data: { fulfilmentStatus: "CANCELLED", ...owed } })).count,
  );
  await tx.orderStatusHistory.create({
    data: { orderId: o.id, field: "FULFILMENT", fromValue: o.fulfilmentStatus, toValue: "CANCELLED", ...user(actor), note: reason },
  });
  await audit(
    tx,
    actor,
    "order.cancelled",
    o,
    { status: "PENDING_PAYMENT", fulfilmentStatus: o.fulfilmentStatus },
    { number: o.number, reason, paid: false, ...(owed.needsReview ? { refundOwedCents: money.refundableCents } : {}) },
  );
  await queueCustomerEmail(tx, o, ORDER_CANCELLED_TEMPLATE, money);
}

/** What the cancelled email (and the refund-owed flag) need: everything paid, and what of it is still to refund. */
const refundMoney = (payments: Awaited<ReturnType<typeof moneyPayments>>) => ({ paidCents: paidOf(payments), refundableCents: refundableOf(payments) });

/**
 * The review flag a cancelled order gets while money is still to go back (REFUND_OWED), so it stays in Needs review
 * and on the Overview until the refund is recorded. Merged with the reasons of a flag that is still open; an order not
 * flagged now starts afresh, since the reason kept from a review already resolved is history, not a current problem.
 * Updates `o`.
 */
function owedFlag(o: LockedOrder, money: { refundableCents: number }): { needsReview?: true; reviewReason?: string } {
  if (money.refundableCents <= 0) return {};
  o.reviewReason = o.needsReview ? addReviewReason(o.reviewReason, REFUND_OWED) : REFUND_OWED;
  o.needsReview = true;
  return { needsReview: true, reviewReason: o.reviewReason };
}

/**
 * Cancels an unpaid order through releaseOrder (spec Decision 1: exactly as the expiry worker does), with `also`
 * run in the same transaction on the locked order. The cancel permission (and the step the screen showed, when
 * given) is checked again on the locked row.
 */
async function cancelUnpaid(
  actor: Actor,
  orderNumber: string,
  reason: string,
  opts: { expected?: FulfilmentStatus; also?: (tx: Tx, o: LockedOrder) => Promise<void> } = {},
): Promise<void> {
  const may = await allows(actor);
  // Read before the release (which marks open payments EXPIRED), so the open HitPay pages can be closed after it.
  // This read is outside the order lock: a Try again that opens a new request between it and the release is marked
  // EXPIRED by releaseOrder but not closed at HitPay (the shopper's own cancel has the same small window). Money stays
  // safe: a payment on that request arrives at a staff-cancelled order and is "refund needed" (webhook), never a sale.
  const payments = await paymentsForClosing(orderNumber);
  const r = await releaseOrder(
    orderNumber,
    reason,
    { type: "USER", userId: actor.id },
    {
      status: "CANCELLED",
      inTransaction: async (tx, locked) => {
        // releaseOrder has the row locked; read it again (same transaction) for the fields it doesn't carry.
        const o = (await lockOrder(tx, orderNumber))!;
        const paymentStatus = locked.paymentStatus as PaymentStatus;
        const flags = await cancelFlags(tx, o);
        if (!may(cancelPermission(paymentStatus, flags))) refuse(cancelRefusal(paymentStatus, flags));
        if (opts.expected && o.fulfilmentStatus !== opts.expected) refuse(CHANGED);
        if (opts.also) await opts.also(tx, o);
        await afterUnpaidCancel(tx, actor, o, reason);
      },
    },
  );
  if (!r.released) refuse(CHANGED);
  // Only after the release really happened: close the order's open HitPay pages, so the customer can't pay for an order
  // that is cancelled (best effort: logged, never blocking). A payment that still arrives is "refund needed" (webhook).
  await closeOpenRequests(orderNumber, payments);
}

/**
 * Cancels a paid order (spec Decision 1), the order row already locked: corals go back to Available with the sale
 * cleared (REVERSAL), or to Unavailable, Lost when marked not returnable (LIVESTOCK_LOSS); counted stock comes back
 * (onHand += quantity, RETURN), except sizes listed in `keepOffShelf` (already handed over), which stay off the shelf.
 * The payment is left as it is: the Owner records the refund. While money is still to go back the order is flagged
 * for review (REFUND_OWED), and the customer's email says what was refunded and what is still to come.
 */
async function cancelPaidTx(
  tx: Tx,
  actor: Actor,
  o: LockedOrder,
  reason: string,
  keep: { notReturnable: string[]; keepOffShelf: string[] } = { notReturnable: [], keepOffShelf: [] },
): Promise<void> {
  const { notReturnable } = keep;
  const lines = await tx.orderItem.findMany({
    where: { orderId: o.id },
    select: {
      id: true,
      specimenId: true,
      specimenCode: true,
      variantId: true,
      quantity: true,
      sku: true,
      productName: true,
      variantName: true,
      preOrder: true,
    },
  });
  // Where each size's units were taken from: the sale's CONSUMED reservations, one per stock row (a line can span
  // outlets). Returns go back to those rows, so each outlet gets back what it gave (outlets design).
  const consumed = await tx.stockReservation.findMany({
    where: { orderId: o.id, status: "CONSUMED" },
    select: { inventoryItemId: true, quantity: true, inventoryItem: { select: { variantId: true } } },
  });
  const corals = lines.flatMap((l) => (l.specimenId && l.specimenCode ? [{ ...l, specimenId: l.specimenId, code: l.specimenCode }] : []));
  const codes = new Set(corals.map((c) => c.code));
  for (const c of notReturnable) if (!codes.has(c)) refuse(`${c} isn't a coral in this order.`);
  const lost = new Set(notReturnable);
  const sizes = new Set(lines.flatMap((l) => (!l.specimenId && l.variantId ? [l.variantId] : [])));
  for (const v of keep.keepOffShelf) if (!sizes.has(v)) refuse(NOT_IN_ORDER);
  const offShelf = new Set(keep.keepOffShelf);

  // 1. Product share locks, ascending, through the order's lines. Product state isn't read: archived items still come back.
  await tx.$queryRaw`
    SELECT p.id FROM "Product" p WHERE p.id IN (SELECT "productId" FROM "OrderItem" WHERE "orderId" = ${o.id})
    ORDER BY p.id FOR SHARE OF p`;

  // 2. Stock rows, ascending id: everything sold comes back on the shelf, except what was already handed over.
  const stock = new Map<string, { qty: number; label: string }>();
  const kept = new Map<string, { item: string; qty: number }>();
  for (const l of lines) {
    // A pre-order line took no stock, so none goes back (pre-order design).
    if (l.specimenId || !l.variantId || l.preOrder) continue;
    const label = l.sku ?? `${l.productName} (${l.variantName ?? ""})`;
    for (const c of consumed.filter((x) => x.inventoryItem.variantId === l.variantId)) {
      const itemId = c.inventoryItemId;
      if (offShelf.has(l.variantId)) {
        kept.set(itemId, { item: label, qty: (kept.get(itemId)?.qty ?? 0) + c.quantity });
        continue;
      }
      const s = stock.get(itemId) ?? { qty: 0, label };
      stock.set(itemId, { ...s, qty: s.qty + c.quantity });
    }
  }
  const returnedStock: { item: string; qty: number }[] = [];
  for (const id of [...stock.keys()].sort(ascending)) {
    const { qty, label } = stock.get(id)!;
    const after = await tx.$queryRaw<{ onHand: number }[]>`
      UPDATE "InventoryItem" SET "onHand" = "onHand" + ${qty}, "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ${id} RETURNING "onHand"`;
    if (after.length !== 1) throw new Error(`${o.number}: a stock row is missing`);
    await tx.inventoryMovement.create({
      data: {
        inventoryItemId: id,
        type: "RETURN",
        quantityDelta: qty,
        onHandAfter: after[0]!.onHand,
        orderId: o.id,
        reference: o.number,
        reason: `Order ${o.number} cancelled`,
        userId: actor.id,
      },
    });
    returnedStock.push({ item: label, qty });
  }

  // 3. Corals, ascending id: only a coral still sold to this order's line moves.
  const returned: string[] = [];
  const lostCodes: string[] = [];
  const untouched: string[] = [];
  for (const c of corals.sort((a, b) => ascending(a.specimenId, b.specimenId))) {
    const isLost = lost.has(c.code);
    const to = isLost ? ("UNAVAILABLE" as const) : ("AVAILABLE" as const);
    // Never back on sale at a closed outlet (review I1): staff move it first, or mark it not returnable. The outlet is
    // held still (FOR SHARE) so a close waits for this cancel and then counts the coral.
    if (!isLost) {
      const [at] = await tx.$queryRaw<{ name: string; active: boolean }[]>`
        SELECT o.name, o.active FROM "Specimen" s JOIN "Outlet" o ON o.id = s."outletId" WHERE s.id = ${c.specimenId} FOR SHARE OF o`;
      if (at && !at.active) refuse(`${c.code} is at ${at.name}, which is closed. Move it to an open outlet first.`);
    }
    const moved = await tx.specimen.updateMany({
      where: { id: c.specimenId, status: "SOLD", soldOrderItemId: c.id },
      data: { status: to, unavailableReason: isLost ? "LOST" : null, soldChannel: null, soldAt: null, soldPriceCents: null, soldOrderItemId: null },
    });
    if (moved.count !== 1) {
      untouched.push(c.code);
      continue;
    }
    await tx.inventoryMovement.create({
      data: {
        specimenId: c.specimenId,
        type: isLost ? "LIVESTOCK_LOSS" : "REVERSAL",
        quantityDelta: 0,
        fromStatus: "SOLD",
        toStatus: to,
        orderId: o.id,
        reference: o.number,
        reason: isLost ? `Not returnable: order ${o.number} cancelled` : `Order ${o.number} cancelled`,
        userId: actor.id,
      },
    });
    await writeAudit(
      {
        actorUserId: actor.id,
        actorType: "USER",
        action: isLost ? "coral.lost_on_cancel" : "coral.order_cancelled",
        entityType: "coral",
        entityId: c.code,
        before: { status: "SOLD", order: o.number },
        after: { status: to, order: o.number, ...(isLost ? { reason: "LOST" } : {}), note: reason },
      },
      tx,
    );
    (isLost ? lostCodes : returned).push(c.code);
  }

  // 4. The order. With money still to give back it is flagged until the refund is recorded (REFUND_OWED).
  const money = refundMoney(await moneyPayments(tx, o.id));
  const owed = owedFlag(o, money);
  changedUnless(
    (
      await tx.order.updateMany({
        where: { id: o.id, status: o.status, fulfilmentStatus: o.fulfilmentStatus },
        data: { status: "CANCELLED", fulfilmentStatus: "CANCELLED", ...owed },
      })
    ).count,
  );
  await tx.orderStatusHistory.create({ data: { orderId: o.id, field: "ORDER", fromValue: o.status, toValue: "CANCELLED", ...user(actor), note: reason } });
  await tx.orderStatusHistory.create({
    data: { orderId: o.id, field: "FULFILMENT", fromValue: o.fulfilmentStatus, toValue: "CANCELLED", ...user(actor), note: reason },
  });
  await audit(
    tx,
    actor,
    "order.cancelled",
    o,
    { status: o.status, fulfilmentStatus: o.fulfilmentStatus },
    {
      number: o.number,
      reason,
      paid: true,
      returned,
      lost: lostCodes,
      stock: returnedStock,
      keptOffShelf: [...kept.values()],
      ...(untouched.length ? { notSoldToThisOrder: untouched } : {}),
      ...(owed.needsReview ? { refundOwedCents: money.refundableCents } : {}),
    },
  );
  await queueCustomerEmail(tx, o, ORDER_CANCELLED_TEMPLATE, money);
  o.status = "CANCELLED";
  o.fulfilmentStatus = "CANCELLED";
}

/**
 * Cancels an order (spec Goal 3, Decision 1). Unpaid (still awaiting payment): its hold is released, as the expiry
 * worker does; Staff may do this. Paid (confirmed or completed): the Owner only; stock comes back, and the result
 * carries what is left to refund so the screen can prompt for it.
 */
export function cancelOrder(actor: Actor, input: unknown): Promise<Result<{ refundableCents: number }>> {
  return run(async () => {
    const d = parse(cancelSchema, input);
    const found =
      (await prisma.order.findUnique({ where: { number: d.number }, select: { id: true, status: true, paymentStatus: true, needsReview: true } })) ??
      refuse(NOT_FOUND);
    const flags = await cancelFlags(prisma, found);
    await requireCan(actor, cancelPermission(found.paymentStatus, flags), cancelRefusal(found.paymentStatus, flags));
    if (found.status === "CANCELLED" || found.status === "EXPIRED") refuse(CLOSED);

    if (found.status === "PENDING_PAYMENT") {
      if (d.notReturnable?.length) refuse("Only corals from a paid order can be marked not returnable.");
      if (d.keepOffShelf?.length) refuse("Only items from a paid order can be kept off the shelf.");
      await cancelUnpaid(actor, d.number, d.reason, { expected: d.fulfilmentStatus });
    } else {
      const may = await allows(actor);
      await withDeadlockRetry(() =>
        prisma.$transaction(async (tx) => {
          const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
          if (o.status !== "CONFIRMED" && o.status !== "COMPLETED") refuse(o.status === "PENDING_PAYMENT" ? CHANGED : CLOSED);
          if (d.fulfilmentStatus && o.fulfilmentStatus !== d.fulfilmentStatus) refuse(CHANGED);
          // As on the review path: once the items have left the shop, nothing goes back on sale without a choice.
          if (LEFT_THE_SHOP.includes(o.fulfilmentStatus) && !keepChosen(d)) refuse(SAY_WHAT_COMES_BACK);
          const lockedFlags = await cancelFlags(tx, o);
          if (!may(cancelPermission(o.paymentStatus, lockedFlags))) refuse(cancelRefusal(o.paymentStatus, lockedFlags));
          await cancelPaidTx(tx, actor, o, d.reason, { notReturnable: d.notReturnable ?? [], keepOffShelf: d.keepOffShelf ?? [] });
        }, TX),
      );
    }
    return { refundableCents: refundableOf(await moneyPayments(prisma, found.id)) };
  });
}

// ── Refund ──

const refundSchema = z.object({
  number,
  amountCents: z
    .number({ error: "Enter the amount refunded." })
    .int("Use a whole number of cents.")
    .min(1, "Enter an amount of at least S$0.01.")
    .max(100_000_000, "That amount is too large."),
  reference: z.string().trim().max(100, "Keep the reference under 100 characters.").default(""),
  note: z.string().trim().max(500, "Keep the note under 500 characters.").default(""),
});

/**
 * Records a refund made in HitPay's dashboard (spec Decision 2). Owner only; never changes stock.
 *
 * Refused on an order still awaiting payment (one that took an amount that didn't match): its payment status belongs to
 * the webhook and the expiry worker until it is settled, so that refund goes through Needs review ("Refunded in HitPay").
 * On a cancelled order flagged only because its refund was owed (REFUND_OWED), recording the last of it clears the flag.
 */
export function recordRefund(actor: Actor, input: unknown): Promise<Result<{ paymentStatus: PaymentStatus; refundedCents: number; refundableCents: number }>> {
  return run(async () => {
    await requireCan(actor, "orders.refund", OWNER_REFUND);
    const d = parse(refundSchema, input);
    return withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
        if (o.status === "PENDING_PAYMENT") refuse(NOT_PAID_YET);
        const { left } = await refundTx(tx, actor, o, d);
        if (left === 0 && o.status === "CANCELLED" && o.needsReview && o.reviewReason === REFUND_OWED)
          await clearReview(tx, actor, o, "refunded", "Refund recorded.");
        return { paymentStatus: o.paymentStatus, refundedCents: refundedOf(await moneyPayments(tx, o.id)), refundableCents: left };
      }, TX),
    );
  });
}

// ── Review ──

type ReviewOutcome = "refunded" | "refundedExtra" | "fulfil";

const reviewSchema = z.object({
  number,
  outcome: z.enum(["refunded", "refundedExtra", "fulfil"], { error: "Choose what was decided." }),
  note: z
    .string({ error: "Add a note saying what was decided." })
    .trim()
    .min(1, "Add a note saying what was decided.")
    .max(500, "Keep the note under 500 characters."),
  /** HitPay's refund reference, for "Refunded in HitPay" and "Refunded the extra payment". */
  reference: z.string().trim().max(100, "Keep the reference under 100 characters.").default(""),
  /**
   * "Refunded in HitPay" on a sold order: what doesn't come back, as for cancelOrder. Required (even empty) once the
   * order has left the shop (out for delivery, collected or delivered), so its stock never goes back without a choice.
   */
  notReturnable: notReturnableSchema.optional(),
  keepOffShelf: keepOffShelfSchema.optional(),
  fulfilmentStatus: shownStepSchema,
});

const OUTCOME_WORDS: Record<ReviewOutcome, string> = {
  fulfil: "fulfil anyway",
  refunded: "refunded in HitPay",
  refundedExtra: "refunded the extra payment",
};

/** Clears the review flag on the locked order (keeping the reason, for the record), with a history and an audit row. */
async function clearReview(tx: Tx, actor: Actor, o: LockedOrder, outcome: ReviewOutcome, note: string): Promise<void> {
  changedUnless((await tx.order.updateMany({ where: { id: o.id, needsReview: true }, data: { needsReview: false } })).count);
  const status = (await tx.order.findUniqueOrThrow({ where: { id: o.id }, select: { status: true } })).status;
  await tx.orderStatusHistory.create({
    data: {
      orderId: o.id,
      field: "ORDER",
      fromValue: status,
      toValue: status,
      ...user(actor),
      note: `Review resolved: ${OUTCOME_WORDS[outcome]}. ${note}`,
    },
  });
  await audit(tx, actor, "order.review_resolved", o, { reviewReason: o.reviewReason }, { number: o.number, outcome, note });
  o.needsReview = false;
}

/**
 * Resolves "Needs review" (spec Decision 3). Owner only, audited either way.
 * - "fulfil": clears the flag with the note; only for an order whose items were sold to it (confirmed or completed).
 *   A late payment whose items had gone (paid, but expired) can only be refunded.
 * - "refunded": records the refund of everything still refundable, then cancels: a paid order returns its stock
 *   (paid-cancel rules, with the same per-line choices as Cancel: `notReturnable`, `keepOffShelf`; required once the
 *   order has left the shop), an order still awaiting payment has its hold released, a closed order stays closed.
 * - "refundedExtra" ("paid twice"): records a refund of only what was paid over the order total and not yet refunded
 *   (against the payment that took exactly that, when there is one), and clears the flag. The order and its stock stay as they are. Only on a sold order.
 */
export function resolveReview(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "orders.refund", OWNER_REVIEW);
    const d = parse(reviewSchema, input);
    const found = (await prisma.order.findUnique({ where: { number: d.number }, select: { status: true, needsReview: true } })) ?? refuse(NOT_FOUND);
    if (!found.needsReview) refuse(NO_REVIEW);

    const refundAll = async (tx: Tx, o: LockedOrder) => {
      const left = refundableOf(await moneyPayments(tx, o.id));
      if (left > 0) await refundTx(tx, actor, o, { amountCents: left, reference: d.reference, note: d.note });
    };

    if (d.outcome === "refunded" && found.status === "PENDING_PAYMENT") {
      if (d.notReturnable?.length) refuse("Only corals from a paid order can be marked not returnable.");
      if (d.keepOffShelf?.length) refuse("Only items from a paid order can be kept off the shelf.");
      await cancelUnpaid(actor, d.number, d.note, {
        expected: d.fulfilmentStatus,
        also: async (tx, o) => {
          if (!o.needsReview) refuse(NO_REVIEW);
          await refundAll(tx, o);
          await clearReview(tx, actor, o, "refunded", d.note);
        },
      });
      return {};
    }

    const may = await allows(actor);
    await withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
        if (!o.needsReview) refuse(NO_REVIEW);
        if (d.fulfilmentStatus && o.fulfilmentStatus !== d.fulfilmentStatus) refuse(CHANGED);
        const sold = o.status === "CONFIRMED" || o.status === "COMPLETED";
        if (d.outcome === "fulfil") {
          if (!sold) refuse(CANT_FULFIL);
          await clearReview(tx, actor, o, "fulfil", d.note);
          return;
        }
        if (d.outcome === "refundedExtra") {
          if (!sold) refuse(EXTRA_NOT_SOLD);
          // What was paid over the total and not yet refunded (paid − total, when nothing was refunded before).
          const extra = refundableOf(await moneyPayments(tx, o.id)) - o.totalCents;
          if (extra <= 0) refuse(NO_EXTRA);
          await refundTx(tx, actor, o, { amountCents: extra, reference: d.reference, note: d.note }, { extra: true });
          await clearReview(tx, actor, o, "refundedExtra", d.note);
          return;
        }
        if (o.status === "PENDING_PAYMENT") refuse(CHANGED);
        // Stock never goes back on sale without a choice once the items have left the shop.
        if (sold && LEFT_THE_SHOP.includes(o.fulfilmentStatus) && !keepChosen(d)) refuse(SAY_WHAT_COMES_BACK);
        if (!sold && (d.notReturnable?.length || d.keepOffShelf?.length)) refuse("Only items from a paid order that is still open can be kept back.");
        await refundAll(tx, o);
        if (sold) {
          if (!may(cancelPermission(o.paymentStatus, { needsReview: true }))) refuse(OWNER_CANCEL);
          await cancelPaidTx(tx, actor, o, d.note, { notReturnable: d.notReturnable ?? [], keepOffShelf: d.keepOffShelf ?? [] });
        }
        await clearReview(tx, actor, o, "refunded", d.note);
      }, TX),
    );
    return {};
  });
}

// ── Notes ──

const noteSchema = z.object({
  number,
  body: z.string({ error: "Write the note first." }).trim().min(1, "Write the note first.").max(1000, "Keep the note under 1,000 characters."),
});

/** An internal note on the order (never shown to the customer). */
export function addOrderNote(actor: Actor, input: unknown): Promise<Result<{ id: string }>> {
  return run(async () => {
    await requireCan(actor, "orders.fulfil", NO_FULFIL);
    const d = parse(noteSchema, input);
    return prisma.$transaction(async (tx) => {
      const o = (await tx.order.findUnique({ where: { number: d.number }, select: { id: true } })) ?? refuse(NOT_FOUND);
      const note = await tx.orderNote.create({ data: { orderId: o.id, userId: actor.id, body: d.body } });
      // The note's text stays on the order only: no copy in the audit log.
      await audit(tx, actor, "order.note_added", o, undefined, { number: d.number, noteId: note.id });
      return { id: note.id };
    });
  });
}

const moveSchema = z.object({ number: z.string().trim().toUpperCase().max(20), move: z.string().trim().min(1).max(300) });

/**
 * "Moved" on a collection's "To bring to …" line (review M11): staff record that they brought the item over. It must
 * be one of the order's current moves; a second tick changes nothing. Audited once (order.move_done).
 */
export function markMoveDone(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "orders.fulfil", NO_FULFIL);
    const d = parse(moveSchema, input);
    const r = await getOrder(actor, d.number);
    if (!r.ok) return refuse(r.error);
    if (!r.order.moves.includes(d.move)) refuse("That move isn't on this order any more.");
    return prisma.$transaction(async (tx) => {
      const o = (await tx.order.findUnique({ where: { number: d.number }, select: { id: true } })) ?? refuse(NOT_FOUND);
      const made = await tx.orderMoveDone.createMany({ data: [{ orderId: o.id, move: d.move, userId: actor.id }], skipDuplicates: true });
      if (made.count) await audit(tx, actor, "order.move_done", o, undefined, { number: d.number, move: d.move });
      return {};
    });
  });
}
