import { first, sgDay, type SearchParams } from "@/modules/shared/table-query";

/**
 * The Reports screen's address and its date maths (pure, so the page, the export route and the unit tests share it).
 * Days are Singapore calendar days written YYYY-MM-DD; weeks start on Monday; months are calendar months. SQL groups
 * paid orders by Singapore day only; these functions roll days up into weeks and months.
 */

export const REPORTS = ["sales", "sections", "livestock", "valuation", "payments"] as const;
export type ReportName = (typeof REPORTS)[number];
export const REPORT_LABEL: Record<ReportName, string> = {
  sales: "Sales",
  sections: "Sales by section",
  livestock: "Livestock",
  valuation: "Inventory valuation",
  payments: "Payments",
};

export const GROUPS = ["day", "week", "month"] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_LABEL: Record<Group, string> = { day: "Day", week: "Week", month: "Month" };

/** A report's filters: Singapore days `from`–`to` (both included) and, for Sales, the grouping. */
export type ReportQuery = { report: ReportName; from: string; to: string; group: Group };
export type DayRange = { from: string; to: string };

/** The longest list part of any report, on screen and in its export. */
export const ROW_LIMIT = 2000;
/** How many Singapore days the default range covers, today included. */
export const DEFAULT_DAYS = 30;

const SGT_MS = 8 * 3_600_000; // UTC+8 all year
const DAY_MS = 86_400_000;

/** A real YYYY-MM-DD calendar day, or undefined. */
function realDay(v: string | undefined): string | undefined {
  const m = v ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return undefined;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v ? v : undefined;
}

const dayDate = (day: string) => new Date(`${day}T00:00:00Z`);
const dayText = (d: Date) => d.toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  return dayText(new Date(dayDate(day).getTime() + n * DAY_MS));
}

/** The Monday on or before the day. */
export function weekStart(day: string): string {
  const back = (dayDate(day).getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  return addDays(day, -back);
}

/** The first of the day's month. */
export const monthStart = (day: string): string => `${day.slice(0, 8)}01`;

/** The bucket a Singapore day falls in: the day itself, its week's Monday, or the first of its month. */
export function bucketOf(day: string, group: Group): string {
  return group === "day" ? day : group === "week" ? weekStart(day) : monthStart(day);
}

function nextBucket(key: string, group: Group): string {
  if (group === "day") return addDays(key, 1);
  if (group === "week") return addDays(key, 7);
  const d = dayDate(key);
  return dayText(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)));
}

/** Every bucket from the one holding `from` to the one holding `to`, in order (at most `limit`). */
export function bucketsBetween(from: string, to: string, group: Group, limit = Infinity): string[] {
  const out: string[] = [];
  const last = bucketOf(to, group);
  for (let k = bucketOf(from, group); k <= last && out.length < limit; k = nextBucket(k, group)) out.push(k);
  return out;
}

const SG = "Asia/Singapore";
const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-SG", { ...opts, timeZone: SG });
const LONG_DAY = fmt({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const MONTH = fmt({ month: "short", year: "numeric" });
const PLAIN_DAY = fmt({ day: "numeric", month: "short", year: "numeric" });
const asSg = (day: string) => new Date(`${day}T00:00:00+08:00`);

/** "Tue 1 Dec 2026", "Week of Mon 30 Nov 2026", "Dec 2026". */
export function bucketLabel(key: string, group: Group): string {
  if (group === "month") return MONTH.format(asSg(key));
  const day = LONG_DAY.format(asSg(key)).replace(",", "");
  return group === "week" ? `Week of ${day}` : day;
}

/** "1 Nov 2026" */
export const plainDay = (day: string) => PLAIN_DAY.format(asSg(day));

/** "1 Nov 2026 – 1 Dec 2026", or the one day. */
export const describeRange = (r: DayRange) => (r.from === r.to ? plainDay(r.from) : `${plainDay(r.from)} – ${plainDay(r.to)}`);

/** The range as instants: Singapore midnight of the first day to the last millisecond of the last day. */
export function rangeInstants(r: DayRange): { from: Date; to: Date } {
  return { from: new Date(dayDate(r.from).getTime() - SGT_MS), to: new Date(dayDate(r.to).getTime() - SGT_MS + DAY_MS - 1) };
}

/** Net over orders, rounded to the cent (half a cent up); null with no orders. */
export function averageCents(netCents: number, orders: number): number | null {
  return orders > 0 ? Math.round(netCents / orders) : null;
}

/** Days with one decimal place (half up), or null. */
export const oneDecimal = (v: number | null): number | null => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);

/**
 * Reads the address. The range defaults to the last 30 Singapore days, today included; a side that isn't a real day
 * takes the default (or is counted back 29 days from the other side); days entered newest first are swapped.
 */
export function parseReportQuery(sp: SearchParams, now: Date = new Date()): ReportQuery {
  const report = (REPORTS as readonly string[]).includes(first(sp.report) ?? "") ? (first(sp.report) as ReportName) : "sales";
  const group = (GROUPS as readonly string[]).includes(first(sp.group) ?? "") ? (first(sp.group) as Group) : "day";
  let from = realDay(first(sp.from));
  let to = realDay(first(sp.to));
  if (!to) to = from && from > sgDay(now) ? from : sgDay(now);
  if (!from) from = addDays(to, -(DEFAULT_DAYS - 1));
  if (from > to) [from, to] = [to, from];
  return { report, from, to, group };
}

/** The address params of a query (every one written, so links keep the range). Inverse of parseReportQuery. */
export function reportQueryToParams(q: ReportQuery): URLSearchParams {
  return new URLSearchParams({ report: q.report, from: q.from, to: q.to, group: q.group });
}
