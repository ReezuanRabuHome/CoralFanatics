/**
 * Delete rules for the catalogue (owner controls design). Pure: the words and the checks every delete shares, so the
 * screens show the same reason the service refuses with. Each block returns the reason, or null when it may go.
 */

export const NO_DELETE = "You don't have permission to delete.";
export const GROUP_KEPT = "The four groups can't be deleted. Rename or hide it instead.";
export const HELD = "Held in a checkout right now, so it can't be deleted.";
export const LAST_SIZE = "A product needs at least one size. Delete the product instead.";
export const SOLD_KEPT = "Sold in store, so it stays as the record of the sale.";
export const LOST_KEPT = "Marked lost, so it stays as the record of the loss.";
export const IN_ORDER_CORAL = "In an order, so it can't be deleted. Use its statuses instead.";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const ordered = (n: number) => `In ${plural(n, "order")}, so it can only be archived.`;

/** Corals sit under species, which are products, so the product count covers them. */
export function categoryDeleteBlock(c: { isGroup: boolean; childCount: number; productCount: number }): string | null {
  if (c.isGroup) return GROUP_KEPT;
  const n = c.childCount + c.productCount;
  return n > 0 ? `Move or delete its ${plural(n, "item")} first.` : null;
}

export function brandDeleteBlock(b: { productCount: number }): string | null {
  return b.productCount > 0 ? `Used by ${plural(b.productCount, "product")}.` : null;
}

export function speciesDeleteBlock(s: { coralCount: number; orderCount: number }): string | null {
  if (s.coralCount > 0) return `Delete or move its ${plural(s.coralCount, "coral")} first.`;
  return s.orderCount > 0 ? ordered(s.orderCount) : null;
}

export function productDeleteBlock(p: { orderCount: number; held: boolean }): string | null {
  if (p.orderCount > 0) return ordered(p.orderCount);
  return p.held ? HELD : null;
}

export function sizeDeleteBlock(v: { orderCount: number; held: boolean; lastSize: boolean }): string | null {
  if (v.orderCount > 0) return ordered(v.orderCount);
  if (v.held) return HELD;
  return v.lastSize ? LAST_SIZE : null;
}

/** In-store sales and losses are counted from the coral itself by the Livestock report, so those corals stay. */
export function coralDeleteBlock(c: { orderCount: number; status: string; reservedOrderId: string | null; unavailableReason: string | null }): string | null {
  if (c.status === "RESERVED" || c.reservedOrderId) return HELD;
  if (c.orderCount > 0) return IN_ORDER_CORAL;
  if (c.status === "SOLD") return SOLD_KEPT;
  return c.status === "UNAVAILABLE" && c.unavailableReason === "LOST" ? LOST_KEPT : null;
}
