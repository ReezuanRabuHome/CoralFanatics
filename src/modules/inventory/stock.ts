/**
 * The stock rules, written once. Pure functions (no database), shared by the products list, the export and
 * the inventory screens.
 *
 * available = onHand − reserved. A size is OUT when nothing is available, LOW when a threshold is set
 * (> 0) and available is at or under it, otherwise OK.
 */
export type StockCount = { onHand: number; reserved: number; lowStockThreshold: number };
export type StockState = "ok" | "low" | "out";

export const availableOf = (v: Pick<StockCount, "onHand" | "reserved">) => v.onHand - v.reserved;

const atOrUnderThreshold = (v: StockCount) => v.lowStockThreshold > 0 && availableOf(v) <= v.lowStockThreshold;

export function stockState(v: StockCount): StockState {
  if (availableOf(v) <= 0) return "out";
  return atOrUnderThreshold(v) ? "low" : "ok";
}

export type StockRollUp = { available: number; reserved: number; onHand: number; state: StockState };

/**
 * A product from its active sizes. OUT: every size has nothing available (so a product with no active size is
 * out). LOW: not out, and any size with a threshold is at or under it (a sold-out size with a threshold counts,
 * while another size still has stock). Otherwise OK.
 */
export function rollUpStock(variants: StockCount[]): StockRollUp {
  const available = variants.reduce((n, v) => n + Math.max(0, availableOf(v)), 0);
  const reserved = variants.reduce((n, v) => n + v.reserved, 0);
  const onHand = variants.reduce((n, v) => n + v.onHand, 0);
  const out = variants.every((v) => availableOf(v) <= 0);
  const state: StockState = out ? "out" : variants.some(atOrUnderThreshold) ? "low" : "ok";
  return { available, reserved, onHand, state };
}
