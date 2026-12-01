# Design questions for the developer and the owner

Collected while the developer was asleep (night of 30 Nov – 1 Dec 2026). Nothing here blocks the build. Each item says what was built, so it can be changed after review. The newest items are at the bottom of each section.

## Admin

1. **Taller filter headers.** The column headers on the Livestock table are a little taller now that their menu buttons meet the 44 px tap size (better on iPad, slightly less compact on desktop).
2. **Category control.** The Livestock page has a "Category" button beside the search, plus a Category column filter in the table. Both do the same thing, and the button works in board view too.

3. **Product editor: sizes are stacked blocks, not a table,** so they read the same on phone and iPad. The owner may prefer a compact table on desktop.
4. **Representative photo on a new product.** It can only be ticked after the first save, when the photos get their IDs. The hint reads: "You can mark photos as representative after saving."
5. **Price note for Staff.** On a published product, Staff without the price permission see "Ask the Owner to change prices." in place of "Add size", shown once.
6. **Prototype pill on phones.** The global "Prototype · sample data" pill (bottom right) overlaps the end of the sticky bulk bar on the Products list on a phone. It ignores taps but hides part of "Clear selection". Should it move, or be hidden on admin pages that use real data?
7. **Coral species in Products.** They appear in the Products list with type "Unique", and bulk publish and archive skip them with a note. Should corals be hidden from Products by default?
8. **Overview low-stock line.** It says "N low-stock sizes" (counting Low and Out sizes) and links to the stock table filtered to Low and Out. The plan said "products"; the owner may prefer product counts.
9. **Stock words.** Stock states read "In stock", "Low" and "Out", matching the filter chips, rather than "OK".
10. **Phone history filters.** On a phone, the history's Filters panel has a Sort select with only "Newest first".
11. **History on iPad portrait.** The table folds "By" under the type and the note under the reference to fit. The Excel file has every column.
12. **Dialog close button.** Every dialog's close button grew from 32 px to 44 px, to meet the tap size.
13. **Livestock category filter.** It now has "Corals" and "Marine life" as group rows, so everything moved one indent level. The owner may prefer the old flat list with a Marine life heading.
14. **Species form categories.** Fish and Invertebrates options without an ID code show as disabled "(give it an ID code first)". The owner may prefer them hidden.
15. **iPad stock table.** SKUs wrap mid-word ("ocellaris-clow / nfish-oc-m") and Adjust/History stack on two lines. Would a card layout on iPad portrait be better, or a sideways-scrolling table with a fixed first column?
16. **Phone products list.** The table scrolls sideways inside its box, and the status tabs (Archived, All) run off the edge. It works, but should the phone list be cards like the stock table?
17. **Phone Categories.** Sub-category counts wrap onto three lines ("1 / product") because the arrows and Rename sit beside them. Should the buttons go on their own row?
18. **"New piece" heading.** The new-coral screen says "New piece" when the chosen species is a fish or invert. The page title and the header button still say "New coral".
19. **More sheet on iPad and phone.** Below 1024 px the bottom tabs are Overview, Orders, Livestock and More. More opens a centred box listing every other page (Species, Categories, Products, Brands, Inventory and so on) with its icon, plus "View store". The owner may prefer a sheet that slides up from the bottom, or a different choice of the three tabs that stay in view.
20. **Archived sizes in Inventory.** An archived size (or a size of an archived product) that still has stock stays in the stock list with a small "Archived" label. Staff can sell, write off or count it, but "Received delivery" and "Return" are hidden for it. The owner may prefer them in a separate list.
21. **Overview low-stock count.** It counts published products only, so a new draft with no stock yet is not "Out". Its link adds a "Published products only" filter chip to the Inventory table so the numbers match.

## Storefront (Phase 4)

1. **"Mushrooms" page becomes "Soft corals".** This follows the owner's 30 Nov decision that Mushrooms are a sub-category of Soft corals. The third coral page is now Soft corals at `/corals/soft-corals`, with a Mushrooms type filter. The old `/corals/mushrooms` address redirects there. Menu labels change accordingly.
2. **No "Tank" row on coral pages**, as the owner asked on 30 Nov.
3. **Size shows exactly as staff type it** (e.g. "6 cm", or "3–4 cm"), not as a number.
4. **The home page follows rules instead of hand-picked pieces:**
   - hero: newest available coral with a photo;
   - "Just landed": newest available corals with photos;
   - featured product: a product marked featured, else the newest dry good with a photo.
   - The owner may want to hand-pick these later; that's an admin feature for v1.1.
5. **Prototype marker.** The shop's marker now reads "Prototype · test data" until launch.
6. **Soft corals page words.** Adapted from the approved Mushrooms copy: title "Soft corals", blurb "Soft corals and mushrooms, including Ricordea, Rhodactis and Discosoma, sold piece by piece." (eyebrow, not shown on any page today: "Soft corals and corallimorphs"). The owner may prefer other wording now that the page will hold leathers and other soft corals too.
7. **"More SPS" / "More Soft corals" shelf order.** The shelf at the foot of a coral page now lists available corals of other species on that page, newest first. The sample showed a hand-picked order.
8. **Capitals in the new coral labels.** The footer reads "SPS Corals / LPS Corals / Soft corals" (mixed capitals), and the shelf title becomes "More Soft corals." The owner may want "Soft Corals" to match; the words are unchanged for now.
9. **Bag wording.** When a quantity is lowered to stock the note reads "We only have 3 of Reef Salt Mix, so your bag now holds 3." (it was "Only 3 available, so your bag has the maximum."). When a line can no longer be bought: "1 item is no longer available and was removed." When prices can't be fetched: "Couldn't update prices. Try again." with a Try again button. When several lines are lowered: "2 items were lowered to what we have in stock." When several are removed: "2 items are no longer available and were removed."
10. **Product pages leave out empty sections.** A product with no description or no specifications shows no About/Overview or Tech specs section, rather than an empty one.
11. **Unique fish and inverts are not in the shop yet.** Pieces with FSH/INV codes (Phase 3 Part 2) have no shop page, so they can't be bought online, and a bag line for one is dropped by the server.
12. **Search result order.** Search lists corals and products newest first (the same rule as the listings). The sample showed a hand-picked order, so the same cards appear in a different order.
13. **Home "Soft corals" stop.** The depth-dive line is "Mushrooms like Ricordea and Rhodactis are happy low down, in the shade." and the button reads "Shop N soft corals" (was "Shop N mushrooms"). New wording the owner may want to change.
14. **Home with no photographed coral on sale.** The opening falls back to the line "A reef shop in Singapore", a "Shop corals" button and a static photo, and "Just landed" is left out. New wording, only seen when no coral on sale has a photo.
15. **Contrast of the "Photo placeholder" label.** Where a coral has no photo yet, the grey box carries a small "Photo placeholder" label in white at 35%, which the accessibility checker (axe, rule `color-contrast`, `span.select-none` inside `[role="img"]` in `PhotoPlaceholder`) rates as too faint. It is the approved look, so it is unchanged, and only that label is excluded from the journey check (a comment there points here). Real photos have no label; if you would rather have it readable, raising it to white at about 60% passes.
16. **New arrivals order and soft coral IDs.** Within "Today", "This week" and "Earlier", corals are listed newest first, then by ID (the rule used everywhere in the shop). The sample listed them in a hand-picked order, so some cards swap places, and the "Fish and invertebrates" shelf is the newest four. The soft corals also carry the IDs the admin issues now (`CF-SFT-0048`) where the sample had `CF-MUS-0048`. Before, after and diff images: `docs/design/phase4-compare/new-arrivals-*`.
17. **Care on fish and invertebrate pages.** The product editor's Care section says "Shown on the shop's page for this animal", and now it is. The "Care and compatibility" section lists what staff filled in (Lighting, Flow, Placement, Care, Growth, Temperament, Reef safe as Yes or No), in the same row style as a coral's "This specimen" list. With nothing filled in, the old line "Care, tankmate and feeding notes for X will be written by the shop." stays. The sample showed only that line.
18. **New arrivals with nothing on sale.** The page used to show only its heading. It now reads "Nothing new this week." with "Check back soon, or browse the corals: SPS Corals, LPS Corals, Soft corals." (each a link). New wording the owner may want to change.
19. **Admin hint on notes.** Under "Notes for this piece" (new coral and coral page) the admin now says "Shown on the shop." because the notes appear on the shop's coral page.

## Checkout (Phase 5)

The approved checkout layout, fields and Held-for-you motion (with its reduced-motion fallback) are kept. What shoppers now see differently, with the wording chosen. Screenshots of each step: `docs/design/phase5/`.

1. **The hold panel opens HitPay.** The prototype's "Simulate successful payment" is now **Pay now** (a gold button to HitPay's page), and the "Prototype: stands in for the HitPay payment page" line is replaced by the order number ("Order CF-10045"). The countdown is the real hold (15 minutes, from the server). "Cancel and return to checkout" now really releases the items.
2. **Pay button while waiting.** While the order is being placed the button reads "Holding your items…" (was "Opening HitPay…", since HitPay now opens from the panel).
3. **Back from HitPay without paying.** Checkout shows the same hold again (same order, same countdown) instead of an empty form, so the shopper can pay or cancel it.
4. **Return page** (`/checkout/return`, where HitPay sends the shopper back): a page titled "Checking your payment" with the same hold panel in the page (not as a pop-up) saying "Confirming your payment…", then "Payment received, confirming…" if HitPay says paid but the shop hasn't heard yet, and "This page updates by itself. Please keep it open." under it. Paid orders go straight to the confirmation.
5. **Payment failed:** title "Payment didn't go through"; the panel says "Payment didn't go through. Your items are still held for 12:34." (live countdown) with **Try again**.
6. **Hold ended:** "Your hold has ended" / "Order CF-10045 wasn't paid, so its items are back on sale. Your bag still has them if you'd like to check out again." with "Back to checkout". The confirmation shows "This order wasn't paid" with the same idea if opened for such an order.
7. **No order on this device** (return or confirmation opened in another browser): "No order to show" / "We couldn't find that order on this device. Use order lookup." with a "Look up an order" button. Left-aligned.
8. **Confirmation:** the prototype note "Prototype: no payment was taken and no email was sent." is gone; a line "Questions? Call … or email …" (from placeholders) is added at the foot of the order card. For delivery, the address shows under the date (it showed nothing before).
9. **Late payment:** a payment that arrives after the hold ended shows "We've received your payment" / "Your payment for order … came in after the hold ended. We're checking your items and will email … shortly." (the shop sees the review flag in Phase 6).
10. **Order lookup result:** adds the status words in large type ("Waiting for payment", "Paid, being prepared", "Ready to collect", "Out for delivery", "Collected", "Delivered", "Hold ended without payment", "Cancelled", "Refunded", "Payment received, we'll be in touch"), the date placed, the items with prices and the total, above the existing four steps. The "Prototype: only orders placed in this browser can be found" line is gone. A miss reads "We couldn't find that order. Check the number in your confirmation email." whichever field was wrong.
11. **Phone and postal code messages** now appear under the Pay button in the server's words ("Please enter an 8-digit Singapore phone number.", "Please enter a 6-digit postal code."), and numbers starting with 3 or with "+65" are accepted, as on the server. The street field's "Filled in from your postal code" hint is gone (no postal-code lookup until Phase 7).
12. **Dates and times come from the server:** collection can be today while a window is still open (until 2 hours before it ends); delivery starts tomorrow, as before.
13. **Admin coral page:** a coral sold online reads "Sold online for S$160.00, order CF-10045."
14. **"Back to checkout" on the return page.** Under the hold panel while the page waits for HitPay (and after a failed payment), a plain link "Back to checkout". If HitPay never answers (for example after a cancel or Back on HitPay's page), checkout shows the same hold again with Pay now and Cancel, so the shopper isn't stuck on "Confirming your payment…".
15. **Screen readers hear the failed-payment sentence once.** The visible line still reads "Payment didn't go through. Your items are still held for 12:34."; screen readers are told "Payment didn't go through. Your items are still held." (the time is on screen in the countdown), so it isn't repeated every second.
16. **Cancelling, or Try again, closes the earlier HitPay page.** The shop asks HitPay to close the old payment request, so it can't take money after the shopper cancelled or started a new one. If HitPay can't be reached the cancel still goes through, and the old page simply runs out with the hold.
17. **Tab title of the confirmation page:** "Order confirmed" only for a confirmed order; "Payment received" for a late payment; "Your order" otherwise.
18. **One order cookie per browser (known limit, deferred).** A browser remembers only its latest order. If a second order is placed while the first is still held (for example from another tab opened earlier), the first order's return page, Cancel and its place in the bag are no longer available on that browser; its hold simply runs out (at most 15 minutes), and order lookup still finds it.
