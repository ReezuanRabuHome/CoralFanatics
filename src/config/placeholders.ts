/**
 * The shop's business facts, in one place.
 *
 * Values still awaiting confirmation from Coral Fanatics say "to be confirmed"
 * (see docs/planning/placeholders.md, Q2–Q12 and Q18–Q23), so they stay identifiable. The outlets (their addresses and
 * opening hours, confirmed by the owner on 2 Dec 2026) are data since the outlets design: the Outlet table, managed
 * in Settings → Outlets (src/modules/outlets/).
 */
/** Confirmed 29 Nov 2026: registered with Vodien (see docs/planning/domain-and-dns.md). */
export const siteUrl = "https://coralfanatics.com.sg";

export const store = {
  name: "Coral Fanatics",
  phone: "Phone to be confirmed",
  email: "Email to be confirmed",
  whatsapp: null as string | null, // Q11: hidden until provided
  social: [] as { label: string; href: string }[], // Q11: hidden until provided
  legalName: "Legal entity to be confirmed",
};

export const fulfilment = {
  /** Q17 answered by the outlets design (2 Dec 2026): the shopper chooses the outlet at checkout. */
  collection: { title: "Collect in store", detail: "Collect from one of our outlets: choose which, and the day and time, at checkout." },
  delivery: { title: "Delivery in Singapore", detail: "Scheduled livestock delivery: S$15, free from S$200. Delivery days to be confirmed." },
  deliveryDryGoods: { title: "Delivery in Singapore", detail: "Delivered to your door: S$15, free from S$200. Timing to be confirmed." },
  /**
   * Confirmed by the owner on 2 Dec 2026 (outlets design, decision 6): S$15, free when the items total S$200.00 or
   * more (the item subtotal before the fee). The server applies it (src/modules/checkout/fees.ts).
   */
  deliveryFee: { feeCents: 1500, freeFromCents: 20000 },
  /**
   * Q3: layout-only delivery windows (delivery days and times are still to be confirmed). Collection windows come
   * from the chosen outlet's opening hours (outlets design, decision 5; src/modules/checkout/rules.ts).
   */
  deliverySlots: ["12:00 – 16:00", "16:00 – 20:00"],
};

/**
 * Values the draft policies (src/modules/policies/content.ts, docs/policies-draft.md) use while the owner decides
 * them (placeholders.md Q18–Q23). Each shows on the policy pages followed by "(to be confirmed)".
 */
export const policyDrafts = {
  /** Q18: how long a paid order waits for collection after the chosen day before the shop contacts the customer. */
  collectionHoldDays: "7 days",
  /** Q19: how soon after delivery a photo or video of a dead animal must reach the shop. */
  livestockReportWindow: "2 hours",
  /** Q20: what the shop offers for livestock covered by the guarantee. */
  livestockRemedy: "store credit or a refund for that animal's price",
  /** Q21: how long after delivery or collection an unopened dry-goods item can be returned. */
  returnsDays: "7 days",
  /** Q22: how long records are kept (the fixed periods the code already enforces are written into the page). */
  retention: {
    orders: "5 years after the order",
    emails: "12 months",
    staffRecords: "2 years",
  },
  /** Q23: every organisation must name a Data Protection Officer under the PDPA. */
  dpo: "to be confirmed",
};

export const policies = {
  /**
   * The summary above the livestock checkbox at checkout (and on livestock pages), linking to /policies/livestock.
   * The checkout records a hash of this text and of the guarantee page as the order's terms version
   * (livestockTermsAccepted in src/modules/policies/content.ts), so any change to either is a new version.
   */
  livestockTerms: `Draft: to be confirmed by Coral Fanatics. Delivered corals, fish and invertebrates are guaranteed to arrive alive. If one arrives dead, send us a photo or video within ${policyDrafts.livestockReportWindow} (to be confirmed) of delivery. Livestock you collect is checked with you at the counter. Losses after acclimatisation, or caused by tank conditions, aren't covered.`,
  /** Q2 resolved 30 Nov 2026: Coral Fanatics is not GST-registered, so no GST is charged or shown. */
  gstRegistered: false,
  priceNote: "Coral Fanatics is not GST-registered, so no GST is charged.",
};
