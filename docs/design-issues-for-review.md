# Design questions for the developer and the owner

Collected while the developer was asleep (night of 30 Nov – 1 Dec 2026). Nothing here blocks the build. Each item says what was built, so it can be changed after review. The newest items are at the bottom of each section.

## Admin

1. **Taller filter headers.** The column headers on the Livestock table are a little taller now that their menu buttons meet the 44 px tap size (better on iPad, slightly less compact on desktop).
2. **Category control.** The Livestock page has a "Category" button beside the search, plus a Category column filter in the table. Both do the same thing, and the button works in board view too.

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
