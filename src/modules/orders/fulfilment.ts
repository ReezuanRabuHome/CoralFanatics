import { can, type Permission, type Role } from "@/modules/auth/permissions";

/**
 * The order rules the screens and the service share (Deliverable 6 §6, Phase 6 spec Goal 3 and Decision 1).
 * Pure: no database, no framework.
 *
 * Fulfilment moves one step at a time along the order's own path; cancelling is a separate action, never a step.
 *   Collection: Unfulfilled → Preparing → Ready for collection → Collected
 *   Delivery:   Unfulfilled → Preparing → Out for delivery → Delivered
 */

export type FulfilmentMethod = "COLLECTION" | "DELIVERY";
export type FulfilmentStatus = "UNFULFILLED" | "PREPARING" | "READY_FOR_COLLECTION" | "OUT_FOR_DELIVERY" | "COLLECTED" | "DELIVERED" | "CANCELLED";
export type PaymentStatus = "UNPAID" | "PENDING" | "PAID" | "FAILED" | "EXPIRED" | "REFUNDED" | "PARTIALLY_REFUNDED";
export type OrderStatus = "PENDING_PAYMENT" | "CONFIRMED" | "COMPLETED" | "CANCELLED" | "EXPIRED";

export const FULFILMENT_STATUSES: readonly FulfilmentStatus[] = [
  "UNFULFILLED",
  "PREPARING",
  "READY_FOR_COLLECTION",
  "OUT_FOR_DELIVERY",
  "COLLECTED",
  "DELIVERED",
  "CANCELLED",
];
export const PAYMENT_STATUSES: readonly PaymentStatus[] = ["UNPAID", "PENDING", "PAID", "FAILED", "EXPIRED", "REFUNDED", "PARTIALLY_REFUNDED"];
export const METHODS: readonly FulfilmentMethod[] = ["COLLECTION", "DELIVERY"];

const PATH: Record<FulfilmentMethod, readonly FulfilmentStatus[]> = {
  COLLECTION: ["UNFULFILLED", "PREPARING", "READY_FOR_COLLECTION", "COLLECTED"],
  DELIVERY: ["UNFULFILLED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"],
};

/** Fulfilment that is still to do (the "To fulfil" tab). */
export const OPEN_FULFILMENT: readonly FulfilmentStatus[] = ["UNFULFILLED", "PREPARING", "READY_FOR_COLLECTION", "OUT_FOR_DELIVERY"];

/** The one step after `status` on the method's path, or null (finished, cancelled, or another method's step). */
export function nextFulfilment(method: FulfilmentMethod, status: FulfilmentStatus): FulfilmentStatus | null {
  const path = PATH[method];
  const i = path.indexOf(status);
  return i >= 0 && i < path.length - 1 ? path[i + 1]! : null;
}

/** The step before `to` on the method's path, or null when `to` isn't a step an order can be advanced to. */
export function previousFulfilment(method: FulfilmentMethod, to: FulfilmentStatus): FulfilmentStatus | null {
  const path = PATH[method];
  const i = path.indexOf(to);
  return i > 0 ? path[i - 1]! : null;
}

/** The steps that email the customer (unless staff tick "Don't email the customer"); the service's STEP_EMAIL agrees. */
export const CUSTOMER_EMAIL_STEPS: readonly FulfilmentStatus[] = ["READY_FOR_COLLECTION", "OUT_FOR_DELIVERY"];

/** The words on the Advance button for a step: "Mark ready for collection". */
export const stepButton = (step: FulfilmentStatus) => `Mark ${FULFILMENT_LABEL[step].toLowerCase()}`;

export const canAdvance = (method: FulfilmentMethod, from: FulfilmentStatus, to: FulfilmentStatus): boolean => nextFulfilment(method, from) === to;

/** Money came in (and may have gone back): such an order is cancelled by the Owner only. */
export const isPaidStatus = (s: PaymentStatus): boolean => s === "PAID" || s === "PARTIALLY_REFUNDED" || s === "REFUNDED";

/**
 * What else makes cancelling the Owner's call on an order not marked paid: a payment row that took money (an amount
 * HitPay took that didn't match, say), or a review flag.
 */
export type CancelFlags = { moneyTaken?: boolean; needsReview?: boolean };

/** Cancelling an order that never took money and isn't flagged: anyone who fulfils orders. */
export const isPlainUnpaid = (paymentStatus: PaymentStatus, flags: CancelFlags = {}): boolean =>
  !isPaidStatus(paymentStatus) && !flags.moneyTaken && !flags.needsReview;

/** The permission cancelling needs: the Owner's `orders.cancelPaid` once money came in (or the order is flagged), otherwise `orders.fulfil`. */
export const cancelPermission = (paymentStatus: PaymentStatus, flags: CancelFlags = {}): Permission =>
  isPlainUnpaid(paymentStatus, flags) ? "orders.fulfil" : "orders.cancelPaid";

/** Whether a role may cancel such an order (the screens ask; the service checks with `can`). */
export function canCancel({ paymentStatus, role, ...flags }: { paymentStatus: PaymentStatus; role: Role } & CancelFlags): boolean {
  return can({ id: "-", role, status: "ACTIVE", grantedPermissions: [] }, cancelPermission(paymentStatus, flags));
}

/**
 * An order's review reasons with `reason` added at the end: distinct reasons joined with "; ", none repeated, so a later
 * flag can never hide an earlier one ("refund needed", say). The webhook and the orders service both flag through here.
 */
export function addReviewReason(now: string | null, reason: string): string {
  const has = !!now && (now === reason || now.startsWith(`${reason}; `) || now.endsWith(`; ${reason}`) || now.includes(`; ${reason}; `));
  return !now ? reason : has ? now : `${now}; ${reason}`;
}

/** Whether the order's review reasons include `reason` (one of the distinct "; "-joined reasons). */
export const hasReviewReason = (now: string | null, reason: string): boolean => !!now && now.split("; ").includes(reason);

/** The fulfilment steps at which the items have left the shop (on their way or handed over). */
export const LEFT_THE_SHOP: readonly FulfilmentStatus[] = ["OUT_FOR_DELIVERY", "COLLECTED", "DELIVERED"];

export const FULFILMENT_LABEL: Record<FulfilmentStatus, string> = {
  UNFULFILLED: "Unfulfilled",
  PREPARING: "Preparing",
  READY_FOR_COLLECTION: "Ready for collection",
  OUT_FOR_DELIVERY: "Out for delivery",
  COLLECTED: "Collected",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

export const PAYMENT_LABEL: Record<PaymentStatus, string> = {
  UNPAID: "Unpaid",
  PENDING: "Pending",
  PAID: "Paid",
  FAILED: "Failed",
  EXPIRED: "Expired",
  REFUNDED: "Refunded",
  PARTIALLY_REFUNDED: "Partially refunded",
};

export const ORDER_LABEL: Record<OrderStatus, string> = {
  PENDING_PAYMENT: "Awaiting payment",
  CONFIRMED: "Confirmed",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  EXPIRED: "Expired",
};

export const METHOD_LABEL: Record<FulfilmentMethod, string> = { COLLECTION: "Collection", DELIVERY: "Delivery" };
