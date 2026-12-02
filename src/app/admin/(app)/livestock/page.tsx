import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Download, LayoutGrid, Rows3 } from "lucide-react";
import { CoralCard, mediaUrl, NoPhoto } from "@/components/admin/CoralCard";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import { SortMenu } from "@/components/admin/table/SortMenu";
import { sortOptions, type TableColumn, type TableState } from "@/components/admin/table/types";
import { SpecimenStatusPill } from "@/components/StatusBadge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { requirePermission } from "@/modules/auth/session";
import { coralQueryToParams, describeCoralFilters, parseCoralQuery, STATUS_LABEL, STATUSES, type CoralQuery } from "@/modules/livestock/list-query";
import { listCorals } from "@/modules/livestock/service";
import type { SpecimenStatus } from "@/modules/livestock/transitions";

export const metadata: Metadata = { title: "Livestock" };

const TABS: { status?: SpecimenStatus; label: string }[] = [
  { status: "AVAILABLE", label: "Available" },
  { status: "RESERVED", label: "Reserved" },
  { status: "SOLD", label: "Sold" },
  { status: "UNAVAILABLE", label: "Unavailable" },
  { status: "DRAFT", label: "Draft" },
  { label: "All" },
];
const DEFAULT_SORT = "Newest listed first";

const date = (d: Date | null) => (d ? new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", timeZone: "Asia/Singapore" }).format(d) : "—");

/** The page's address for a query. No status means "Available" here, so "All" is written as status=ALL. */
function href(q: Partial<CoralQuery>, path = "/admin/livestock"): string {
  const p = coralQueryToParams(q);
  if (!q.status?.length) p.set("status", "ALL");
  return `${path}?${p}`;
}

export default async function LivestockPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("livestock.status");
  const sp = await searchParams;
  const parsed = parseCoralQuery(sp);
  // A bare /admin/livestock opens on Available, written into the address so the filters, the phone panel and
  // the export all see it. status=ALL (or an unreadable status) shows every status.
  if (sp.status === undefined) redirect(href({ ...parsed, status: ["AVAILABLE"] }));
  const query: CoralQuery = parsed;
  const view = query.view;
  const r = await listCorals(actor, query);
  if (!r.ok) throw new Error(r.error);
  const total = Object.values(r.counts).reduce((a, b) => a + b, 0);
  const single = query.status?.length === 1 ? query.status[0] : undefined;

  const columns: TableColumn[] = [
    { key: "id", label: "ID", sort: "id", filter: { kind: "text", param: "id" } },
    { key: "photo", label: "Photo" },
    {
      key: "category",
      label: "Category",
      sort: "category",
      filter: { kind: "ticks", param: "cat", options: r.facets.categories.map((c) => ({ value: c.id, label: c.name, depth: c.depth - 1 })) },
    },
    {
      key: "species",
      label: "Species",
      sort: "species",
      filter: { kind: "ticks", param: "species", searchable: true, options: r.facets.species.map((s) => ({ value: s.id, label: `${s.name} (${s.count})` })) },
    },
    {
      key: "outlet",
      label: "Outlet",
      filter: { kind: "ticks", param: "outlet", options: r.facets.outlets.map((o) => ({ value: o.id, label: o.active ? o.name : `${o.name} (closed)` })) },
    },
    { key: "price", label: "Price", sort: "price", filter: { kind: "range", param: "price", unit: "money" } },
    {
      key: "status",
      label: "Status",
      sort: "status",
      sortWords: { asc: "Draft first", desc: "Unavailable first" },
      filter: { kind: "ticks", param: "status", none: "ALL", tab: true, options: STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })) },
    },
    { key: "listed", label: "Listed", sort: "listed", filter: { kind: "range", param: "listed", unit: "day" } },
    { key: "days", label: "Days listed", sort: "days", filter: { kind: "range", param: "days", unit: "int" } },
    { key: "sold", label: "Sold", sort: "sold", filter: { kind: "range", param: "sold", unit: "day" } },
    { key: "paid", label: "Price paid", sort: "paid", filter: { kind: "range", param: "paid", unit: "money" } },
  ];
  const categoryColumn = columns[2]!;
  const outletColumn = columns.find((c) => c.key === "outlet")!;
  // What the server applied (read and checked from the address), for the menus to show. No status is "ALL".
  const state: TableState = {
    values: { ...Object.fromEntries(coralQueryToParams(query)), status: query.status?.length ? query.status.join(",") : "ALL" },
    sort: query.sort,
  };
  const sorts = sortOptions(columns);

  // Chips: every filter except a single status, which the tabs already show.
  const names = {
    categories: new Map(r.facets.categories.map((c) => [c.id, c.name])),
    species: new Map(r.facets.species.map((s) => [s.id, s.name])),
    outlets: new Map(r.facets.outlets.map((o) => [o.id, o.name])),
  };
  const chips = describeCoralFilters({ ...query, status: single ? undefined : query.status }, names).map((c) => ({
    ...c,
    label: c.text.split(":")[0]!,
    ...(c.param === "status" ? { none: "ALL" } : {}),
  }));
  const hidden = [...coralQueryToParams({ ...query, q: undefined, status: undefined })];

  return (
    <div className="mx-auto max-w-[1280px]">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Livestock</h1>
          <p className="mt-1 text-fg-2">Unique corals and livestock. Each one is a single physical piece with its own ID.</p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1 basis-60">
          {/* Searching for an ID or species looks across every status, whichever tab is open; other filters stay. */}
          <input type="hidden" name="status" value="ALL" />
          {hidden.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label htmlFor="coral-q" className="sr-only">
            Search by ID or species
          </label>
          <input
            id="coral-q"
            name="q"
            defaultValue={query.q}
            placeholder="Search by ID or species"
            className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          />
        </form>
        <ColumnMenu column={{ ...categoryColumn, sort: undefined }} state={state} trigger="button" count={query.categoryIds?.length} />
        <ColumnMenu column={outletColumn} state={state} trigger="button" count={query.outletIds?.length} />
        <FilterPanel columns={columns} sorts={sorts} defaultSortLabel={DEFAULT_SORT} state={state} alsoClear={["q"]} className="md:hidden" />
        {view === "board" && (
          <div className="hidden md:block">
            <SortMenu options={sorts} defaultLabel={DEFAULT_SORT} state={state} />
          </div>
        )}
        <a
          href={href(query, "/api/livestock/export")}
          download
          className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          <Download className="size-4" aria-hidden />
          Export to Excel
        </a>
        <div className="flex rounded-[6px] border border-field p-0.5" role="group" aria-label="View">
          <Link
            href={href({ ...query, view: "board" })}
            aria-current={view === "board" ? "true" : undefined}
            aria-label="Board view"
            className={cn("grid size-11 place-items-center rounded-[4px]", view === "board" && "bg-surface-3")}
          >
            <LayoutGrid className="size-4" aria-hidden />
          </Link>
          <Link
            href={href({ ...query, view: "table" })}
            aria-current={view === "table" ? "true" : undefined}
            aria-label="Table view"
            className={cn("grid size-11 place-items-center rounded-[4px]", view === "table" && "bg-surface-3")}
          >
            <Rows3 className="size-4" aria-hidden />
          </Link>
        </div>
      </div>

      <FilterChips chips={chips} />

      <nav aria-label="Status" className="mt-4 -mx-4 overflow-x-auto px-4">
        <ul className="flex min-w-max gap-1 border-b border-line">
          {TABS.map((t) => {
            const active = t.status ? t.status === single : !query.status?.length;
            const n = t.status ? r.counts[t.status] : total;
            return (
              <li key={t.label}>
                <Link
                  href={href({ ...query, status: t.status ? [t.status] : undefined })}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "-mb-px flex h-11 items-center gap-2 border-b-2 px-3 font-medium",
                    active ? "border-gold-text text-fg" : "border-transparent text-fg-2 hover:text-fg",
                  )}
                >
                  {t.label}
                  <span className="tabular rounded-full bg-surface-3 px-1.5 text-xs">{n}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {r.corals.length === 0 ? (
        <p className="mt-8 text-fg-2">No corals here{query.q ? ` matching “${query.q}”` : ""}.</p>
      ) : view === "board" ? (
        <ul className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
          {r.corals.map((c) => (
            <li key={c.code} data-coral-code={c.code}>
              <CoralCard c={c} />
            </li>
          ))}
        </ul>
      ) : (
        <Card className="mt-5 overflow-x-auto">
          <table className="w-full min-w-[1180px] text-left">
            <thead className="text-xs text-fg-2">
              <tr className="border-b border-line">
                {columns.map((c) => (
                  <th key={c.key} scope="col" className="px-4 py-0.5 font-medium whitespace-nowrap">
                    {c.filter || c.sort ? (
                      <>
                        <span className="md:hidden">{c.label}</span>
                        <span className="hidden md:inline-flex">
                          <ColumnMenu column={c} state={state} />
                        </span>
                      </>
                    ) : (
                      c.label
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {r.corals.map((c) => (
                <tr key={c.code} data-coral-code={c.code} data-price={c.priceCents} className="hover:bg-surface-3/50">
                  <td className="px-4 py-2">
                    <Link href={`/admin/livestock/${c.code}`} className="t-id inline-flex min-h-11 items-center text-[13px] text-fg hover:underline">
                      {c.code}
                    </Link>
                  </td>
                  <td className="px-4 py-2">
                    <div className="size-12 overflow-hidden rounded-[6px] bg-[#06090b]">
                      {c.primaryImageKey ? (
                        // eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route
                        <img src={mediaUrl(c.primaryImageKey)} alt="" className="size-full object-cover" loading="lazy" />
                      ) : (
                        <NoPhoto small />
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-2">
                    {c.topCategory}
                    {c.subCategory && <p className="text-[12px] text-fg-2">{c.subCategory}</p>}
                  </td>
                  <td className="px-4 py-2">{c.species}</td>
                  <td className="px-4 py-2" data-outlet-cell="">
                    {c.outlet}
                  </td>
                  <td className="tabular px-4 py-2">{formatPrice(c.priceCents)}</td>
                  <td className="px-4 py-2">
                    <SpecimenStatusPill status={c.status} variant="admin" />
                    {c.reservedBy && <p className="mt-1 text-[12px] text-attention">In checkout {c.reservedBy}</p>}
                  </td>
                  <td className="px-4 py-2 text-fg-2">{date(c.publishedAt)}</td>
                  <td className="tabular px-4 py-2 text-fg-2">{c.daysListed ?? "—"}</td>
                  <td className="px-4 py-2 text-fg-2">{c.status === "SOLD" ? date(c.soldAt) : "—"}</td>
                  <td className="tabular px-4 py-2 text-fg-2">{c.status === "SOLD" && c.soldPriceCents !== null ? formatPrice(c.soldPriceCents) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
