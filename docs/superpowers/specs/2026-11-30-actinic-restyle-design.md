# Actinic restyle of the storefront (design rev 4)

**Status:** draft for developer approval, 30 Nov 2026
**Scope:** Phase 1 prototype storefront only (`src/app/(store)/`, `src/app/not-found.tsx`, shared store components). Admin is not touched.

## Why

A shopper said the prototype looks too much like Apple's website. The developer reviewed five alternative directions ([Coral Fanatics Directions](https://claude.ai/artifact/9WWMJMsoEkkYZjfvVKNzVs)) and chose **A · Actinic**. They then reviewed eight motion studies ([Actinic Motion Studies](https://claude.ai/artifact/Ru9HZGpfwxcpj2JYh25D9n)) and chose **all eight**.

Actinic gives the site the colours of a reef tank under blue LEDs. Nearly all the shop's coral photos were taken in that light (dark violet backgrounds, fluorescent lime, yellow and orange corals). On the current white site they look like dark boxes. On Actinic they blend into the page.

## Goals

1. The storefront no longer reads as Apple: different surfaces, typefaces, layout patterns and motion.
2. Every one of the eight motion studies is built into the page where it belongs.
3. The rules still hold: real photos only, never recoloured; unique specimens can't be sold twice; motion only animates transform, opacity and clip-path; every effect has a reduced-motion fallback; no new paid services.
4. The owner can review the result on the existing locked preview once the developer merges it into the preview branch.

## Non-goals

- Phase 2 work (database, auth, real HitPay, live status updates).
- Restyling the admin. It stays light and unchanged until Phase 2.
- New pages or features beyond what the eight animations need.
- New business facts. Placeholders stay placeholders.

## Anti-goals (a failure even if it works)

- Effects everywhere. One big moment per page; the rest stays still.
- Any filter, blend mode or overlay that changes how a product photo's colours look. (A dark section background or a radial edge mask is fine; a tint over the coral is not.)
- Hard-to-read pages. Checkout, forms and policy text must stay comfortable to read.
- Fake urgency ("someone just bought this"). Status motion only shows real changes.

## Constraints

- Stack unchanged: Next.js 16 App Router, React 19, Tailwind 4, static export for the Cloudflare preview (`npm run build:preview`).
- Fonts self-hosted through `@fontsource` packages (no Google Fonts requests at runtime, no cost).
- Must work with JavaScript off for content (motion may be absent).
- 18 shopper journey checks must be updated to the new design and pass on both `npm start` and the static `out/` build. They are run with Playwright as in `CLAUDE.md`.
- The work happens on `claude/magical-mayer-s0l9n4`. The owner's preview builds from `claude/coral-fanatics-planning-6vlqq6`, so nothing reaches the owner until the developer asks for a merge.

## Approaches considered

| Approach | Trade-off | Decision |
|---|---|---|
| 1. Restyle the whole storefront to Actinic on this branch | One design to maintain; every animation lives where it belongs; old look survives only in git history and reference screenshots | **Chosen by the developer** |
| 2. Theme switch between the current look and Actinic | Side-by-side on one site, but roughly double the work, half of it thrown away | Rejected |
| 3. Actinic on a few pages only | Faster, but Our Story, footer and 404 animations would be missing and the click-through would mix two looks | Rejected |

## Design

### Surfaces

Two surface modes, set by a wrapper class. Both use the same semantic token names, so components don't care which mode they're in.

| Token (Tailwind name) | Dark "actinic" (default storefront) | Light "reading" |
|---|---|---|
| `surface` (page background) | `#0B0820` abyss | `#F5F6FA` |
| `surface-2` (cards, panels) | `#17133A` trench | `#FFFFFF` |
| `surface-3` (pressed, skeleton) | `#211C4D` | `#ECEEF4` |
| `line` (dividers, card borders) | `#2A2566` | `#DADDE8` |
| `fg` (primary text) | `#E9EBFF` moonlight | `#12142A` |
| `fg-2` (secondary text) | `#A9ACDD` | `#565A78` |
| `fg-3` (tertiary, non-essential) | `#7D80B8` | `#8A8DA8` |
| `accent` (primary button fill) | `#B1E90C` fluoro lime, dark text | `#3A35C4` actinic, white text |
| `link` | `#B9B5FF` | `#3A35C4` |
| `glow` (light bar, hover glow) | `#8F86FF` / `#4B46D8` | same, used sparingly |
| `warn` (hold running out) | `#E2762E` clownfish | `#B5520E` |

- Dark is the default for browsing: home, listings, product pages, search, new arrivals, Our Story, bag drawer, 404, header and footer.
- Light "reading" mode for: checkout, confirmation, order lookup, policies. The header follows the surface it sits on.
- Contrast: all text pairs meet WCAG AA (body text ≥ 4.5:1). The builder verifies each pair.
- Gold stays in the logo only. Lime is a small accent (primary button, "New" dot, depth marker, focus ring on dark), never large fills.
- Status pills (`StatusBadge.tsx`) get dark-surface variants with the same text-plus-shape coding.
- **White-background product photos** (equipment and additives, such as the skimmer) sit on a white panel inside the dark card: object-contain with padding, as the current `tone="white"` handling does. The same applies on their product pages and in the homepage Equipment section. The Fluorescent hover glow still blooms behind the card. This keeps the photos untouched without leaving bright white squares floating on the dark page. *(Builder's call, recorded here.)*

**Implementation shape:** semantic colour tokens defined once in `globals.css` (`@theme`), with values swapped by `.surface-actinic` and `.surface-reading` scopes. Storefront components move from the literal names (`bg-white`, `text-ink`, `bg-mist`, `bg-ocean-*`) to the semantic names. The literal tokens and legacy aliases stay for the admin.

### Typography

| Role | Face | Use |
|---|---|---|
| Display | **Archivo** variable at wide width (`font-stretch` about 118–125%), weight 750–850, uppercase for hero and section titles | Hero, section titles, product names on product pages |
| Body | **Inter** (existing) | Everything else, prices |
| Data | **IBM Plex Mono** | Specimen IDs, depth readouts, labels such as "LISTED TODAY" |

The type scale classes (`.t-hero`, `.t-section`, `.t-title` etc.) keep their names and change their faces and tracking. The tight negative tracking that made Inter look like San Francisco is relaxed for body text.

### Layout changes that remove the Apple look

- No more centred headline over a black rounded tile with a small "Shop ›" link. Category blocks become left-aligned, text beside or below the photo.
- Pill buttons become square-cornered (radius about 6px). Button labels say what happens.
- Headlines lose the two-word-plus-full-stop pattern. Section headlines are rewritten in a plainer voice (for example "Nature's finest details." becomes "SPS, LPS and mushroom corals"). This copy is the builder's call within that rule, and stays in `[DRAFT COPY]` where the owner still has to write it.
- Large-radius soft cards become flatter panels: surface-2 fill, 1px line border, radius about 10px.

### Page by page

**Homepage**, top to bottom:
1. **Lights on** hero: the featured specimen (currently CF-SPS-0146, Lime Acropora). Eyebrow with ID and "LISTED TODAY" in mono, wide uppercase name, one line of copy, primary "Add to bag" and secondary link to its category. The photo is edge-masked into the background with a blue glow behind it.
2. **Current rail**, "Just landed": newest available specimens drifting sideways, pausing on hover or focus.
3. **Depth dive**: a tall section where the page darkens as you scroll and a depth gauge reads 0 to 30 m. Stops are ordered by the light corals need: SPS (0–5 m, strong light), LPS (10 m, moderate), Mushrooms (20 m, low), then Marine life (fish and invertebrates, about 25 m). Each stop is a category entry: photo, count and link.
4. **Equipment**: featured product and category links, as now but restyled.
5. **Visit and story**: short story line, link to Our Story, address, hours and phone (placeholders).
6. Footer with **Logo bubbles**.

Removed: the expanding hero (`HeroExpand`), the word-fill statement (`Statement`), the pinned sideways gallery (`HorizontalGallery`), parallax on every tile, the floating logo closing section.

**Coral listing and other product listings:** dark surface, flat cards with **Fluorescent hover** and the **ID decode** on specimen cards. Filters and sheets restyled; behaviour unchanged.

**Specimen product page:** dark. Wide display name, Latin name in italics, ID in mono. A specimen panel lists size, placement, flow, lighting, care level and tank from the existing sample fields. The availability label is a **Status flip** component.

**Other product pages** (fish, inverts, equipment, additives): same treatment without the specimen panel.

**Bag drawer:** dark.

**Checkout (light):** form unchanged. After a valid submit, the prototype shows a HitPay hand-off panel in place of the 1.4-second fake redirect. The panel contains:
- **Held for you**: a 15:00 countdown bar matching the reservation timeout in Deliverable 8. It turns orange in the last two minutes, and at 0:00 shows "The hold ended and the items are back on sale".
- The order items, with each unique specimen's label flipping Available → Reserved (**Status flip**).
- Two prototype-only buttons: "Simulate successful payment" (goes to confirmation) and "Cancel and return to checkout".

These are clearly marked as prototype stand-ins for HitPay. The countdown runs in real time. A `?fasthold=1` query makes it 30× faster for demos and tests.

The panel's end states follow Deliverable 7, where an abandoned or expired payment releases the reservation. *(Builder's call, recorded here.)*
- **Cancel:** the panel closes and the specimen labels flip back to Available. The bag and the form are kept as they were. Submitting again starts a new 15:00 hold.
- **0:00:** the labels flip back to Available and "Simulate successful payment" is replaced by **"Start again"**, which returns to the form with the bag kept. The late-payment case (payment arriving after expiry) is handled server-side in Phase 2, as described in Deliverable 7, and isn't simulated.
- **Scope:** the hold lives only in the panel's own state. The prototype has no shared stock state, so product pages and cards don't show the piece as Reserved while the panel is open, and a reload drops the hold. Phase 2 replaces this with the real reservation.

**Confirmation (light):** unique pieces show their label flipped to Sold.

**Our Story:** dark hero, then the **Dive torch** section (one photo, pointer reveals it, auto-sweeps when idle; touch drag works). The rest is restyled.

**404:** dark, logo with **Logo bubbles**, existing copy ("This page has drifted away.").

**Header:** dark translucent on actinic surfaces, light on reading surfaces. The **Lights on** LED bar sits along the top edge of the homepage hero only.

**Prototype marker** ("Prototype · sample data") stays, restyled to stay visible on both surfaces.

### The eight motions

| # | Motion | Where | What moves | Reduced motion |
|---|---|---|---|---|
| 1 | Lights on | Homepage hero, once per page load | LED bar opacity, glow opacity and scale, photo opacity and scale 1.05→1, name lines rise behind a clip; about 2.3 s | Everything present on load |
| 2 | Depth dive | Homepage dive section | Background layers crossfade (opacity) from shallow blue to abyss with scroll progress; gauge marker translateY; depth number text; marine-snow specks drift upwards (transform) | Crossfade and gauge still follow the scroll; no drifting specks |
| 3 | Fluorescent hover and ID decode | All product cards; ID decode on specimen cards | Glow opacity and scale, card translateY −4px, photo scale 1.045, outline opacity; ID characters scramble then settle left to right (about 0.5 s, fixed-width mono so nothing shifts) | Glow and outline appear without movement; no scramble |
| 4 | Held for you | Checkout hand-off panel | Bar `scaleX` from 1 to 0 over the hold; orange layer opacity in the last 2 minutes | Bar steps down once a minute |
| 5 | Status flip | Specimen product page, checkout hand-off, confirmation | Label rotates on X to 90°, text swaps, rotates back (about 0.36 s) when the status prop changes. In Phase 1 it visibly animates only in the checkout hand-off (Available → Reserved, and back on cancel or expiry). On product pages the component is in place and animates once live status arrives in Phase 2 | Text swaps instantly |
| 6 | Dive torch | Our Story page, one section | `clip-path: circle()` follows pointer with easing; ring follows by transform; idle auto-sweep; runs only while on screen | Whole photo shown |
| 7 | Current rail | Homepage "Just landed" | Track `translateX` loop about 50 s, paused on hover and focus-within; duplicated items are `aria-hidden` and not focusable | Plain horizontally scrollable row |
| 8 | Logo bubbles | Footer logo and 404 logo, on hover, focus or tap | Four bubbles rise and wobble (transform, opacity) | No bubbles |

Shared rules:
- All motion is CSS plus small client components. There is no animation library.
- Scroll-linked effects reuse `src/lib/motion.ts` (`useScrollProgress`, `useReducedMotion`).
- Anything that loops (rail, marine snow, torch sweep) pauses while off screen.
- The existing page-enter fade, image fade-in and bag bump stay. `RevealText`/`WordsIn` word animations are replaced by single-line rises on the new display headlines.

### Supporting changes

- `CLAUDE.md` "Rules that matter → Design and Motion" updated: Archivo wide, Inter and Plex Mono; actinic dark surfaces with light reading pages; gold only in the logo stays.
- `docs/planning/02-design-system.md` gets a "Revision 4: Actinic" section with the tokens and motion table above.
- Reference screenshots of the current rev 3 look (homepage, coral listing, specimen page, checkout; desktop and phone) are saved to `docs/design/rev3-reference/` before the restyle starts, for the owner to compare.
- `tests/e2e/consumer-journeys.cjs` updated:
  - the homepage heading check and the sideways gallery check change to the new hero and rail;
  - the checkout check goes through the hand-off panel;
  - new checks for the hold countdown (with `?fasthold=1`), the status flip on the hand-off, and one reduced-motion run where the hero content is visible immediately.
- Open items recorded at the same time (developer's answers of 30 Nov):
  - `placeholders.md` Q2 resolved: not GST registered. Checkout and the PDP say prices have no GST and there is no GST line.
  - `docs/HANDOVER.md` updated: zone Active and tested, the owner is setting up Access, sign-off still pending, and this restyle.

## What's left to the builder

- Exact type sizes, spacing and breakpoints within the tokens and faces above.
- Rewritten section headline copy, within the plain-voice rule.
- How the header detects light versus dark surfaces (route list or section markers).
- Component structure and file names for the new motion components, and removal of the retired ones.
- Exact durations and easings, as long as they stay close to the motion studies.
- Marine snow density and the depth stops' visual layout.
- Final values for any token that fails a contrast check.
