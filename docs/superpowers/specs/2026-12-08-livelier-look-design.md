# Livelier look: eight additions to the Deep sea design

**Status:** chosen by the developer on 8 Dec 2026 ("do them all up at one go"), from the mockups in the ideas page (A to H). Needs the owner's look before launch, like every storefront change.

## Why

The developer found the shop too plain: little movement and a bland overall look. The diagnosis behind the ideas:

- Most motion needs a mouse (the card glow and ID decode run on hover), so phone shoppers see almost none.
- The approved rule "one big moment per page" left lists, product pages and equipment with no motion.
- Every homepage section is the same flat navy, split by a thin line.
- Equipment is a list of words with arrows.

## What changes from the approved design (rev 4.3)

- **"One big moment per page" is relaxed:** small motion may appear on every page (rise-in, card focus, the add-to-bag flight). Each page still has at most one *large* moment.
- Everything else in the rev 4 rules stands: Deep sea colours and fonts, gold only where it is today, square buttons, real photos only and **never recoloured or covered**, motion animates only `transform`, `opacity` and `clip-path`, every motion has a reduced-motion version, loops pause off screen, no fake urgency, content works with JavaScript off, text contrast passes `scripts/check-contrast.mjs`, no animation library, no new paid service.
- **No depth numbers anywhere** (no metres, no gauge, no depth labels): the client had them removed from the depth dive, and the deepening sections (B) must not bring them back.

## The eight additions

### A. Living hero (homepage)
Behind the hero photo (never over it): slow drifting light (blurred colour blobs, moved by transform), soft light rays (opacity), rising marine-snow specks; the photo frame floats gently. The existing "Lights on" opening stays. Under the hero, a thin **"today" strip** that scrolls slowly, built only from real data: how many corals were listed in the last 7 days, each open outlet's hours today (or "closed today"), and the delivery fee rule. Reduced motion: everything shown, nothing moving; the strip becomes a static wrapped row.

### B. Sections that deepen
Homepage sections after the depth dive each get a slightly deeper navy, with a soft wave edge (decorative SVG) instead of the thin border line. Headings and blocks rise in once as they appear (a shared reveal used across the shop). The colours are fixed, not animated. **No depth numbers.**

### C. Photo tiles, and G. moving equipment icons
The homepage's equipment block becomes tiles instead of a word list: the featured product (its white-background photo on its white panel, as today) as the large tile, then one tile per equipment sub-category and Additives, each with a simple drawn icon. Icons animate on hover or focus, and on phones when they scroll into view: the pump turns, the light shines, bubbles rise, a drop falls. Icons are category signs, not product photos, so the real-photos rule is not affected. The Equipment page uses the same icon tiles for its sub-categories where it lists them.

### D. Cards that move on phones too
Cards in grids rise in, one after another, as they appear. On hover or keyboard focus, and on phones for the card nearest the middle of the screen, the card lifts and glows (today's fluorescent treatment) and, when the item has a second photo, crossfades to it. A small **quick add** button adds the item to the bag from the list (available corals, and products with one size in stock); the card's link and the button are separate controls.

### E. Add-to-bag moment
When something is added, a copy of its photo flies to the bag icon (transform only), a few bubbles rise there, the count pops, and the existing bag drawer opens as today. Reduced motion: no flight or bubbles; the count changes and the drawer opens.

### F. Richer product pages
On phones, the gallery becomes a swipeable row with dots (desktop keeps its layout). The coral page's care facts (lighting, flow, care, growth) show as short bars that fill once, with the words kept beside them; a size bar shows the size when the owner entered one. The "Available" label gets a soft pulse while the piece is really available (the status flip stays).

### H. Photos that grow into the next page
Going from a card to its product page, the card's photo grows into the product page's main photo using the browser's page-transition feature. Browsers without it, and reduced motion, navigate as today.

## Left to the builder
Exact timings, the icon drawings, how the "today" strip reads its data, and how the shared reveal and the phone card focus are built, within the rules above and CLAUDE.md. Journey checks are updated only where the page legitimately changed, never weakened.
