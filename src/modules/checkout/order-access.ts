import "server-only";
import { storeAddress, storeHoursLines } from "@/lib/stores";
import { toOutlet } from "@/modules/outlets/read";
import { env } from "@/env";
import { prisma } from "@/lib/db";
import { paymentPageEndsAt } from "@/lib/hold";
import { cancelPaymentRequest, createPaymentRequest, getPaymentRequest, PaymentStartError } from "@/modules/payments/hitpay";
import { limitRequest } from "@/modules/auth/rate-limit";
import type { PhotoRef } from "@/modules/storefront/types";
import type { CheckoutCode } from "./contact";
import {
  ALREADY_PAID,
  ascending,
  CHECKOUT_ENDED,
  memberDiscountOf,
  type MemberDiscountView,
  orderFromAccessCookie,
  PAYMENT_FAILED,
  releaseOrder,
  STILL_STARTING,
} from "./service";

/**
 * What the shopper who placed an order can see and do with it, on the device that placed it: the status the
 * return page polls, the order still on hold at checkout, Try again, cancelling their own hold, and the
 * confirmation. Everything here needs the `cf_order` cookie (orderFromAccessCookie), and nothing here ever marks an
 * order paid: only the verified HitPay webhook does that.
 */

/** Shown wherever an order is asked for without its cookie: it says nothing about whether the order exists. */
export const NO_ORDER_HERE = "We couldn't find that order on this device. Use order lookup.";

/**
 * - waiting: placed, payment not settled yet;
 * - confirming: no webhook yet, but HitPay says the payment request is completed (asked only when the return page
 *   sends `check`: after it has waited a minute, or once the hold has ended; the order is still not marked paid);
 * - paid: the webhook marked it paid (Order.paymentStatus PAID), including a late payment the shop must review;
 * - failed: the latest payment failed or was cancelled at HitPay while the hold lasts, so Try again is offered;
 * - expired: the hold ended (or was cancelled) and no payment has been confirmed. A payment can still arrive late
 *   (the webhook's late-payment path), so the pages never say the shopper wasn't charged.
 */
export type OrderStatusWord = "waiting" | "confirming" | "paid" | "failed" | "expired";

/** Try again needs at least this long left before HitPay's page would close (a margin before the hold ends). */
const RETRY_MIN_LEFT_MS = 15_000;
/** How long the status check waits for HitPay before carrying on as "waiting". */
const HITPAY_CHECK_TIMEOUT_MS = 5_000;

const latestPayment = {
  orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
  take: 1,
  select: { status: true, providerPaymentRequestId: true, checkoutUrl: true },
};

type StatusRow = {
  status: string;
  paymentStatus: string;
  reservationExpiresAt: Date | null;
  payments: { status: string; providerPaymentRequestId: string; checkoutUrl: string | null }[];
};

const isPaid = (o: Pick<StatusRow, "status" | "paymentStatus">) => o.paymentStatus === "PAID" || o.status === "CONFIRMED" || o.status === "COMPLETED";

/** The status words for an order row (see OrderStatusWord). */
function statusWord(o: StatusRow, now: Date): Exclude<OrderStatusWord, "confirming"> {
  if (isPaid(o)) return "paid";
  if (o.status !== "PENDING_PAYMENT") return "expired";
  const holdOver = !o.reservationExpiresAt || o.reservationExpiresAt.getTime() <= now.getTime();
  const latest = o.payments[0];
  if (latest && (latest.status === "FAILED" || latest.status === "EXPIRED")) return holdOver ? "expired" : "failed";
  // A payment still open past the hold may yet be confirmed by the webhook (late payment): keep waiting.
  return "waiting";
}

/**
 * The status the return page polls. Null without the order's cookie (the route answers 404). With `check` (sent
 * once the page has waited a minute, and as soon as the hold has ended), the shop asks HitPay about the order's
 * latest payment request when it could still have taken money: an order still waiting with an open request, or an
 * ended order whose latest request didn't fail (it was open when the hold ended). If HitPay says completed, the
 * answer is "confirming". If HitPay can't be asked (down, or the order's 6 checks a minute are used up), an ended
 * order reads "waiting", never "expired": the page doesn't call it ended without HitPay's word. Read-only: it never
 * marks anything paid.
 */
export async function orderStatus(
  cookie: string | null | undefined,
  number: string,
  opts: { check?: boolean; now?: Date } = {},
): Promise<{ status: OrderStatusWord; holdEndsAt: string | null } | null> {
  const access = await orderFromAccessCookie(cookie, number);
  if (!access) return null;
  const o = await prisma.order.findUnique({
    where: { id: access.id },
    select: { number: true, status: true, paymentStatus: true, reservationExpiresAt: true, payments: latestPayment },
  });
  if (!o) return null;
  let status: OrderStatusWord = statusWord(o, opts.now ?? new Date());
  const latest = o.payments[0];
  const couldHavePaid =
    (status === "waiting" && latest?.status === "PENDING") || (status === "expired" && !!latest && latest.status !== "FAILED" && latest.status !== "COMPLETED");
  if (opts.check && couldHavePaid && latest) {
    // An ended order is called "expired" only on HitPay's word; when HitPay can't be asked, nobody knows yet: "waiting".
    let answered = false;
    if ((await limitRequest(`hitpay-check:${o.number}`, 6, 60_000)).ok)
      try {
        const pr = await getPaymentRequest(latest.providerPaymentRequestId, { timeoutMs: HITPAY_CHECK_TIMEOUT_MS });
        answered = true;
        if (pr.status === "completed" && pr.referenceNumber === o.number) status = "confirming";
      } catch (e) {
        console.error(
          `[checkout] ${o.number}: asking HitPay for the payment status failed: ${e instanceof PaymentStartError ? e.message : e instanceof Error ? e.name : "unknown error"}`,
        );
      }
    if (!answered && status === "expired") status = "waiting";
  }
  return { status, holdEndsAt: o.reservationExpiresAt?.toISOString() ?? null };
}

// ── The order, as the shopper's pages show it ──

export type ShopperItem = {
  title: string;
  /** The coral's ID, or the size. */
  detail: string;
  code: string | null;
  qty: number;
  unitCents: number;
  lineCents: number;
  photo?: PhotoRef;
};

type ItemRow = {
  productName: string;
  variantName: string | null;
  variantId: string | null;
  specimenCode: string | null;
  imageKey: string | null;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
};
const itemSelect = {
  productName: true,
  variantName: true,
  variantId: true,
  specimenCode: true,
  imageKey: true,
  quantity: true,
  unitPriceCents: true,
  lineTotalCents: true,
} as const;

/** Corals first (by ID), then sizes (by product, then size): the same order every time, as in the emails. */
export function sortItems<T extends Pick<ItemRow, "productName" | "variantName" | "specimenCode">>(items: T[]): T[] {
  return [...items].sort((a, b) =>
    a.specimenCode && b.specimenCode
      ? ascending(a.specimenCode, b.specimenCode)
      : a.specimenCode
        ? -1
        : b.specimenCode
          ? 1
          : a.productName.localeCompare(b.productName) || (a.variantName ?? "").localeCompare(b.variantName ?? ""),
  );
}

/** The photos the order's lines were placed with, looked up by their key. */
async function photosFor(keys: (string | null)[]): Promise<Map<string, PhotoRef>> {
  const wanted = [...new Set(keys.filter((k): k is string => !!k))];
  if (!wanted.length) return new Map();
  const rows = await prisma.productImage.findMany({
    where: { r2KeyBase: { in: wanted } },
    select: { r2KeyBase: true, width: true, height: true, altText: true, dominantColour: true, blurDataUrl: true },
  });
  return new Map(
    rows.map((r) => [
      r.r2KeyBase,
      {
        keyBase: r.r2KeyBase,
        width: r.width,
        height: r.height,
        alt: r.altText,
        ...(r.dominantColour ? { dominantColour: r.dominantColour } : {}),
        ...(r.blurDataUrl ? { blurDataUrl: r.blurDataUrl } : {}),
      },
    ]),
  );
}

async function shopperItems(items: ItemRow[]): Promise<ShopperItem[]> {
  const photos = await photosFor(items.map((i) => i.imageKey));
  return sortItems(items).map((i) => {
    const photo = i.imageKey ? photos.get(i.imageKey) : undefined;
    return {
      title: i.productName,
      detail: i.specimenCode ?? i.variantName ?? "",
      code: i.specimenCode,
      qty: i.quantity,
      unitCents: i.unitPriceCents,
      lineCents: i.lineTotalCents,
      ...(photo ? { photo } : {}),
    };
  });
}

/**
 * "Wednesday 3 December, 12:00 – 16:00" from the order's Singapore day and window. An order waiting for a pre-order item
 * has no day yet: it says the shop will arrange one (pre-order design).
 */
export function whenLabel(date: Date | null, window: string | null, hasPreOrder = false): string {
  const day = date ? date.toLocaleDateString("en-SG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }) : "";
  if (!day && hasPreOrder) return "We'll contact you to arrange the day when your pre-order item arrives";
  return [day, window].filter(Boolean).join(", ");
}

// ── The order still on hold (checkout and return pages) ──

export type HeldOrderView = {
  number: string;
  /**
   * pay: the open HitPay page (checkoutUrl null while the payment is still starting: no Payment row yet, so the
   * panel shows no Pay now button rather than Try again); failed: the latest payment failed, so Try again.
   */
  mode: "pay" | "failed";
  checkoutUrl: string | null;
  holdEndsAt: string;
  /** The server's clock when this was read, so the countdown doesn't depend on the device's clock. */
  now: string;
  totalCents: number;
  /** The member discount row above the total (rate and amount, never the code); null without one. */
  memberDiscount: MemberDiscountView | null;
  items: ShopperItem[];
};

/** What the hold panel shows for an order: its lines, total and when the hold ends. Null without its cookie. */
export async function orderPanelView(
  cookie: string | null | undefined,
  number?: string,
): Promise<{ status: Exclude<OrderStatusWord, "confirming">; view: HeldOrderView } | null> {
  const access = await orderFromAccessCookie(cookie, number);
  if (!access) return null;
  const now = new Date();
  const o = await prisma.order.findUnique({
    where: { id: access.id },
    select: {
      number: true,
      status: true,
      paymentStatus: true,
      reservationExpiresAt: true,
      totalCents: true,
      discountCents: true,
      memberRatePercent: true,
      payments: latestPayment,
      items: { select: itemSelect },
    },
  });
  if (!o) return null;
  const status = statusWord(o, now);
  const latest = o.payments[0];
  return {
    status,
    view: {
      number: o.number,
      mode: !latest || latest.status === "CREATED" || latest.status === "PENDING" ? "pay" : "failed",
      checkoutUrl: latest?.status === "PENDING" ? latest.checkoutUrl : null,
      holdEndsAt: (o.reservationExpiresAt ?? now).toISOString(),
      now: now.toISOString(),
      totalCents: o.totalCents,
      memberDiscount: memberDiscountOf(o),
      items: await shopperItems(o.items),
    },
  };
}

/**
 * The shopper's own order that is still on hold, for the checkout page to show again (after Back from HitPay, or
 * a reload), so they don't place a second order that collides with their own hold. Null when there is none.
 */
export async function heldOrderView(cookie: string | null | undefined): Promise<HeldOrderView | null> {
  const r = await orderPanelView(cookie);
  if (!r || (r.status !== "waiting" && r.status !== "failed")) return null;
  if (new Date(r.view.holdEndsAt).getTime() <= Date.now()) return null;
  return r.view;
}

// ── Try again and cancel ──

type Done<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string; code?: CheckoutCode };

const noOrder = { ok: false as const, error: NO_ORDER_HERE, code: "NO_ORDER" as const };
const alreadyPaid = { ok: false as const, error: ALREADY_PAID, code: "ALREADY_PAID" as const };
const ended = { ok: false as const, error: CHECKOUT_ENDED, code: "CHECKOUT_ENDED" as const };
const starting = { ok: false as const, error: STILL_STARTING, code: "STILL_STARTING" as const };
/** Try again in the hold's last moments: HitPay's page would close before the shopper could pay. The hold itself hasn't ended. */
const holdEnding = {
  ok: false as const,
  error: "There isn't enough time left on the hold to pay again. Your bag will still have the items when it ends.",
  code: "HOLD_ENDING" as const,
};

/** Closes an earlier HitPay request so its page can't take money any more. Best effort: a failure is logged, never shown. */
async function closeAtHitPay(number: string, requestId: string): Promise<void> {
  try {
    await cancelPaymentRequest(requestId);
  } catch (e) {
    console.error(
      `[checkout] ${number}: closing the HitPay request failed: ${e instanceof PaymentStartError ? e.message : e instanceof Error ? e.name : "unknown error"}`,
    );
  }
}

/**
 * Try again after a failed or cancelled payment: a new HitPay payment request for the same order, while its hold
 * lasts. When the latest request is still open it is handed back instead (no second request). The order is never
 * changed here; the webhook finds the new request by its own id.
 */
export async function retryPayment(
  number: string,
  cookie: string | null | undefined,
  ctx: { ip: string; origin: string },
): Promise<Done<{ checkoutUrl: string; holdEndsAt: Date }>> {
  const access = await orderFromAccessCookie(cookie, number);
  if (!access) return noOrder;
  const o = await prisma.order.findUnique({
    where: { id: access.id },
    select: {
      id: true,
      number: true,
      status: true,
      paymentStatus: true,
      reservationExpiresAt: true,
      totalCents: true,
      contactEmail: true,
      contactName: true,
      payments: latestPayment,
    },
  });
  if (!o) return noOrder;
  if (isPaid(o)) return alreadyPaid;
  const holdEndsAt = o.reservationExpiresAt;
  // HitPay's page closes a margin before the hold ends; Try again is offered only while a new page can still be used.
  if (o.status !== "PENDING_PAYMENT" || !holdEndsAt || holdEndsAt.getTime() - Date.now() < RETRY_MIN_LEFT_MS) return ended;
  const pageEndsAt = paymentPageEndsAt(holdEndsAt, env.HOLD_MINUTES * 60);
  if (pageEndsAt.getTime() - Date.now() < RETRY_MIN_LEFT_MS) return holdEnding;
  const latest = o.payments[0];
  // No Payment row yet: the first request is still being opened (another tab, say). Never open a second one.
  if (!latest) return starting;
  if (latest.status === "PENDING" && latest.checkoutUrl) return { ok: true, checkoutUrl: latest.checkoutUrl, holdEndsAt };
  // The request being replaced failed or was cancelled at HitPay; close it there too, so only the new page can take money.
  if (latest && latest.status !== "COMPLETED") await closeAtHitPay(o.number, latest.providerPaymentRequestId);

  let payment: { id: string; url: string };
  try {
    payment = await createPaymentRequest({
      amountCents: o.totalCents,
      email: o.contactEmail,
      name: o.contactName,
      orderNumber: o.number,
      redirectUrl: `${ctx.origin.replace(/\/+$/, "")}/checkout/return?order=${encodeURIComponent(o.number)}`,
      expiresAt: pageEndsAt,
    });
  } catch (e) {
    console.error(
      `[checkout] ${o.number}: trying the payment again failed: ${e instanceof PaymentStartError ? e.message : e instanceof Error ? e.name : "unknown error"}`,
    );
    return { ok: false, error: PAYMENT_FAILED };
  }
  // The order row first (as the webhook and releaseOrder take it), then the new Payment. It is always stored, so a
  // webhook for this request still finds its order; it is EXPIRED if the hold ended (or the order was paid) while
  // HitPay was answering.
  const outcome = await prisma.$transaction(async (tx): Promise<"held" | "paid" | "ended"> => {
    const [row] = await tx.$queryRaw<{ status: string; paymentStatus: string }[]>`
      SELECT "status"::text AS status, "paymentStatus"::text AS "paymentStatus" FROM "Order" WHERE id = ${o.id} FOR UPDATE`;
    const stillHeld = row?.status === "PENDING_PAYMENT" && row.paymentStatus !== "PAID";
    await tx.payment.create({
      data: {
        orderId: o.id,
        providerPaymentRequestId: payment.id,
        amountCents: o.totalCents,
        currency: "SGD",
        status: stillHeld ? "PENDING" : "EXPIRED",
        checkoutUrl: payment.url,
        expiresAt: pageEndsAt,
      },
    });
    if (stillHeld)
      await tx.auditLog.create({
        data: { actorType: "CUSTOMER", action: "order.payment_retried", entityType: "order", entityId: o.id, after: { number: o.number }, ip: ctx.ip },
      });
    return stillHeld ? "held" : row && isPaid(row) ? "paid" : "ended";
  });
  // Paid by the webhook while HitPay was answering (a late "completed" for the earlier request): the shopper is sent
  // to the confirmation, never told the checkout ended.
  if (outcome === "paid") return alreadyPaid;
  if (outcome === "ended") return ended;
  return { ok: true, checkoutUrl: payment.url, holdEndsAt };
}

/** The shopper cancels their own unpaid order from the hold panel: its corals and stock go back on sale at once. */
export async function cancelOrder(number: string, cookie: string | null | undefined): Promise<Done> {
  const access = await orderFromAccessCookie(cookie, number);
  if (!access) return noOrder;
  const o = await prisma.order.findUnique({
    where: { id: access.id },
    select: { status: true, paymentStatus: true, payments: { ...latestPayment, take: undefined } },
  });
  if (!o) return noOrder;
  if (isPaid(o)) return alreadyPaid;
  // Decided on the locked order row: never releases a paid order, and a no-op when the order was already released.
  const { released } = await releaseOrder(access.number, "Cancelled by the shopper", { type: "CUSTOMER" }, { status: "CANCELLED" });
  if (!released) {
    // The webhook paid it first: the shopper goes to the confirmation, and its now-completed HitPay request is left
    // alone. Otherwise it was already released (a second press, or the hold ran out): nothing more to close.
    const now = await prisma.order.findUnique({ where: { id: access.id }, select: { status: true, paymentStatus: true } });
    return now && isPaid(now) ? alreadyPaid : { ok: true };
  }
  await closeOpenRequests(access.number, o.payments);
  return { ok: true };
}

/**
 * After an unpaid order's hold was really released (releaseOrder said `released`), closes its HitPay pages so nobody
 * can pay for an order that was cancelled (best effort: a failure is logged without secrets and never blocks). `payments`
 * are the order's Payment rows as read before the release, newest first: the open requests, and the latest one if it
 * failed (Try again closes the ones it replaces, so earlier ones are done). Used by the shopper's cancel here and by
 * staff cancelling from the admin (Phase 6).
 */
export async function closeOpenRequests(number: string, payments: { status: string; providerPaymentRequestId: string }[]): Promise<void> {
  const open = payments.filter((p, i) => p.status === "CREATED" || p.status === "PENDING" || (i === 0 && p.status === "FAILED"));
  for (const p of open) await closeAtHitPay(number, p.providerPaymentRequestId);
}

/** The order's Payment rows newest first, as closeOpenRequests wants them (read before the release). */
export const paymentsForClosing = (orderNumber: string) =>
  prisma.payment.findMany({ where: { order: { number: orderNumber } }, ...latestPayment, take: undefined });

// ── The confirmation ──

export type ConfirmationView = {
  number: string;
  /** paid: confirmed; received: paid late, after the hold ended (the shop reviews it); the others are not paid. */
  state: "paid" | "received" | Exclude<OrderStatusWord, "paid">;
  firstName: string;
  email: string;
  method: "COLLECTION" | "DELIVERY";
  when: string;
  /** The delivery address on one line; null for collection. */
  address: string | null;
  /** Where a collection is collected: the outlet's name, address and opening hours (outlets design); null for delivery. */
  collectFrom: { name: string; address: string; hours: string } | null;
  items: ShopperItem[];
  subtotalCents: number;
  /** The member discount the order took (memberships design): the rate and amount, never the code. Null without one. */
  memberDiscount: { ratePercent: number; cents: number } | null;
  deliveryFeeCents: number;
  totalCents: number;
  /** The bag lines this order bought (`s:<code>`, `v:<size id>`), cleared from the bag once paid. */
  bagKeys: string[];
};

export { memberDiscountOf };

/** The order for the confirmation page, only with its cookie (and, given a number, only for that order). */
export async function confirmationView(cookie: string | null | undefined, number?: string): Promise<ConfirmationView | null> {
  const access = await orderFromAccessCookie(cookie, number);
  if (!access) return null;
  const o = await prisma.order.findUnique({
    where: { id: access.id },
    select: {
      number: true,
      status: true,
      paymentStatus: true,
      reservationExpiresAt: true,
      payments: latestPayment,
      contactName: true,
      contactEmail: true,
      fulfilmentMethod: true,
      scheduledDate: true,
      scheduledWindow: true,
      hasPreOrder: true,
      deliveryPostalCode: true,
      deliveryStreet: true,
      deliveryUnit: true,
      deliveryBuilding: true,
      subtotalCents: true,
      deliveryFeeCents: true,
      discountCents: true,
      memberRatePercent: true,
      totalCents: true,
      items: { select: itemSelect },
      collectionOutlet: true,
    },
  });
  if (!o) return null;
  const at = o.collectionOutlet ? toOutlet(o.collectionOutlet) : null;
  const word = statusWord(o, new Date());
  const state = word === "paid" ? (o.status === "CONFIRMED" || o.status === "COMPLETED" ? "paid" : "received") : word;
  const sorted = sortItems(o.items);
  return {
    number: o.number,
    state,
    firstName: o.contactName.split(/\s+/)[0] ?? "",
    email: o.contactEmail,
    method: o.fulfilmentMethod,
    when: whenLabel(o.scheduledDate, o.scheduledWindow, o.hasPreOrder),
    address:
      o.fulfilmentMethod === "DELIVERY"
        ? [o.deliveryStreet, o.deliveryUnit, o.deliveryBuilding, o.deliveryPostalCode ? `Singapore ${o.deliveryPostalCode}` : null].filter(Boolean).join(", ")
        : null,
    collectFrom: at && o.fulfilmentMethod === "COLLECTION" ? { name: at.name, address: storeAddress(at), hours: storeHoursLines(at).join(". ") } : null,
    items: await shopperItems(o.items),
    subtotalCents: o.subtotalCents,
    memberDiscount: memberDiscountOf(o),
    deliveryFeeCents: o.deliveryFeeCents,
    totalCents: o.totalCents,
    bagKeys: sorted.flatMap((i) => (i.specimenCode ? [`s:${i.specimenCode}`] : i.variantId ? [`v:${i.variantId}`] : [])),
  };
}
