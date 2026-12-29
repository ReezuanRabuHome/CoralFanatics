import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { refuse } from "@/modules/shared/service";

export type Tx = Prisma.TransactionClient;
export const TX = { maxWait: 15_000, timeout: 30_000 };
export const NO_EDIT = "You don't have permission to edit the catalogue.";
export const CHANGED = "This product changed while you were working. Refresh and try again.";
export const UNIQUE_ELSEWHERE = "This species is sold as unique pieces; manage it on the Livestock and Species pages.";
export const CORALS_ELSEWHERE = "Corals are listed as unique pieces on the Livestock page.";
export const PRE_ORDER_LIVESTOCK = "Livestock can't be a pre-order: fish and inverts come from the shop's tanks.";
export const PRE_ORDER_WAIT = "Say how long the wait usually is, e.g. usually 2–3 weeks.";
export const PRE_ORDER_UNIQUE = "Unique pieces can't be a pre-order.";

export const audit = (tx: Tx, actor: Actor, action: string, productId: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "product", entityId: productId, before, after }, tx);

/** Takes the product's row lock, so changes to one product (details, sizes, photos, status) happen one at a time. */
export const lockProduct = (tx: Tx, id: string) => tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${id} FOR UPDATE`;

/** Locks and loads a counted product (corals are managed on the Livestock page). */
export async function loadProductLocked(tx: Tx, id: string) {
  await lockProduct(tx, id);
  const p = (await tx.product.findUnique({ where: { id } })) ?? refuse("That product no longer exists.");
  if (p.inventoryModel === "SPECIMEN") refuse(UNIQUE_ELSEWHERE);
  return p;
}

/**
 * Lets this transaction delete stock history (the catalogue_delete migration): only a catalogue delete calls it, for
 * its own transaction (set_config's third argument), so history stays append-only everywhere else.
 */
export async function allowHistoryDelete(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT set_config('cf.catalogue_delete', 'on', true)`;
}

/**
 * Locks a product's (or one size's) stock rows at every outlet, ascending id (ADR 0006: after the product). Returns
 * their ids. The caller holds the product FOR UPDATE, so no new row can appear (stock writers take it FOR SHARE first).
 */
export async function lockStockRows(tx: Tx, of: { productId: string } | { variantId: string }): Promise<string[]> {
  const rows =
    "productId" in of
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT i.id FROM "InventoryItem" i JOIN "ProductVariant" v ON v.id = i."variantId" WHERE v."productId" = ${of.productId} ORDER BY i.id FOR UPDATE`
      : await tx.$queryRaw<{ id: string }[]>`SELECT i.id FROM "InventoryItem" i WHERE i."variantId" = ${of.variantId} ORDER BY i.id FOR UPDATE`;
  return rows.map((r) => r.id);
}

/** True while a checkout holds any of these stock rows (read after lockStockRows, so it is final). */
export async function stockHeld(tx: Tx, itemIds: string[]): Promise<boolean> {
  if (!itemIds.length) return false;
  const sum = await tx.inventoryItem.aggregate({ where: { id: { in: itemIds } }, _sum: { reserved: true } });
  return (sum._sum.reserved ?? 0) > 0 || (await tx.stockReservation.count({ where: { inventoryItemId: { in: itemIds } } })) > 0;
}

/**
 * Removes sizes for good with their cart lines, stock rows (locked by the caller) and those rows' history. The caller
 * has checked that no order line or hold points at them.
 */
export async function removeSizes(tx: Tx, variantIds: string[], itemIds: string[]): Promise<void> {
  if (!variantIds.length) return;
  await allowHistoryDelete(tx);
  await tx.cartItem.deleteMany({ where: { variantId: { in: variantIds } } });
  if (itemIds.length) {
    await tx.inventoryMovement.deleteMany({ where: { inventoryItemId: { in: itemIds } } });
    await tx.inventoryItem.deleteMany({ where: { id: { in: itemIds } } });
  }
  await tx.productVariant.deleteMany({ where: { id: { in: variantIds } } });
}
