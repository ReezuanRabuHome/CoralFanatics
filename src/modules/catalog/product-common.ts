import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { refuse } from "@/modules/shared/service";

export type Tx = Prisma.TransactionClient;
export const TX = { maxWait: 15_000, timeout: 30_000 };
export const NO_EDIT = "You don't have permission to edit the catalogue.";
/** The CSV import needs catalog.edit and catalog.price (its prices come from the file). */
export const NO_IMPORT = "You don't have permission to import products.";
export const CHANGED = "This product changed while you were working. Refresh and try again.";
export const UNIQUE_ELSEWHERE = "This species is sold as unique pieces; manage it on the Livestock and Species pages.";
export const CORALS_ELSEWHERE = "Corals are listed as unique pieces on the Livestock page.";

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
