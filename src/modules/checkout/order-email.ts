/**
 * The order emails the payment webhook (Phase 5 spec, decision 8) and the orders service (Phase 6) queue in
 * EmailOutbox and the worker sends.
 * Pure (no database, no secrets, no "server-only"), so the worker can import it under tsx.
 *
 * The payload holds everything the templates show, taken in the same transaction that marked the order paid,
 * so the worker renders without querying again. The shop's own contact details come from placeholders at render time.
 */

/** EmailOutbox.template values. */
export const ORDER_CONFIRMATION_TEMPLATE = "order-confirmation";
export const ORDER_NEW_OWNER_TEMPLATE = "order-new-owner";
/**
 * To the customer when their payment arrived after the hold ended and some items had sold, or after staff cancelled the
 * order (`lateBecause: "cancelled"`): it will be refunded.
 */
export const ORDER_PAID_LATE_TEMPLATE = "order-paid-late";
/** To the customer when staff advance the order (Phase 6), unless they tick "Don't email the customer". */
export const READY_FOR_COLLECTION_TEMPLATE = "ready-for-collection";
export const OUT_FOR_DELIVERY_TEMPLATE = "out-for-delivery";
/** To the customer when staff mark an order's pre-order item arrived, unless they tick "Don't email the customer". */
export const PRE_ORDER_ARRIVED_TEMPLATE = "pre-order-arrived";
/**
 * To the customer when staff cancel the order (Phase 6). `paidCents` says what was paid (0: nothing was charged) and
 * `refundableCents` what of it is still to be refunded.
 */
export const ORDER_CANCELLED_TEMPLATE = "order-cancelled";
export type OrderEmailTemplate =
  | typeof ORDER_CONFIRMATION_TEMPLATE
  | typeof ORDER_NEW_OWNER_TEMPLATE
  | typeof ORDER_PAID_LATE_TEMPLATE
  | typeof READY_FOR_COLLECTION_TEMPLATE
  | typeof OUT_FOR_DELIVERY_TEMPLATE
  | typeof PRE_ORDER_ARRIVED_TEMPLATE
  | typeof ORDER_CANCELLED_TEMPLATE;

export type OrderEmailItem = {
  /** The product or species name. */
  title: string;
  /** The coral's ID code (CF-SPS-0142), for a coral line. */
  code: string | null;
  /** The size name ("20 kg"), for a counted product line. */
  size: string | null;
  qty: number;
  unitCents: number;
  lineCents: number;
  /** Ordered in for the customer (pre-order design). */
  preOrder?: true;
};

export type OrderEmailAddress = {
  recipient: string | null;
  phone: string | null;
  postalCode: string | null;
  street: string | null;
  building: string | null;
  unit: string | null;
};

export type OrderEmailFulfilment =
  /** `date` is a Singapore day, YYYY-MM-DD; `window` is the exact slot text ("12:00 – 16:00"). */
  | { method: "COLLECTION"; date: string | null; window: string | null }
  | { method: "DELIVERY"; date: string | null; window: string | null; address: OrderEmailAddress };

export type OrderEmailPayload = {
  number: string;
  /** ISO timestamps. */
  placedAt: string;
  paidAt: string;
  customer: { name: string; email: string; phone: string | null };
  items: OrderEmailItem[];
  subtotalCents: number;
  deliveryFeeCents: number;
  totalCents: number;
  currency: "SGD";
  fulfilment: OrderEmailFulfilment;
  customerNote: string | null;
  /** Why the owner should look at this order (a late payment), or null. The customer's email never shows it. */
  reviewReason: string | null;
  /**
   * Set on an owner email sent because the webhook flagged the order (paid twice, an amount that doesn't match, a
   * payment too late or on a closed order): the one reason this email is about. At most one is queued per order and
   * reason. Absent on the new-order and confirmation emails.
   */
  reviewFor?: string;
  /**
   * What this payment actually took, in cents (null when HitPay's amount couldn't be read); absent means the order total.
   * On the cancelled email: everything paid on the order (0 when nothing was charged).
   */
  paidCents?: number | null;
  /**
   * On the cancelled email: what of `paidCents` is still to be refunded (the rest was refunded already). Absent on
   * emails queued before it existed: then all of `paidCents` is still to be refunded.
   */
  refundableCents?: number;
  /**
   * The shop's open outlets when the email was queued, each as one line ("Yishun: 236 Yishun Ring Road, Singapore
   * 760236. Monday to Saturday, 12pm to 7pm. Closed on Sunday."). Absent on emails queued before outlets were data.
   */
  outlets?: string[];
  /**
   * On a collection: the outlet it is collected from (outlets design, decision 5), its address on one line and its
   * opening hours as lines. Absent on emails queued before outlets were chosen at checkout.
   */
  collectFrom?: { name: string; address: string; hours: string[] };
  /** On the paid-late email: why the order couldn't be had. Absent: some items had sold. */
  lateBecause?: "cancelled";
  /**
   * The member discount (memberships design): the rate and code the order used, and the amount taken off the items.
   * Customer emails show "Member discount (10%)"; the owner's new-order email also names the code. Absent on an order
   * without a code, and on emails queued before memberships.
   */
  memberDiscount?: { ratePercent: number; code: string; cents: number };
  /** Holds a pre-order: no day yet, the shop arranges it when the item arrives. */
  preOrder?: true;
};

/** The order as the webhook loads it (column names as in the Order and OrderItem tables). */
export type OrderForEmail = {
  number: string;
  createdAt: Date;
  contactName: string;
  contactEmail: string;
  contactPhone: string | null;
  fulfilmentMethod: "COLLECTION" | "DELIVERY";
  scheduledDate: Date | null;
  scheduledWindow: string | null;
  deliveryRecipient: string | null;
  deliveryPhone: string | null;
  deliveryPostalCode: string | null;
  deliveryStreet: string | null;
  deliveryBuilding: string | null;
  deliveryUnit: string | null;
  subtotalCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  totalCents: number;
  /** The order's member snapshot: both set, or both null. */
  memberCode: string | null;
  memberRatePercent: number | null;
  customerNote: string | null;
  reviewReason: string | null;
  hasPreOrder?: boolean;
  items: {
    productName: string;
    specimenCode: string | null;
    variantName: string | null;
    quantity: number;
    preOrder?: boolean;
    unitPriceCents: number;
    lineTotalCents: number;
  }[];
};

/** Builds the payload; items keep the order given (the webhook passes them coral lines first, then sizes, by name). */
export function orderEmailPayload(o: OrderForEmail, paidAt: Date): OrderEmailPayload {
  // scheduledDate is a DATE column: midnight UTC of the Singapore day the shopper chose.
  const date = o.scheduledDate ? o.scheduledDate.toISOString().slice(0, 10) : null;
  const fulfilment: OrderEmailFulfilment =
    o.fulfilmentMethod === "DELIVERY"
      ? {
          method: "DELIVERY",
          date,
          window: o.scheduledWindow,
          address: {
            recipient: o.deliveryRecipient,
            phone: o.deliveryPhone,
            postalCode: o.deliveryPostalCode,
            street: o.deliveryStreet,
            building: o.deliveryBuilding,
            unit: o.deliveryUnit,
          },
        }
      : { method: "COLLECTION", date, window: o.scheduledWindow };
  return {
    number: o.number,
    placedAt: o.createdAt.toISOString(),
    paidAt: paidAt.toISOString(),
    customer: { name: o.contactName, email: o.contactEmail, phone: o.contactPhone },
    items: o.items.map((i) => ({
      title: i.productName,
      code: i.specimenCode,
      size: i.specimenCode ? null : i.variantName,
      qty: i.quantity,
      unitCents: i.unitPriceCents,
      lineCents: i.lineTotalCents,
      ...(i.preOrder ? { preOrder: true as const } : {}),
    })),
    subtotalCents: o.subtotalCents,
    deliveryFeeCents: o.deliveryFeeCents,
    totalCents: o.totalCents,
    currency: "SGD",
    fulfilment,
    customerNote: o.customerNote,
    reviewReason: o.reviewReason,
    ...(o.hasPreOrder ? { preOrder: true as const } : {}),
    ...(o.memberCode && o.memberRatePercent !== null
      ? { memberDiscount: { ratePercent: o.memberRatePercent, code: o.memberCode, cents: o.discountCents } }
      : {}),
  };
}
