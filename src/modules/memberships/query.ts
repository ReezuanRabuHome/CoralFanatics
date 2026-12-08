import { first, formatRange, parseDayRange, parseIntRange, parseList, parseSort, type Range, type SearchParams, type Sort } from "@/modules/shared/table-query";
import { STATE_LABEL, type MemberState } from "./rules";

/**
 * The Members list's filters and sort, as read (and checked) from the page address (memberships design). Pure, so the
 * page, the export and the tests read the address the same way. Same shape as src/modules/customers/query.ts.
 */
export const MEMBER_SORTS = ["name", "ends", "orders", "saved"] as const;
export type MemberSortKey = (typeof MEMBER_SORTS)[number];

export const SORT_LABEL: Record<MemberSortKey, string> = { name: "Name", ends: "Ends", orders: "Orders", saved: "Saved" };

export const MEMBER_STATES: readonly MemberState[] = ["NOT_STARTED", "ACTIVE", "ENDING_SOON", "ENDED"];

export type MemberQuery = {
  /** Name, email, phone or code. */
  q?: string;
  status?: MemberState[];
  /** Singapore days of the end day. */
  ends?: Range<Date>;
  /** The rate, in whole percent. */
  rate?: Range<number>;
  sort?: Sort<MemberSortKey>;
};

const isState = (v: string) => (MEMBER_STATES as readonly string[]).includes(v);

export function parseMemberQuery(sp: SearchParams): MemberQuery {
  const out: MemberQuery = {
    q: first(sp.q)?.slice(0, 100),
    status: parseList(first(sp.status), isState) as MemberState[] | undefined,
    ends: parseDayRange(first(sp.ends)),
    rate: parseIntRange(first(sp.rate)),
    sort: parseSort(first(sp.sort), first(sp.dir), MEMBER_SORTS),
  };
  for (const k of Object.keys(out) as (keyof MemberQuery)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** The address form of a query (inverse of parseMemberQuery); empty values are left out. */
export function memberQueryToParams(q: MemberQuery): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  set("q", q.q);
  set("status", q.status?.join(","));
  set("ends", formatRange(q.ends, "day"));
  set("rate", formatRange(q.rate, "int"));
  if (q.sort) {
    p.set("sort", q.sort.key);
    p.set("dir", q.sort.dir);
  }
  return p;
}

const day = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" }).format(d);
function rangeText<T>(r: Range<T>, f: (v: T) => string): string {
  if (r.from !== undefined && r.to !== undefined) return `${f(r.from)} – ${f(r.to)}`;
  return r.from !== undefined ? `from ${f(r.from)}` : `up to ${f(r.to!)}`;
}

/** The active filters in plain words, one per address param (the filter chips and the export's "About" sheet). */
export function describeMemberFilters(q: MemberQuery): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  if (q.q) out.push({ param: "q", text: `Search: ${q.q}` });
  if (q.status?.length) out.push({ param: "status", text: `Status: ${q.status.map((s) => STATE_LABEL[s]).join(", ")}` });
  if (q.ends) out.push({ param: "ends", text: `Ends: ${rangeText(q.ends, day)}` });
  if (q.rate) out.push({ param: "rate", text: `Rate: ${rangeText(q.rate, (v) => `${v}%`)}` });
  return out;
}

export const DEFAULT_SORT_LABEL = "Ends, soonest first";

export function describeMemberSort(sort: MemberQuery["sort"]): string {
  if (!sort) return DEFAULT_SORT_LABEL;
  return `${SORT_LABEL[sort.key]}, ${sort.dir === "asc" ? "low to high / A to Z / oldest first" : "high to low / Z to A / newest first"}`;
}
