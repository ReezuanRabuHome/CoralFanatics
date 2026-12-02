/**
 * How an outlet's address and opening hours read on the shop, in emails and in the admin. Pure functions over an
 * outlet's facts (the Outlet table since the outlets design of 2 Dec 2026; src/modules/outlets/read.ts loads them).
 */

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
export type Day = (typeof DAYS)[number];

/** Times are 24-hour "HH:MM", Singapore time; a day missing is a closed day. */
export type OpeningHours = Partial<Record<Day, { opens: string; closes: string }>>;

/** What every outlet reader needs to print an outlet. */
export type OutletFacts = {
  name: string;
  /** The street lines, without "Singapore" and the postal code. */
  addressLines: readonly string[];
  postalCode: string;
  hours: OpeningHours;
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The opening hours from a stored JSON value: only the seven day names, each with valid "HH:MM" times that open
 * before they close. Anything else is dropped (read as closed), so a damaged row can never offer a wrong window.
 */
export function readHours(value: unknown): OpeningHours {
  const out: OpeningHours = {};
  if (!value || typeof value !== "object") return out;
  for (const d of DAYS) {
    const h = (value as Record<string, unknown>)[d] as { opens?: unknown; closes?: unknown } | undefined;
    if (!h || typeof h.opens !== "string" || typeof h.closes !== "string") continue;
    if (!HHMM.test(h.opens) || !HHMM.test(h.closes) || h.opens >= h.closes) continue;
    out[d] = { opens: h.opens, closes: h.closes };
  }
  return out;
}

/** The address as lines: the street lines, then "Singapore 419728". */
export const storeAddressLines = (s: OutletFacts): string[] => [...s.addressLines, `Singapore ${s.postalCode}`];

/** The address on one line. */
export const storeAddress = (s: OutletFacts): string => storeAddressLines(s).join(", ");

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
export function storeHoursLines(s: Pick<OutletFacts, "hours">): string[] {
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
  if (closed.length) lines.push(closed.length === 7 ? "Closed every day" : `Closed on ${closed.join(" and ")}`);
  return lines;
}

/** "Yishun: 236 Yishun Ring Road, Singapore 760236. Monday to Saturday, 12pm to 7pm. Closed on Sunday." */
export const storeSummary = (s: OutletFacts): string => `${s.name}: ${storeAddress(s)}. ${storeHoursLines(s).join(". ")}.`;
