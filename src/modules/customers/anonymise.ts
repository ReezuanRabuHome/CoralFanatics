/**
 * What Anonymise changes (Phase 6 spec, Decision 7). Pure, so the service and the unit tests share one list.
 *
 * Every column of Customer and Order is either cleared (or replaced) here or kept on purpose in KEPT_*; the unit test
 * fails when a new column is added without deciding which it is.
 */

export const ANONYMISED_NAME = "Anonymised customer";
export const anonymisedEmail = (id: string) => `anon-${id}@invalid`;
/** What replaces personal values in email rows and HitPay payloads. */
export const ANONYMISED_VALUE = "anonymised";

/** The customer's new values. `anonymisedAt` is set to the moment of the change. Addresses are deleted. */
export const customerChanges = (id: string, now: Date) => ({
  name: ANONYMISED_NAME,
  email: anonymisedEmail(id),
  phone: null,
  notes: null,
  marketingConsent: false,
  consentAt: null,
  anonymisedAt: now,
});

/**
 * Each of their orders' new values: contact, delivery and the customer's note. The order link's token hash goes, so
 * old order cookies stop working, and so does the request hash (made from the email and the address), and the
 * address the order was placed from.
 */
export const orderChanges = (id: string) => ({
  contactName: ANONYMISED_NAME,
  contactEmail: anonymisedEmail(id),
  contactPhone: null,
  deliveryRecipient: null,
  deliveryPhone: null,
  deliveryPostalCode: null,
  deliveryBlock: null,
  deliveryStreet: null,
  deliveryBuilding: null,
  deliveryUnit: null,
  customerNote: null,
  accessTokenHash: null,
  requestHash: null,
  // The visitor's rate-limit key (an IP address or IPv6 /64): only needed while the hold lasts.
  placedIpKey: null,
});

/** Customer columns Anonymise leaves as they are. */
export const KEPT_CUSTOMER_FIELDS = ["id", "createdAt", "updatedAt"] as const;

/** Order columns Anonymise leaves as they are: the money, the items' context, statuses, dates and the record. */
export const KEPT_ORDER_FIELDS = [
  "id",
  "number",
  "customerId",
  "status",
  "paymentStatus",
  "fulfilmentStatus",
  "fulfilmentMethod",
  // Where it was collected: the shop's outlet, not the customer's.
  "collectionOutletId",
  "scheduledDate",
  "scheduledWindow",
  "subtotalCents",
  "deliveryFeeCents",
  "discountCents",
  "gstCents",
  "totalCents",
  "currency",
  "containsLivestock",
  // Whether it held a pre-order and when that arrived (pre-order design): the shop's record, not the customer's.
  "hasPreOrder",
  "preOrderArrivedAt",
  "livestockTermsVersion",
  "termsAcceptedAt",
  "reservationExpiresAt",
  "needsReview",
  "reviewReason",
  "idempotencyKey",
  // The member snapshot (memberships design): the shop's record of the discount it gave, not the customer's details.
  "membershipId",
  "memberCode",
  "memberRatePercent",
  "memberCovers",
  "createdAt",
  "updatedAt",
] as const;

/**
 * Keys that hold a buyer's details in HitPay's payment request and payment objects, at any depth. An explicit list,
 * so money, ids, statuses and flags (`amount`, `billing_amount`, `customer_id`, `send_email`, `email_status`) are never
 * caught by a pattern.
 */
const PERSONAL_KEYS = new Set([
  "name",
  "first_name",
  "last_name",
  "full_name",
  "email",
  "phone",
  "phone_number",
  "mobile",
  "address",
  "buyer_name",
  "buyer_email",
  "buyer_phone",
  "buyer_phone_number",
  "buyer_address",
  "customer_name",
  "customer_email",
  "customer_phone",
  "customer_address",
  "billing_name",
  "billing_email",
  "billing_phone",
  "billing_address",
  "shipping_name",
  "shipping_phone",
  "shipping_address",
  "recipient_name",
  "recipient_email",
  "recipient_phone",
  "contact_name",
  "contact_email",
  "contact_phone",
]);
/** Keys that may hold a whole object of a person's details: replaced when they do (an id string under them is kept). */
const PERSON_OBJECT_KEYS = new Set(["customer", "buyer", "billing", "shipping", "recipient", "contact"]);

const isPersonal = (k: string, x: unknown) =>
  x !== null && x !== "" && (PERSONAL_KEYS.has(k.toLowerCase()) || (PERSON_OBJECT_KEYS.has(k.toLowerCase()) && typeof x === "object"));

/** A HitPay payload with the buyer's details replaced by "anonymised"; amounts, statuses, ids and the reference stay. */
export function scrubHitPayPayload(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrubHitPayPayload);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, isPersonal(k, x) ? ANONYMISED_VALUE : scrubHitPayPayload(x)]));
}
