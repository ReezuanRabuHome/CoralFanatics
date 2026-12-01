import {
  first,
  formatRange,
  parseDayRange,
  parseIntRange,
  parseList,
  parseMoneyRange,
  parseSort,
  type Range,
  type SearchParams,
  type Sort,
} from "@/modules/shared/table-query";

/**
 * The Customers list's filters and sort, as read (and checked) from the page address (Phase 6 spec, Goal 5).
 * Pure, so the page, the export and the tests read the address the same way.
 */
export const CUSTOMER_SORTS = ["name", "orders", "spent", "last"] as const;
export type CustomerSortKey = (typeof CUSTOMER_SORTS)[number];

export const SORT_LABEL: Record<CustomerSortKey, string> = { name: "Name", orders: "Orders", spent: "Total spent", last: "Last order" };

export const CONSENT_VALUES = ["YES", "NO"] as const;
export type Consent = (typeof CONSENT_VALUES)[number];
export const CONSENT_LABEL: Record<Consent, string> = { YES: "Yes", NO: "No" };

export type CustomerQuery = {
  /** Name or phone (and email, for those who may see emails). */
  q?: string;
  /** Marketing consent (only for those who may see it). */
  consent?: Consent[];
  /** Paid orders. */
  orders?: Range<number>;
  /** Total spent, in cents. */
  spent?: Range<number>;
  /** Singapore days of the last order. */
  last?: Range<Date>;
  sort?: Sort<CustomerSortKey>;
};

const isConsent = (v: string) => (CONSENT_VALUES as readonly string[]).includes(v);

export function parseCustomerQuery(sp: SearchParams): CustomerQuery {
  const out: CustomerQuery = {
    q: first(sp.q)?.slice(0, 100),
    consent: parseList(first(sp.consent), isConsent) as Consent[] | undefined,
    orders: parseIntRange(first(sp.orders)),
    spent: parseMoneyRange(first(sp.spent)),
    last: parseDayRange(first(sp.last)),
    sort: parseSort(first(sp.sort), first(sp.dir), CUSTOMER_SORTS),
  };
  for (const k of Object.keys(out) as (keyof CustomerQuery)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** The address form of a query (inverse of parseCustomerQuery); empty values are left out. */
export function customerQueryToParams(q: CustomerQuery): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  set("q", q.q);
  set("consent", q.consent?.join(","));
  set("orders", formatRange(q.orders, "int"));
  set("spent", formatRange(q.spent, "money"));
  set("last", formatRange(q.last, "day"));
  if (q.sort) {
    p.set("sort", q.sort.key);
    p.set("dir", q.sort.dir);
  }
  return p;
}

const money = (c: number) => `S$${(c / 100).toFixed(2)}`;
const day = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" }).format(d);
function rangeText<T>(r: Range<T>, f: (v: T) => string): string {
  if (r.from !== undefined && r.to !== undefined) return `${f(r.from)} – ${f(r.to)}`;
  return r.from !== undefined ? `from ${f(r.from)}` : `up to ${f(r.to!)}`;
}

/** The active filters in plain words, one per address param (the filter chips and the export's "About" sheet). */
export function describeCustomerFilters(q: CustomerQuery): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  if (q.q) out.push({ param: "q", text: `Search: ${q.q}` });
  if (q.consent?.length) out.push({ param: "consent", text: `Marketing consent: ${q.consent.map((c) => CONSENT_LABEL[c]).join(", ")}` });
  if (q.orders) out.push({ param: "orders", text: `Orders: ${rangeText(q.orders, String)}` });
  if (q.spent) out.push({ param: "spent", text: `Total spent: ${rangeText(q.spent, money)}` });
  if (q.last) out.push({ param: "last", text: `Last order: ${rangeText(q.last, day)}` });
  return out;
}

export const DEFAULT_SORT_LABEL = "Last order, newest first";

export function describeCustomerSort(sort: CustomerQuery["sort"]): string {
  if (!sort) return DEFAULT_SORT_LABEL;
  return `${SORT_LABEL[sort.key]}, ${sort.dir === "asc" ? "low to high / A to Z / oldest first" : "high to low / Z to A / newest first"}`;
}
