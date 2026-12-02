import { DAYS, type Day, type ShopStore } from "@/config/placeholders";

/**
 * How a store's address and opening hours read on the shop, in emails and in the admin. Pure functions over the
 * facts in src/config/placeholders.ts.
 */

/** The address as lines: the street lines, then "Singapore 419728". */
export const storeAddressLines = (s: ShopStore): string[] => [...s.addressLines, `Singapore ${s.postalCode}`];

/** The address on one line. */
export const storeAddress = (s: ShopStore): string => storeAddressLines(s).join(", ");

/** "12:00" → "12pm", "19:30" → "7.30pm". */
export function clockTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}${m ? `.${String(m).padStart(2, "0")}` : ""}${h < 12 ? "am" : "pm"}`;
}

const dayRange = (days: Day[]) => (days.length === 1 ? days[0]! : `${days[0]} to ${days[days.length - 1]}`);

/**
 * The opening hours as lines: runs of days in a row with the same hours ("Monday to Saturday, 12pm to 7pm"), then the
 * closed days ("Closed on Sunday").
 */
export function storeHoursLines(s: ShopStore): string[] {
  const runs: { days: Day[]; text: string }[] = [];
  const closed: Day[] = [];
  let last: string | null = null;
  for (const d of DAYS) {
    const h = s.hours[d];
    if (!h) {
      closed.push(d);
      last = null;
      continue;
    }
    const text = `${clockTime(h.opens)} to ${clockTime(h.closes)}`;
    if (text === last) runs[runs.length - 1]!.days.push(d);
    else runs.push({ days: [d], text });
    last = text;
  }
  const lines = runs.map((r) => `${dayRange(r.days)}, ${r.text}`);
  if (closed.length) lines.push(`Closed on ${closed.join(" and ")}`);
  return lines;
}

/** "Yishun: 236 Yishun Ring Road, Singapore 760236. Monday to Saturday, 12pm to 7pm. Closed on Sunday." */
export const storeSummary = (s: ShopStore): string => `${s.name}: ${storeAddress(s)}. ${storeHoursLines(s).join(". ")}.`;
