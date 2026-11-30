/**
 * Reading table filters and sort from a page address. Shared by admin lists (livestock now, counted
 * products in Part 2). Anything malformed or unknown is dropped, never passed on to a query.
 *
 * Address formats: ranges are "from~to" (either side may be empty); lists are comma-separated.
 * Money is in dollars (e.g. 85.50) and comes back in cents. Days are Singapore calendar days.
 */
export type Range<T> = { from?: T; to?: T };
export type SearchParams = Record<string, string | string[] | undefined>;
export type Sort<K extends string> = { key: K; dir: "asc" | "desc" };

const SGT_MS = 8 * 3_600_000; // Singapore is UTC+8 all year (no daylight saving).
const DAY_MS = 86_400_000;

/** The first value of a (possibly repeated) param, trimmed, or undefined. */
export function first(v: string | string[] | undefined): string | undefined {
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s : undefined;
}

/** The first value of each param of an address, for readers that take a plain record (a repeated param reads as its first). */
export function firstParams(sp: URLSearchParams): SearchParams {
  const out: SearchParams = {};
  for (const [k, v] of sp) if (!Object.hasOwn(out, k)) out[k] = v;
  return out;
}

function range<T extends number>(s: string | undefined, read: (side: string) => T | undefined): Range<T> | undefined {
  if (!s || s.length > 60) return undefined;
  const parts = s.split("~");
  if (parts.length !== 2) return undefined;
  const from = parts[0]!.trim() ? read(parts[0]!.trim()) : undefined;
  const to = parts[1]!.trim() ? read(parts[1]!.trim()) : undefined;
  if (from === undefined && to === undefined) return undefined;
  // Entered high to low ("200~50"): the same as "50~200".
  if (from !== undefined && to !== undefined && from > to) return { from: to, to: from };
  return { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
}

export function parseMoneyRange(s?: string): Range<number> | undefined {
  return range(s, (v) => (/^\d{1,7}(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : undefined));
}

export function parseIntRange(s?: string): Range<number> | undefined {
  return range(s, (v) => (/^\d{1,6}$/.test(v) ? Number(v) : undefined));
}

/** Singapore midnight (as a UTC instant) of a YYYY-MM-DD calendar day, or undefined if it isn't a real date. */
function sgMidnight(v: string): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return undefined;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const utc = Date.UTC(y, mo - 1, d);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return undefined;
  return new Date(utc - SGT_MS);
}

/** "from~to" Singapore days: from the first day's midnight to the instant before the day after the last. */
export function parseDayRange(s?: string): Range<Date> | undefined {
  if (!s) return undefined;
  const parts = s.split("~");
  if (parts.length !== 2) return undefined;
  let from = sgMidnight(parts[0]!.trim());
  let toStart = sgMidnight(parts[1]!.trim());
  if (from && toStart && from > toStart) [from, toStart] = [toStart, from]; // entered newest first
  const to = toStart ? new Date(toStart.getTime() + DAY_MS - 1) : undefined;
  if (!from && !to) return undefined;
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

export function parseList(s: string | undefined, ok: (v: string) => boolean, max = 100): string[] | undefined {
  if (!s) return undefined;
  const out = [...new Set(s.split(",").map((v) => v.trim()))].filter((v) => v && ok(v)).slice(0, max);
  return out.length ? out : undefined;
}

export function parseSort<K extends string>(sort: string | undefined, dir: string | undefined, keys: readonly K[]): Sort<K> | undefined {
  if (!sort || !(keys as readonly string[]).includes(sort)) return undefined;
  return { key: sort as K, dir: dir === "desc" ? "desc" : "asc" };
}

/** The Singapore calendar day of an instant, as YYYY-MM-DD. */
export function sgDay(d: Date): string {
  return new Date(d.getTime() + SGT_MS).toISOString().slice(0, 10);
}

/** A range in its address form ("from~to"), or "" when empty. Inverse of the parse functions. */
export function formatRange(r: Range<number> | Range<Date> | undefined, kind: "money" | "int" | "day"): string {
  if (!r || (r.from === undefined && r.to === undefined)) return "";
  const side = (v: number | Date | undefined) =>
    v === undefined ? "" : kind === "day" ? sgDay(v as Date) : kind === "money" ? String((v as number) / 100) : String(v);
  return `${side(r.from)}~${side(r.to)}`;
}
