/** HitPay speaks dollar strings; we keep integer cents (SGD). Both directions refuse anything odd rather than guess. */

export function toHitPayAmount(cents: number): string {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0) throw new Error("Amount must be a non-negative whole number of cents");
  const dollars = Math.floor(cents / 100);
  return `${dollars}.${String(cents % 100).padStart(2, "0")}`;
}

const AMOUNT = /^\d+(\.\d{1,2})?$/;

/** "599", "599.5" and "599.00" are exact amounts. Negatives, exponents, more than two decimals and empty strings throw. */
export function fromHitPayAmount(s: string): number {
  if (typeof s !== "string" || !AMOUNT.test(s)) throw new Error("Unreadable payment amount");
  const [dollars, frac = ""] = s.split(".");
  const cents = Number(dollars) * 100 + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new Error("Unreadable payment amount");
  return cents;
}
