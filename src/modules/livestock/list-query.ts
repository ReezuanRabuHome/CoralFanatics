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
  price?: Range<number>;
  paid?: Range<number>;
  listed?: Range<Date>;
  sold?: Range<Date>;
  days?: Range<number>;
  sort?: Sort<CoralSortKey>;
  view: "board" | "table";
};

const isId = (v: string) => /^[a-z0-9]{20,40}$/i.test(v); // database ids are cuid2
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
    price: parseMoneyRange(first(sp.price)),
    paid: parseMoneyRange(first(sp.paid)),
    listed: parseDayRange(first(sp.listed)),
    sold: parseDayRange(first(sp.sold)),
    days: parseIntRange(first(sp.days)),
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
  set("price", formatRange(q.price, "money"));
  set("paid", formatRange(q.paid, "money"));
  set("listed", formatRange(q.listed, "day"));
  set("sold", formatRange(q.sold, "day"));
  set("days", formatRange(q.days, "int"));
  if (q.sort) {
    p.set("sort", q.sort.key);
    p.set("dir", q.sort.dir);
  }
  if (q.view === "table") p.set("view", "table");
  return p;
}
