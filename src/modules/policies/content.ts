import { policies } from "@/config/placeholders";
import { formatPriceShort } from "@/lib/money";
import { DEFAULT_STORE_DETAILS, deliveryFeeText, type StoreDetails, type StoreField } from "@/modules/store-details/rules";

/**
 * The shop's policies: drafts for the owner to edit (3 Dec 2026). One source for the policy pages
 * (src/app/(store)/policies/[slug]/page.tsx) and for docs/policies-draft.md (`npm run policies:md` writes it; a unit
 * test fails when the file is out of date).
 *
 * Pure: no server or browser imports, so the checkout page can use it too.
 *
 * The wording is fixed here; only the blanks (Q18 to Q23, the shop's contact and the delivery fee, days and times) come
 * from the Owner's Store details (src/modules/store-details/). The pages are built for a given set of details
 * (policyPagesFor); with nothing saved they read exactly as before, "to be confirmed" included.
 *
 * Text is a small markup: **bold**, [text](/policies/…) links, and [[value]] for a value still to be confirmed (a code
 * default the Owner hasn't saved). A value shows followed by "(to be confirmed)" unless it already says so; a saved
 * value shows in bold.
 */

export type PolicyBlock =
  | { h: string }
  | { p: string }
  | { ul: string[] }
  | { ol: string[] }
  /** The open outlets' names, addresses and hours: read from the Outlet table on the page, never written here. */
  | { outlets: true };

export type PolicyPage = { title: string; intro: string; blocks: PolicyBlock[] };

/**
 * A Store details value made safe to put in the markup: the markup's own characters (* ` [ ]) are dropped and line
 * breaks become spaces, so text the Owner typed can't end the bold early or make a link. The code defaults hold none of
 * them, so the default pages (and the default terms version) read as before.
 */
const safe = (text: string) => text.replace(/[*`[\]]/g, "").replace(/\s*[\r\n]+\s*/g, " ");
/** Marks a value still to be confirmed. */
const tbc = (value: string) => `[[${value}]]`;
/** A Store details value as markup: bold when the Owner saved it, else marked to be confirmed (its code default). */
export const storeValue = (d: StoreDetails, field: StoreField, text: string) => (d.saved.includes(field) ? `**${safe(text)}**` : tbc(safe(text)));
const val = storeValue;

export const DRAFT_NOTICE = "Draft: to be confirmed by Coral Fanatics";

/** The delivery-fee sentence of the delivery page, the terms page's in `short`, for the three cases of the fee rule. */
function feeSentence(d: StoreDetails, short: boolean): string {
  const { feeCents, freeFromCents } = d.deliveryFee;
  const fee = formatPriceShort(feeCents);
  const freeFrom = formatPriceShort(freeFromCents);
  if (feeCents === 0) return `Delivery is ${deliveryFeeText(d.deliveryFee)}.`;
  if (short)
    return freeFromCents === 0 ? `Delivery is ${deliveryFeeText(d.deliveryFee)}.` : `Delivery is ${fee}, free when the items total ${freeFrom} or more.`;
  if (freeFromCents === 0) return `Delivery costs **${fee}** an order.`;
  return `Delivery costs **${fee}** an order. It's free when the items in your order total **${freeFrom} or more** (before the delivery fee).`;
}

const buildPages = (d: StoreDetails) => {
  const email = val(d, "email", d.email);
  const p = d.policy;
  return {
    delivery: {
      title: "Delivery and collection",
      intro: "Have your order delivered in Singapore, or collect it from one of our outlets.",
      blocks: [
        { h: "Delivery in Singapore" },
        {
          ul: [
            feeSentence(d, false),
            `Delivery days and the areas we cover are ${val(d, "deliveryDays", d.deliveryDays ?? "to be confirmed")}. You choose the day and time window at checkout.`,
            "Dry goods (equipment, additives and food) are delivered to your door.",
          ],
        },
        { h: "Delivering livestock" },
        {
          ul: [
            "Corals, fish and invertebrates go out on our scheduled livestock delivery days only, so they spend as little time in the bag as possible.",
            "Someone must be home to receive them in the window you chose. We don't leave livestock at the door or with a neighbour.",
            "If nobody is home, we'll contact you to arrange another time.",
            "Open the box and check the animals as soon as it arrives. If something arrives dead, see the [livestock guarantee](/policies/livestock).",
          ],
        },
        { h: "Collecting from an outlet" },
        {
          p: "Collection is free. At checkout you choose the outlet, then a day and time window. The windows follow that outlet's opening hours, and a window can be booked on the same day until 2 hours before it ends.",
        },
        { outlets: true },
        { h: "What to bring" },
        {
          p: "Your order number. It starts with CF- and is in your confirmation email. If someone collects for you, give them the order number.",
        },
        { h: "If you can't make it" },
        {
          p: `Let us know and we'll find another time. A paid order waits for you for ${val(d, "collectionHold", p.collectionHold)} after the day you chose. After that we'll contact you to arrange collection or delivery. Livestock stays in our tanks and is cared for while it waits.`,
        },
      ],
    },
    livestock: {
      title: "Livestock guarantee",
      intro: "What we promise when you buy corals, fish and invertebrates from us, and what to do if something goes wrong.",
      blocks: [
        { h: "Live arrival" },
        {
          p: "Every coral, fish and invertebrate we deliver is guaranteed to arrive alive. Each coral is the exact piece you saw on the site, with its own ID (like CF-SPS-0142).",
        },
        { h: "If something arrives dead" },
        {
          ol: [
            "Leave the animal in its bag and don't add it to your tank.",
            `Take a clear photo or short video of it in the bag, with the order label if there is one, within ${val(d, "livestockReportWindow", p.livestockReportWindow)} of delivery.`,
            `Send it to ${email} with your order number.`,
            `We'll check it and reply. If the guarantee covers it, we offer ${val(d, "livestockRemedy", p.livestockRemedy)}.`,
          ],
        },
        {
          p: "We can't accept a claim without the photo or video, or one that reaches us after that time.",
        },
        { h: "Collecting livestock" },
        {
          p: "When you collect from an outlet, we check each animal with you at the counter before you leave. Once you've seen it and taken it, the live-arrival guarantee is complete. Ask us anything you're unsure about while you're there.",
        },
        { h: "Acclimatisation in brief" },
        {
          ul: [
            "Dim your tank lights.",
            "Float the closed bag in your tank for 15 to 20 minutes so the water temperature evens out.",
            "Add a little of your tank water to the bag every few minutes for 30 to 45 minutes.",
            "Move the animal into the tank with a net or by hand. Don't pour the bag water into your tank.",
            "Keep the lights low for the rest of the day.",
          ],
        },
        { p: "Some animals need more care than this. Ask us for advice on a particular coral, fish or invertebrate." },
        { h: "What isn't covered" },
        {
          ul: [
            "Losses after the animal has been acclimatised and added to your tank.",
            "Problems caused by tank conditions: temperature, salinity, alkalinity and other water parameters, lighting, flow, or tankmates.",
            "A delivery that couldn't be handed over because nobody was home at the time you chose.",
            "Colour that changes under your lights. Our photos are taken under the shop's lights.",
          ],
        },
        {
          p: "This guarantee doesn't affect your rights under Singapore law. See also our [terms of sale](/policies/terms) and [delivery and collection](/policies/delivery).",
        },
      ],
    },
    returns: {
      title: "Returns and refunds",
      intro: "Returning equipment, additives and food, and how refunds are paid.",
      blocks: [
        { h: "Changed your mind" },
        {
          p: `You can return a dry-goods item within ${val(d, "returnsDays", p.returnsDays)} of delivery or collection if it is unopened, unused and in its original packaging. Bring it to one of our outlets with your order number, or email ${email} first.`,
        },
        {
          p: "We can't take back opened additives, food or other chemicals. Livestock can't be returned for a change of mind: see the [livestock guarantee](/policies/livestock). Pre-ordered items can't be returned or cancelled for a change of mind either, because we order them in for you (see the [terms of sale](/policies/terms)).",
        },
        { h: "Faulty or damaged items" },
        {
          ul: [
            `If an item arrives faulty or damaged, tell us within ${val(d, "returnsDays", p.returnsDays)} with a photo and your order number. We'll replace it or refund it.`,
            "After that, faults are covered by the brand's warranty. Warranty terms differ from brand to brand. We'll help you make the claim with the brand or its distributor.",
          ],
        },
        { h: "How refunds are paid" },
        {
          ul: [
            "Refunds go back through HitPay to the way you paid, such as your card or PayNow. We don't refund in cash.",
            "Once we've sent it, your bank or card issuer decides how long it takes to appear, usually a few working days.",
            "If we cancel an order (see the [terms of sale](/policies/terms)), we refund the full amount, delivery fee included.",
          ],
        },
      ],
    },
    privacy: {
      title: "Privacy notice",
      intro: "How Coral Fanatics collects, uses and protects your personal data under Singapore's Personal Data Protection Act (PDPA).",
      blocks: [
        { h: "What we collect" },
        {
          ul: [
            "When you order: your name, email address and mobile number; your delivery address if you choose delivery; any note you add; and what you ordered.",
            "While an order is waiting for payment: your IP address, so one visitor can't hold too many items at once. We remove it once the order is paid or cancelled, or the hold ends.",
            "From HitPay: whether your payment went through, the amount and the payment method. You enter your card details on HitPay's page, and we never see your card number.",
            "For our staff: their sign-in email, and the IP address and browser of each sign-in and of each change they make in the shop's admin.",
          ],
        },
        { h: "Why we use it" },
        {
          ul: [
            "To take your payment, prepare your order and deliver it or hand it over.",
            "To send emails about your order: the confirmation, and updates when it's ready or on its way.",
            "To prevent fraud and abuse, such as too many unpaid orders or repeated failed sign-ins.",
            "To keep the accounts and records the law requires.",
          ],
        },
        { p: "We only email you about your orders. We don't send newsletters or advertising, and we don't sell your data." },
        { h: "Who we share it with" },
        {
          ul: [
            "**HitPay** processes your payment. It receives your name, email, the order number and the amount.",
            "**Resend** sends our order emails. It receives your email address and the email's content.",
            "**DigitalOcean** hosts our server and database, in Singapore.",
            "**Cloudflare** protects the site, stores our product photos and keeps our encrypted backups.",
          ],
        },
        {
          p: "Some of these companies may handle data outside Singapore. We use them under their data protection terms, which protect it to a standard comparable to the PDPA. We also share data when the law requires it.",
        },
        { h: "How long we keep it" },
        {
          ul: [
            `Orders and the customer details on them: ${val(d, "retentionOrders", p.retentionOrders)}, for our accounts and tax records.`,
            `Copies of the emails we sent you: ${val(d, "retentionEmails", p.retentionEmails)}.`,
            `Staff sign-in and change records: ${val(d, "retentionStaffRecords", p.retentionStaffRecords)}.`,
            "Your IP address on an order: only while the order waits for payment.",
            "Failed sign-in attempts to the admin: 30 days.",
            "Backups: we keep daily backups for 30 days and monthly backups for 12 months, then delete them.",
          ],
        },
        { h: "Cookies and storage in your browser" },
        {
          ul: [
            "**Your bag** is kept in your browser's local storage (`cf-bag-v1`) so it's still there when you come back. It holds only the items, not your details; the site reads it to show current prices and stock.",
            "**`cf_order`** is a cookie set when you place an order. It lets this browser show your order's status, and it expires after 7 days.",
            "**Staff sign-in cookies** (named `better-auth…`) are set only when shop staff sign in to the admin. A session lasts 12 hours.",
            "**Cloudflare**, which protects the site, may set a short-lived security cookie to tell visitors from bots.",
          ],
        },
        { p: "We don't use tracking, analytics or advertising cookies." },
        {
          p: "We use Cloudflare Web Analytics to count page visits and measure how fast our pages load; it sets no cookies and does not identify you or follow you across other websites.",
        },
        { h: "Your choices and rights" },
        {
          ul: [
            `You can ask to see the personal data we hold about you, to correct it, or to have it deleted. Email ${email} with "Privacy" in the subject. We reply within 30 days.`,
            "We can send you a copy of your data. We can also anonymise you: your name, email and phone are replaced and your addresses deleted. We keep the order amounts and items for our accounts.",
            "You can withdraw consent at any time. We may then be unable to complete an order that's still open.",
          ],
        },
        { h: "Data Protection Officer" },
        {
          p: `Our Data Protection Officer (DPO) answers questions about your personal data. Name: ${val(d, "dpo", p.dpo)}. Email: ${email}. If there's a data breach that affects you, we'll tell you and the Personal Data Protection Commission as the PDPA requires.`,
        },
      ],
    },
    terms: {
      title: "Terms of sale",
      intro: "The terms that apply when you buy from Coral Fanatics online.",
      blocks: [
        { h: "Who we are" },
        {
          p: `Coral Fanatics is run by ${val(d, "legalName", d.legalName)} in Singapore. You can reach us at ${email} or ${val(d, "phone", d.phone)}.`,
        },
        { h: "Prices" },
        {
          p: `Prices are in Singapore dollars (SGD). ${policies.priceNote} ${feeSentence(d, true)}`,
        },
        { h: "What you're buying" },
        {
          ul: [
            "Each coral is the exact piece in the photos, with its own ID (like CF-SPS-0142). That piece is the one you receive.",
            "Fish and invertebrates are shown as the actual animal unless the photo is marked as representative.",
            "Colours look different under different lights and screens.",
          ],
        },
        { h: "Your order and payment" },
        {
          ul: [
            "Payment is through HitPay. When you go to pay, we hold your items for 15 minutes. If payment isn't completed in that time, the hold ends and the items go back on sale.",
            "Your order is confirmed only once HitPay tells us payment was received. We then send a confirmation email.",
            "If your payment arrives after the hold ended, we'll contact you. If the items are still here, we complete the order; if not, we refund you in full.",
          ],
        },
        { h: "Pre-orders" },
        {
          ul: [
            "Some large equipment is marked as a pre-order: we don't keep it in the shop and order it in for you. Its page shows the usual wait.",
            "An order with a pre-order item goes out together when that item arrives, including anything else in it. We'll contact you then to arrange delivery or collection.",
            "A pre-order can't be cancelled once you've paid, because we order it from the supplier for you. If the supplier can't supply it, we refund you in full.",
          ],
        },
        { h: "If we have to cancel" },
        {
          p: "Sometimes an item becomes unavailable after you've paid: an animal falls ill, or a count was wrong. We may then cancel all or part of your order and refund what you paid for it in full. We'll tell you as soon as we know.",
        },
        { h: "Delivery, livestock and returns" },
        {
          ul: [
            "Delivery and collection: see [delivery and collection](/policies/delivery).",
            "Livestock: see the [livestock guarantee](/policies/livestock).",
            "Equipment, additives and food: see [returns and refunds](/policies/returns).",
            "Your personal data: see the [privacy notice](/policies/privacy).",
          ],
        },
        { h: "The law" },
        {
          p: "These terms are governed by the laws of Singapore, and the courts of Singapore decide any dispute. Nothing in them affects your rights as a consumer under Singapore law. We may update these terms; the version on this page when you place your order applies to it.",
        },
      ],
    },
  } satisfies Record<string, PolicyPage>;
};

export type PolicySlug = keyof ReturnType<typeof buildPages>;
/** The five policy pages as they read with these store details. */
export const policyPagesFor = (d: StoreDetails): Record<PolicySlug, PolicyPage> => buildPages(d);
export const policySlugs = Object.keys(buildPages(DEFAULT_STORE_DETAILS)) as PolicySlug[];

// ── Inline markup ──

export type PolicyInline =
  | { type: "text"; text: string }
  | { type: "strong"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string }
  /** A value still to be confirmed; `suffix` is false when the value already says "to be confirmed". */
  | { type: "tbc"; text: string; suffix: boolean };

/** Links go only to a path on this site: one "/" not followed by another "/" or a backslash (browsers read either as another host). */
const INLINE = /\[\[([^\]\n]+)\]\]|\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\((\/(?![/\\])[^)\s]*)\)/g;

export function parseInline(src: string): PolicyInline[] {
  const out: PolicyInline[] = [];
  let last = 0;
  for (const m of src.matchAll(INLINE)) {
    if (m.index > last) out.push({ type: "text", text: src.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ type: "tbc", text: m[1], suffix: !/to be confirmed/i.test(m[1]) });
    else if (m[2] !== undefined) {
      // Bold may hold a code span (**`cf_order`**): keep the code, drop the bold.
      const code = /^`([^`]+)`$/.exec(m[2]);
      out.push(code ? { type: "code", text: code[1]! } : { type: "strong", text: m[2] });
    } else if (m[3] !== undefined) out.push({ type: "code", text: m[3] });
    else out.push({ type: "link", text: m[4]!, href: m[5]! });
    last = m.index + m[0].length;
  }
  if (last < src.length) out.push({ type: "text", text: src.slice(last) });
  return out;
}

/** Plain text, for the terms version: what the shopper reads, with "(to be confirmed)" where it shows. */
const plain = (src: string) =>
  parseInline(src)
    .map((n) => (n.type === "tbc" && n.suffix ? `${n.text} (to be confirmed)` : n.text))
    .join("");

/**
 * The summary above the livestock checkbox at checkout (and on livestock pages), linking to /policies/livestock. Plain
 * text, shown as a paragraph: the report window reads "2 hours (to be confirmed)" until the Owner saves one.
 */
export function livestockTermsText(d: StoreDetails): string {
  const saved = safe(d.policy.livestockReportWindow);
  const window = d.saved.includes("livestockReportWindow") ? saved : `${saved} (to be confirmed)`;
  return `Draft: to be confirmed by Coral Fanatics. Delivered corals, fish and invertebrates are guaranteed to arrive alive. If one arrives dead, send us a photo or video within ${window} of delivery. Livestock you collect is checked with you at the counter. Losses after acclimatisation, or caused by tank conditions, aren't covered.`;
}

/**
 * What a shopper accepts with the livestock checkbox: the summary beside it and the guarantee page it links to, as
 * they read with these store details. The checkout stores its hash as the order's terms version (termsVersion in
 * src/modules/checkout/rules.ts), so a saved blank that changes either is a new version.
 */
export const livestockTermsAccepted = (d: StoreDetails): string => {
  const page = policyPagesFor(d).livestock;
  return [
    livestockTermsText(d),
    page.title,
    ...page.blocks.flatMap((b) => ("h" in b ? [b.h] : "p" in b ? [plain(b.p)] : "ul" in b ? b.ul.map(plain) : "ol" in b ? b.ol.map(plain) : [])),
  ].join("\n");
};

// ── Markdown for the owner (docs/policies-draft.md) ──

const mdInline = (src: string) =>
  parseInline(src)
    .map((n) => {
      if (n.type === "tbc") return `**${n.text}${n.suffix ? " (to be confirmed)" : ""}**`;
      if (n.type === "strong") return `**${n.text}**`;
      if (n.type === "code") return `\`${n.text}\``;
      if (n.type === "link") return `${n.text} (${n.href})`;
      return n.text;
    })
    .join("");

/** The owner's copy, written with the code defaults (what the shop shows with nothing saved). */
export function policiesMarkdown(): string {
  const d = DEFAULT_STORE_DETAILS;
  const pages = policyPagesFor(d);
  const out: string[] = [
    "# Coral Fanatics policies (draft)",
    "",
    `**${DRAFT_NOTICE}.** These are drafts for the owner to read, mark up and return. Anything in **bold with "(to be confirmed)"** is a value the owner still has to decide (docs/planning/placeholders.md, Q18 to Q23).`,
    "",
    "The same text is on the shop's policy pages (/policies/…). This file is written from `src/modules/policies/content.ts` by `npm run policies:md`: edit the text there, not here, and the two stay the same.",
    "",
    "## Livestock terms at checkout",
    "",
    'Shown above the checkbox "I accept the livestock terms…" when the bag holds livestock, with a link to the livestock guarantee:',
    "",
    `> ${livestockTermsText(d)}`,
  ];
  for (const slug of policySlugs) {
    const page: PolicyPage = pages[slug];
    out.push("", `## ${page.title}`, "", `Page: /policies/${slug}`, "", `_${page.intro}_`);
    for (const b of page.blocks) {
      if ("h" in b) out.push("", `### ${b.h}`);
      else if ("p" in b) out.push("", mdInline(b.p));
      else if ("ul" in b) out.push("", ...b.ul.map((i) => `- ${mdInline(i)}`));
      else if ("ol" in b) out.push("", ...b.ol.map((i, n) => `${n + 1}. ${mdInline(i)}`));
      else out.push("", "_[Each open outlet's name, address and opening hours, as set in Settings → Outlets.]_");
    }
  }
  return out.join("\n") + "\n";
}
