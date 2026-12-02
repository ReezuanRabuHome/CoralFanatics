import { first, formatRange, parseDayRange, parseList, parseSort, type Range, type SearchParams, type Sort } from "@/modules/shared/table-query";
import type { StockState } from "./stock";

/** The stock list's and movement history's filters, read (and checked) from the page address. */
export const STOCK_SORTS = ["product", "size", "sku", "category", "onHand", "reserved", "available", "threshold", "state"] as const;
export type StockSortKey = (typeof STOCK_SORTS)[number];
export const STOCK_STATES: readonly StockState[] = ["low", "out", "ok"];

export type StockQuery = {
  q?: string;
  /** Rows at these outlets only. */
  outletIds?: string[];
  categoryIds?: string[];
  productIds?: string[];
  state?: StockState[];
  /** Only sizes of published products (what the Overview counts). */
  published?: boolean;
  sort?: Sort<StockSortKey>;
};

export const MOVEMENT_TYPES = [
  "RECEIVED",
  "SALE_IN_STORE",
  "ADJUSTMENT",
  "DAMAGE",
  "LIVESTOCK_LOSS",
  "RETURN",
  "SALE_ONLINE",
  "STATUS_CHANGE",
  "REVERSAL",
  "TRANSFER",
] as const;
export type MovementTypeValue = (typeof MOVEMENT_TYPES)[number];
export const MOVEMENT_LABEL: Record<MovementTypeValue, string> = {
  RECEIVED: "Received delivery",
  SALE_IN_STORE: "In-store sale",
  ADJUSTMENT: "Count correction",
  DAMAGE: "Damaged",
  LIVESTOCK_LOSS: "Livestock loss",
  RETURN: "Return",
  SALE_ONLINE: "Online sale",
  STATUS_CHANGE: "Status change",
  REVERSAL: "Reversal",
  TRANSFER: "Moved between outlets",
};
export const STATE_LABEL: Record<StockState, string> = { low: "Low", out: "Out", ok: "In stock" };
export const STOCK_SORT_LABEL: Record<StockSortKey, string> = {
  product: "Product",
  size: "Size",
  sku: "SKU",
  category: "Category",
  onHand: "On hand",
  reserved: "Reserved",
  available: "Available",
  threshold: "Low-stock number",
  state: "Stock",
};

/** The history page shows the newest 500 changes; the Excel export (the till sheet) goes up to 5,000. */
export const MOVEMENT_PAGE_LIMIT = 500;
export const MOVEMENT_EXPORT_LIMIT = 5000;
export const movementTruncationNote = (limit: number) => `Showing the newest ${limit}. Export or narrow the dates to see more.`;
export const movementExportNote = (limit: number) => `Only the newest ${limit.toLocaleString("en")} matching changes. Narrow the dates to see the rest.`;

export type MovementQuery = {
  productIds?: string[];
  /** Changes at these outlets (a move counts at both ends). */
  outletIds?: string[];
  types?: MovementTypeValue[];
  userIds?: string[];
  /** Singapore days. */
  on?: Range<Date>;
  reference?: string;
};

const isId = (v: string) => /^[a-z0-9]{20,40}$/i.test(v); // database ids are cuid2
/** Outlet ids: cuid2, or the founding outlets' own ids (outlet_changi_road). */
const isOutletId = (v: string) => /^[a-z0-9_]{1,40}$/i.test(v);
const oneOf =
  <T extends string>(all: readonly T[]) =>
  (v: string) =>
    (all as readonly string[]).includes(v);

function clean<T extends object>(out: T): T {
  for (const k of Object.keys(out) as (keyof T)[]) if (out[k] === undefined) delete out[k];
  return out;
}

export function parseStockQuery(sp: SearchParams): StockQuery {
  return clean<StockQuery>({
    q: first(sp.q)?.slice(0, 100),
    outletIds: parseList(first(sp.outlet), isOutletId),
    categoryIds: parseList(first(sp.cat), isId),
    productIds: parseList(first(sp.product), isId),
    state: parseList(first(sp.state), oneOf(STOCK_STATES)) as StockState[] | undefined,
    published: first(sp.published) === "1" ? true : undefined,
    sort: parseSort(first(sp.sort), first(sp.dir), STOCK_SORTS),
  });
}

export function stockQueryToParams(q: Partial<StockQuery>): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  set("q", q.q);
  set("outlet", q.outletIds?.join(","));
  set("cat", q.categoryIds?.join(","));
  set("product", q.productIds?.join(","));
  set("state", q.state?.join(","));
  set("published", q.published ? "1" : undefined);
  if (q.sort) {
    p.set("sort", q.sort.key);
    p.set("dir", q.sort.dir);
  }
  return p;
}

export function parseMovementQuery(sp: SearchParams): MovementQuery {
  return clean<MovementQuery>({
    productIds: parseList(first(sp.product), isId),
    outletIds: parseList(first(sp.outlet), isOutletId),
    types: parseList(first(sp.type), oneOf(MOVEMENT_TYPES)) as MovementTypeValue[] | undefined,
    userIds: parseList(first(sp.user), isId),
    on: parseDayRange(first(sp.on)),
    reference: first(sp.ref)?.slice(0, 100),
  });
}

export function movementQueryToParams(q: Partial<MovementQuery>): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  set("product", q.productIds?.join(","));
  set("outlet", q.outletIds?.join(","));
  set("type", q.types?.join(","));
  set("user", q.userIds?.join(","));
  set("on", formatRange(q.on, "day"));
  set("ref", q.reference);
  return p;
}

const day = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" }).format(d);
const list = (ids: string[], m: Map<string, string>) => ids.map((i) => m.get(i) ?? "(removed)").join(", ");

export function describeStockFilters(
  q: Partial<StockQuery>,
  names: { categories: Map<string, string>; products: Map<string, string>; outlets?: Map<string, string> },
): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  if (q.q) out.push({ param: "q", text: `Search: ${q.q}` });
  if (q.outletIds?.length) out.push({ param: "outlet", text: `Outlet: ${list(q.outletIds, names.outlets ?? new Map())}` });
  if (q.categoryIds?.length) out.push({ param: "cat", text: `Category: ${list(q.categoryIds, names.categories)}` });
  if (q.productIds?.length) out.push({ param: "product", text: `Product: ${list(q.productIds, names.products)}` });
  if (q.state?.length) out.push({ param: "state", text: `Stock: ${q.state.map((s) => STATE_LABEL[s]).join(", ")}` });
  if (q.published) out.push({ param: "published", text: "Published products only" });
  return out;
}

export function describeStockSort(sort: StockQuery["sort"]): string {
  if (!sort) return "Product, A to Z";
  const numeric = ["onHand", "reserved", "available", "threshold"].includes(sort.key);
  return `${STOCK_SORT_LABEL[sort.key]}, ${numeric ? (sort.dir === "asc" ? "low to high" : "high to low") : sort.dir === "asc" ? "A to Z" : "Z to A"}`;
}

export function describeMovementFilters(
  q: Partial<MovementQuery>,
  names: { products: Map<string, string>; users: Map<string, string>; outlets?: Map<string, string> },
): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  if (q.productIds?.length) out.push({ param: "product", text: `Product: ${list(q.productIds, names.products)}` });
  if (q.outletIds?.length) out.push({ param: "outlet", text: `Outlet: ${list(q.outletIds, names.outlets ?? new Map())}` });
  if (q.types?.length) out.push({ param: "type", text: `Type: ${q.types.map((t) => MOVEMENT_LABEL[t]).join(", ")}` });
  if (q.userIds?.length) out.push({ param: "user", text: `By: ${list(q.userIds, names.users)}` });
  if (q.on) {
    const r = q.on;
    const text = r.from && r.to ? `${day(r.from)} – ${day(r.to)}` : r.from ? `from ${day(r.from)}` : `up to ${day(r.to!)}`;
    out.push({ param: "on", text: `Date: ${text}` });
  }
  if (q.reference) out.push({ param: "ref", text: `Reference contains: ${q.reference}` });
  return out;
}
