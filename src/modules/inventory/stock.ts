export type MovementKind = "RECEIVED" | "SALE_IN_STORE" | "ADJUSTMENT" | "DAMAGE" | "LIVESTOCK_LOSS" | "RETURN";
/** Why stock changed. Sign 0 is a count: the change is worked out from the counted number. */
export const ADJUST_REASONS = {
  received: { type: "RECEIVED", sign: 1, label: "Received delivery" },
  in_store_sale: { type: "SALE_IN_STORE", sign: -1, label: "In-store sale" },
  damaged: { type: "DAMAGE", sign: -1, label: "Damaged" },
  livestock_loss: { type: "LIVESTOCK_LOSS", sign: -1, label: "Livestock loss", livestockOnly: true },
  count: { type: "ADJUSTMENT", sign: 0, label: "Count correction" },
  return: { type: "RETURN", sign: 1, label: "Return" },
} as const satisfies Record<string, { type: MovementKind; sign: 1 | -1 | 0; label: string; livestockOnly?: boolean }>;
export type AdjustReason = keyof typeof ADJUST_REASONS;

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

// ── Stock across outlets (outlets design, decision 3) ──

/** A size's stock rows taken together: on hand and reserved summed; the largest low-stock number. */
export function combineRows(rows: StockCount[]): StockCount {
  return {
    onHand: rows.reduce((n, r) => n + r.onHand, 0),
    reserved: rows.reduce((n, r) => n + r.reserved, 0),
    lowStockThreshold: rows.reduce((n, r) => Math.max(n, r.lowStockThreshold), 0),
  };
}

/**
 * Which stock rows a checkout line (or a late sale) takes its units from: the preferred outlet first (the one the
 * shopper collects from), then the others with the most available, ties by row id so every writer chooses alike. A
 * line spans outlets when one isn't enough. Null when every row together hasn't got `qty`: nothing is taken then.
 */
export function allocate(
  rows: { id: string; outletId: string; available: number }[],
  qty: number,
  prefer: string | null,
): { id: string; qty: number }[] | null {
  const order = [...rows].sort(
    (a, b) => Number(b.outletId === prefer) - Number(a.outletId === prefer) || b.available - a.available || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const out: { id: string; qty: number }[] = [];
  let left = qty;
  for (const r of order) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, r.available));
    if (take > 0) out.push({ id: r.id, qty: take });
    left -= take;
  }
  return left > 0 ? null : out;
}
