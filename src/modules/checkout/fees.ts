/**
 * The delivery fee rule (decision 6 of the outlets design, confirmed by the owner on 2 Dec 2026): S$15, or free when
 * the items total S$200.00 or more. The total is the item subtotal before the fee, and before any member discount
 * (memberships design: a member never loses free delivery because of their discount). No Node imports, so the checkout
 * page shows exactly what the server charges.
 */
import { fulfilment } from "@/config/placeholders";

export type FulfilmentMethod = "COLLECTION" | "DELIVERY";

export interface DeliveryFee {
  feeCents: number;
  freeFromCents: number;
}

/**
 * The rule itself, for any fee numbers: the fee, or 0 from the free-delivery amount up (so a free-from of 0 is always
 * free). The homepage's today strip words its delivery fact from this too (src/modules/storefront/today.ts).
 */
export const deliveryFeeAt = (fee: DeliveryFee, subtotalCents: number): number => (subtotalCents >= fee.freeFromCents ? 0 : Math.max(0, fee.feeCents));

/** Integer cents: nothing for collection; for delivery the fee, or 0 from the free-delivery amount up. */
export function deliveryFeeFor(method: FulfilmentMethod, subtotalCents: number): number {
  if (method !== "DELIVERY") return 0;
  return deliveryFeeAt(fulfilment.deliveryFee, subtotalCents);
}

/** How much more the items must come to for free delivery (0 once they qualify). */
export const freeDeliveryShortfall = (subtotalCents: number): number => Math.max(0, fulfilment.deliveryFee.freeFromCents - subtotalCents);
