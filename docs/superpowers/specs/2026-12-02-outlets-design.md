# Outlets, stock per outlet, and the delivery fee

**Status:** agreed with the developer on 2 Dec 2026 (answers recorded below). It replaces the open question Q17 ("which store handles collections").

## Why

The shop has two outlets: Changi Road (Hexacube) and Yishun. Items sit physically at one or the other. Staff need to record where each item is. Shoppers need to see it and filter by it, and to choose where to collect. The shop may open or close outlets later.

## Decisions (from the developer, 2 Dec)

1. **Outlets are data, managed in the admin**, not fixed in code. An outlet has a name, address lines, postal code, opening hours by day, a sort order and an active flag. Owners can add, edit and close outlets. A closed outlet stays in history, takes no new stock or collections, and is hidden from shoppers. An outlet that still holds stock or corals can't be closed; staff move the items first.
2. **Corals and unique fish/inverts sit at exactly one outlet.** Staff set the outlet on create and can move a piece. Every move writes history and audit.
3. **Counted products keep a stock count per outlet.** Each size has one stock row per outlet. Receive, count, adjust, the movement history, low-stock alerts and the stock exports all work per outlet, and the product shows the total across outlets.
4. **Shoppers see where things are.** Each coral shows "At Changi Road" or "At Yishun". Products show which outlets have stock ("In stock at Changi Road, Yishun"). Every listing and search page has an outlet filter.
5. **Collection.** At checkout the shopper picks the outlet to collect from (any active outlet). Collection windows come from that outlet's opening hours, so Yishun offers nothing after 7pm and nothing on Sundays. If some items are at another outlet, the order still goes through. Stock is held where it is, and the order page and packing slip tell staff what to move ("Move CF-SPS-0142 from Yishun to Changi Road"). Delivery orders also name which outlet each line comes from.
6. **Delivery fee.** S$15, or free when the items total S$200.00 or more. The total is the item subtotal before the fee, and S$200.00 exactly is free. The checkout shows "Free delivery from S$200" and how much more is needed. The rule is server-side and lives in configuration.

## What stays the same

Holds, the never-sell-twice rule, the webhook and the ADR 0006 lock order still apply. Stock rows are now per (size, outlet), still locked in ascending id. Prices stay per item, not per outlet.

## Migration

Existing data moves to the first outlet. A migration creates the two outlets from the confirmed facts, then assigns every coral and every stock row to Changi Road (Hexacube). Staff then move what is at Yishun.

## Open, for the owner

- ~~Whether Staff may add or close outlets.~~ **Answered 3 Dec: Owner only.** Staff can move items between outlets.
