# Owner controls: delete what isn't needed, and the store details in the admin

**Date:** 10 Dec 2026. **Asked by:** the developer, on launch night ("the owner should have full CRUD for the things he can see"; "build all").
**Status:** approved in conversation (the developer chose "build all" after the rules below were set out).

## Why

The admin lets the Owner add and edit nearly everything but remove almost nothing (products archive, categories hide), so test items and empty categories stay on screen for good. And the shop's own details (phone, email, legal name, delivery days, the delivery fee, the policy blanks) live in code (`src/config/placeholders.ts`), so every change needs the developer and a new image. The Owner should run the shop's details and clean up the catalogue alone.

## Goals

1. **Delete** where nothing depends on the thing; **archive or hide** where something does, with the reason shown.
2. **Settings → Store details**: the Owner edits the shop's details in the admin; the shop, checkout, emails and policy pages use them at once.

## Non-goals and anti-goals

- No delete for orders, payments, customers (Anonymise stays the way), the audit log, outlets, members (End now and Remove details stay), staff accounts (Disable stays).
- Never a hard delete of anything an order, a payment or a hold points at: past orders, receipts and the Sales reports must read the same after any delete.
- A coral ID is never reused, even after its coral is deleted (the per-code counter never goes back).
- No new top-level groups and no deleting the four groups (Corals, Marine life, Equipment, Additives): the shop's menu, coral IDs and the Fish/Invertebrates sections depend on them.
- Keys (HitPay, Resend, R2) stay in the server's settings file; never in Store details.
- The policy pages' full wording stays in code; only the blanks (Q18 to Q23) are editable.
- No new paid service, no new dependency.

## Part 1. Delete, archive, hide

**Who:** a new permission `catalog.delete`, Owner and Developer only (Staff keep archive and hide through their existing switches). Every delete asks for confirmation naming what goes, runs in one transaction, re-checks the rule inside it under the same locks the writers use (ADR 0006 order), writes one `AuditLog` row with what was removed (`before`), and only then removes photo files from storage (after commit; a failed file removal is logged, never undoes the delete).

| Thing | Delete when | Otherwise |
|---|---|---|
| Product (counted, any status) | none of its sizes or the product is on any `OrderItem` and none of its stock is held (`reserved = 0` everywhere) | Archive (as today); the Delete button is replaced by a line: "In N orders, so it can only be archived." |
| Size of a product | not on any `OrderItem`, nothing held | Archive the size (as today) |
| Coral or unique piece (`Specimen`) | not on any `OrderItem`, not `RESERVED`, no `reservedOrderId`, not sold in store, not marked lost (the Livestock report counts those from the coral) | Its statuses (as today) |
| Species (the product a coral belongs to) | no corals left under it and not on any `OrderItem` | Message: "Delete or move its N corals first." |
| Brand | no product uses it | Message: "Used by N products." |
| Category (any level, incl. coral categories) | no sub-categories, no products, no species, no corals in it | Message: "Move or delete its N items first." Hide (as today) still works. A coral category whose code a coral has used can still be deleted once empty; its code stays in the counter table, so it can't be reused for a different category. |
| The four groups | never | **Rename** and **Hide** (hidden: left out of the shop's menus and listings, like any hidden category) |

Deleting a product or species removes its sizes, its stock rows at every outlet (`InventoryItem`), their movement history (`InventoryMovement`), its photos (`ProductImage` rows and files) and its holds-free cart lines. The audit row keeps the product's name, SKUs, stock per outlet and photo count. Deleting a coral removes its photos and movements; its ID stays used.

**Where the buttons are:** product editor (Delete, in a "Danger" section at the bottom), the Products list (bulk Delete beside the existing bulk actions, deleting the ones allowed and reporting the rest), the Inventory row's product (via the editor), the coral page in the admin, Species, Brands, and each Categories row (a bin icon beside the eye). The four groups get Rename and the eye.

**Tonight's case:** "Test Payment" is on test orders until the launch clear removes them; after the switch it deletes.

## Part 2. Settings → Store details

**Stored** in `Setting` under the key `store` (one JSON row, like Notifications), validated with zod on save. Missing or blank fields fall back to today's code values (`src/config/placeholders.ts` stays as the defaults), so an empty database shows exactly what the shop shows now.

**Fields:**

- Shop: phone, email, WhatsApp number (blank hides it), social links (up to 5, label + `https://` URL), legal name.
- Delivery: delivery days text (e.g. "Tuesdays and Fridays"), delivery time slots (1 to 6, "12:00 – 16:00" form), delivery fee and free-from amount (dollars in the form, integer cents stored; fee 0 to S$200, free-from 0 to S$5,000; 0 free-from means never free).
- Policy blanks: collection hold, livestock report window, livestock remedy, returns days, record keeping (orders, emails, staff records), Data Protection Officer.

A blank text field shows "to be confirmed" exactly as today, so placeholders stay identifiable.

**Who:** read and save with `settings.manage` (Owner, Developer). The page replaces the read-only store facts on Settings. Each save writes one `AuditLog` row with before and after.

**How the shop reads it:** one server-only read `getStoreDetails()` with a short cache (5 seconds, like outlets), used by every place that imports `store`, `fulfilment` or `policyDrafts` today: footer, facts grid, buy box, product and coral pages, home and today strip, checkout form and rules, server pricing (`fees.ts`: the fee is read inside the order's transaction so the price charged is the price shown at Pay), confirmation, packing slip, SEO/JSON-LD, email templates (read when the worker renders), policy pages, the notification fallback address. Client components get the values as props from their server parent. The error pages that can't reach the database (`global-error.tsx`, `ErrorScreen` where used outside a request) keep the code defaults.

**Livestock terms version:** the checkout already records a hash of the livestock summary and the guarantee page as the order's terms version; both texts now include the stored blanks, so a change to a blank is a new version automatically. The text shown at checkout and the text hashed at Pay must come from the same read.

**Delivery fee change mid-checkout:** an order is priced at Pay on the server with the fee read then; if it differs from what the page showed, the existing "price changed" path applies (the shopper sees the new total before paying).

## Left to the builder

File layout inside the existing modules, component structure, exact copy beyond what is quoted here (plain, concrete, in the admin's existing voice), and test names. Follow the project rules in `CLAUDE.md` (permissions on every page and action, audit, integer cents, no secrets in client code, Deep sea look).

## Calls I made (the developer can overrule)

1. Delete is Owner and Developer only, as a new `catalog.delete` permission, not a Staff switch.
2. A product ever ordered can never be deleted, only archived.
3. The four groups: rename and hide only.
4. Policy wording stays in code; only the blanks are editable.
5. Store details fall back to today's code values, field by field.
