/**
 * The delivery fee rule (decision 6 of the outlets design; the numbers are the Owner's Store details since the
 * owner-controls design, S$15, free from S$200 until saved): the fee, or nothing when the items total the free-delivery
 * amount or more. The total is the item subtotal before the fee, and before any member discount (memberships design: a
 * member never loses free delivery because of their discount). A free-from of 0 means never free.
 *
 * The fee numbers are passed in: the server reads them inside the order's transaction (readStoreDetails), the page
 * from the same store details, so the page shows what the server charges. No Node imports, so the checkout page uses
 * this file too.
 */

export type FulfilmentMethod = "COLLECTION" | "DELIVERY";

export interface DeliveryFee {
  feeCents: number;
  freeFromCents: number;
}

/**
 * The rule itself: 0 from the free-delivery amount up, else the fee. A free-from of 0 is never free (the Owner's
 * "0 means never free"). The homepage's today strip words its delivery fact from this too
 * (src/modules/storefront/today.ts).
 */
export const deliveryFeeAt = (fee: DeliveryFee, subtotalCents: number): number =>
  fee.freeFromCents > 0 && subtotalCents >= fee.freeFromCents ? 0 : Math.max(0, fee.feeCents);

/** Integer cents: nothing for collection; for delivery the fee, or 0 from the free-delivery amount up. */
export function deliveryFeeFor(method: FulfilmentMethod, subtotalCents: number, fee: DeliveryFee): number {
  if (method !== "DELIVERY") return 0;
  return deliveryFeeAt(fee, subtotalCents);
}

/**
 * How much more the items must come to for free delivery (0 once they qualify), or null when there is nothing to save
 * up for: delivery is never free (free-from 0) or always free (no fee).
 */
export function freeDeliveryShortfall(subtotalCents: number, fee: DeliveryFee): number | null {
  if (fee.freeFromCents === 0 || fee.feeCents === 0) return null;
  return Math.max(0, fee.freeFromCents - subtotalCents);
}
