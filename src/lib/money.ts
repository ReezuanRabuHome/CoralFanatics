/** All money is integer cents (SGD). Never use floats for money. */
export type Cents = number;

const sgd = new Intl.NumberFormat("en-SG", {
  style: "currency",
  currency: "SGD",
  currencyDisplay: "narrowSymbol",
  minimumFractionDigits: 2,
});

/**
 * 8500 → "S$85.00"; −35500 → "−S$355.00" (the minus before the symbol, as a true minus sign); 0 and −0 → "S$0.00".
 * (Intl alone would give "S-$355.00" and "S-$0.00".)
 */
export function formatPrice(cents: Cents): string {
  return (cents < 0 ? "−" : "") + "S" + sgd.format(Math.abs(cents) / 100);
}

/** Drops ".00" for whole-dollar prices on cards: 8500 → "S$85" */
export function formatPriceShort(cents: Cents): string {
  return cents % 100 === 0 ? `S$${(cents / 100).toLocaleString("en-SG")}` : formatPrice(cents);
}

/** "85", "85.5" or "85.50" (dollars) → 8550 cents; anything else → null. */
export function parseDollars(input: string): Cents | null {
  const s = input.trim().replace(/^S?\$/, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(s)) return null;
  const [d, c = ""] = s.split(".");
  return Number(d) * 100 + Number(c.padEnd(2, "0"));
}
