# Memberships: member prices by email and full name

**Status:** design from the developer's answers of 8 Dec 2026, for approval before building. Mockups: the memberships page shown on 8 Dec (the first version used a code; this design drops it).

## Why

The owner has a few customers with memberships. A membership gives that customer a discount on purchases for a year. Today the website has no way to give it: checkout is guest only and every order's discount amount is zero. Members should get their price online without the owner adjusting orders by hand.

## What the developer decided

- A membership is **only a discount on purchases**. No points, no perks, no paid sign-up online.
- It lasts **a year** and is renewed.
- A member is recognised by **the email and full name they type at checkout**. There is no code to type.
- **Each member has their own rate.**
- **The Owner chooses what each membership covers** (for example only equipment and additives).
- **The risk is accepted** (option 1 of the three offered): anyone who knows a member's email and full name could get the member price. The Members list shows every order that used each membership, so misuse is easy to spot. An emailed 6-digit check (option 2) or a personal code (option 3) can be added later if it is misused.

## Approaches considered

1. **Email and full name, no other check (chosen).** Simplest for members and free. Risk as above.
2. Email and full name, then a 6-digit number emailed to the member before paying. Safe, but one more step on every member order.
3. A personal code checked against the email. Safe, but the owner did not want codes.

## Goals

- At checkout, once the email and full name match an active membership, the order summary shows the member discount and the total HitPay is asked for includes it.
- Staff and the Owner can add, renew and end memberships in the admin; the Owner decides what each covers.
- Orders, emails, the packing slip, the Sales report and its export show the discount.

## Non-goals

- Shopper accounts or sign-in.
- Selling or paying for memberships online (the owner takes the fee in the shop, if any).
- Discount codes for everyone, sales, or stacking discounts. If promotions come later they reuse the order's discount fields; a member price and a promotion never stack.
- In-shop (point of sale) discounts: the shop has no till system here; staff look the member up under Members.

## Anti-goals

- A shopper is never told whether an email belongs to a member unless they also typed the matching full name.
- The price is never worked out in the browser: the server prices every order (CLAUDE.md "Prices are server-authoritative").
- No surprise for a shopper who is not a member: their checkout looks exactly as today.

## How it works

### Matching

- The checkout email is compared as stored for customers today (lower-cased, trimmed). The full name is compared ignoring letter case, leading and trailing spaces and repeated spaces inside ("daniel  tan" matches "Daniel Tan"). Word order and spelling must match.
- A membership matches only while it is **active** on the day the order is placed, in Singapore time: started on or before that day, ends on or after it, not ended early.
- One active membership per customer at a time.
- If the email matches but the name does not, nothing is shown: the shopper simply pays the normal price.

### The discount

- The rate is a whole percentage, 1 to 50, set per membership.
- It applies to the **item lines** the membership covers, never to delivery.
- **Covers:** "Everything", or a chosen set of the shop's top-level sections (Corals, Marine life, Equipment, Additives, read from the category tree, not hard-coded). Lines are matched by their product's or coral's section.
- Discount = rate × the covered lines' total, rounded half up to the cent, as one amount for the order (shown as one line "Member discount (10%)").
- **Free delivery** is judged on the items' total before the member discount, so a member never loses free delivery because of their discount. *(Builder's call, marked: cost if wrong is one line in `fees.ts`.)*
- Total = items − member discount + delivery. HitPay is asked for this total; the webhook check is unchanged.

### At checkout

- The details step already asks for email and name. When both are filled (on leaving either field), the browser asks the server for a member preview; the summary then shows "Member price for Daniel Tan: 10% off items" (or "10% off equipment and additives") and the discount line. If items are not covered, the summary says which were left out.
- The preview is only a display. Placing the order prices it again on the server with the same rule, inside the order's transaction.
- The preview is rate-limited per IP like the order lookup, so it can't be used to test lists of emails and names quickly.
- If the membership ends or changes between preview and placing, the order uses what is true when it is placed.

### On the order

- The order stores the discount amount (`discountCents`, already there), and a snapshot: which membership, the rate and what it covered. Later changes to the membership never change an old order.
- The admin order page, the shopper's confirmation page and emails, and the packing slip show "Member discount (10%) −S$16.30". The admin order page also links to the member.
- Refunds work on what was paid, as today.

### Admin: Customers › Members

- A **Members** tab under Customers: name, email, rate, covers, start, end, status (Active, Ending soon, Ended), orders with the member price, amount saved. Filters and Excel export like the other admin tables.
- **Add member:** pick an existing customer or enter full name and email (creates the customer record if new). Rate, start date (today by default), end date (a year less a day by default), staff note. Covers is "Everything" unless the Owner chooses.
- **Renew:** extends the end by a year from the current end (or from today, if it has ended).
- **End now:** ends it today, with a reason.
- **Permissions:** a new permission `members.manage` for add, rate, renew and end; the Owner has it, Staff have it by default and the Owner can switch it off for Staff in Settings › Staff permissions (like publishing). **Choosing what a membership covers is Owner only.** Every change writes an `AuditLog` row. Staff without the permission can still see the list, so they can tell a customer in the shop.
- The member's page shows their orders that used the member price.
- **Overview › Needs attention:** "2 memberships end in the next 14 days" linking to the list. *(Builder's call: the shop is reminded, the member is not emailed.)*

### Reports

- The Sales report's existing Discounts row fills in from orders; add "Orders at member price" with a count. The export carries each order's member discount.

### Privacy

- Anonymising a customer ends their membership and removes the name and email as today; the order snapshots keep only the rate and coverage. The Owner's PDPA export includes the membership.

## Calls made after the builder check (each the builder's call unless the developer says otherwise)

- **One order-level amount.** The discount is one amount on the order (`discountCents`), not spread across lines. GST, if the shop registers, is worked out on the total paid, as today. A partial refund is the amount the Owner records, as today; the order page shows the discount beside the lines so the Owner can work out a fair refund.
- **Corals:** covered when the membership covers Corals, like any other item. No per-item opt-out for now (there are no sale prices today).
- **Where the name lives:** the membership stores its own full name and email (the match keys), linked to the customer record. A guest checkout with a different name never changes the membership. One active membership per email at a time, checked in the service inside a transaction.
- **Renew** extends the same membership's end date; the audit log keeps each renewal. "Orders" and "saved" on the list are over the membership's whole life.
- **Anonymise** ends the membership and clears its name and email too.
- **Preview and placing disagree:** the order is priced when placed, and the Held-for-you panel already shows the real total before HitPay opens. No extra step.
- **Preview rate limit:** its own bucket with the same limits as the order lookup. A non-match and a non-member get the same response.
- **Who sees Members:** anyone with the customers view permission sees the full list; `members.manage` is needed to change anything.
- **Sections:** each item has one top-level section (the root of its category). Coverage stores section ids, so a renamed section stays covered; a removed section drops out.

## Constraints

- CLAUDE.md rules: money in integer cents, server prices, admin pages call `requirePermission`, actions call `requireActor` then a service that re-checks and audits, no secrets in the browser, Deep sea design (gold only for buttons in these screens).
- Schema change with a migration; tests on the `_test` database only.
- Journeys: checkout with a matching member, with a non-matching name, with coverage that excludes a line; the admin Members tab (add, renew, end, Staff refused coverage).

## Left to the builder

Table and field names, the exact preview call (server action or route), how coverage is stored, wording of messages within the rules above, and where the Members tab's link sits in the admin menu.
