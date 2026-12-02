/**
 * Checkout rules with no database: Singapore days and windows, totals, the livestock terms version and
 * contact-detail formats. The checkout page shows what these return, and placeOrder checks the shopper's
 * choices against the same functions, so the page and the server can't disagree.
 */
import { createHash } from "node:crypto";
import { fulfilment } from "@/config/placeholders";
import { deliveryFeeFor } from "./fees";

export type Method = "COLLECTION" | "DELIVERY";
export type CheckoutDate = { value: string; label: string };

/** How many days the shopper can choose from. */
export const CHECKOUT_DAYS = 6;
/** Same-day collection closes this long before a window ends. */
export const COLLECTION_CUTOFF_MS = 2 * 3_600_000;

const SINGAPORE_OFFSET_MS = 8 * 3_600_000; // UTC+8, no daylight saving
const DAY_MS = 86_400_000;

/** Days since 1 Jan 1970 in Singapore. */
const singaporeDay = (d: Date) => Math.floor((d.getTime() + SINGAPORE_OFFSET_MS) / DAY_MS);
const valueOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const labelOf = (day: number) => new Date(day * DAY_MS).toLocaleDateString("en-SG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/** The Singapore day a `YYYY-MM-DD` value names, or null for anything else (including 30 February). */
function dayOf(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const t = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(t) || valueOf(t / DAY_MS) !== value) return null;
  return t / DAY_MS;
}

/** "12:00 – 16:00" as minutes after midnight. */
function parseWindow(window: string): { start: number; end: number } | null {
  const m = /^(\d{1,2}):(\d{2})\s*[–-]\s*(\d{1,2}):(\d{2})$/.exec(window.trim());
  if (!m) return null;
  const [, sh, sm, eh, em] = m.map(Number) as [number, number, number, number, number];
  return { start: sh * 60 + sm, end: eh * 60 + em };
}

/** Windows on a Singapore day that are still open for collection at `now` (each closes 2 hours before it ends). */
function openWindowsOn(day: number, now: Date): string[] {
  return fulfilment.collectionSlots.filter((s) => {
    const w = parseWindow(s);
    if (!w) return false;
    const endsAt = day * DAY_MS + w.end * 60_000 - SINGAPORE_OFFSET_MS;
    return now.getTime() < endsAt - COLLECTION_CUTOFF_MS;
  });
}

/**
 * The next 6 Singapore days the shopper can choose. Collection includes today while a window is still open
 * (until 2 hours before the last one ends); delivery starts tomorrow.
 */
export function checkoutDates(now: Date, method: Method = "COLLECTION"): CheckoutDate[] {
  const today = singaporeDay(now);
  const first = method === "COLLECTION" && openWindowsOn(today, now).length > 0 ? today : today + 1;
  return Array.from({ length: CHECKOUT_DAYS }, (_, i) => ({ value: valueOf(first + i), label: labelOf(first + i) }));
}

/** The collection windows the shopper can choose on `date`: none for a day outside the list. */
export function collectionWindowsFor(date: string, now: Date): string[] {
  const day = dayOf(date);
  if (day === null || !checkoutDates(now, "COLLECTION").some((d) => d.value === date)) return [];
  return openWindowsOn(day, now);
}

/** The windows for either method. Delivery uses the same windows, on its own days. */
export function windowsFor(method: Method, date: string, now: Date): string[] {
  if (method === "COLLECTION") return collectionWindowsFor(date, now);
  return checkoutDates(now, "DELIVERY").some((d) => d.value === date) ? [...fulfilment.collectionSlots] : [];
}

/** Integer cents. Collection is free; delivery adds the fee unless the items reach the free-delivery amount (./fees). No GST: the shop isn't GST-registered. */
export function computeTotals(
  lines: { unitCents: number; qty: number }[],
  method: Method,
): { subtotalCents: number; deliveryFeeCents: number; gstCents: number; totalCents: number } {
  const subtotalCents = lines.reduce((sum, l) => sum + l.unitCents * l.qty, 0);
  const deliveryFeeCents = deliveryFeeFor(method, subtotalCents);
  return { subtotalCents, deliveryFeeCents, gstCents: 0, totalCents: subtotalCents + deliveryFeeCents };
}

/** A short fingerprint of the livestock terms text, recorded on the order: the first 12 hex characters of its SHA-256. */
export const termsVersion = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);

// The contact formats live in ./contact (no Node imports) so the checkout page can use the same rules.
export { isPostalCode, normalisePhone } from "./contact";

/**
 * Whether the `cf_order` cookie is Secure: always when the shop's address (BETTER_AUTH_URL) is https, and in any
 * production build whose address isn't this machine (localhost, 127.0.0.1, ::1). Only a production build run locally
 * over plain http (the journeys, CI) goes without it: Safari's engine (WebKit) won't store a Secure cookie on
 * http://localhost, while Chromium will. Better Auth decides its own cookies from the same address.
 */
export function orderCookieSecure(siteUrl: string, nodeEnv: string | undefined): boolean {
  let url: URL;
  try {
    url = new URL(siteUrl);
  } catch {
    return true;
  }
  if (url.protocol === "https:") return true;
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  return nodeEnv === "production" && !local;
}
