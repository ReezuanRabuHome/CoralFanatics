import { cookies } from "next/headers";
import { env } from "@/env";
import { storeAddress, storeHoursLines } from "@/lib/stores";
import { heldOrderView } from "@/modules/checkout/order-access";
import { checkoutDates, windowsFor } from "@/modules/checkout/rules";
import { ORDER_COOKIE } from "@/modules/checkout/service";
import { activeOutlets } from "@/modules/outlets/read";
import { CheckoutForm, type DayChoice } from "./CheckoutForm";

/**
 * Checkout. The days and windows come from the server (Singapore days, the same rules placeOrder checks): delivery's
 * own, and each open outlet's for collection, from its opening hours. The shopper's own order, if it is still on hold
 * (after Back from HitPay, or a reload), comes back too: the hold panel opens again for it instead of a second order
 * colliding with the first.
 */
export default async function CheckoutPage() {
  const now = new Date();
  // An open outlet with no day to offer (no opening hours, review M3) isn't a choice: the shopper would be stuck.
  const outlets = (await activeOutlets()).filter((o) => checkoutDates(now, "COLLECTION", o.hours).length > 0);
  const collection = Object.fromEntries(
    outlets.map((o) => [
      o.id,
      checkoutDates(now, "COLLECTION", o.hours).map((d): DayChoice => ({ ...d, windows: windowsFor("COLLECTION", d.value, now, o.hours) })),
    ]),
  );
  const delivery = checkoutDates(now, "DELIVERY").map((d): DayChoice => ({ ...d, windows: windowsFor("DELIVERY", d.value, now) }));
  const held = await heldOrderView((await cookies()).get(ORDER_COOKIE)?.value);
  return (
    <CheckoutForm
      days={{ COLLECTION: collection, DELIVERY: delivery }}
      outlets={outlets.map((o) => ({ id: o.id, name: o.name, address: storeAddress(o), hours: storeHoursLines(o).join(". ") }))}
      holdSeconds={env.HOLD_MINUTES * 60}
      held={held}
    />
  );
}
