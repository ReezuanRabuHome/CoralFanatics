import { z } from "zod";
import { fulfilment, policyDrafts, store } from "@/config/placeholders";
import { formatPriceShort, parseDollars } from "@/lib/money";
import type { DeliveryFee } from "@/modules/checkout/fees";

/**
 * Store details (owner-controls design, Part 2): the shop's phone, email, links, delivery and policy blanks, edited by
 * the Owner in Settings and stored as one JSON row (Setting['store']). The row holds only what the Owner filled in;
 * every missing field reads as today's code value from src/config/placeholders.ts, so an empty database shows exactly
 * what the shop showed before, "to be confirmed" included.
 *
 * Pure code with no Node imports: the policy pages and the checkout form reach it from client code. The reads are in
 * read.ts and the save in service.ts.
 */

export type SocialLink = { label: string; href: string };
export type PolicyBlanks = {
  collectionHold: string;
  livestockReportWindow: string;
  livestockRemedy: string;
  returnsDays: string;
  retentionOrders: string;
  retentionEmails: string;
  retentionStaffRecords: string;
  dpo: string;
};
/** The stored row: only fields the Owner filled in. A missing field reads as its code default. */
export type StoredStoreDetails = Partial<
  {
    phone: string;
    email: string;
    whatsapp: string;
    social: SocialLink[];
    legalName: string;
    deliveryDays: string;
    deliverySlots: string[];
    deliveryFeeCents: number;
    freeFromCents: number;
  } & PolicyBlanks
>;
export type StoreField = keyof StoredStoreDetails;
export type StoreDetails = {
  phone: string;
  email: string;
  whatsapp: string | null;
  social: SocialLink[];
  legalName: string;
  /** null until the Owner sets it: the shop then says "to be confirmed". */
  deliveryDays: string | null;
  deliverySlots: string[];
  deliveryFee: DeliveryFee;
  policy: PolicyBlanks;
  /** Fields the Owner saved (not code defaults). */
  saved: StoreField[];
};
export type FulfilmentText = { title: string; detail: string };

export const STORE_KEY = "store";

/** The shop's name: fixed, not a store detail the Owner edits. */
export const SHOP_NAME = store.name;

/** What the Settings form sends: every text as typed ("" = blank), money as dollars text, lists as rows. */
export type StoreDetailsFormValues = {
  phone: string;
  email: string;
  whatsapp: string;
  social: SocialLink[];
  legalName: string;
  deliveryDays: string;
  deliverySlots: string[];
  deliveryFee: string;
  freeFrom: string;
} & PolicyBlanks;

const POLICY_FIELDS = [
  "collectionHold",
  "livestockReportWindow",
  "livestockRemedy",
  "returnsDays",
  "retentionOrders",
  "retentionEmails",
  "retentionStaffRecords",
  "dpo",
] as const satisfies readonly (keyof PolicyBlanks)[];

export const MAX_SOCIAL_LINKS = 5;
export const MAX_DELIVERY_SLOTS = 6;
const MAX_TEXT = 120;
const MAX_FEE_CENTS = 20_000;
const MAX_FREE_FROM_CENTS = 500_000;

// ── The checks, shared by the form and the tolerant read ──

/** A plain syntactic check: one "@", something on each side, a dot in the domain, no spaces or angle brackets. */
export function isEmailAddress(s: string): boolean {
  return s.length <= 254 && /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;.]+$/.test(s) && s.split("@").length === 2 && !s.includes("..");
}

const PHONE = /^\+?[0-9][0-9 -]{5,19}$/;

/** Only https links: a stored link is printed as an href on every page, so nothing that could run script. */
function isHttpsLink(s: string): boolean {
  if (s.length > 200) return false;
  try {
    return new URL(s).protocol === "https:";
  } catch {
    return false;
  }
}

const SLOT = /^([01]\d|2[0-3]):([0-5]\d)\s*[-–]\s*([01]\d|2[0-3]):([0-5]\d)$/;

/** "12:00-16:00" → "12:00 – 16:00" (en dash, a space each side); null unless it reads as a time range, start first. */
export function normaliseSlot(s: string): string | null {
  const m = SLOT.exec(s.trim());
  if (!m) return null;
  const [, h1, m1, h2, m2] = m;
  if (`${h1}${m1}` >= `${h2}${m2}`) return null;
  return `${h1}:${m1} – ${h2}:${m2}`;
}

const MESSAGES = {
  phone: "Enter a phone number using digits, spaces, + and -.",
  whatsapp: "Enter the WhatsApp number using digits, spaces, + and -.",
  email: "Enter an email address like shop@example.com.",
  socialCount: `Add up to ${MAX_SOCIAL_LINKS} social links.`,
  socialLabel: "Give each link a short name, e.g. Instagram.",
  socialHref: "Each link must start with https://.",
  text: `Keep it under ${MAX_TEXT} characters.`,
  slotCount: `Add 1 to ${MAX_DELIVERY_SLOTS} delivery times.`,
  slot: "Write each time as 12:00 – 16:00, with the start before the end.",
  fee: "Enter the delivery fee in dollars, from 0 to 200.",
  freeFrom: "Enter the free-delivery amount in dollars, from 0 to 5,000 (0 means never free).",
} as const;

// ── The form: what the Owner types, to the stored row ──

const INVALID = "That request isn't valid.";
/** Trimmed text; a blank becomes undefined (left out of the row, so the field reads its default). */
const typed = (check: (s: string) => boolean, message: string) =>
  z
    .string(INVALID)
    .max(2000, message)
    .trim()
    .refine((s) => s === "" || check(s), message)
    .transform((s) => s || undefined);
const text = () => typed((s) => s.length <= MAX_TEXT, MESSAGES.text);
/** "Tuesdays and Fridays." → "Tuesdays and Fridays": the shop's sentences add their own full stop. */
const noEndStop = (s: string) => s.replace(/[.\s]+$/, "");
const dollars = (max: number, message: string) =>
  z
    .string(INVALID)
    .max(20, message)
    .trim()
    .transform((s, ctx) => {
      if (s === "") return undefined;
      const cents = parseDollars(s);
      if (cents === null || cents > max) {
        ctx.addIssue({ code: "custom", message });
        return z.NEVER;
      }
      return cents;
    });

const socialRows = z
  .array(z.object({ label: z.string(INVALID).max(200, MESSAGES.socialLabel), href: z.string(INVALID).max(2000, MESSAGES.socialHref) }), INVALID)
  .max(20, MESSAGES.socialCount)
  .transform((rows, ctx) => {
    const kept = rows.map((r) => ({ label: r.label.trim(), href: r.href.trim() })).filter((r) => r.label || r.href);
    if (kept.length > MAX_SOCIAL_LINKS) ctx.addIssue({ code: "custom", message: MESSAGES.socialCount });
    else if (kept.some((r) => r.label.length < 1 || r.label.length > 30)) ctx.addIssue({ code: "custom", message: MESSAGES.socialLabel });
    else if (kept.some((r) => !isHttpsLink(r.href))) ctx.addIssue({ code: "custom", message: MESSAGES.socialHref });
    else return kept.length ? kept : undefined;
    return z.NEVER;
  });

const slotRows = z
  .array(z.string(INVALID).max(100, MESSAGES.slot), INVALID)
  .max(20, MESSAGES.slotCount)
  .transform((rows, ctx) => {
    const kept = rows.map((r) => r.trim()).filter(Boolean);
    if (kept.length > MAX_DELIVERY_SLOTS) {
      ctx.addIssue({ code: "custom", message: MESSAGES.slotCount });
      return z.NEVER;
    }
    const slots = kept.map(normaliseSlot);
    if (slots.some((s) => s === null)) {
      ctx.addIssue({ code: "custom", message: MESSAGES.slot });
      return z.NEVER;
    }
    return slots.length ? (slots as string[]) : undefined;
  });

/** Leaves out every field that came out undefined (a blank). */
const dropBlanks = (o: Record<string, unknown>): StoredStoreDetails =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as StoredStoreDetails;

/** zod 4 schema: parses StoreDetailsFormValues, outputs StoredStoreDetails (blanks left out). */
export const storeDetailsForm: z.ZodType<StoredStoreDetails> = z
  .object(
    {
      phone: typed((s) => PHONE.test(s), MESSAGES.phone),
      email: typed(isEmailAddress, MESSAGES.email).transform((s) => s?.toLowerCase()),
      whatsapp: typed((s) => PHONE.test(s), MESSAGES.whatsapp),
      social: socialRows,
      legalName: text(),
      deliveryDays: text().transform((s) => (s && noEndStop(s)) || undefined),
      deliverySlots: slotRows,
      // One blank and one filled stores the filled one; the other reads its default.
      deliveryFee: dollars(MAX_FEE_CENTS, MESSAGES.fee),
      freeFrom: dollars(MAX_FREE_FROM_CENTS, MESSAGES.freeFrom),
      ...(Object.fromEntries(POLICY_FIELDS.map((k) => [k, text()])) as Record<keyof PolicyBlanks, ReturnType<typeof text>>),
    },
    INVALID,
  )
  .transform(({ deliveryFee, freeFrom, ...rest }) => dropBlanks({ ...rest, deliveryFeeCents: deliveryFee, freeFromCents: freeFrom }));

// ── Reading a stored row ──

const storedText = z.string().min(1).max(MAX_TEXT);
/** What each stored field must be to be used; anything else reads as the code default. */
const STORED: Record<StoreField, z.ZodType> = {
  phone: z.string().regex(PHONE),
  email: z.string().refine(isEmailAddress),
  whatsapp: z.string().regex(PHONE),
  social: z
    .array(z.object({ label: z.string().min(1).max(30), href: z.string().refine(isHttpsLink) }))
    .min(1)
    .max(MAX_SOCIAL_LINKS),
  legalName: storedText,
  // A value saved before the full stop was taken off reads without it.
  deliveryDays: z.string().transform(noEndStop).pipe(storedText),
  deliverySlots: z
    .array(z.string().refine((s) => normaliseSlot(s) === s))
    .min(1)
    .max(MAX_DELIVERY_SLOTS),
  deliveryFeeCents: z.number().int().min(0).max(MAX_FEE_CENTS),
  freeFromCents: z.number().int().min(0).max(MAX_FREE_FROM_CENTS),
  ...(Object.fromEntries(POLICY_FIELDS.map((k) => [k, storedText])) as Record<keyof PolicyBlanks, typeof storedText>),
};
const STORE_FIELDS = Object.keys(STORED) as StoreField[];

/** Tolerant: keeps each field that reads correctly and drops each one that doesn't (it then shows its default). */
export function readStored(value: unknown): StoredStoreDetails {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const row = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of STORE_FIELDS) {
    if (row[k] === undefined) continue;
    const r = STORED[k].safeParse(row[k]);
    if (r.success) out[k] = r.data;
  }
  return out as StoredStoreDetails;
}

/** The stored row over the code defaults, field by field. */
export function withDefaults(stored: StoredStoreDetails): StoreDetails {
  return {
    phone: stored.phone ?? store.phone,
    email: stored.email ?? store.email,
    whatsapp: stored.whatsapp ?? store.whatsapp,
    social: (stored.social ?? store.social).map((s) => ({ ...s })),
    legalName: stored.legalName ?? store.legalName,
    deliveryDays: (stored.deliveryDays && noEndStop(stored.deliveryDays)) || null,
    deliverySlots: [...(stored.deliverySlots ?? fulfilment.deliverySlots)],
    deliveryFee: {
      feeCents: stored.deliveryFeeCents ?? fulfilment.deliveryFee.feeCents,
      freeFromCents: stored.freeFromCents ?? fulfilment.deliveryFee.freeFromCents,
    },
    policy: {
      collectionHold: stored.collectionHold ?? policyDrafts.collectionHoldDays,
      livestockReportWindow: stored.livestockReportWindow ?? policyDrafts.livestockReportWindow,
      livestockRemedy: stored.livestockRemedy ?? policyDrafts.livestockRemedy,
      returnsDays: stored.returnsDays ?? policyDrafts.returnsDays,
      retentionOrders: stored.retentionOrders ?? policyDrafts.retention.orders,
      retentionEmails: stored.retentionEmails ?? policyDrafts.retention.emails,
      retentionStaffRecords: stored.retentionStaffRecords ?? policyDrafts.retention.staffRecords,
      dpo: stored.dpo ?? policyDrafts.dpo,
    },
    saved: STORE_FIELDS.filter((k) => stored[k] !== undefined),
  };
}

/** Today's shop: what every reader shows when nothing is saved, or when the row can't be read. */
export const DEFAULT_STORE_DETAILS: StoreDetails = withDefaults({});

/** 1550 → "15.50", 20000 → "200": dollars text the form shows and parseDollars reads back. */
export const dollarsText = (cents: number) => (cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2));

/** The stored row as the form shows it: blanks as "", money as dollars text. */
export function toForm(stored: StoredStoreDetails): StoreDetailsFormValues {
  return {
    phone: stored.phone ?? "",
    email: stored.email ?? "",
    whatsapp: stored.whatsapp ?? "",
    social: (stored.social ?? []).map((s) => ({ ...s })),
    legalName: stored.legalName ?? "",
    deliveryDays: stored.deliveryDays ?? "",
    deliverySlots: [...(stored.deliverySlots ?? [])],
    deliveryFee: stored.deliveryFeeCents === undefined ? "" : dollarsText(stored.deliveryFeeCents),
    freeFrom: stored.freeFromCents === undefined ? "" : dollarsText(stored.freeFromCents),
    ...(Object.fromEntries(POLICY_FIELDS.map((k) => [k, stored[k] ?? ""])) as PolicyBlanks),
  };
}

// ── The shop's words ──

/**
 * The footer's WhatsApp link. wa.me wants digits only, with the country code: an 8-digit number starting with 8 or 9
 * and no country code is a Singapore mobile, so it gets 65 in front; anything else keeps its digits as typed.
 */
export function whatsappLink(number: string): string {
  const digits = number.replace(/\D/g, "");
  const local = !number.trim().startsWith("+") && /^[89]\d{7}$/.test(digits);
  return `https://wa.me/${local ? `65${digits}` : digits}`;
}

/** "S$15, free from S$200"; "S$15" when free-from is 0 (never free); "free" when the fee is 0. */
export function deliveryFeeText(fee: DeliveryFee): string {
  if (fee.feeCents === 0) return "free";
  if (fee.freeFromCents === 0) return formatPriceShort(fee.feeCents);
  return `${formatPriceShort(fee.feeCents)}, free from ${formatPriceShort(fee.freeFromCents)}`;
}

/** The collection and delivery lines the product pages, buy box and facts grid show. */
export function fulfilmentTexts(d: StoreDetails): { collection: FulfilmentText; delivery: FulfilmentText; deliveryDryGoods: FulfilmentText } {
  const fee = deliveryFeeText(d.deliveryFee);
  const days = d.deliveryDays === null ? null : `Delivery days: ${d.deliveryDays}.`;
  return {
    collection: { title: "Collect in store", detail: "Collect from one of our outlets: choose which, and the day and time, at checkout." },
    delivery: { title: "Delivery in Singapore", detail: `Scheduled livestock delivery: ${fee}. ${days ?? "Delivery days to be confirmed."}` },
    deliveryDryGoods: { title: "Delivery in Singapore", detail: `Delivered to your door: ${fee}. ${days ?? "Timing to be confirmed."}` },
  };
}
