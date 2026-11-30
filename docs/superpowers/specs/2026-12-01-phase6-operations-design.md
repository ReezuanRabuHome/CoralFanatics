# Phase 6: Operations — orders, customers, emails, reports, overview, settings

**Status:** written 1 Dec 2026 while the developer was asleep ("continue … without having to ask me"). The screens follow the approved Deliverable 6 (§2 Overview, §6 Orders, §7 Customers, §8 Reports, §9 Settings, §10 Roles). Anything I decided beyond it is marked *(my call)* and listed in `docs/design-issues-for-review.md`.

**Roadmap:** Deliverable 10, Phase 6. Inventory adjustments, receiving, the movement ledger, low stock and "Mark sold in store" were built in Phase 3, so they aren't repeated here.

## Why

Once orders arrive (Phase 5), the shop has to prepare, hand over and deliver them, talk to customers, and see how the business is doing. The admin's Orders, Customers, Reports, Overview and Settings screens are still prototypes reading sample data. Phase 6 makes them real.

## Goals

1. **Orders list.** The saved tabs are To fulfil (default), Today's collections, Today's deliveries, Awaiting payment, Needs review and All. The list uses the shared Excel-style table, with column filters, sorting, chips and Export to Excel.
2. **Order detail:**
   - items, customer, fulfilment and payment, a timeline from `OrderStatusHistory`, and internal notes;
   - **Advance**, which offers only the next valid step;
   - Cancel and Record refund (Owner);
   - Print packing slip;
   - Resolve "Needs review".
3. **The fulfilment state machine** (Deliverable 6 §6):
   - Collection: Unfulfilled → Preparing → Ready for collection → Collected.
   - Delivery: Unfulfilled → Preparing → Out for delivery → Delivered.
   - Any step → Cancelled. Only the Owner can cancel after payment, and is then prompted to record the refund.
   - Each step is a conditional update with a history row and an audit row.
4. **Customer emails** "Ready for collection" and "Out for delivery" are sent automatically when staff advance the order, through the Phase 5 outbox. The Advance dialog has a "Don't email the customer" option, unticked by default.
5. **Customers:**
   - the list (name, email, phone, orders, total spent, last order, marketing consent) with export;
   - the detail page: contact details, addresses, orders and notes;
   - PDPA tools (Owner): **Export data** (a JSON download of everything held about the customer) and **Anonymise**, which keeps the order money and removes the personal data, irreversibly, after the Owner types the customer's email to confirm.
6. **Reports** (Owner and Developer; `reports.view`):
   - Sales: revenue by day, week or month, order count and average order value, over a date range;
   - sales by category: corals, fish, inverts, equipment, additives;
   - Livestock: listed vs sold, average days to sell, losses;
   - inventory valuation at cost (sizes with a cost price only);
   - payments reconciliation: paid orders with HitPay references, fees and refunds.

   Every report exports to Excel.
7. **Overview** with real data:
   - **"Needs attention":** today's collections and deliveries to prepare, needs review, awaiting payment past 10 minutes, low stock, published items without photos;
   - **Revenue cards:** today, 7 days and 30 days, only for those with `dashboard.revenue`.
   - Sample data leaves the admin entirely, and `src/data/sample.ts` is deleted once nothing imports it.
8. **Settings** (Deliverable 6 §9), in Phase 6:
   - Staff permissions: the Owner's toggles for publish, change prices and view revenue, already enforced by `can()`;
   - Notifications: the recipients of new-order emails;
   - Payments: HitPay mode (sandbox or live, from the API base) and whether the key and salt are set (✓ or "not set"), never the values; the last webhook received, and the last invalid one;
   - Audit log: a filterable table with export;
   - System: version, database health and the outbox backlog (backups come in Phase 7).

## Non-goals

- Editing store details, homepage, fulfilment rules or policies in Settings. *(My call)* These are still unconfirmed placeholders (`src/config/placeholders.ts`, `docs/planning/placeholders.md`). Settings shows them read-only, marked "to be confirmed". Making them editable belongs with the owner's real content (Phase 8), so the "one home for unconfirmed facts" rule stays.
- Refunds through HitPay's API. In v1 refunds are made in the HitPay dashboard and recorded here (Deliverable 6).
- Customer accounts and marketing emails.

## Decisions (my calls)

1. **What cancelling does to stock.**
   - **Unpaid order:** its hold is released, exactly as the expiry worker does.
   - **Paid order** (Owner):
     - corals go back to AVAILABLE, the sale fields are cleared and a REVERSAL movement is written;
     - counted stock comes back with `onHand += q` and a RETURN movement;
     - but a coral that staff mark as not returnable (died or was handed over) goes to UNAVAILABLE / LOST instead. The cancel dialog asks this per coral.
2. **Recording a refund** (Owner): amount (≤ paid − already refunded), method note and HitPay reference. Payment status becomes REFUNDED or PARTIALLY_REFUNDED, with history and audit rows. It never changes stock on its own; cancelling does.
3. **Resolving Needs review:** the Owner picks "Refunded in HitPay" (records the refund and cancels) or "Fulfil anyway" (clears the flag with a note). Either way it is audited.
4. **The packing slip** is a print-styled page `/admin/orders/<number>/packing-slip`, holding:
   - the shop name, order number and date;
   - the customer's name and phone, and the method with the date or address;
   - the items with IDs and quantities, and a tick box per line;
   - no prices.

   It is printed from the browser.
5. **Today** means the Singapore day. "Today's collections" are COLLECTION orders scheduled today that are not yet collected or cancelled; the same applies to deliveries.
6. **Customer totals** count paid orders only (PAID or PARTIALLY_REFUNDED, minus refunds).
7. **Anonymising:**
   - Name → "Anonymised customer", email → `anon-<id>@invalid`, phone, addresses and notes are cleared, and `anonymisedAt` is set.
   - The same personal fields are removed from that customer's orders (contact, delivery fields, customer note). The money, items and history stay.
   - An audit row records who did it and when, without the old values.
8. **The Overview** keeps the approved prototype layout, with the cards and lists filled from the database. A card with nothing to show says so plainly ("Nothing to prepare today.").
9. **Permissions** follow Deliverable 6 §10:
   - Staff view orders and advance fulfilment;
   - only the Owner cancels paid orders, records refunds, uses the PDPA tools and edits Staff permissions;
   - Reports need `reports.view` (Owner and Developer).

   New permission names are added to `permissions.ts` only where needed: `orders.cancelPaid`, `orders.refund`, `customers.pdpa`. Each one gets permission matrix tests.

## Tests

- **Unit:** fulfilment transitions; the cancel-paid rules; report date bucketing (Singapore days, weeks starting Monday); the anonymise field list.
- **Integration:**
  - advance writes history, audit and the email;
  - Staff can't cancel a paid order or record a refund;
  - cancelling a paid order returns the stock with movements;
  - a refund can't exceed what was paid;
  - Needs review resolution;
  - PDPA export contains everything and nothing of other customers;
  - anonymise removes personal data and keeps the money;
  - report numbers on a fixed data set;
  - every export matches its list.
- **Journeys:**
  - Staff prepare and hand over a collection order on iPad, and the customer email is queued;
  - a delivery order goes out and is delivered;
  - the Owner cancels a paid order and records the refund;
  - the packing slip prints;
  - the Owner anonymises a customer;
  - the reports load and export;
  - the Overview shows Needs attention;
  - Settings: the Owner turns off Staff publishing, and Staff then can't publish;
  - phone layouts have no sideways scroll.
