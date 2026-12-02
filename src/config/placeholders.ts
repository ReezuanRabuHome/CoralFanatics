/**
 * The shop's business facts, in one place.
 *
 * Values still awaiting confirmation from Coral Fanatics say "to be confirmed"
 * (see docs/planning/placeholders.md, Q2–Q12), so they stay identifiable. The outlets (their addresses and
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

export const policies = {
  livestockTerms:
    "Livestock terms to be provided by Coral Fanatics, covering live-arrival policy, acclimatisation guidance and how long uncollected livestock is held.",
  /** Q2 resolved 30 Nov 2026: Coral Fanatics is not GST-registered, so no GST is charged or shown. */
  gstRegistered: false,
  priceNote: "Coral Fanatics is not GST-registered, so no GST is charged.",
};
