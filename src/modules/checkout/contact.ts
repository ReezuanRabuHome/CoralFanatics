/**
 * Contact-detail formats and their messages, with no Node or database imports, so the checkout page checks a
 * phone number and a postal code with exactly the rules (and words) placeOrder uses on the server.
 */
export const PHONE_MESSAGE = "Please enter an 8-digit Singapore phone number.";
export const POSTAL_MESSAGE = "Please enter a 6-digit postal code.";

/** A Singapore number (8 digits starting 3, 6, 8 or 9, optionally after +65, spaces allowed) as `+65XXXXXXXX`; null otherwise. */
export function normalisePhone(raw: string): string | null {
  const m = /^(?:\+65)?([3689]\d{7})$/.exec(raw.replace(/\s+/g, ""));
  return m ? `+65${m[1]}` : null;
}

export const isPostalCode = (s: string): boolean => /^\d{6}$/.test(s);

/**
 * Codes on checkout refusals, so pages act on what happened rather than on the words shown (the words can change).
 * - TOO_MANY, STILL_STARTING: the attempt didn't settle; pressing again repeats the same attempt (same key).
 * - BAG_CHANGED: a reused key with a different bag; the page starts a new attempt.
 * - ALREADY_PAID, CHECKOUT_ENDED: the order is paid, or its hold has ended.
 * - NO_ORDER: no order cookie for that order on this device. NOT_FOUND: order lookup found nothing.
 * - MEMBER_CODE: the member code gives no discount (unknown, ended, not started); the words go under the field.
 */
export type CheckoutCode =
  "TOO_MANY" | "STILL_STARTING" | "BAG_CHANGED" | "ALREADY_PAID" | "CHECKOUT_ENDED" | "HOLD_ENDING" | "NO_ORDER" | "NOT_FOUND" | "MEMBER_CODE";
