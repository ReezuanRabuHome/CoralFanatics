import "server-only";
import { z } from "zod";
import type { ActorType, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { formatPrice } from "@/lib/money";
import { writeAudit } from "@/modules/audit/audit";
import { can, type Permission } from "@/modules/auth/permissions";
import type { Actor } from "@/modules/auth/session";
import { getStaffToggles } from "@/modules/auth/session";
import { ORDER_CANCELLED_TEMPLATE, OUT_FOR_DELIVERY_TEMPLATE, READY_FOR_COLLECTION_TEMPLATE } from "@/modules/checkout/order-email";
import { ascending, releaseOrder, withDeadlockRetry } from "@/modules/checkout/service";
import { isValidRecipient } from "@/modules/email/transport";
import { emailPayload } from "@/modules/payments/webhook";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import {
  cancelPermission,
  FULFILMENT_STATUSES,
  isPaidStatus,
  nextFulfilment,
  OPEN_FULFILMENT,
  previousFulfilment,
  type FulfilmentMethod,
  type FulfilmentStatus,
  type OrderStatus,
  type PaymentStatus,
} from "./fulfilment";
import { runsSoonestFirst, type OrderQuery, type OrderTab } from "./query";

/**
 * The orders service (Phase 6 spec, Goals 1 to 4, Decisions 1 to 3, 5 and 9): fulfilment, cancelling, refunds,
 * review, notes, the list and the detail.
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
const NOT_FOUND = "That order doesn't exist.";
const NO_VIEW = "You don't have permission to see orders.";
const NO_FULFIL = "You don't have permission to fulfil orders.";
const OWNER_CANCEL = "Only an Owner can cancel a paid order.";
const OWNER_REFUND = "Only an Owner can record a refund.";
const OWNER_REVIEW = "Only an Owner can resolve a review.";
const NEEDS_REVIEW = "This order needs review. Ask the Owner to resolve it first.";
const NO_REVIEW = "This order doesn't need review.";
const CLOSED = "This order is already closed.";
const NOTHING_TO_REFUND = "Nothing paid on this order is left to refund.";
const CANT_FULFIL = "This order's items weren't sold to it, so it can't be fulfilled. Refund it instead.";

const number = z
  .string({ error: "That isn't an order number." })
  .trim()
  .toUpperCase()
  .regex(/^CF-\d{4,9}$/, "That isn't an order number.");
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
};

/** The Order row, FOR UPDATE: whoever holds it decides (releaseOrder and the webhook take it first too). */
async function lockOrder(tx: Tx, orderNumber: string): Promise<LockedOrder | null> {
  const rows = await tx.$queryRaw<LockedOrder[]>`
    SELECT id, number, "status"::text AS status, "paymentStatus"::text AS "paymentStatus",
      "fulfilmentStatus"::text AS "fulfilmentStatus", "fulfilmentMethod"::text AS "fulfilmentMethod",
      "needsReview", "reviewReason", "customerId", "contactEmail"
    FROM "Order" WHERE number = ${orderNumber} FOR UPDATE`;
  return rows[0] ?? null;
}

const user = (actor: Actor) => ({ actorType: "USER" as ActorType, userId: actor.id });

const audit = (tx: Tx, actor: Actor, action: string, o: { id: string }, before: unknown, after: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "order", entityId: o.id, before, after }, tx);

/** The actor's permission, read once (Staff toggles never cover the order permissions, but the rule stays in one place). */
async function allows(actor: Actor): Promise<(p: Permission) => boolean> {
  const toggles = await getStaffToggles();
  return (p) => can(actor, p, toggles);
}

// ── Money ──

type PaymentRow = { id: string; amountCents: number; refundedCents: number; status: string };

/** Payments that took money (COMPLETED, or REFUNDED once given back in full), oldest first. */
async function moneyPayments(tx: Tx | typeof prisma, orderId: string): Promise<PaymentRow[]> {
  return tx.payment.findMany({
    where: { orderId, status: { in: ["COMPLETED", "REFUNDED"] } },
    orderBy: [{ paidAt: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { id: "asc" }],
    select: { id: true, amountCents: true, refundedCents: true, status: true },
  });
}

const paidOf = (ps: PaymentRow[]) => ps.reduce((n, p) => n + p.amountCents, 0);
const refundedOf = (ps: PaymentRow[]) => ps.reduce((n, p) => n + p.refundedCents, 0);
const refundableOf = (ps: PaymentRow[]) => Math.max(0, paidOf(ps) - refundedOf(ps));

/**
 * Records a refund the Owner made in HitPay's dashboard (spec Decision 2): spread over the order's payments oldest
 * first, each up to what it took; a payment given back in full becomes REFUNDED. The order's payment status becomes
 * REFUNDED when everything paid has gone back, otherwise PARTIALLY_REFUNDED. Never touches stock. `o` is locked.
 */
async function refundTx(tx: Tx, actor: Actor, o: LockedOrder, r: { amountCents: number; reference: string; note: string }): Promise<{ left: number }> {
  const payments = await moneyPayments(tx, o.id);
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

// ── Emails ──

/** Whether the customer can be emailed: not anonymised, and an address that is an email address. */
async function reachable(tx: Tx, o: LockedOrder): Promise<boolean> {
  const c = await tx.customer.findUnique({ where: { id: o.customerId }, select: { anonymisedAt: true } });
  return !!c && !c.anonymisedAt && isValidRecipient(o.contactEmail);
}

/** Queues a customer email in this transaction; the worker sends it. The customer's copy never carries the review note. */
async function queueCustomerEmail(tx: Tx, o: LockedOrder, template: string, extra: object = {}): Promise<boolean> {
  if (!(await reachable(tx, o))) return false;
  const payload = await emailPayload(tx, o.id, new Date());
  await tx.emailOutbox.create({ data: { to: payload.customer.email, template, payload: { ...payload, reviewReason: null, ...extra } } });
  return true;
}

// ── Advance ──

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

// ── Cancel ──

const cancelSchema = z.object({
  number,
  reason: z
    .string({ error: "Say why the order is cancelled." })
    .trim()
    .min(1, "Say why the order is cancelled.")
    .max(300, "Keep the reason under 300 characters."),
  /** Coral IDs from the order that can't go back on sale (died, or already handed over): they go to Unavailable, Lost. */
  notReturnable: z.array(coralCode).max(100).default([]),
});

/**
 * The unpaid side of cancelling, inside releaseOrder's transaction (the hold is already released): fulfilment
 * Cancelled, history, audit and the customer's email.
 */
async function afterUnpaidCancel(tx: Tx, actor: Actor, o: LockedOrder, reason: string): Promise<void> {
  changedUnless((await tx.order.updateMany({ where: { id: o.id, fulfilmentStatus: o.fulfilmentStatus }, data: { fulfilmentStatus: "CANCELLED" } })).count);
  await tx.orderStatusHistory.create({
    data: { orderId: o.id, field: "FULFILMENT", fromValue: o.fulfilmentStatus, toValue: "CANCELLED", ...user(actor), note: reason },
  });
  const paidCents = paidOf(await moneyPayments(tx, o.id));
  await audit(tx, actor, "order.cancelled", o, { status: "PENDING_PAYMENT", fulfilmentStatus: o.fulfilmentStatus }, { number: o.number, reason, paid: false });
  await queueCustomerEmail(tx, o, ORDER_CANCELLED_TEMPLATE, { paidCents });
}

/**
 * Cancels an unpaid order through releaseOrder (spec Decision 1: exactly as the expiry worker does), with `also`
 * run in the same transaction on the locked order. The cancel permission is checked again on the locked row.
 */
async function cancelUnpaid(actor: Actor, orderNumber: string, reason: string, also?: (tx: Tx, o: LockedOrder) => Promise<void>): Promise<void> {
  const may = await allows(actor);
  const r = await releaseOrder(
    orderNumber,
    reason,
    { type: "USER", userId: actor.id },
    {
      status: "CANCELLED",
      inTransaction: async (tx, locked) => {
        if (!may(cancelPermission(locked.paymentStatus as PaymentStatus))) refuse(OWNER_CANCEL);
        // releaseOrder has the row locked; read it again (same transaction) for the fields it doesn't carry.
        const o = (await lockOrder(tx, orderNumber))!;
        if (also) await also(tx, o);
        await afterUnpaidCancel(tx, actor, o, reason);
      },
    },
  );
  if (!r.released) refuse(CHANGED);
}

/**
 * Cancels a paid order (spec Decision 1), the order row already locked: corals go back to Available with the sale
 * cleared (REVERSAL), or to Unavailable, Lost when marked not returnable (LIVESTOCK_LOSS); counted stock comes back
 * (onHand += quantity, RETURN). The payment is left as it is: the Owner records the refund.
 */
async function cancelPaidTx(tx: Tx, actor: Actor, o: LockedOrder, reason: string, notReturnable: string[]): Promise<void> {
  const lines = await tx.orderItem.findMany({
    where: { orderId: o.id },
    select: {
      id: true,
      specimenId: true,
      specimenCode: true,
      quantity: true,
      sku: true,
      productName: true,
      variantName: true,
      variant: { select: { inventoryItem: { select: { id: true } } } },
    },
  });
  const corals = lines.flatMap((l) => (l.specimenId && l.specimenCode ? [{ ...l, specimenId: l.specimenId, code: l.specimenCode }] : []));
  const codes = new Set(corals.map((c) => c.code));
  for (const c of notReturnable) if (!codes.has(c)) refuse(`${c} isn't a coral in this order.`);
  const lost = new Set(notReturnable);

  // 1. Product share locks, ascending, through the order's lines. Product state isn't read: archived items still come back.
  await tx.$queryRaw`
    SELECT p.id FROM "Product" p WHERE p.id IN (SELECT "productId" FROM "OrderItem" WHERE "orderId" = ${o.id})
    ORDER BY p.id FOR SHARE OF p`;

  // 2. Stock rows, ascending id: everything sold comes back on the shelf.
  const stock = new Map<string, { qty: number; label: string }>();
  for (const l of lines) {
    const itemId = l.variant?.inventoryItem?.id;
    if (l.specimenId || !itemId) continue;
    const s = stock.get(itemId) ?? { qty: 0, label: l.sku ?? `${l.productName} (${l.variantName ?? ""})` };
    stock.set(itemId, { ...s, qty: s.qty + l.quantity });
  }
  const returnedStock: { item: string; qty: number }[] = [];
  for (const id of [...stock.keys()].sort(ascending)) {
    const { qty, label } = stock.get(id)!;
    const after = await tx.$queryRaw<{ onHand: number }[]>`
      UPDATE "InventoryItem" SET "onHand" = "onHand" + ${qty}, "updatedAt" = now() WHERE id = ${id} RETURNING "onHand"`;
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
        after: { status: to, ...(isLost ? { reason: "LOST" } : {}), note: reason },
      },
      tx,
    );
    (isLost ? lostCodes : returned).push(c.code);
  }

  // 4. The order.
  changedUnless(
    (
      await tx.order.updateMany({
        where: { id: o.id, status: o.status, fulfilmentStatus: o.fulfilmentStatus },
        data: { status: "CANCELLED", fulfilmentStatus: "CANCELLED" },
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
      ...(untouched.length ? { notSoldToThisOrder: untouched } : {}),
    },
  );
  const paidCents = paidOf(await moneyPayments(tx, o.id));
  await queueCustomerEmail(tx, o, ORDER_CANCELLED_TEMPLATE, { paidCents });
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
      (await prisma.order.findUnique({ where: { number: d.number }, select: { id: true, status: true, paymentStatus: true } })) ?? refuse(NOT_FOUND);
    await requireCan(actor, cancelPermission(found.paymentStatus), isPaidStatus(found.paymentStatus) ? OWNER_CANCEL : NO_FULFIL);
    if (found.status === "CANCELLED" || found.status === "EXPIRED") refuse(CLOSED);

    if (found.status === "PENDING_PAYMENT") {
      if (d.notReturnable.length) refuse("Only corals from a paid order can be marked not returnable.");
      await cancelUnpaid(actor, d.number, d.reason);
    } else {
      const may = await allows(actor);
      await withDeadlockRetry(() =>
        prisma.$transaction(async (tx) => {
          const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
          if (o.status !== "CONFIRMED" && o.status !== "COMPLETED") refuse(CHANGED);
          if (!may(cancelPermission(o.paymentStatus))) refuse(OWNER_CANCEL);
          await cancelPaidTx(tx, actor, o, d.reason, d.notReturnable);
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

/** Records a refund made in HitPay's dashboard (spec Decision 2). Owner only; never changes stock. */
export function recordRefund(actor: Actor, input: unknown): Promise<Result<{ paymentStatus: PaymentStatus; refundedCents: number; refundableCents: number }>> {
  return run(async () => {
    await requireCan(actor, "orders.refund", OWNER_REFUND);
    const d = parse(refundSchema, input);
    return withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
        const { left } = await refundTx(tx, actor, o, d);
        return { paymentStatus: o.paymentStatus, refundedCents: refundedOf(await moneyPayments(tx, o.id)), refundableCents: left };
      }, TX),
    );
  });
}

// ── Review ──

const reviewSchema = z.object({
  number,
  outcome: z.enum(["refunded", "fulfil"], { error: "Choose what was decided." }),
  note: z
    .string({ error: "Add a note saying what was decided." })
    .trim()
    .min(1, "Add a note saying what was decided.")
    .max(500, "Keep the note under 500 characters."),
  /** HitPay's refund reference, for "Refunded in HitPay". */
  reference: z.string().trim().max(100, "Keep the reference under 100 characters.").default(""),
});

/** Clears the review flag on the locked order (keeping the reason, for the record), with a history and an audit row. */
async function clearReview(tx: Tx, actor: Actor, o: LockedOrder, outcome: "refunded" | "fulfil", note: string): Promise<void> {
  changedUnless((await tx.order.updateMany({ where: { id: o.id, needsReview: true }, data: { needsReview: false } })).count);
  const status = (await tx.order.findUniqueOrThrow({ where: { id: o.id }, select: { status: true } })).status;
  await tx.orderStatusHistory.create({
    data: {
      orderId: o.id,
      field: "ORDER",
      fromValue: status,
      toValue: status,
      ...user(actor),
      note: `Review resolved: ${outcome === "fulfil" ? "fulfil anyway" : "refunded in HitPay"}. ${note}`,
    },
  });
  await audit(tx, actor, "order.review_resolved", o, { reviewReason: o.reviewReason }, { number: o.number, outcome, note });
}

/**
 * Resolves "Needs review" (spec Decision 3). Owner only, audited either way.
 * - "fulfil": clears the flag with the note; only for an order whose items were sold to it (confirmed or completed).
 *   A late payment whose items had gone (paid, but expired) can only be refunded.
 * - "refunded": records the refund of everything still refundable, then cancels: a paid order returns its stock
 *   (paid-cancel rules), an order still awaiting payment has its hold released, a closed order stays closed.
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
      await cancelUnpaid(actor, d.number, d.note, async (tx, o) => {
        if (!o.needsReview) refuse(NO_REVIEW);
        await refundAll(tx, o);
        await clearReview(tx, actor, o, "refunded", d.note);
      });
      return {};
    }

    const may = await allows(actor);
    await withDeadlockRetry(() =>
      prisma.$transaction(async (tx) => {
        const o = (await lockOrder(tx, d.number)) ?? refuse(NOT_FOUND);
        if (!o.needsReview) refuse(NO_REVIEW);
        const sold = o.status === "CONFIRMED" || o.status === "COMPLETED";
        if (d.outcome === "fulfil") {
          if (!sold) refuse(CANT_FULFIL);
          await clearReview(tx, actor, o, "fulfil", d.note);
          return;
        }
        if (o.status === "PENDING_PAYMENT") refuse(CHANGED);
        await refundAll(tx, o);
        if (sold) {
          if (!may(cancelPermission(o.paymentStatus))) refuse(OWNER_CANCEL);
          await cancelPaidTx(tx, actor, o, d.note, []);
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

// ── The list ──

/** Midnight UTC of the Singapore day: the form a DATE column (scheduledDate) holds that day in. */
const dateOf = (sgDayText: string) => new Date(`${sgDayText}T00:00:00Z`);

const TO_FULFIL: Prisma.OrderWhereInput = {
  status: "CONFIRMED",
  paymentStatus: { in: ["PAID", "PARTIALLY_REFUNDED"] },
  fulfilmentStatus: { in: [...OPEN_FULFILMENT] },
};

/** Each saved tab (spec Decision 5). "Today" is the Singapore day. */
export function tabWhere(tab: OrderTab, now: Date): Prisma.OrderWhereInput {
  const today = dateOf(sgDay(now));
  switch (tab) {
    case "fulfil":
      return TO_FULFIL;
    case "collections-today":
      return { ...TO_FULFIL, fulfilmentMethod: "COLLECTION", scheduledDate: today };
    case "deliveries-today":
      return { ...TO_FULFIL, fulfilmentMethod: "DELIVERY", scheduledDate: today };
    case "awaiting-payment":
      return { status: "PENDING_PAYMENT" };
    case "review":
      return { needsReview: true };
    case "all":
      return {};
  }
}

const between = <T>(r: { from?: T; to?: T } | undefined) =>
  r ? { ...(r.from !== undefined ? { gte: r.from } : {}), ...(r.to !== undefined ? { lte: r.to } : {}) } : undefined;

/** The column filters. Email is only searched for those who may see it. */
function filterWhere(q: OrderQuery, viewFull: boolean): Prisma.OrderWhereInput[] {
  const and: Prisma.OrderWhereInput[] = [];
  const text = q.q?.trim();
  if (text) {
    const like = { contains: text, mode: "insensitive" as const };
    and.push({ OR: [{ number: like }, { contactName: like }, { contactPhone: like }, ...(viewFull ? [{ contactEmail: like }] : [])] });
  }
  if (q.payment?.length) and.push({ paymentStatus: { in: q.payment } });
  if (q.fulfilment?.length) and.push({ fulfilmentStatus: { in: q.fulfilment } });
  if (q.method?.length) and.push({ fulfilmentMethod: { in: q.method } });
  if (q.placed) and.push({ createdAt: between(q.placed) });
  if (q.scheduled)
    and.push({
      scheduledDate: between({
        from: q.scheduled.from ? dateOf(sgDay(q.scheduled.from)) : undefined,
        to: q.scheduled.to ? dateOf(sgDay(q.scheduled.to)) : undefined,
      }),
    });
  if (q.total) and.push({ totalCents: between(q.total) });
  return and;
}

function orderBy(q: OrderQuery): Prisma.OrderOrderByWithRelationInput[] {
  if (!q.sort)
    return runsSoonestFirst(q.tab)
      ? [{ scheduledDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }, { number: "asc" }]
      : [{ createdAt: "desc" }, { number: "desc" }];
  const d = q.sort.dir;
  const by: Record<NonNullable<OrderQuery["sort"]>["key"], Prisma.OrderOrderByWithRelationInput> = {
    number: { number: d },
    placed: { createdAt: d },
    customer: { contactName: d },
    total: { totalCents: d },
    payment: { paymentStatus: d },
    fulfilment: { fulfilmentStatus: d },
    method: { fulfilmentMethod: d },
    scheduled: { scheduledDate: { sort: d, nulls: "last" } },
  };
  return q.sort.key === "number" ? [by.number] : [by[q.sort.key], { number: "asc" }];
}

export type OrderRow = {
  number: string;
  placedAt: Date;
  status: OrderStatus;
  customerName: string;
  /** Null for those who may not see customer emails (Staff: name and phone only). */
  email: string | null;
  phone: string | null;
  itemCount: number;
  imageKey: string | null;
  totalCents: number;
  paymentStatus: PaymentStatus;
  fulfilmentStatus: FulfilmentStatus;
  method: FulfilmentMethod;
  /** A Singapore day, YYYY-MM-DD. */
  scheduledDate: string | null;
  scheduledWindow: string | null;
  needsReview: boolean;
  reviewReason: string | null;
};

export type OrderList = { orders: OrderRow[]; counts: Record<OrderTab, number> };

const TABS: OrderTab[] = ["fulfil", "collections-today", "deliveries-today", "awaiting-payment", "review", "all"];

/** The orders list and the counts of every tab under the same filters (the page and the export read this). */
export function listOrders(actor: Actor, query: OrderQuery, opts: { now?: Date } = {}): Promise<Result<OrderList>> {
  return run(async () => {
    await requireCan(actor, "orders.view", NO_VIEW);
    const may = await allows(actor);
    const viewFull = may("customers.viewFull");
    const now = opts.now ?? new Date();
    const filters = filterWhere(query, viewFull);
    const [found, ...counts] = await Promise.all([
      prisma.order.findMany({
        where: { AND: [tabWhere(query.tab, now), ...filters] },
        orderBy: orderBy(query),
        include: { items: { select: { quantity: true, imageKey: true, specimenCode: true, productName: true } } },
      }),
      ...TABS.map((t) => prisma.order.count({ where: { AND: [tabWhere(t, now), ...filters] } })),
    ]);
    return {
      counts: Object.fromEntries(TABS.map((t, i) => [t, counts[i]!])) as Record<OrderTab, number>,
      orders: found.map((o) => {
        // The thumbnail: the first coral by ID, else the first product by name (the order the emails list them in).
        const first = [...o.items]
          .sort(
            (a, b) =>
              Number(!a.specimenCode) - Number(!b.specimenCode) ||
              ascending(a.specimenCode ?? "", b.specimenCode ?? "") ||
              ascending(a.productName, b.productName),
          )
          .find((i) => i.imageKey);
        return {
          number: o.number,
          placedAt: o.createdAt,
          status: o.status,
          customerName: o.contactName,
          email: viewFull ? o.contactEmail : null,
          phone: o.contactPhone,
          itemCount: o.items.reduce((n, i) => n + i.quantity, 0),
          imageKey: first?.imageKey ?? null,
          totalCents: o.totalCents,
          paymentStatus: o.paymentStatus,
          fulfilmentStatus: o.fulfilmentStatus,
          method: o.fulfilmentMethod,
          scheduledDate: o.scheduledDate ? o.scheduledDate.toISOString().slice(0, 10) : null,
          scheduledWindow: o.scheduledWindow,
          needsReview: o.needsReview,
          reviewReason: o.reviewReason,
        };
      }),
    };
  });
}

// ── The detail ──

const ACTOR_WORD: Record<ActorType, string> = { SYSTEM: "System", WEBHOOK: "HitPay", CUSTOMER: "Customer", USER: "Staff" };
const FIELD_RANK = { ORDER: 0, PAYMENT: 1, FULFILMENT: 2 } as const;

/** One order as the detail page shows it, with what this viewer may do with it. */
export function getOrder(actor: Actor, orderNumber: string) {
  return run(async () => {
    await requireCan(actor, "orders.view", NO_VIEW);
    const may = await allows(actor);
    const parsed = number.safeParse(orderNumber);
    if (!parsed.success) refuse(NOT_FOUND);
    const o =
      (await prisma.order.findUnique({
        where: { number: parsed.data! },
        include: {
          items: true,
          payments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          history: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          notes: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
          customer: { select: { id: true, anonymisedAt: true } },
        },
      })) ?? refuse(NOT_FOUND);
    const userIds = [...new Set([...o.history.flatMap((h) => (h.userId ? [h.userId] : [])), ...o.notes.map((n) => n.userId)])];
    const names = new Map(
      userIds.length ? (await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]) : [],
    );
    const money = o.payments.filter((p) => p.status === "COMPLETED" || p.status === "REFUNDED");
    const refundableCents = refundableOf(money);
    const nextStep = nextFulfilment(o.fulfilmentMethod, o.fulfilmentStatus);
    const sold = o.status === "CONFIRMED" || o.status === "COMPLETED";
    const closed = o.status === "CANCELLED" || o.status === "EXPIRED";
    const items = [...o.items].sort(
      (a, b) =>
        Number(!a.specimenCode) - Number(!b.specimenCode) ||
        ascending(a.specimenCode ?? "", b.specimenCode ?? "") ||
        ascending(a.productName, b.productName) ||
        ascending(a.variantName ?? "", b.variantName ?? ""),
    );
    return {
      order: {
        number: o.number,
        placedAt: o.createdAt,
        status: o.status,
        paymentStatus: o.paymentStatus,
        fulfilmentStatus: o.fulfilmentStatus,
        method: o.fulfilmentMethod,
        scheduledDate: o.scheduledDate ? o.scheduledDate.toISOString().slice(0, 10) : null,
        scheduledWindow: o.scheduledWindow,
        needsReview: o.needsReview,
        reviewReason: o.reviewReason,
        customerNote: o.customerNote,
        customer: {
          id: o.customer.id,
          name: o.contactName,
          email: may("customers.viewFull") ? o.contactEmail : null,
          phone: o.contactPhone,
          anonymised: !!o.customer.anonymisedAt,
        },
        delivery:
          o.fulfilmentMethod === "DELIVERY"
            ? {
                recipient: o.deliveryRecipient,
                phone: o.deliveryPhone,
                postalCode: o.deliveryPostalCode,
                block: o.deliveryBlock,
                street: o.deliveryStreet,
                building: o.deliveryBuilding,
                unit: o.deliveryUnit,
              }
            : null,
        items: items.map((i) => ({
          title: i.productName,
          code: i.specimenCode,
          size: i.specimenCode ? null : i.variantName,
          sku: i.sku,
          imageKey: i.imageKey,
          isLivestock: i.isLivestock,
          quantity: i.quantity,
          unitCents: i.unitPriceCents,
          lineCents: i.lineTotalCents,
        })),
        subtotalCents: o.subtotalCents,
        deliveryFeeCents: o.deliveryFeeCents,
        discountCents: o.discountCents,
        totalCents: o.totalCents,
        payments: o.payments.map((p) => ({
          status: p.status,
          method: p.method,
          amountCents: p.amountCents,
          refundedCents: p.refundedCents,
          paidAt: p.paidAt,
          reference: p.providerPaymentId,
          requestId: p.providerPaymentRequestId,
        })),
        paidCents: paidOf(money),
        refundedCents: refundedOf(money),
        refundableCents,
        timeline: [...o.history]
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || FIELD_RANK[a.field] - FIELD_RANK[b.field])
          .map((h) => ({
            at: h.createdAt,
            field: h.field,
            from: h.fromValue,
            to: h.toValue,
            by: h.userId ? (names.get(h.userId) ?? ACTOR_WORD.USER) : ACTOR_WORD[h.actorType],
            note: h.note,
          })),
        notes: o.notes.map((n) => ({ id: n.id, body: n.body, by: names.get(n.userId) ?? ACTOR_WORD.USER, at: n.createdAt })),
        nextStep,
        can: {
          advance: may("orders.fulfil") && !!nextStep && sold && !o.needsReview && (o.paymentStatus === "PAID" || o.paymentStatus === "PARTIALLY_REFUNDED"),
          cancel: !closed && may(cancelPermission(o.paymentStatus)),
          refund: may("orders.refund") && refundableCents > 0,
          resolveReview: may("orders.refund") && o.needsReview,
          addNote: may("orders.fulfil"),
        },
      },
    };
  });
}

export type OrderDetail = Extract<Awaited<ReturnType<typeof getOrder>>, { ok: true }>["order"];
