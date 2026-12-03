# Placeholder Register

**Status:** recommendations approved 26 Nov 2026. The open business questions are **deferred**; the values below are **placeholders** used for design and the prototype so work can continue. They will be revisited with the shop before launch.

Rules:
- Every placeholder appears in the UI with a visible marker in development and staging (`[PLACEHOLDER]` text or an amber dashed outline), so none can slip into production unnoticed.
- In code, placeholder values live in **one file** (`src/config/placeholders.ts`, later moved into admin Settings). Nothing is hard-coded across components.
- The launch checklist (Deliverable 10) blocks launch until this register is empty.

| # | Question | Placeholder used | Where it shows | Resolved? |
|---|---|---|---|---|
| Q1 | Shop photography | 10 real photos received 26 Nov 2026: 6 corals, 2 fish, 1 invertebrate, 1 equipment (see mapping below). Everything else still uses a flat placeholder with a small "Photo placeholder" label. Still needed: more dry goods, shop interior/team, a wide high-resolution hero shot, an unwatermarked skimmer image | Everywhere without a real photo | Partly |
| Q1b | Vector logo | Interim derived PNGs (`assets/brand/`) | Nav, footer, favicon | ☐ |
| Q2 | GST registration / price display | **Resolved 30 Nov 2026: not GST-registered** (developer, on behalf of the owner). No GST line; a short note says no GST is charged (`policies.priceNote`) | PDP, checkout | ✓ |
| Q3 | Livestock delivery method, days, fees | **Fee answered by the owner on 2 Dec 2026 (outlets design, decision 6): S$15, free when the items total S$200.00 or more** (the item subtotal before the fee; S$200.00 exactly is free). Server-side in `fulfilment.deliveryFee` (`src/config/placeholders.ts`), applied by `src/modules/checkout/fees.ts`; the checkout shows "Free delivery from S$200" and how much more is needed. Still open: the delivery days and method ("Delivery days to be confirmed") | Service strip, PDP, checkout | Partly (fee ✓) |
| Q4 | Collection hours, cut-off, hold period | **Collection windows answered with Q17 (2 Dec 2026):** they come from the chosen outlet's opening hours, each open day split in two (Changi 12:00 – 16:00 and 16:00 – 20:00, Yishun 12:00 – 16:00 and 16:00 – 19:00, no Sunday), same-day until 2 hours before a window ends. Still open: how long uncollected orders are held (now Q18) | Checkout, Settings | Partly |
| Q5 | Live-arrival / DOA guarantee | **Drafted 3 Dec 2026** for the owner to edit: the livestock guarantee (/policies/livestock) and a short summary above the checkout checkbox (`policies.livestockTerms`), both marked "Draft: to be confirmed by Coral Fanatics". The open values are Q19 and Q20. Text of all five policies: `docs/policies-draft.md` | Checkout, product pages, policy pages | Partly (drafted) |
| Q6 | POS in store | Assume none; "Mark sold in store" action covers in-store sales | Admin | ☐ |
| Q7 | Fish stock model | Fish = quantity-based with "Representative photo" label | Fish PDP, listings | ☐ |
| Q8 | Domain, HitPay account | **Domain confirmed 29 Nov 2026: `coralfanatics.com.sg`, registered with Vodien, held by the owner. No website in use; email runs on Vodien cPanel** (see `domain-and-dns.md`). Email believed active, with the hosting plan on another Vodien account (to confirm). Still to confirm: which account holds the email plan, UEN on the registration, HitPay account (sandbox only for now) | Config, metadata | Partly |
| Q9 | Existing product list | Clearly fictional sample products marked "SAMPLE" (names of real species and brands, but **invented prices and stock**) | Prototype data | ☐ |
| Q10 | Staff count / permissions | Default matrix from Deliverable 6 (staff: no revenue, no price changes) | Admin | ☐ |
| Q11 | Store address, hours, phone, socials | **Address and hours answered by the owner on 2 Dec 2026: two stores.** Changi Road (Hexacube): 160 Changi Road, #B1-04 Hexacube, Singapore 419728, Monday to Sunday 12pm to 8pm. Yishun: 236 Yishun Ring Road, Singapore 760236, Monday to Saturday 12pm to 7pm, closed Sunday. In `stores` in `src/config/placeholders.ts`. Still open: phone ("Phone to be confirmed"), WhatsApp and social links (hidden until provided) | Footer, Visit block, phone menu, Our Story, emails, packing slip, Settings, homepage JSON-LD | Partly |
| Q12 | Brand story copy | Lorem-free neutral draft marked "[DRAFT COPY: to be written with the owner]" | Homepage G, Our Story | ☐ |
| Q13 | Where real numbering starts | Orders start at CF-10001 and specimen IDs at 0001 for each prefix (SPS, LPS, MUS). Does the shop already label tanks or racks with numbers that IDs should follow? | Admin, specimen labels, order numbers | ☐ |
| Q14 | Sender address for order emails | `EMAIL_FROM` defaults to `Coral Fanatics <orders@example.invalid>` (`src/env.ts`); a reserved, undeliverable domain so nothing goes out by mistake. Needs a real address on `coralfanatics.com.sg` with its sending domain verified (Phase 7) | Order confirmation and new-order emails | ☐ |
| Q15 | The shop's own email address for new-order emails (**launch gate**) | `store.email` in `src/config/placeholders.ts` is "Email to be confirmed", which isn't an address, so the worker marks every new-order email to the shop FAILED ("Recipient isn't a valid email address") and nothing is sent. Needs the real address before launch (the Vodien mailbox, see `domain-and-dns.md`); the same value is shown to customers in the order confirmation. After the first live orders, check that no EmailOutbox row is FAILED | New-order email to the shop; contact details in the customer confirmation | ☐ |
| Q16 | How order emails are sent in production (**launch gate**) | `EMAIL_TRANSPORT` defaults to `log`, which only writes emails to files on the server: with it, no customer or shop email is ever delivered. Production must set `EMAIL_TRANSPORT=resend` with the shop's own `RESEND_API_KEY` (Resend free tier, 3,000 emails a month) and run the worker (`npm run worker`) as its own service. Needs the shop's Resend account and its sending domain verified (Phase 7, with Q14) | Every order email | ☐ |
| Q17 | Which store handles collections: Changi, Yishun, or the shopper chooses? (asked 2 Dec 2026) | **Answered 2 Dec 2026 (outlets design, decision 5): the shopper chooses the outlet at checkout ("Collect from").** Outlets are data (Settings → Outlets); the confirmation email names the outlet, its address and hours; the "store to be confirmed" text is gone | Product pages, checkout, confirmation, order emails | ✓ |
| Q18 | How long a paid order waits for collection after the chosen day before the shop contacts the customer | **7 days** (`policyDrafts.collectionHoldDays`), shown as "7 days (to be confirmed)". Also: what happens to uncollected livestock after that | Delivery and collection policy | ☐ |
| Q19 | How soon after delivery a photo or video of dead livestock must reach the shop | **2 hours** (`policyDrafts.livestockReportWindow`); also in the checkout's livestock summary | Livestock guarantee, checkout | ☐ |
| Q20 | What the shop offers when the livestock guarantee applies: store credit, a refund, the customer's choice, or a replacement? Is the delivery fee included? | **"store credit or a refund for that animal's price"** (`policyDrafts.livestockRemedy`) | Livestock guarantee | ☐ |
| Q21 | Dry-goods returns: how many days to return an unopened item, and to report a faulty one; whether the delivery fee is refunded; which items can't be returned | **7 days** for both (`policyDrafts.returnsDays`); opened additives, food and chemicals not returnable; refunds back through HitPay to the way the customer paid | Returns and refunds policy | ☐ |
| Q22 | How long records are kept: orders and customer details, copies of order emails, staff sign-in and change records | **Orders 5 years after the order** (business records for tax), **emails 12 months**, **staff records 2 years** (`policyDrafts.retention`). Not yet enforced in code: nothing deletes orders, email rows or audit rows today; the fixed periods the code already applies (IP cleared when the hold ends, failed sign-ins 30 days, backups 30 daily and 12 monthly, `cf_order` 7 days, admin session 12 hours) are stated as facts | Privacy notice | ☐ |
| Q23 | The Data Protection Officer (required under the PDPA): who, and the contact address | "Name: to be confirmed" (`policyDrafts.dpo`), contact the shop email (Q15). The DPO's business contact must be public; the PDPC encourages registering the DPO through ACRA's BizFile+ | Privacy notice | ☐ |

## Photo-to-specimen mapping

Names accepted by the owner for now (26 Nov 2026); they can be refined when real product data is entered.

| Original file | Web file | Used as | Name (accepted for now) |
|---|---|---|---|
| IMG_6923.jpeg | `public/photos/acropora-lime.jpg` | Homepage hero; CF-SPS-0146 | Lime Acropora |
| IMG_6924.jpeg | `public/photos/acropora-green-yellow-polyps.jpg` | SPS tile; CF-SPS-0145 | Green & Gold Acropora |
| IMG_6706.jpeg | `public/photos/acropora-frag-yellow-purple.jpg` | CF-SPS-0144 | Yellow & Purple Acropora (frag) |
| IMG_6926.jpeg | `public/photos/hammer-green.jpg` | LPS tile; CF-LPS-0089 | Hammer Coral |
| IMG_6925.jpeg | `public/photos/chalice-orange-teal.jpg` | CF-LPS-0090 | Orange & Teal Chalice (*Echinophyllia* sp.?) — least certain |
| IMG_6770.jpeg | `public/photos/ricordea-yuma-orange.jpg` | Mushrooms tile; CF-MUS-0051 | Ricordea Yuma |
| IMG_6928.jpeg (fish/) | `public/photos/blue-tangs.jpg` | Marine fish tile; Regal Blue Tang (*Paracanthurus hepatus*) | Regal Blue Tang |
| IMG_6929.jpeg (fish/) | `public/photos/yellow-watchman-goby.jpg` | Yellow Watchman Goby (*Cryptocentrus cinctus*) | Yellow Watchman Goby |
| IMG_6930.jpeg (inverts/) | `public/photos/electric-blue-hermit-crabs.jpg` | Invertebrates tile; Electric Blue Hermit Crab (*Calcinus elegans*) | Electric Blue Hermit Crab |
| IMG_6927.jpeg (dry-goods/) | `public/photos/nyos-quantum-skimmer.jpg` | Nyos Quantum Protein Skimmer (model TBC) | Image carries a tiled Coral Fanatics watermark; an unwatermarked version is recommended. If it is a manufacturer image, confirm usage permission |

Prices, sizes and notes for these pieces remain SAMPLE values. Web copies are resized (max 2000px), converted to sRGB and stripped of metadata; no colour or saturation changes were made. No GPS data was present in the originals.
