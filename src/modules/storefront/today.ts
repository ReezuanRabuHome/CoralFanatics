/**
 * The homepage's "today" strip (livelier look, part A): short facts built only from the shop's own data, so nothing
 * on it is made up. Pure, so it is unit-tested (tests/unit/today-strip.test.ts); the homepage reads the data.
 */
import { formatPriceShort } from "@/lib/money";
import { clockTime, type OpeningHours } from "@/lib/stores";
import { singaporeClock } from "@/modules/checkout/rules";
import type { DeliveryFee } from "@/modules/checkout/fees";

/** The strip counts the corals listed on this many Singapore days, today included. */
export const NEW_CORAL_DAYS = 7;

const SINGAPORE_OFFSET_MS = 8 * 3_600_000; // UTC+8, no daylight saving
const DAY_MS = 86_400_000;

/** Midnight in Singapore at the start of the first of the last `days` days (today included), as a UTC instant. */
export function listedSince(now: Date, days: number = NEW_CORAL_DAYS): Date {
  const today = Math.floor((now.getTime() + SINGAPORE_OFFSET_MS) / DAY_MS);
  return new Date((today - (days - 1)) * DAY_MS - SINGAPORE_OFFSET_MS);
}

const minutesOf = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};

/** One outlet today, in Singapore time: "Changi Road open today until 8pm", "Yishun closed today"… */
export function outletToday(shortName: string, hours: OpeningHours, now: Date): string {
  const { day, tomorrow, minutes } = singaporeClock(now);
  const h = hours[day];
  if (!h) return `${shortName} closed today`;
  if (minutes < minutesOf(h.opens)) return `${shortName} open today, ${clockTime(h.opens)} to ${clockTime(h.closes)}`;
  if (minutes < minutesOf(h.closes)) return `${shortName} open today until ${clockTime(h.closes)}`;
  const next = hours[tomorrow];
  return next ? `${shortName} open tomorrow from ${clockTime(next.opens)}` : `${shortName} closed now`;
}

/**
 * "Delivery S$15, free from S$200"; "Delivery S$15" when free-from is 0 (never free); "Free delivery" when there is
 * no fee: the three cases of checkout's own rule (deliveryFeeAt in src/modules/checkout/fees.ts), so the strip never
 * names a fee checkout doesn't charge (tests/unit/today-strip.test.ts checks the two agree).
 */
export function deliveryRule(fee: DeliveryFee): string {
  if (fee.feeCents === 0) return "Free delivery";
  if (fee.freeFromCents === 0) return `Delivery ${formatPriceShort(fee.feeCents)}`;
  return `Delivery ${formatPriceShort(fee.feeCents)}, free from ${formatPriceShort(fee.freeFromCents)}`;
}

/**
 * The strip's facts, in order: corals listed in the last 7 days (left out at 0), each open outlet's hours today, the
 * delivery rule.
 */
export function todayFacts(input: {
  now: Date;
  newCoralCount: number;
  outlets: readonly { shortName: string; hours: OpeningHours }[];
  deliveryFee: DeliveryFee;
}): string[] {
  const facts: string[] = [];
  const n = input.newCoralCount;
  if (n > 0) facts.push(`${n} ${n === 1 ? "coral" : "corals"} listed in the last ${NEW_CORAL_DAYS} days`);
  for (const o of input.outlets) facts.push(outletToday(o.shortName, o.hours, input.now));
  facts.push(deliveryRule(input.deliveryFee));
  return facts;
}
