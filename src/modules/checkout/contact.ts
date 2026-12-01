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
