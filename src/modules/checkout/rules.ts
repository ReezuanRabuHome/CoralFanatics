/**
 * Checkout rules with no database: Singapore days and windows (collection's from the chosen outlet's opening hours),
 * totals, the livestock terms version and
 * contact-detail formats. The checkout page shows what these return, and placeOrder checks the shopper's
 * choices against the same functions, so the page and the server can't disagree.
 */
import { createHash } from "node:crypto";
import { DAYS, type Day, type OpeningHours } from "@/lib/stores";
import { deliveryFeeFor, type DeliveryFee } from "./fees";

export type Method = "COLLECTION" | "DELIVERY";
export type CheckoutDate = { value: string; label: string };

/** How many days the shopper can choose from. */
export const CHECKOUT_DAYS = 6;
/** Same-day collection closes this long before a window ends. */
export const COLLECTION_CUTOFF_MS = 2 * 3_600_000;
/** How far ahead collection looks for its six open days (an outlet open one day a week still gets a few). */
const LOOK_AHEAD_DAYS = 28;
/** An open day shorter than this is one window; longer days are split in two. */
const ONE_WINDOW_MINUTES = 4 * 60;

const SINGAPORE_OFFSET_MS = 8 * 3_600_000; // UTC+8, no daylight saving
const DAY_MS = 86_400_000;

/** Days since 1 Jan 1970 in Singapore. */
const singaporeDay = (d: Date) => Math.floor((d.getTime() + SINGAPORE_OFFSET_MS) / DAY_MS);
const valueOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const labelOf = (day: number) => new Date(day * DAY_MS).toLocaleDateString("en-SG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
/** The weekday of a Singapore day number (1 Jan 1970 was a Thursday). */
const weekdayOf = (day: number): Day => DAYS[(((day + 3) % 7) + 7) % 7]!;

/** The weekday and the minutes after midnight at `now` in Singapore (the homepage's "today" strip reads hours with it). */
export function singaporeClock(now: Date): { day: Day; tomorrow: Day; minutes: number } {
  const day = singaporeDay(now);
  const minutes = Math.floor((now.getTime() + SINGAPORE_OFFSET_MS - day * DAY_MS) / 60_000);
  return { day: weekdayOf(day), tomorrow: weekdayOf(day + 1), minutes };
}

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

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/**
 * An outlet's collection windows on a weekday, from its opening hours (outlets design, decision 5). The rule: a day
 * open at least 4 hours is split in two at the whole hour nearest its middle, a half hour rounding up (Changi Road,
 * 12pm to 8pm: 12:00 – 16:00 and 16:00 – 20:00, the two windows the shop used before; Yishun, 12pm to 7pm: 12:00 –
 * 16:00 and 16:00 – 19:00). A shorter day is one window, its whole opening. A closed day has none.
 */
export function windowsOfDay(hours: OpeningHours, day: Day): string[] {
  const h = hours[day];
  if (!h) return [];
  const open = minutes(h.opens);
  const close = minutes(h.closes);
  if (close <= open) return [];
  if (close - open < ONE_WINDOW_MINUTES) return [`${h.opens} – ${h.closes}`];
  const split = Math.ceil((open + close) / 2 / 60) * 60;
  return [`${h.opens} – ${hhmm(split)}`, `${hhmm(split)} – ${h.closes}`];
}

/** Windows on a Singapore day that are still open at `now` (each closes 2 hours before it ends). */
function openWindowsOn(day: number, now: Date, windows: readonly string[]): string[] {
  return windows.filter((s) => {
    const w = parseWindow(s);
    if (!w) return false;
    const endsAt = day * DAY_MS + w.end * 60_000 - SINGAPORE_OFFSET_MS;
    return now.getTime() < endsAt - COLLECTION_CUTOFF_MS;
  });
}

/** The windows a collection at an outlet with these hours offers on a Singapore day, still open at `now`. */
const collectionOn = (day: number, now: Date, hours: OpeningHours) => openWindowsOn(day, now, windowsOfDay(hours, weekdayOf(day)));

/**
 * The days the shopper can choose. Collection: the next 6 days the outlet is open, from today while one of today's
 * windows is still open (until 2 hours before it ends); a closed day (Yishun's Sunday) is skipped. Delivery: the next
 * 6 days from tomorrow (its days are still to be confirmed, Q3; the Owner words them in Store details).
 */
export function checkoutDates(now: Date, method: "DELIVERY"): CheckoutDate[];
export function checkoutDates(now: Date, method: "COLLECTION", hours: OpeningHours): CheckoutDate[];
export function checkoutDates(now: Date, method: Method, hours?: OpeningHours): CheckoutDate[];
export function checkoutDates(now: Date, method: Method, hours: OpeningHours = {}): CheckoutDate[] {
  const today = singaporeDay(now);
  if (method === "DELIVERY") return Array.from({ length: CHECKOUT_DAYS }, (_, i) => ({ value: valueOf(today + 1 + i), label: labelOf(today + 1 + i) }));
  const out: CheckoutDate[] = [];
  for (let day = today; day <= today + LOOK_AHEAD_DAYS && out.length < CHECKOUT_DAYS; day++)
    if (collectionOn(day, now, hours).length) out.push({ value: valueOf(day), label: labelOf(day) });
  return out;
}

/** Every window an outlet with these hours offers on a `YYYY-MM-DD` day, whatever the time now (none for a closed day). */
export function collectionWindowsOn(date: string, hours: OpeningHours): string[] {
  const day = dayOf(date);
  return day === null ? [] : windowsOfDay(hours, weekdayOf(day));
}

/** The collection windows the shopper can choose on `date` at an outlet with these hours: none for a day outside the list. */
export function collectionWindowsFor(date: string, now: Date, hours: OpeningHours): string[] {
  const day = dayOf(date);
  if (day === null || !checkoutDates(now, "COLLECTION", hours).some((d) => d.value === date)) return [];
  return collectionOn(day, now, hours);
}

/**
 * The windows for either method. Collection needs the outlet's hours; delivery offers the shop's delivery times (the
 * Owner's Store details, `deliverySlots`) on its own days, and none when none are passed.
 */
export function windowsFor(method: Method, date: string, now: Date, hours: OpeningHours = {}, deliverySlots: readonly string[] = []): string[] {
  if (method === "COLLECTION") return collectionWindowsFor(date, now, hours);
  return checkoutDates(now, "DELIVERY").some((d) => d.value === date) ? [...deliverySlots] : [];
}

/**
 * Integer cents. Collection is free; delivery adds the fee unless the items reach the free-delivery amount (./fees,
 * with the fee numbers from the Store details).
 * A member discount comes off the items; free delivery is judged on the items before it, so a member never loses free
 * delivery because of their discount (memberships design). No GST: the shop isn't GST-registered.
 */
export function computeTotals(
  lines: { unitCents: number; qty: number }[],
  method: Method,
  fee: DeliveryFee,
  discountCents = 0,
): { subtotalCents: number; deliveryFeeCents: number; gstCents: number; totalCents: number } {
  const subtotalCents = lines.reduce((sum, l) => sum + l.unitCents * l.qty, 0);
  const deliveryFeeCents = deliveryFeeFor(method, subtotalCents, fee);
  return { subtotalCents, deliveryFeeCents, gstCents: 0, totalCents: subtotalCents - discountCents + deliveryFeeCents };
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
