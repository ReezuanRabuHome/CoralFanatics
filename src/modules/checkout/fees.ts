/**
 * The delivery fee rule (decision 6 of the outlets design, confirmed by the owner on 2 Dec 2026): S$15, or free when
 * the items total S$200.00 or more. The total is the item subtotal before the fee. No Node imports, so the checkout
 * page shows exactly what the server charges.
 */
import { fulfilment } from "@/config/placeholders";

export type FulfilmentMethod = "COLLECTION" | "DELIVERY";

/** Integer cents: nothing for collection; for delivery the fee, or 0 from the free-delivery amount up. */
export function deliveryFeeFor(method: FulfilmentMethod, subtotalCents: number): number {
  if (method !== "DELIVERY") return 0;
  return subtotalCents >= fulfilment.deliveryFee.freeFromCents ? 0 : fulfilment.deliveryFee.feeCents;
}

/** How much more the items must come to for free delivery (0 once they qualify). */
export const freeDeliveryShortfall = (subtotalCents: number): number => Math.max(0, fulfilment.deliveryFee.freeFromCents - subtotalCents);
