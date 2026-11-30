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

/** The products list's filters and sort, as read (and checked) from the Products page address. */
export const PRODUCT_SORTS = ["name", "category", "type", "price", "stock", "status", "updated"] as const;
export type ProductSortKey = (typeof PRODUCT_SORTS)[number];

export const PRODUCT_STATUSES = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;
export type ProductStatusValue = (typeof PRODUCT_STATUSES)[number];
export const PRODUCT_TYPES = ["QUANTITY", "SPECIMEN"] as const;
export type ProductType = (typeof PRODUCT_TYPES)[number];
export const STOCK_FILTERS = ["low", "out", "ok"] as const;
export type StockFilter = (typeof STOCK_FILTERS)[number];

export type ProductQuery = {
  status?: ProductStatusValue[];
  q?: string;
  categoryIds?: string[];
  types?: ProductType[];
  brandIds?: string[];
  /** The range of a product's lowest active size price, in cents. */
  price?: Range<number>;
  stock?: StockFilter[];
  photos?: "missing";
  updated?: Range<Date>;
  sort?: Sort<ProductSortKey>;
  view: "table" | "grid";
};

export const STATUS_LABEL: Record<ProductStatusValue, string> = { DRAFT: "Draft", PUBLISHED: "Published", ARCHIVED: "Archived" };
export const TYPE_LABEL: Record<ProductType, string> = { QUANTITY: "Counted", SPECIMEN: "Unique" };
export const STOCK_LABEL: Record<StockFilter, string> = { low: "Low", out: "Out", ok: "In stock" };
export const SORT_LABEL: Record<ProductSortKey, string> = {
  name: "Name",
  category: "Category",
  type: "Type",
  price: "Price",
  stock: "Stock",
  status: "Status",
  updated: "Updated",
};

const isId = (v: string) => /^[a-z0-9]{20,40}$/i.test(v); // database ids are cuid2
const oneOf =
  <T extends string>(all: readonly T[]) =>
  (v: string) =>
    (all as readonly string[]).includes(v);

export function parseProductQuery(sp: SearchParams): ProductQuery {
  const status = first(sp.status) === "ALL" ? undefined : (parseList(first(sp.status), oneOf(PRODUCT_STATUSES)) as ProductStatusValue[] | undefined);
  const out: ProductQuery = {
    status,
    q: first(sp.q)?.slice(0, 100),
    categoryIds: parseList(first(sp.cat), isId),
    types: parseList(first(sp.type), oneOf(PRODUCT_TYPES)) as ProductType[] | undefined,
    brandIds: parseList(first(sp.brand), isId),
    price: parseMoneyRange(first(sp.price)),
    stock: parseList(first(sp.stock), oneOf(STOCK_FILTERS)) as StockFilter[] | undefined,
    photos: first(sp.photos) === "missing" ? "missing" : undefined,
    updated: parseDayRange(first(sp.updated)),
    sort: parseSort(first(sp.sort), first(sp.dir), PRODUCT_SORTS),
    view: first(sp.view) === "grid" ? "grid" : "table",
  };
  for (const k of Object.keys(out) as (keyof ProductQuery)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** The address form of a query (inverse of parseProductQuery); empty values are left out. */
export function productQueryToParams(q: Partial<ProductQuery>): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  set("status", q.status?.join(","));
  set("q", q.q);
  set("cat", q.categoryIds?.join(","));
  set("type", q.types?.join(","));
  set("brand", q.brandIds?.join(","));
  set("price", formatRange(q.price, "money"));
  set("stock", q.stock?.join(","));
  set("photos", q.photos);
  set("updated", formatRange(q.updated, "day"));
  if (q.sort) {
    p.set("sort", q.sort.key);
    p.set("dir", q.sort.dir);
  }
  if (q.view === "grid") p.set("view", "grid");
  return p;
}

const money = (c: number) => `S$${(c / 100).toFixed(2)}`;
const day = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" }).format(d);
function rangeText<T>(r: Range<T>, f: (v: T) => string): string {
  if (r.from !== undefined && r.to !== undefined) return `${f(r.from)} – ${f(r.to)}`;
  return r.from !== undefined ? `from ${f(r.from)}` : `up to ${f(r.to!)}`;
}

/** The active filters in plain words, one per address param. Used for the chips and the export's "About" sheet. */
export function describeProductFilters(
  q: Partial<ProductQuery>,
  names: { categories: Map<string, string>; brands: Map<string, string> },
): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  const list = (ids: string[], m: Map<string, string>) => ids.map((i) => m.get(i) ?? "(removed)").join(", ");
  if (q.q) out.push({ param: "q", text: `Search: ${q.q}` });
  if (q.status?.length) out.push({ param: "status", text: `Status: ${q.status.map((s) => STATUS_LABEL[s]).join(", ")}` });
  if (q.categoryIds?.length) out.push({ param: "cat", text: `Category: ${list(q.categoryIds, names.categories)}` });
  if (q.types?.length) out.push({ param: "type", text: `Type: ${q.types.map((t) => TYPE_LABEL[t]).join(", ")}` });
  if (q.brandIds?.length) out.push({ param: "brand", text: `Brand: ${list(q.brandIds, names.brands)}` });
  if (q.price) out.push({ param: "price", text: `Price: ${rangeText(q.price, money)}` });
  if (q.stock?.length) out.push({ param: "stock", text: `Stock: ${q.stock.map((s) => STOCK_LABEL[s]).join(", ")}` });
  if (q.photos) out.push({ param: "photos", text: "Photos: Missing" });
  if (q.updated) out.push({ param: "updated", text: `Updated: ${rangeText(q.updated, day)}` });
  return out;
}

export function describeProductSort(sort: ProductQuery["sort"]): string {
  if (!sort) return "Recently updated first";
  if (sort.key === "status") return `Status, ${sort.dir === "asc" ? "Draft first" : "Archived first"}`;
  if (sort.key === "updated") return `Updated, ${sort.dir === "asc" ? "oldest first" : "newest first"}`;
  if (sort.key === "price" || sort.key === "stock") return `${SORT_LABEL[sort.key]}, ${sort.dir === "asc" ? "low to high" : "high to low"}`;
  return `${SORT_LABEL[sort.key]}, ${sort.dir === "asc" ? "A to Z" : "Z to A"}`;
}
