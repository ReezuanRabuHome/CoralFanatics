import "server-only";
import { env } from "@/env";
import type { OrderStatus, PaymentStatus, Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { ORDER_CONFIRMATION_TEMPLATE, ORDER_NEW_OWNER_TEMPLATE, ORDER_PAID_LATE_TEMPLATE } from "@/modules/checkout/order-email";
import { withDeadlockRetry } from "@/lib/db-retry";
import { ascending, planStock } from "@/modules/checkout/service";
import { scrubHitPayPayload } from "@/modules/customers/anonymise";
import { emailPayload } from "@/modules/orders/email";
import { addReviewReason, isPaidStatus } from "@/modules/orders/fulfilment";
import { notificationRecipients } from "@/modules/settings/notifications";
import { fromHitPayAmount } from "./money";
import { verifySignature } from "./signature";
import { dedupeKey, invalidKey, junkPayload, readHitPayEvent, storedPayload, unreadableKey, WEBHOOK_MAX_BYTES, type HitPayEvent } from "./webhook-event";

/**
 * HitPay's payment webhook (Phase 5 spec, decision 5). Only this marks an order paid.
 *
 * 1. The signature (hex HMAC-SHA256 over the raw bytes, keyed with HITPAY_WEBHOOK_SALT) is checked before anything
 *    else. A bad one is refused (401) and kept once per distinct body, for the System page.
 * 2. Every signed event is stored first (PaymentEvent, unique on `<request id>:<status>:<payment id or ->`), then
 *    processed. A repeat of a processed event is a no-op; a stored event whose processing failed is processed again
 *    when HitPay retries (it is told 500).
 * 3. Processing is one transaction, with the lock order of releaseOrder (ADR 0006):
 *      0. the PaymentEvent row (FOR UPDATE), so two deliveries of one event run one after the other;
 *      1. the Order row (FOR UPDATE), so exactly one of "paid" and "released" wins against releaseOrder;
 *      2. product share locks, ascending, through the order's lines;
 *      3. stock rows (InventoryItem), ascending id, FOR UPDATE, then corals (Specimen), ascending id, FOR UPDATE;
 *         every line is checked under these locks before anything is taken, so a late payment takes all or nothing;
 *      4. the conditional updates (stock, then corals, each with its row count checked), then the inserts.
 *    Stock and coral rows are always reached product -> stock -> coral, as in placeOrder, releaseOrder and the staff
 *    writers, so no cycle can form; a rare deadlock PostgreSQL still finds is retried once.
 *
 * System writers never use the inventory service's lockItem or its staff-only refusals: a paid order on an archived
 * size or species is still sold.
 *
 * Logs carry the order number, the event status and error names only: never the body, an email or the salt.
 *
 * An event for an order whose customer was anonymised (PDPA, Phase 6) is kept with the buyer's name, email, phone and
 * address replaced by "anonymised": when it is stored, and again under the order lock while it is processed (so an
 * anonymise that lands in between is covered). Amounts, statuses, ids and the reference stay, so it still processes.
 */

type Tx = Prisma.TransactionClient;
const TX = { maxWait: 15_000, timeout: 30_000 };

/** The reasons an order is flagged for the owner (Order.reviewReason). */
export const REVIEW = {
  amount: "Paid amount doesn't match the order total",
  lateFree: "Paid after the hold expired; items were still available",
  lateGone: "Paid after the hold expired; some items were sold — refund needed",
  mismatch: "The payment doesn't match this order's payment request",
  paidTwice: "Paid twice; one payment needs a refund",
  closed: "A payment arrived for an order that was already closed",
  /** Staff cancelled the order (Phase 6) and a payment came anyway: never re-confirmed, the money goes back. */
  lateCancelled: "Paid after the order was cancelled; refund needed",
  /** The customer was anonymised (PDPA) before a late payment: no contact details to fulfil it with. */
  lateAnonymised: "Paid after the hold expired; customer anonymised, refund needed",
  /** A late payment confirmed a collection at an outlet that closed after the order was placed (review M4). */
  outletClosed: "Collection outlet closed since the order; arrange collection elsewhere",
} as const;

export type WebhookResult = { status: 200 | 400 | 401 | 500 };

/** At most this many bad-signature bodies are kept per hour; past it they are only logged, so junk can't fill the table. */
export const INVALID_PER_HOUR = 1_000;

/** An invariant the database should already guarantee was broken. The transaction rolls back and HitPay retries. */
class WebhookInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookInvariantError";
  }
}

/** A name that is safe to log or store: our own invariant messages, otherwise the error's class name only. */
const errorName = (e: unknown) => (e instanceof WebhookInvariantError ? `${e.name}: ${e.message}` : e instanceof Error ? e.name : "unknown error");
/** The order number from the body, only when it looks like one (it goes into a log line). */
const refForLog = (ref: string | null | undefined) => (ref && /^[A-Za-z0-9-]{1,40}$/.test(ref) ? ref : "an unknown order");

/**
 * Handles one webhook request: the raw body bytes (already capped by the route) and its headers.
 * 200: handled (or a repeat, or for an order we don't know). 401: no salt configured or a bad signature.
 * 400: signed, but not a payment request. 500: processing failed; the event is kept and HitPay's retry processes it.
 */
export async function handleHitPayWebhook(raw: Buffer, headers: Headers, opts: { invalidPerHour?: number } = {}): Promise<WebhookResult> {
  const salt = env.HITPAY_WEBHOOK_SALT;
  if (!salt) {
    console.error("[webhook] webhook salt not configured (HITPAY_WEBHOOK_SALT is missing): refusing every HitPay webhook");
    return { status: 401 };
  }
  const eventType = (headers.get("hitpay-event-type") ?? "").slice(0, 40) || "unknown";
  if (!verifySignature(raw, headers.get("hitpay-signature"), salt)) {
    console.warn("[webhook] refused a webhook with a bad signature");
    await storeJunk(raw, eventType, opts.invalidPerHour ?? INVALID_PER_HOUR);
    return { status: 401 };
  }

  // Signed by HitPay from here on.
  let body: unknown = null;
  if (raw.length <= WEBHOOK_MAX_BYTES)
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {}
  const e = readHitPayEvent(body);
  if (!e) {
    console.error("[webhook] a signed webhook wasn't a payment request we can read");
    await storeOnce(unreadableKey(raw), eventType, true, storedPayload(raw), "Not a payment request; ignored");
    return { status: 400 };
  }

  // Store first. A repeat finds the stored row: processed means done; not processed means process it now.
  const key = dedupeKey(e);
  let stored: { id: string; processedAt: Date | null } | null;
  try {
    // If the database can't hold the body as JSON for some reason we didn't foresee, keep its size instead: the event
    // is processed from the verified bytes, so a stored copy it can't hold must never make the event fail forever.
    const row = (payload: object) => ({ dedupeKey: key, eventType, signatureValid: true, payload });
    // Never let this check stop the event being stored: processing scrubs again under the order lock.
    const scrub = await forAnonymisedCustomer(prisma, e).catch(() => false);
    const body = storedPayload(raw, WEBHOOK_MAX_BYTES);
    await prisma.paymentEvent.createMany({ data: [row(scrub ? (scrubHitPayPayload(body) as object) : body)], skipDuplicates: true }).catch((err) => {
      console.error(`[webhook] ${refForLog(e.reference)}: storing the ${e.status} event's body failed (${errorName(err)}); keeping its size instead`);
      return prisma.paymentEvent.createMany({ data: [row({ unparsed: true, bytes: raw.length })], skipDuplicates: true });
    });
    stored = await prisma.paymentEvent.findUnique({ where: { dedupeKey: key }, select: { id: true, processedAt: true } });
  } catch (err) {
    console.error(`[webhook] ${refForLog(e.reference)}: storing a ${e.status} event failed: ${errorName(err)}`);
    return { status: 500 };
  }
  if (!stored) return { status: 500 };
  if (stored.processedAt) return { status: 200 };

  try {
    // Processed from the event read off the verified bytes, never from the stored copy.
    await processPaymentEvent(stored.id, e);
    return { status: 200 };
  } catch (err) {
    console.error(`[webhook] ${refForLog(e.reference)}: processing a ${e.status} event failed: ${errorName(err)}`);
    // Only while still unprocessed: a concurrent delivery that succeeded meanwhile keeps its clean result.
    await prisma.paymentEvent
      .updateMany({ where: { id: stored.id, processedAt: null }, data: { processingError: errorName(err).slice(0, 500), attempts: { increment: 1 } } })
      .catch(() => {});
    return { status: 500 };
  }
}

/**
 * Keeps a bad-signature body as its hash, size and first 256 bytes of text, once per distinct body, and only while
 * fewer than `perHour` such rows arrived in the last hour (counted up to the cap, on an index).
 */
async function storeJunk(raw: Buffer, eventType: string, perHour: number): Promise<void> {
  try {
    const since = new Date(Date.now() - 3_600_000);
    const [row] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM (
        SELECT 1 FROM "PaymentEvent" WHERE "signatureValid" = false AND "receivedAt" > ${since}::timestamp LIMIT ${perHour}
      ) recent`;
    if ((row?.n ?? 0) >= perHour) {
      console.warn(`[webhook] bad-signature body not stored: ${perHour} already kept in the last hour`);
      return;
    }
  } catch (err) {
    console.error(`[webhook] counting refused webhooks failed: ${errorName(err)}`);
    return;
  }
  await storeOnce(invalidKey(raw), eventType, false, junkPayload(raw), "Signature didn't match; ignored");
}

/** Keeps a refused body once per distinct body (ON CONFLICT DO NOTHING), so junk can't pile up rows for one body. */
async function storeOnce(key: string, eventType: string, signatureValid: boolean, payload: object, note: string): Promise<void> {
  try {
    await prisma.paymentEvent.createMany({
      data: [{ dedupeKey: key, eventType, signatureValid, payload, note, processedAt: new Date() }],
      skipDuplicates: true,
    });
  } catch (err) {
    console.error(`[webhook] storing a refused webhook failed: ${errorName(err)}`);
  }
}

// ── Processing ──

type Outcome = {
  /** What happened, in plain words, for PaymentEvent.note. */
  note?: string;
  /** Why nothing could be done, for PaymentEvent.processingError (the event still counts as processed). */
  error?: string;
  paymentId?: string | null;
  /** The order number and review reason, for the log line after the commit. */
  number?: string;
  review?: string;
};

export type ProcessResult = { processed: boolean; note: string | null; error: string | null };

/**
 * Processes one stored, correctly signed event in one transaction (lock order at the top of this file). A no-op when
 * the event was already processed. Throws when processing fails; nothing is kept and the event stays unprocessed.
 *
 * `verified` is the event read from the signed bytes of this delivery; the webhook always passes it. Without it the
 * stored copy is read, and a copy that can't be read throws (HitPay's retry brings the bytes again): a signed event is
 * never marked processed without being applied.
 */
export async function processPaymentEvent(eventId: string, verified?: HitPayEvent): Promise<ProcessResult> {
  const result = await withDeadlockRetry(() =>
    prisma.$transaction(async (tx): Promise<(Outcome & { status: string }) | null> => {
      // 0. The event row: a second delivery of this event waits here, then sees it processed.
      const [locked] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "PaymentEvent" WHERE id = ${eventId} FOR UPDATE`;
      if (!locked) return null;
      const ev = await tx.paymentEvent.findUniqueOrThrow({
        where: { id: eventId },
        select: { payload: true, processedAt: true, signatureValid: true, dedupeKey: true },
      });
      if (ev.processedAt || !ev.signatureValid) return null;
      const e = verified ?? readHitPayEvent(ev.payload);
      if (!e) throw new WebhookInvariantError("the stored event can't be read; waiting for HitPay's retry");
      if (dedupeKey(e) !== ev.dedupeKey) throw new WebhookInvariantError("the event doesn't match its stored row");
      const out: Outcome = await apply(tx, e);
      // The order (locked by apply when it exists) belongs to an anonymised customer: keep no buyer details.
      const scrub = await forAnonymisedCustomer(tx, e);
      await tx.paymentEvent.update({
        where: { id: eventId },
        data: {
          ...(scrub ? { payload: scrubHitPayPayload(ev.payload) as Prisma.InputJsonValue } : {}),
          processedAt: new Date(),
          note: out.note ?? null,
          processingError: out.error ?? null,
          attempts: { increment: 1 },
          ...(out.paymentId ? { paymentId: out.paymentId } : {}),
        },
      });
      return { ...out, status: e.status };
    }, TX),
  );
  if (!result) return { processed: false, note: null, error: null };
  const who = refForLog(result.number);
  if (result.error) console.warn(`[webhook] ${who}: ${result.status} event not applied: ${result.error}`);
  else if (result.review) console.warn(`[webhook] ${who}: ${result.status} event: flagged for review: ${result.review}`);
  else console.info(`[webhook] ${who}: ${result.status} event: ${result.note}`);
  return { processed: true, note: result.note ?? null, error: result.error ?? null };
}

/** Whether the event's order (by its reference, or by its payment request) belongs to an anonymised customer. */
async function forAnonymisedCustomer(db: Tx | typeof prisma, e: HitPayEvent): Promise<boolean> {
  const rows = await db.$queryRaw<{ found: number }[]>`
    SELECT 1 AS found FROM "Order" o JOIN "Customer" c ON c.id = o."customerId"
    WHERE c."anonymisedAt" IS NOT NULL
      AND (o.number = ${e.reference ?? ""} OR o.id IN (SELECT "orderId" FROM "Payment" WHERE "providerPaymentRequestId" = ${e.requestId}))
    LIMIT 1`;
  return rows.length > 0;
}

function apply(tx: Tx, e: HitPayEvent): Promise<Outcome> {
  switch (e.status) {
    case "completed":
      return completed(tx, e);
    case "failed":
    case "expired":
    case "canceled":
    case "cancelled":
      return notPaid(tx, e);
    default:
      return unhandled(tx, e);
  }
}

type LockedOrder = {
  id: string;
  number: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  fulfilmentStatus: string;
  totalCents: number;
  needsReview: boolean;
  reviewReason: string | null;
  collectionOutletId: string | null;
};

/** 1. The Order row, FOR UPDATE: whoever holds it decides (releaseOrder takes it first too). */
async function lockOrder(tx: Tx, by: { number: string } | { id: string }): Promise<LockedOrder | null> {
  const rows =
    "number" in by
      ? await tx.$queryRaw<LockedOrder[]>`
          SELECT id, number, "status"::text AS status, "paymentStatus"::text AS "paymentStatus", "fulfilmentStatus"::text AS "fulfilmentStatus", "totalCents", "needsReview", "reviewReason", "collectionOutletId" FROM "Order" WHERE number = ${by.number} FOR UPDATE`
      : await tx.$queryRaw<LockedOrder[]>`
          SELECT id, number, "status"::text AS status, "paymentStatus"::text AS "paymentStatus", "fulfilmentStatus"::text AS "fulfilmentStatus", "totalCents", "needsReview", "reviewReason", "collectionOutletId" FROM "Order" WHERE id = ${by.id} FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * The order an event is for: found by reference_number (our order number) and cross-checked against the Payment row
 * of the payment request id. `matched` only when both agree. With no order by number, the payment's order is taken.
 */
async function findOrder(tx: Tx, e: HitPayEvent): Promise<{ order: LockedOrder | null; paymentId: string | null; matched: boolean }> {
  const payment = await tx.payment.findUnique({ where: { providerPaymentRequestId: e.requestId }, select: { id: true, orderId: true } });
  let order = e.reference ? await lockOrder(tx, { number: e.reference }) : null;
  if (!order && payment) order = await lockOrder(tx, { id: payment.orderId });
  const matched = !!order && !!payment && payment.orderId === order.id && order.number === e.reference;
  return { order, paymentId: payment?.id ?? null, matched };
}

/**
 * The order's review reasons with `reason` added at the end: distinct reasons joined with "; ", none repeated, so a
 * later flag can never hide an earlier one ("refund needed", say). Only while the order is flagged: an order whose
 * review was resolved keeps its old reason for the record, and a new flag starts afresh from `reason` rather than
 * showing a settled problem as current. Reads and updates `o` (its row is locked); every caller sets needsReview.
 */
function withReason(o: LockedOrder, reason: string): string {
  o.reviewReason = o.needsReview ? addReviewReason(o.reviewReason, reason) : reason;
  o.needsReview = true;
  return o.reviewReason;
}

/** Flags the order for the owner, and queues the owner's "needs a look" email (once per order and reason). */
async function flag(tx: Tx, o: LockedOrder, reason: string, e: HitPayEvent, now: Date): Promise<void> {
  await tx.order.update({ where: { id: o.id }, data: { needsReview: true, reviewReason: withReason(o, reason) } });
  await tx.auditLog.create({
    data: { actorType: "WEBHOOK", action: "order.review_flagged", entityType: "order", entityId: o.id, after: { number: o.number, reason } },
  });
  await tellOwner(tx, o, reason, e, now);
}

/** What this event's payment took, in cents: the payment's own amount when the event carries one, else the request's. Null when unreadable. */
function paidCentsOf(e: HitPayEvent): number | null {
  const hasPayment = e.paymentId !== null || e.paymentAmount !== null || e.paymentCurrency !== null;
  const amount = hasPayment ? e.paymentAmount : e.amount;
  try {
    return amount === null ? null : fromHitPayAmount(amount);
  } catch {
    return null;
  }
}

/** Whether an email of this template for this order (and, for the owner, this review reason) is already queued. */
async function alreadyQueued(tx: Tx, template: string, number: string, reviewFor: string | null): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "EmailOutbox"
    WHERE template = ${template} AND payload->>'number' = ${number}
      AND (${reviewFor}::text IS NULL OR payload->>'reviewFor' = ${reviewFor}::text)
    LIMIT 1`;
  return rows.length > 0;
}

/**
 * Queues the owner's email saying the order needs a look (the "New order" email with its "Needs a look" block), at
 * most once per order and reason: the order row is locked, so two events for one order can't both queue it. Money
 * that has to go back (paid twice, too late, the wrong amount, a closed order) never waits for someone to open the
 * database. Sent by the worker, in the same transaction as the flag, to each address saved in Settings → Notifications
 * (the shop email until one is saved).
 */
async function tellOwner(tx: Tx, o: LockedOrder, reason: string, e: HitPayEvent, now: Date): Promise<void> {
  if (await alreadyQueued(tx, ORDER_NEW_OWNER_TEMPLATE, o.number, reason)) return;
  const payload = await emailPayload(tx, o.id, now);
  const owner = { ...payload, reviewFor: reason, paidCents: paidCentsOf(e) };
  await tx.emailOutbox.createMany({ data: (await notificationRecipients(tx)).map((to) => ({ to, template: ORDER_NEW_OWNER_TEMPLATE, payload: owner })) });
}

/**
 * What HitPay took in SGD cents, for Payment.takenCents: the payment's own amount when the event carries one, else the
 * request's. Null when it can't be read, or isn't in SGD (then the row's requested amount stands).
 */
function takenCentsOf(e: HitPayEvent): number | null {
  const hasPayment = e.paymentId !== null || e.paymentAmount !== null || e.paymentCurrency !== null;
  const currency = hasPayment ? e.paymentCurrency : e.currency;
  return currency?.toUpperCase() === "SGD" ? paidCentsOf(e) : null;
}

/**
 * Records HitPay's payment on our Payment row (once: a COMPLETED or REFUNDED row is left as it is), with what HitPay
 * actually took (`takenCents`): on an amount mismatch that differs from the amount the row asked for, and refunds,
 * customer totals and reports use it.
 */
async function recordPayment(tx: Tx, paymentId: string, e: HitPayEvent, now: Date): Promise<void> {
  // A refunded row stays refunded with its own payment id: the Owner's refund (Phase 6) is never undone here.
  await tx.payment.updateMany({
    where: { id: paymentId, status: { notIn: ["COMPLETED", "REFUNDED"] } },
    data: { status: "COMPLETED", paidAt: now, providerPaymentId: e.paymentId, method: e.paymentType, takenCents: takenCentsOf(e) },
  });
}

/** `failed`, `expired`, `canceled`: the Payment row only. The order, its hold and its status are never touched. */
async function notPaid(tx: Tx, e: HitPayEvent): Promise<Outcome> {
  const { order, paymentId, matched } = await findOrder(tx, e);
  if (!order) return { error: "Unknown order", number: e.reference ?? undefined };
  if (!matched || !paymentId) return { error: "Order and payment request don't match", paymentId, number: order.number };
  const to = e.status === "expired" ? "EXPIRED" : "FAILED";
  // Only an open payment changes: a completed one stays completed ("completed then failed: stays paid").
  const changed = await tx.payment.updateMany({ where: { id: paymentId, status: { in: ["CREATED", "PENDING"] } }, data: { status: to } });
  return { note: changed.count ? `payment ${to === "EXPIRED" ? "expired" : "failed"}` : "payment already settled; unchanged", paymentId, number: order.number };
}

async function unhandled(tx: Tx, e: HitPayEvent): Promise<Outcome> {
  const payment = await tx.payment.findUnique({ where: { providerPaymentRequestId: e.requestId }, select: { id: true } });
  return { error: "Unhandled status", paymentId: payment?.id ?? null, number: e.reference ?? undefined };
}

/** `completed`: the rules of spec decision 5. */
async function completed(tx: Tx, e: HitPayEvent): Promise<Outcome> {
  const { order: o, paymentId, matched } = await findOrder(tx, e);
  if (!o) return { error: "Unknown order", number: e.reference ?? undefined };
  const now = new Date();
  if (!matched || !paymentId) {
    await flag(tx, o, REVIEW.mismatch, e, now);
    return { error: "Order and payment request don't match", paymentId, number: o.number, review: REVIEW.mismatch };
  }
  const base = { paymentId, number: o.number };

  // Paid, including partly or fully refunded since (Phase 6): a repeat is not a new sale.
  if (isPaidStatus(o.paymentStatus)) {
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { status: true, providerPaymentId: true } });
    // A repeat of the payment already recorded (or one that names no payment) changes nothing.
    const sameCharge = !e.paymentId || !payment.providerPaymentId || e.paymentId === payment.providerPaymentId;
    if ((payment.status === "COMPLETED" || payment.status === "REFUNDED") && sameCharge) return { ...base, note: "already paid" };
    // A second charge: on another payment request for this order (a retry after a failure, say), or on the same
    // request under a new payment id. Money to give back.
    await recordPayment(tx, paymentId, e, now);
    await flag(tx, o, REVIEW.paidTwice, e, now);
    return { ...base, note: "already paid; this payment needs a refund", review: REVIEW.paidTwice };
  }

  // The amount and currency HitPay took must be the order total in SGD, or nothing is sold.
  let cents: number | null = null;
  try {
    cents = e.amount === null ? null : fromHitPayAmount(e.amount);
  } catch {}
  // When the event carries the payment itself, what it took must match too.
  let paidCents: number | null = cents;
  const hasPayment = e.paymentId !== null || e.paymentAmount !== null || e.paymentCurrency !== null;
  if (hasPayment)
    try {
      paidCents = e.paymentAmount === null ? null : fromHitPayAmount(e.paymentAmount);
    } catch {
      paidCents = null;
    }
  const sgd = (c: string | null) => c?.toUpperCase() === "SGD";
  if (cents !== o.totalCents || !sgd(e.currency) || (hasPayment && (paidCents !== o.totalCents || !sgd(e.paymentCurrency)))) {
    await recordPayment(tx, paymentId, e, now);
    await flag(tx, o, REVIEW.amount, e, now);
    return { ...base, note: "amount mismatch", review: REVIEW.amount };
  }

  switch (o.status) {
    case "PENDING_PAYMENT": {
      // The hold is still ours (the order row is locked, so the worker can't be releasing it).
      if (!(await sell(tx, o, "held", now))) throw new WebhookInvariantError(`${o.number}: a held item is no longer held`);
      await confirm(tx, o, paymentId, e, now, null);
      return { ...base, note: "paid" };
    }
    case "EXPIRED":
    case "CANCELLED": {
      // Late payment: the hold was released.
      // - Staff cancelled it (its fulfilment is Cancelled; a shopper's own cancel or a failed start leaves it
      //   Unfulfilled): the customer was told it's cancelled, so it is never re-confirmed. The money goes back.
      //   (An anonymised customer gets no email: there is no address left to send it to.)
      const anonymised = await customerAnonymised(tx, o);
      if (o.status === "CANCELLED" && o.fulfilmentStatus === "CANCELLED")
        return refundNeeded(tx, o, paymentId, e, now, REVIEW.lateCancelled, anonymised ? null : "cancelled");
      // - The customer was anonymised: there is nobody to fulfil it for. The money goes back.
      if (anonymised) return refundNeeded(tx, o, paymentId, e, now, REVIEW.lateAnonymised, null);
      // - Otherwise take everything again if every item is still free, or nothing.
      if (await sell(tx, o, "free", now)) {
        await confirm(tx, o, paymentId, e, now, REVIEW.lateFree);
        return { ...base, note: "late payment, items still free", review: REVIEW.lateFree };
      }
      return refundNeeded(tx, o, paymentId, e, now, REVIEW.lateGone, "gone");
    }
    default: {
      // CONFIRMED or COMPLETED but not PAID (refunded, say): record the money and let the owner decide.
      await recordPayment(tx, paymentId, e, now);
      await flag(tx, o, REVIEW.closed, e, now);
      return { ...base, note: "order already closed", review: REVIEW.closed };
    }
  }
}

/** Whether the order's customer was anonymised (PDPA). The order row is locked; anonymise locks it too. */
async function customerAnonymised(tx: Tx, o: LockedOrder): Promise<boolean> {
  const rows = await tx.$queryRaw<{ found: number }[]>`
    SELECT 1 AS found FROM "Order" o JOIN "Customer" c ON c.id = o."customerId" WHERE o.id = ${o.id} AND c."anonymisedAt" IS NOT NULL`;
  return rows.length > 0;
}

/**
 * A late payment on a closed order that can't (or mustn't) be fulfilled: the order stays closed, its payment status
 * becomes PAID and it is flagged with `reason`, so the Owner refunds it. Nothing is sold. The owner is told; the
 * customer is told it will be refunded (`customerEmail` picks the wording; null sends none).
 */
async function refundNeeded(
  tx: Tx,
  o: LockedOrder,
  paymentId: string,
  e: HitPayEvent,
  now: Date,
  reason: string,
  customerEmail: "gone" | "cancelled" | null,
): Promise<Outcome> {
  const moved = await tx.order.updateMany({
    where: { id: o.id, status: o.status, paymentStatus: { not: "PAID" } },
    data: { paymentStatus: "PAID", needsReview: true, reviewReason: withReason(o, reason), placedIpKey: null },
  });
  if (moved.count !== 1) throw new WebhookInvariantError(`${o.number}: the order changed while locked`);
  await recordPayment(tx, paymentId, e, now);
  await tx.orderStatusHistory.create({
    data: { orderId: o.id, field: "PAYMENT", fromValue: o.paymentStatus, toValue: "PAID", actorType: "WEBHOOK", note: reason },
  });
  await tx.auditLog.create({
    data: { actorType: "WEBHOOK", action: "order.paid_late", entityType: "order", entityId: o.id, after: { number: o.number, reason } },
  });
  // The owner is told to refund it, and the shopper that it will be refunded (the confirmation page promises this email).
  await tellOwner(tx, o, reason, e, now);
  if (customerEmail && !(await alreadyQueued(tx, ORDER_PAID_LATE_TEMPLATE, o.number, null))) {
    const payload = await emailPayload(tx, o.id, now);
    await tx.emailOutbox.create({
      data: {
        to: payload.customer.email,
        template: ORDER_PAID_LATE_TEMPLATE,
        payload: { ...payload, reviewReason: null, paidCents: paidCentsOf(e), ...(customerEmail === "cancelled" ? { lateBecause: "cancelled" } : {}) },
      },
    });
  }
  return { paymentId, number: o.number, note: "late payment, refund needed", review: reason };
}

/**
 * Sells every line of the order, or nothing.
 * - "held": each coral must be RESERVED for this order and each size's ACTIVE reservations must cover its quantity.
 *   Reservations go ACTIVE -> CONSUMED, then onHand and reserved both drop by the quantity.
 * - "free" (late payment): each coral must be AVAILABLE and each size must have the quantity unreserved, the same
 *   guards placeOrder uses. Each size then gets a CONSUMED reservation row of its own.
 * Every row is locked and checked first (returns false, having changed nothing, if any line can't be had); then every
 * change is a conditional UPDATE whose row count is checked. Corals go SOLD online with the line's price and order line.
 */
async function sell(tx: Tx, o: LockedOrder, mode: "held" | "free", now: Date): Promise<boolean> {
  // 2. Product share locks, ascending, through the order's lines. Product state isn't read: a system sale succeeds on
  //    archived sizes and species.
  await tx.$queryRaw`
    SELECT p.id FROM "Product" p WHERE p.id IN (SELECT "productId" FROM "OrderItem" WHERE "orderId" = ${o.id})
    ORDER BY p.id FOR SHARE OF p`;
  const lines = await tx.orderItem.findMany({
    where: { orderId: o.id },
    select: { id: true, specimenId: true, variantId: true, quantity: true, unitPriceCents: true, lineTotalCents: true, preOrder: true },
  });
  // A pre-order line holds and takes no stock: it is ordered in for the customer (pre-order design).
  const sizeLines = lines.flatMap((l) => (l.variantId && !l.specimenId && !l.preOrder ? [{ ...l, variantId: l.variantId }] : []));
  const corals = lines.flatMap((l) => (l.specimenId ? [{ ...l, specimenId: l.specimenId }] : [])).sort((a, b) => ascending(a.specimenId, b.specimenId));
  const holds =
    mode === "held"
      ? await tx.stockReservation.findMany({ where: { orderId: o.id, status: "ACTIVE" }, select: { id: true, inventoryItemId: true, quantity: true } })
      : [];

  // 3. Lock and check: stock rows ascending, then corals ascending. Each size's units come from the rows they were
  //    held at ("held": its ACTIVE reservations, one per stock row, possibly at several outlets), or, for a late
  //    payment, from the rows allocate picks now (the collection outlet first, then the most stocked).
  let ok = true;
  const stock = new Map<string, { qty: number; amountCents: number }>();
  const take = (itemId: string, qty: number, unitCents: number) => {
    const s = stock.get(itemId) ?? { qty: 0, amountCents: 0 };
    stock.set(itemId, { qty: s.qty + qty, amountCents: s.amountCents + qty * unitCents });
  };
  if (mode === "held") {
    const ids = [...new Set(holds.map((h) => h.inventoryItemId))].sort(ascending);
    const rows = new Map<string, { onHand: number; reserved: number; variantId: string }>();
    for (const id of ids) {
      const [row] = await tx.$queryRaw<{ onHand: number; reserved: number; variantId: string }[]>`
        SELECT "onHand", "reserved", "variantId" FROM "InventoryItem" WHERE id = ${id} FOR UPDATE`;
      if (row) rows.set(id, row);
      else ok = false;
    }
    for (const l of sizeLines) {
      const mine = holds.filter((h) => rows.get(h.inventoryItemId)?.variantId === l.variantId);
      if (mine.reduce((n, h) => n + h.quantity, 0) !== l.quantity) ok = false;
      for (const h of mine) take(h.inventoryItemId, h.quantity, l.unitPriceCents);
    }
    for (const [id, { qty }] of stock) {
      const row = rows.get(id)!;
      if (row.reserved < qty || row.onHand < qty) ok = false;
    }
  } else if (sizeLines.length) {
    const planned = await planStock(
      tx,
      sizeLines.map((l) => ({ variantId: l.variantId, qty: l.quantity })),
      o.collectionOutletId, // a collection takes from its own outlet first (outlets design, decision 5)
    );
    for (const l of sizeLines) {
      const rows = planned.plan.get(l.variantId);
      if (!rows) ok = false;
      else for (const r of rows) take(r.id, r.qty, l.unitPriceCents);
    }
  }
  const stockIds = [...stock.keys()].sort(ascending);
  for (const c of corals) {
    const [row] = await tx.$queryRaw<{ status: string; reservedOrderId: string | null }[]>`
      SELECT "status"::text AS status, "reservedOrderId" FROM "Specimen" WHERE id = ${c.specimenId} FOR UPDATE`;
    const free = mode === "held" ? row?.status === "RESERVED" && row.reservedOrderId === o.id : row?.status === "AVAILABLE";
    if (!free) ok = false;
  }
  if (!ok) return false;

  // 4. Take: stock ascending, then corals ascending. A count other than 1 means a guarantee broke: roll everything back.
  const broke = (what: string) => new WebhookInvariantError(`${o.number}: ${what} changed while locked`);
  for (const id of stockIds) {
    const { qty, amountCents } = stock.get(id)!;
    let after: { onHand: number }[];
    if (mode === "held") {
      for (const h of holds.filter((x) => x.inventoryItemId === id).sort((a, b) => ascending(a.id, b.id))) {
        const used = await tx.stockReservation.updateMany({
          where: { id: h.id, orderId: o.id, status: "ACTIVE" },
          data: { status: "CONSUMED", resolvedAt: now },
        });
        if (used.count !== 1) throw broke("a stock reservation");
      }
      after = await tx.$queryRaw<{ onHand: number }[]>`
        UPDATE "InventoryItem" SET "onHand" = "onHand" - ${qty}, "reserved" = "reserved" - ${qty}, "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE id = ${id} AND "reserved" >= ${qty} AND "onHand" >= ${qty}
        RETURNING "onHand"`;
    } else {
      after = await tx.$queryRaw<{ onHand: number }[]>`
        UPDATE "InventoryItem" SET "onHand" = "onHand" - ${qty}, "updatedAt" = (now() AT TIME ZONE 'UTC')
        WHERE id = ${id} AND "onHand" - "reserved" >= ${qty}
        RETURNING "onHand"`;
      if (after.length === 1)
        await tx.stockReservation.create({ data: { orderId: o.id, inventoryItemId: id, quantity: qty, status: "CONSUMED", expiresAt: now, resolvedAt: now } });
    }
    if (after.length !== 1) throw broke("a stock row");
    await tx.inventoryMovement.create({
      data: {
        inventoryItemId: id,
        type: "SALE_ONLINE",
        quantityDelta: -qty,
        onHandAfter: after[0]!.onHand,
        amountCents,
        orderId: o.id,
        reference: o.number,
        reason: `Sold online, order ${o.number}`,
      },
    });
  }
  const from = mode === "held" ? ("RESERVED" as const) : ("AVAILABLE" as const);
  for (const c of corals) {
    const sold = await tx.specimen.updateMany({
      where: mode === "held" ? { id: c.specimenId, status: "RESERVED", reservedOrderId: o.id } : { id: c.specimenId, status: "AVAILABLE" },
      data: {
        status: "SOLD",
        reservedOrderId: null,
        reservedUntil: null,
        soldChannel: "ONLINE",
        soldAt: now,
        soldPriceCents: c.unitPriceCents,
        soldOrderItemId: c.id,
      },
    });
    if (sold.count !== 1) throw broke("a coral");
    await tx.inventoryMovement.create({
      data: {
        specimenId: c.specimenId,
        type: "SALE_ONLINE",
        quantityDelta: 0,
        fromStatus: from,
        toStatus: "SOLD",
        amountCents: c.unitPriceCents,
        orderId: o.id,
        reference: o.number,
        reason: `Sold online, order ${o.number}`,
      },
    });
  }
  return true;
}

/** The order is paid: CONFIRMED / PAID, the Payment COMPLETED, history, an audit row and the two emails. */
async function confirm(tx: Tx, o: LockedOrder, paymentId: string, e: HitPayEvent, now: Date, flag: string | null): Promise<void> {
  // A collection at an outlet that has closed since (a late payment): confirmed, and flagged for the owner.
  const at = o.collectionOutletId ? await tx.outlet.findUnique({ where: { id: o.collectionOutletId }, select: { active: true } }) : null;
  const review = at && !at.active ? (flag ? addReviewReason(flag, REVIEW.outletClosed) : REVIEW.outletClosed) : flag;
  const moved = await tx.order.updateMany({
    where: { id: o.id, status: o.status, paymentStatus: { not: "PAID" } },
    // placedIpKey (the visitor's limiter key) was only for the open-hold limit: it goes once the order is paid.
    data: { status: "CONFIRMED", paymentStatus: "PAID", placedIpKey: null, ...(review ? { needsReview: true, reviewReason: withReason(o, review) } : {}) },
  });
  if (moved.count !== 1) throw new WebhookInvariantError(`${o.number}: the order changed while locked`);
  await recordPayment(tx, paymentId, e, now);
  await tx.orderStatusHistory.create({
    data: { orderId: o.id, field: "ORDER", fromValue: o.status, toValue: "CONFIRMED", actorType: "WEBHOOK", note: review ?? "Payment received" },
  });
  await tx.orderStatusHistory.create({
    data: { orderId: o.id, field: "PAYMENT", fromValue: o.paymentStatus, toValue: "PAID", actorType: "WEBHOOK", note: "Paid through HitPay" },
  });
  await tx.auditLog.create({
    data: {
      actorType: "WEBHOOK",
      action: "order.paid",
      entityType: "order",
      entityId: o.id,
      after: { number: o.number, totalCents: o.totalCents, ...(review ? { review } : {}) },
    },
  });

  // The emails, with everything the worker needs to render them.
  const payload = await emailPayload(tx, o.id, now);
  await tx.emailOutbox.createMany({
    data: [
      // The customer's copy never carries the owner's review note.
      { to: payload.customer.email, template: ORDER_CONFIRMATION_TEMPLATE, payload: { ...payload, reviewReason: null } },
      // The shop's copy, to each address saved in Settings → Notifications (the shop email until one is saved).
      ...(await notificationRecipients(tx)).map((to) => ({ to, template: ORDER_NEW_OWNER_TEMPLATE, payload })),
    ],
  });
}
