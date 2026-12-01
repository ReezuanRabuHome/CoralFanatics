import { cookies } from "next/headers";
import { env } from "@/env";
import { heldOrderView } from "@/modules/checkout/order-access";
import { checkoutDates, windowsFor, type Method } from "@/modules/checkout/rules";
import { ORDER_COOKIE } from "@/modules/checkout/service";
import { CheckoutForm, type DayChoice } from "./CheckoutForm";

/**
 * Checkout. The days and windows come from the server (Singapore days, the same rules placeOrder checks), and so
 * does the shopper's own order if it is still on hold (after Back from HitPay, or a reload): the hold panel opens
 * again for it instead of a second order colliding with the first.
 */
export default async function CheckoutPage() {
  const now = new Date();
  const days = (method: Method): DayChoice[] => checkoutDates(now, method).map((d) => ({ ...d, windows: windowsFor(method, d.value, now) }));
  const held = await heldOrderView((await cookies()).get(ORDER_COOKIE)?.value);
  return <CheckoutForm days={{ COLLECTION: days("COLLECTION"), DELIVERY: days("DELIVERY") }} holdSeconds={env.HOLD_MINUTES * 60} held={held} />;
}
