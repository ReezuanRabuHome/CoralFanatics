# Memberships: member codes for discounts at checkout

**Status:** design from the developer's answers of 8 Dec 2026, for approval before building. Mockups: the memberships page shown on 8 Dec.

## Why

The owner has a few customers with memberships. A membership gives that customer a discount on purchases for a year. When someone signs up, the owner tells them a code; the member types it at checkout to get their discount. Today the website has no way to give it: checkout is guest only and every order's discount amount is zero.

## What the developer decided

- A membership is **only a discount on purchases**. No points, no perks, no paid sign-up online.
- It lasts **a year** and is renewed.
- **The owner gives each member a code** when they sign up. The member types it at checkout. The code alone gives the discount: it is not checked against the checkout email or name.
- **Only the admin keeps the member's details:** full name, email, phone, start and end dates.
- **Each member has their own rate.** Staff and the Owner set it (the Owner can switch this off for Staff).
- **The Owner chooses what each membership covers.**
- **The risk is accepted:** a member could pass their code to a friend. Each order keeps the code it used, and the Members list shows every order per member, so misuse is easy to spot and the owner can change or end that code.

## Approaches considered

1. **A personal code per member, typed at checkout (chosen).** What the owner already does in the shop; free; easy to read out.
2. A personal code checked against the member's email. Stops passing the code on, but the developer wants the code alone to work.
3. Recognising members by email and full name, with no code. Dropped: not how the owner runs memberships.

## Goals

- At checkout, a valid code takes the member's discount off the items it covers, and HitPay is asked for the discounted total.
- Staff and the Owner can add, renew, change and end memberships in the admin; the Owner decides what each covers.
- Orders, emails, the packing slip, the Sales report and its export show the discount.

## Non-goals

- Shopper accounts or sign-in.
- Selling or paying for memberships online.
- Discount codes for everyone, sales, or stacking discounts. If promotions come later they reuse the same field and the order's discount fields; only one code per order.
- In-shop (till) discounts: staff look the member up under Members.

## Anti-goals

- The checkout never shows the member's name, email or phone: whoever has the code sees only the discount.
- The price is never worked out in the browser: the server prices every order.
- No change for shoppers without a code beyond one optional field.

## How it works

### The code

- Chosen by the person adding the member (the form suggests one from the name, e.g. `TAN88`). 4 to 20 letters and numbers, no spaces; stored and compared in capitals, so `tan88` works. Unique across all memberships, including ended ones, so an old code never starts working for someone else.
- The code can be changed (for example if it was passed around); the old code stops working at once. The audit log keeps both.

### The discount

- The rate is a whole percentage, 1 to 50, set per membership.
- It applies to the **item lines** the membership covers, never to delivery.
- **Covers:** "Everything", or a chosen set of the shop's top-level sections (Corals, Marine life, Equipment, Additives, read from the category tree by id, not hard-coded). Each item counts under its category's top-level section.
- Discount = rate × the covered lines' total, rounded half up to the cent, as one amount for the order.
- **Free delivery** is judged on the items' total before the member discount, so a member never loses free delivery because of their discount. *(Builder's call; cost if wrong: one line in `fees.ts`.)*
- Total = items − member discount + delivery. HitPay is asked for this total; the webhook check is unchanged.

### At checkout

- A **Member code** field with an **Apply** button in the order summary (bag drawer is unchanged; the field is on the checkout page).
- Valid and active on the day (Singapore time): "Member code applied: 10% off items" (or "10% off equipment and additives"), the discount line, and a **Remove** link. If some items aren't covered, the summary says which.
- Unknown code: "We don't recognise this code. Check it, or ask us in the shop." Ended or not started: "This membership has ended. Ask us in the shop to renew it." (or "starts on …").
- Code checks are rate-limited per IP, with their own bucket at the order lookup's limits, so codes can't be guessed.
- Applying is a preview. Placing the order checks the code and prices it again on the server inside the order's transaction; the Held-for-you panel already shows the real total before HitPay opens.

### On the order

- The order stores the discount amount (`discountCents`, already there) and a snapshot: the membership, the code, the rate and what it covered. Later changes never alter an old order.
- The admin order page shows "Member discount, code TAN88 (10%) −S$16.30" and links to the member. The shopper's confirmation page, emails and the packing slip show "Member discount (10%)".
- One order-level amount, not spread across lines. GST, if the shop registers, is on the total paid, as today. Refunds are the amount the Owner records, as today.

### Admin: Customers › Members

- A **Members** tab under Customers: name, email, phone, code, rate, covers, start, end, status (Active, Ending soon, Ended), orders with the code, amount saved. Filters and Excel export like the other admin tables.
- **Add member:** full name, email, phone, code, rate, start (today by default), end (a year less a day by default), staff note. Covers is "Everything" unless the Owner chooses. Members are separate from online customers (a member may never have ordered online).
- **Renew:** extends the same membership's end by a year from the current end (or from today if it has ended). "Orders" and "saved" count its whole life.
- **End now** with a reason; **Change code**.
- **Permissions:** a new permission `members.manage` for add, edit (rate, details, code), renew and end. The Owner has it; Staff have it by default and the Owner can switch it off in Settings › Staff permissions. **Choosing what a membership covers is Owner only.** Anyone with the customers view permission sees the list. Every change writes an `AuditLog` row.
- **Overview › Needs attention:** "2 memberships end in the next 14 days", linking to the list. *(Builder's call: the shop is reminded, the member is not emailed.)*

### Reports

- The Sales report's existing Discounts row fills in; add "Orders with a member code" with a count. The export carries each order's discount and code.

### Privacy

- Member details are personal data. The Owner can **Remove details** from an ended membership (clears name, email, phone and note, keeps the code retired, the rate and the order history), for PDPA requests. The Owner's PDPA customer export includes a membership whose email matches.

## Constraints

- CLAUDE.md rules: money in integer cents, server prices, admin pages call `requirePermission`, actions call `requireActor` then a service that re-checks and audits, no secrets or member details in the browser, Deep sea design.
- Schema change with a migration; tests on the `_test` database only.
- Journeys: checkout with a valid code, an unknown code, an ended code, a code whose coverage leaves an item out; the admin Members tab (add, change code, renew, end, Staff refused coverage).

## Left to the builder

Table and field names, the code check call (server action or route), how coverage is stored, wording within the rules above, and where the Members tab's link sits.
