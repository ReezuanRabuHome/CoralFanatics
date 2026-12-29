import {
  first,
  formatRange,
  parseDayRange,
  parseList,
  parseMoneyRange,
  parseSort,
  type Range,
  type SearchParams,
  type Sort,
} from "@/modules/shared/table-query";
import {
  FULFILMENT_LABEL,
  FULFILMENT_STATUSES,
  METHOD_LABEL,
  METHODS,
  PAYMENT_LABEL,
  PAYMENT_STATUSES,
  type FulfilmentMethod,
  type FulfilmentStatus,
  type PaymentStatus,
} from "./fulfilment";

/**
 * The Orders list's tab, filters and sort, as read (and checked) from the page address (Phase 6 spec, Goal 1 and
 * Decision 5). Pure, so the page, the export and the tests read the address the same way.
 */
export const ORDER_TABS = ["fulfil", "collections-today", "deliveries-today", "pre-orders", "awaiting-payment", "review", "all"] as const;
export type OrderTab = (typeof ORDER_TABS)[number];

export const TAB_LABEL: Record<OrderTab, string> = {
  fulfil: "To fulfil",
  "collections-today": "Today's collections",
  "deliveries-today": "Today's deliveries",
  "pre-orders": "Waiting for pre-orders",
  "awaiting-payment": "Awaiting payment",
  review: "Needs review",
  all: "All",
};

export const ORDER_SORTS = ["number", "placed", "customer", "total", "payment", "fulfilment", "method", "scheduled"] as const;
export type OrderSortKey = (typeof ORDER_SORTS)[number];

export const SORT_LABEL: Record<OrderSortKey, string> = {
  number: "Order",
  placed: "Placed",
  customer: "Customer",
  total: "Total",
  payment: "Payment",
  fulfilment: "Fulfilment",
  method: "Method",
  scheduled: "Scheduled",
};

export type OrderQuery = {
  tab: OrderTab;
  /** Order number, customer name or phone (and email, for those who may see emails). */
  q?: string;
  payment?: PaymentStatus[];
  fulfilment?: FulfilmentStatus[];
  method?: FulfilmentMethod[];
  /** Outlets (outlets design): collections at these outlets, and deliveries with a line held at one of them. */
  outletIds?: string[];
  /** Singapore days the order was placed. */
  placed?: Range<Date>;
  /** Singapore days the collection or delivery is scheduled for. */
  scheduled?: Range<Date>;
  total?: Range<number>;
  /** Placed more than this many minutes ago (the Overview's "awaiting payment for over 10 minutes" link). */
  waiting?: number;
  sort?: Sort<OrderSortKey>;
};

const isTab = (v: string): v is OrderTab => (ORDER_TABS as readonly string[]).includes(v);
const isPayment = (v: string) => (PAYMENT_STATUSES as readonly string[]).includes(v);
const isFulfilment = (v: string) => (FULFILMENT_STATUSES as readonly string[]).includes(v);
const isMethod = (v: string) => (METHODS as readonly string[]).includes(v);
/** Outlet ids: cuid2, or the founding outlets' own ids (outlet_changi_road). */
const isOutletId = (v: string) => /^[a-z0-9_]{1,40}$/i.test(v);

/** Whole minutes, 1 to 1,440 (a day), or nothing. */
function parseWaiting(v: string | undefined): number | undefined {
  if (!v || !/^\d{1,4}$/.test(v)) return undefined;
  const n = Number(v);
  return n >= 1 && n <= 1440 ? n : undefined;
}

export function parseOrderQuery(sp: SearchParams): OrderQuery {
  const tab = first(sp.tab);
  const out: OrderQuery = {
    tab: tab && isTab(tab) ? tab : "fulfil",
    q: first(sp.q)?.slice(0, 100),
    payment: parseList(first(sp.payment), isPayment) as PaymentStatus[] | undefined,
    fulfilment: parseList(first(sp.fulfilment), isFulfilment) as FulfilmentStatus[] | undefined,
    method: parseList(first(sp.method), isMethod) as FulfilmentMethod[] | undefined,
    outletIds: parseList(first(sp.outlet), isOutletId),
    placed: parseDayRange(first(sp.placed)),
    scheduled: parseDayRange(first(sp.scheduled)),
    total: parseMoneyRange(first(sp.total)),
    waiting: parseWaiting(first(sp.waiting)),
    sort: parseSort(first(sp.sort), first(sp.dir), ORDER_SORTS),
  };
  for (const k of Object.keys(out) as (keyof OrderQuery)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** The address form of a query (inverse of parseOrderQuery); empty values and the default tab are left out. */
export function orderQueryToParams(q: Partial<OrderQuery>): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  if (q.tab && q.tab !== "fulfil") p.set("tab", q.tab);
  set("q", q.q);
  set("payment", q.payment?.join(","));
  set("fulfilment", q.fulfilment?.join(","));
  set("method", q.method?.join(","));
  set("outlet", q.outletIds?.join(","));
  set("placed", formatRange(q.placed, "day"));
  set("scheduled", formatRange(q.scheduled, "day"));
  set("total", formatRange(q.total, "money"));
  if (q.waiting) p.set("waiting", String(q.waiting));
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
export function describeOrderFilters(q: Partial<OrderQuery>, outlets: Map<string, string> = new Map()): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  if (q.q) out.push({ param: "q", text: `Search: ${q.q}` });
  if (q.payment?.length) out.push({ param: "payment", text: `Payment: ${q.payment.map((s) => PAYMENT_LABEL[s]).join(", ")}` });
  if (q.fulfilment?.length) out.push({ param: "fulfilment", text: `Fulfilment: ${q.fulfilment.map((s) => FULFILMENT_LABEL[s]).join(", ")}` });
  if (q.method?.length) out.push({ param: "method", text: `Method: ${q.method.map((m) => METHOD_LABEL[m]).join(", ")}` });
  if (q.outletIds?.length) out.push({ param: "outlet", text: `Outlet: ${q.outletIds.map((i) => outlets.get(i) ?? "(removed)").join(", ")}` });
  if (q.placed) out.push({ param: "placed", text: `Placed: ${rangeText(q.placed, day)}` });
  if (q.scheduled) out.push({ param: "scheduled", text: `Scheduled: ${rangeText(q.scheduled, day)}` });
  if (q.total) out.push({ param: "total", text: `Total: ${rangeText(q.total, money)}` });
  if (q.waiting) out.push({ param: "waiting", text: `Placed over ${q.waiting} ${q.waiting === 1 ? "minute" : "minutes"} ago` });
  return out;
}

/** Tabs about work to do run soonest first; the others newest first. */
export const runsSoonestFirst = (tab: OrderTab) => tab === "fulfil" || tab === "collections-today" || tab === "deliveries-today";

export function describeOrderSort(sort: OrderQuery["sort"], tab: OrderTab): string {
  if (!sort) return runsSoonestFirst(tab) ? "Soonest scheduled first" : "Newest first";
  return `${SORT_LABEL[sort.key]}, ${sort.dir === "asc" ? "low to high / A to Z / oldest first" : "high to low / Z to A / newest first"}`;
}
