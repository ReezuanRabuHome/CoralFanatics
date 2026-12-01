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
 * old order cookies stop working, and so does the request hash (made from the email and the address).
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
  "scheduledDate",
  "scheduledWindow",
  "subtotalCents",
  "deliveryFeeCents",
  "discountCents",
  "gstCents",
  "totalCents",
  "currency",
  "containsLivestock",
  "livestockTermsVersion",
  "termsAcceptedAt",
  "reservationExpiresAt",
  "needsReview",
  "reviewReason",
  "idempotencyKey",
  "createdAt",
  "updatedAt",
] as const;

/** Keys HitPay uses for the buyer's details (name, email, phone, address), at any depth: buyer_email, customer, billing_address… */
const PERSONAL_KEY = /^(name|email|phone|mobile|address|buyer|customer|billing|shipping|recipient)(_[a-z_]*)?$|_(name|email|phone|mobile|address)$/i;
/** Delivery flags HitPay sends next to them ("email_status": "sent"): not personal. */
const FLAG_KEY = /_(status|sent)$/i;

/** A HitPay payload with the buyer's details replaced by "anonymised"; amounts, statuses, ids and the reference stay. */
export function scrubHitPayPayload(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(scrubHitPayPayload);
  if (typeof v !== "object" || v === null) return v;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, PERSONAL_KEY.test(k) && !FLAG_KEY.test(k) && x !== null && x !== "" ? ANONYMISED_VALUE : scrubHitPayPayload(x)]),
  );
}
