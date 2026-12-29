# Pre-order equipment: design (29 Dec 2026)

Status: requirements agreed with the developer for the owner (29 Dec conversation); the developer asked to build it without a separate approval round.

## Why

Some equipment is too big to keep in the shops (large tanks, cabinets, chillers, big pumps). The owner wants to list it so customers can order one; the shop then orders it from its supplier and hands it over when it arrives. "Pre-order" here means "ordered in for you", not "back in stock soon".

## What the owner asked for

- A product can be marked **pre-order**, with its own expected wait shown to shoppers ("usually 2–3 weeks").
- No stock count and no limit: as long as the supplier has it, it can be ordered.
- Paid **in full** at checkout through HitPay, like any other item.
- Delivery and collection from either outlet; the delivery fee is the usual one, worked out once on the whole order (S$15, free from S$200), and charged once.
- **The whole order goes together**: in-stock items and livestock in the same order are set aside in the shop and go out with the pre-order item. (Livestock in such an order waits in the shop; the owner chose this over keeping them apart.)
- No date or time is picked at checkout for an order with a pre-order item: "We'll contact you to arrange delivery (or collection) when it arrives."
- In the admin these orders wait in their own place, as **Waiting**; staff mark them **Arrived**, the customer is emailed to arrange the day, then the order goes through the usual steps. The supplier order itself stays outside the system.
- Customers can't cancel a pre-order once paid; the item page and checkout say so before Pay, and so do the shop's terms. The shop can still cancel and refund (the Owner's existing Cancel and Record refund) if the supplier can't supply.

Non-goals: deposits, pre-orders for corals or unique pieces, a partial hand-over (in-stock items first), tracking the supplier order, a "notify me when back" list.

## Approaches considered

1. **A flag on the product, stock skipped for its lines, and a "waiting for the pre-order item" state on the order** (chosen). Small schema change; the checkout, payment and return paths each leave pre-order lines out of stock handling; the order keeps one fulfilment path.
2. A pre-order as a separate order type with its own checkout. Clearer separation, but a second checkout, a second set of emails and reports, and it can't put in-stock items in the same order, which the owner wants.
3. Fake stock (a large on-hand number on the pre-order size). No code in checkout, but it lies in every stock report and valuation, and nothing tells staff to wait for the item.

## Design

**Data** (one migration):
- `Product.preOrder` (boolean, default false) and `Product.preOrderWait` (text, up to 60 characters). A database check allows `preOrder` only on a counted (`QUANTITY`), non-livestock product, and needs a wait text when it is on.
- `OrderItem.preOrder` (boolean): the line was a pre-order when it was placed (a snapshot, like the price).
- `Order.hasPreOrder` (boolean) and `Order.preOrderArrivedAt` (timestamp). Waiting = `hasPreOrder` and no `preOrderArrivedAt`.

**Admin, product editor:** in Fulfilment, a **Pre-order** switch ("Ordered in for each customer; no stock is kept") and **Expected wait** (required when on). Only offered for products that aren't livestock or unique pieces. Saving it is audited like any product change. Stock screens leave the product alone (it can still have stock rows, which checkout ignores).

**Shop:** a pre-order product is never "sold out": its sizes read "Pre-order · usually 2–3 weeks" where stock would show, the add button is available, and the item page says "Ordered in for you. Pre-orders can't be cancelled once paid." The bag caps a pre-order size at its normal 99 per size and says "This order will be ready when the pre-order item arrives (usually 2–3 weeks)."

**Checkout:** pre-order lines are priced as usual and never touch stock (no planning, no hold). An order with any pre-order line skips the date and time step (the request needs none, and none is stored); collection still asks "Collect from". The delivery fee and member discount work as today. A line under Pay repeats "Pre-orders can't be cancelled once paid."

**Payment (webhook):** the sale takes stock only for the lines that hold it; pre-order lines are left out of the "every size has its held units" check and of a late payment's fresh stock plan.

**Cancel, refund, launch clear:** pre-order lines have no stock to put back; the return paths skip them.

**Orders admin:**
- A **Pre-orders** tab lists paid, open orders still waiting; **To fulfil** and the Today tabs leave them out until they arrive.
- The order page shows "Waiting for the pre-order item (usually 2–3 weeks)" and **Mark arrived** (`orders.fulfil`). Advance is not offered while waiting.
- Mark arrived records the time, a history row and an audit row, and emails the customer ("Your order has arrived; reply to this email or call us to arrange delivery/collection"), unless "Don't email the customer" is ticked, as with Advance.
- **Set the day** (date and an optional time) on an arrived pre-order order, so it shows in the Today tabs and on the packing slip.

**Emails and pages:** the order confirmation (page and email) and lookup say "We'll contact you to arrange the day when it arrives" in place of a date. Order pages and the packing slip mark pre-order lines.

**Terms:** the terms and returns drafts gain "Pre-ordered items are ordered in for you and can't be cancelled once paid. If the supplier can't supply, we refund you in full." (`src/modules/policies/content.ts`, `docs/policies-draft.md`).

## Left to the builder

Copy wording within the rules above, the tab's position, exact component structure, and test coverage (unit for the rules, integration for checkout/payment/cancel, journeys for the editor, the shop and checkout).
