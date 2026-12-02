/**
 * The shop's business facts, in one place.
 *
 * Values still awaiting confirmation from Coral Fanatics say "to be confirmed"
 * (see docs/planning/placeholders.md, Q2–Q12), so they stay identifiable. The
 * stores' addresses and opening hours were confirmed by the owner on 2 Dec 2026.
 */
/** Confirmed 29 Nov 2026: registered with Vodien (see docs/planning/domain-and-dns.md). */
export const siteUrl = "https://coralfanatics.com.sg";

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export type Day = (typeof DAYS)[number];

/** One of the shop's stores. Times are 24-hour "HH:MM", Singapore time; a day missing from `hours` is a closed day. */
export type ShopStore = {
  id: string;
  name: string;
  /** The street lines, without "Singapore" and the postal code. */
  addressLines: readonly string[];
  postalCode: string;
  hours: Partial<Record<Day, { opens: string; closes: string }>>;
};

const everyDay = (days: readonly Day[], opens: string, closes: string) => Object.fromEntries(days.map((d) => [d, { opens, closes }]));

/** The shop's stores, confirmed by the owner on 2 Dec 2026. Which one handles collections is still open (Q17). */
export const stores: readonly ShopStore[] = [
  {
    id: "changi",
    name: "Changi Road (Hexacube)",
    addressLines: ["160 Changi Road", "#B1-04 Hexacube"],
    postalCode: "419728",
    hours: everyDay(DAYS, "12:00", "20:00"),
  },
  {
    id: "yishun",
    name: "Yishun",
    addressLines: ["236 Yishun Ring Road"],
    postalCode: "760236",
    hours: everyDay(DAYS.slice(0, 6), "12:00", "19:00"),
  },
];

export const store = {
  name: "Coral Fanatics",
  phone: "Phone to be confirmed",
  email: "Email to be confirmed",
  whatsapp: null as string | null, // Q11: hidden until provided
  social: [] as { label: string; href: string }[], // Q11: hidden until provided
  legalName: "Legal entity to be confirmed",
};

export const fulfilment = {
  /** Q17: which store handles collections isn't decided, so no store is named yet. */
  collection: { title: "Collect in store", detail: "Collect from our store. Your confirmation email will say which store (to be confirmed)." },
  delivery: { title: "Delivery in Singapore", detail: "Scheduled livestock delivery: S$15, free from S$200. Delivery days to be confirmed." },
  deliveryDryGoods: { title: "Delivery in Singapore", detail: "Delivered to your door: S$15, free from S$200. Timing to be confirmed." },
  /**
   * Confirmed by the owner on 2 Dec 2026 (outlets design, decision 6): S$15, free when the items total S$200.00 or
   * more (the item subtotal before the fee). The server applies it (src/modules/checkout/fees.ts).
   */
  deliveryFee: { feeCents: 1500, freeFromCents: 20000 },
  /** Q4: layout-only collection windows. */
  collectionSlots: ["12:00 – 16:00", "16:00 – 20:00"],
};

export const policies = {
  livestockTerms:
    "Livestock terms to be provided by Coral Fanatics, covering live-arrival policy, acclimatisation guidance and how long uncollected livestock is held.",
  /** Q2 resolved 30 Nov 2026: Coral Fanatics is not GST-registered, so no GST is charged or shown. */
  gstRegistered: false,
  priceNote: "Coral Fanatics is not GST-registered, so no GST is charged.",
};
