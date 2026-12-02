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
import type { SpecimenStatus } from "./transitions";

/** The coral list's filters and sort, as read (and checked) from the Livestock page address. */
export const CORAL_SORTS = ["id", "category", "species", "price", "status", "listed", "days", "sold", "paid"] as const;
export type CoralSortKey = (typeof CORAL_SORTS)[number];

export const STATUSES: readonly SpecimenStatus[] = ["AVAILABLE", "RESERVED", "SOLD", "UNAVAILABLE", "DRAFT"];

export type CoralQuery = {
  status?: SpecimenStatus[];
  q?: string;
  id?: string;
  categoryIds?: string[];
  speciesIds?: string[];
  outletIds?: string[];
  price?: Range<number>;
  paid?: Range<number>;
  listed?: Range<Date>;
  sold?: Range<Date>;
  days?: Range<number>;
  /** Only corals with no photo of their own (the Overview's "published without photos" link). */
  photos?: "missing";
  sort?: Sort<CoralSortKey>;
  view: "board" | "table";
};

export const STATUS_LABEL: Record<SpecimenStatus, string> = {
  AVAILABLE: "Available",
  RESERVED: "Reserved",
  SOLD: "Sold",
  UNAVAILABLE: "Unavailable",
  DRAFT: "Draft",
};

export const SORT_LABEL: Record<CoralSortKey, string> = {
  id: "ID",
  category: "Category",
  species: "Species",
  price: "Price",
  status: "Status",
  listed: "Listed",
  days: "Days listed",
  sold: "Sold",
  paid: "Price paid",
};

const isId = (v: string) => /^[a-z0-9]{20,40}$/i.test(v); // database ids are cuid2
/** Outlet ids: cuid2, or the founding outlets' own ids (outlet_changi_road). */
const isOutletId = (v: string) => /^[a-z0-9_]{1,40}$/i.test(v);
const isStatus = (v: string) => (STATUSES as readonly string[]).includes(v);

export function parseCoralQuery(sp: SearchParams): CoralQuery {
  const status = first(sp.status) === "ALL" ? undefined : (parseList(first(sp.status), isStatus) as SpecimenStatus[] | undefined);
  const q = first(sp.q)?.slice(0, 100);
  const id = first(sp.id)?.slice(0, 40);
  const out: CoralQuery = {
    status,
    q,
    id,
    categoryIds: parseList(first(sp.cat), isId),
    speciesIds: parseList(first(sp.species), isId),
    outletIds: parseList(first(sp.outlet), isOutletId),
    price: parseMoneyRange(first(sp.price)),
    paid: parseMoneyRange(first(sp.paid)),
    listed: parseDayRange(first(sp.listed)),
    sold: parseDayRange(first(sp.sold)),
    days: parseIntRange(first(sp.days)),
    photos: first(sp.photos) === "missing" ? "missing" : undefined,
    sort: parseSort(first(sp.sort), first(sp.dir), CORAL_SORTS),
    view: first(sp.view) === "table" ? "table" : "board",
  };
  for (const k of Object.keys(out) as (keyof CoralQuery)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** The address form of a query (inverse of parseCoralQuery); empty values are left out. */
export function coralQueryToParams(q: Partial<CoralQuery>): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  set("status", q.status?.join(","));
  set("q", q.q);
  set("id", q.id);
  set("cat", q.categoryIds?.join(","));
  set("species", q.speciesIds?.join(","));
  set("outlet", q.outletIds?.join(","));
  set("price", formatRange(q.price, "money"));
  set("paid", formatRange(q.paid, "money"));
  set("listed", formatRange(q.listed, "day"));
  set("sold", formatRange(q.sold, "day"));
  set("days", formatRange(q.days, "int"));
  set("photos", q.photos);
  if (q.sort) {
    p.set("sort", q.sort.key);
    p.set("dir", q.sort.dir);
  }
  if (q.view === "table") p.set("view", "table");
  return p;
}

const money = (c: number) => `S$${(c / 100).toFixed(2)}`;
const day = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" }).format(d);
function rangeText<T>(r: Range<T>, f: (v: T) => string): string {
  if (r.from !== undefined && r.to !== undefined) return `${f(r.from)} – ${f(r.to)}`;
  return r.from !== undefined ? `from ${f(r.from)}` : `up to ${f(r.to!)}`;
}

/**
 * The active filters in plain words, one per address param, e.g. { param: "cat", text: "Category: SPS › Acropora" }.
 * Used for the filter chips and the export's "About" sheet. Names come from the caller (ids → names).
 */
export function describeCoralFilters(
  q: Partial<CoralQuery>,
  names: { categories: Map<string, string>; species: Map<string, string>; outlets?: Map<string, string> },
): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  const list = (ids: string[], m: Map<string, string>) => ids.map((i) => m.get(i) ?? "(removed)").join(", ");
  if (q.q) out.push({ param: "q", text: `Search: ${q.q}` });
  if (q.status?.length) out.push({ param: "status", text: `Status: ${q.status.map((s) => STATUS_LABEL[s]).join(", ")}` });
  if (q.categoryIds?.length) out.push({ param: "cat", text: `Category: ${list(q.categoryIds, names.categories)}` });
  if (q.id) out.push({ param: "id", text: `ID contains: ${q.id}` });
  if (q.speciesIds?.length) out.push({ param: "species", text: `Species: ${list(q.speciesIds, names.species)}` });
  if (q.outletIds?.length) out.push({ param: "outlet", text: `Outlet: ${list(q.outletIds, names.outlets ?? new Map())}` });
  if (q.price) out.push({ param: "price", text: `Price: ${rangeText(q.price, money)}` });
  if (q.listed) out.push({ param: "listed", text: `Listed: ${rangeText(q.listed, day)}` });
  if (q.days) out.push({ param: "days", text: `Days listed: ${rangeText(q.days, String)}` });
  if (q.sold) out.push({ param: "sold", text: `Sold: ${rangeText(q.sold, day)}` });
  if (q.paid) out.push({ param: "paid", text: `Price paid: ${rangeText(q.paid, money)}` });
  if (q.photos) out.push({ param: "photos", text: "Photos: Missing" });
  return out;
}

export function describeCoralSort(sort: CoralQuery["sort"]): string {
  if (!sort) return "Newest listed first";
  if (sort.key === "status") return `Status, ${sort.dir === "asc" ? "Draft first" : "Unavailable first"}`;
  return `${SORT_LABEL[sort.key]}, ${sort.dir === "asc" ? "low to high / A to Z / oldest first" : "high to low / Z to A / newest first"}`;
}
