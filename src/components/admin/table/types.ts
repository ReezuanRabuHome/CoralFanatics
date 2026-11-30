/**
 * Column descriptions for admin tables with Excel-style filters (livestock now, counted products in Part 2).
 * The components only read and write address strings in the formats of src/modules/shared/table-query.ts:
 * ranges "from~to", lists "a,b". The server parses and checks them; the browser never builds a query.
 */
export type TickOption = { value: string; label: string; depth?: number };

/**
 * `none`: the address value that means "no filter" when removing the param would mean something else
 * (Livestock: no status means Available, so clearing the Status filter writes status=ALL).
 * `tab`: a single value of this filter is also shown as a tab, so "Clear all" keeps it.
 */
export type FilterSpec = { param: string; none?: string; tab?: boolean } & (
  { kind: "text" } | { kind: "ticks"; options: TickOption[]; searchable?: boolean } | { kind: "range"; unit: "money" | "int" | "day" }
);

/**
 * What the server applied, after reading and checking the page address: the values (by address param, in the
 * address formats above) and the sort. The header menus, the phone panel and the sort menu show this, never
 * the raw address, so a value the server ignored (price=abc) is not shown as a filter.
 */
export type TableState = { values: Record<string, string>; sort?: { key: string; dir: "asc" | "desc" } };

/** A filter's applied value, with its "no filter" value read as empty. */
export const appliedValue = (spec: FilterSpec, raw: string | null) => (!raw || raw === spec.none ? "" : raw);
/** What to write to the address for a value: the "no filter" value, or nothing, when it's empty. */
export const addressValue = (spec: FilterSpec, v: string) => v || spec.none || null;

export type TableColumn = {
  key: string;
  label: string;
  sort?: string;
  filter?: FilterSpec;
  /** Words for the two sort directions when the defaults for the column's values don't fit (Status: workflow order). */
  sortWords?: { asc: string; desc: string };
};

export type SortOption = { value: string; label: string };

/** Words for the two sort directions, by the kind of values a column holds. */
export function sortWords(c: TableColumn): { asc: string; desc: string } {
  if (c.sortWords) return c.sortWords;
  const unit = c.filter?.kind === "range" ? c.filter.unit : undefined;
  if (unit === "money" || unit === "int") return { asc: "low to high", desc: "high to low" };
  if (unit === "day") return { asc: "oldest first", desc: "newest first" };
  return { asc: "A to Z", desc: "Z to A" };
}

/** Every sort a table offers, as "key:dir" values, for the board's Sort menu and the phone panel. */
export function sortOptions(columns: TableColumn[]): SortOption[] {
  return columns.flatMap((c) => {
    if (!c.sort) return [];
    const w = sortWords(c);
    return [
      { value: `${c.sort}:asc`, label: `${c.label}, ${w.asc}` },
      { value: `${c.sort}:desc`, label: `${c.label}, ${w.desc}` },
    ];
  });
}

/** A sort as a "key:dir" select value, or "" for the page's default order. */
export const sortValue = (sort: TableState["sort"]) => (sort ? `${sort.key}:${sort.dir}` : "");
