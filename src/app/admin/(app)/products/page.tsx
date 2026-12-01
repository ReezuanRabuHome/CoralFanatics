import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Download, LayoutGrid, Plus, Rows3, Upload } from "lucide-react";
import { mediaUrl, NoPhoto } from "@/components/admin/CoralCard";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import { SortMenu } from "@/components/admin/table/SortMenu";
import { sortOptions, type TableColumn, type TableState } from "@/components/admin/table/types";
import { Pill } from "@/components/StatusBadge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import {
  describeProductFilters,
  PRODUCT_STATUSES,
  productQueryToParams,
  parseProductQuery,
  STATUS_LABEL,
  STOCK_FILTERS,
  STOCK_LABEL,
  TYPE_LABEL,
  type ProductQuery,
  type ProductStatusValue,
} from "@/modules/catalog/product-query";
import { canImport } from "@/modules/catalog/import";
import { listProducts, type ProductListItem } from "@/modules/catalog/products";
import { BulkBar, SelectAll, SelectBox } from "./BulkBar";

export const metadata: Metadata = { title: "Products" };

const DEFAULT_STATUS: ProductStatusValue[] = ["DRAFT", "PUBLISHED"];
const DEFAULT_SORT = "Recently updated first";
const date = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", timeZone: "Asia/Singapore" }).format(d);
const same = (a?: string[], b?: string[]) => !!a && !!b && a.length === b.length && a.every((x) => b.includes(x));

/** The page's address for a query. No status means "All" here, so it is written as status=ALL. */
function href(q: Partial<ProductQuery>, path = "/admin/products"): string {
  const p = productQueryToParams(q);
  if (!q.status?.length) p.set("status", "ALL");
  return `${path}?${p}`;
}

function Price({ p }: { p: ProductListItem }) {
  if (p.lowestPriceCents === null) return <>—</>;
  return (
    <>
      {p.highestPriceCents !== null && p.highestPriceCents !== p.lowestPriceCents
        ? `${formatPrice(p.lowestPriceCents)} – ${formatPrice(p.highestPriceCents)}`
        : formatPrice(p.lowestPriceCents)}
    </>
  );
}

function StatusPill({ status }: { status: ProductListItem["status"] }) {
  return <Pill tone={status === "PUBLISHED" ? "success" : "neutral"}>{STATUS_LABEL[status]}</Pill>;
}

/** Stock: the number available, with Low or Out. Unique products have no count; their pieces are on the Livestock page. */
function Stock({ p }: { p: ProductListItem }) {
  if (p.available === null)
    return (
      <>
        —{" "}
        <Link href={`/admin/livestock?status=ALL&species=${p.id}`} className="ml-1 text-[13px] underline hover:text-fg">
          View pieces
        </Link>
      </>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="tabular">{p.available}</span>
      {p.stock === "low" && <Pill tone="warning">Low</Pill>}
      {p.stock === "out" && <Pill tone="danger">Out</Pill>}
    </span>
  );
}

const editHref = (p: ProductListItem) => (p.type === "SPECIMEN" ? `/admin/species/${p.id}` : `/admin/products/${p.id}`);

function Thumb({ p, className }: { p: ProductListItem; className: string }) {
  return (
    <div className={cn("overflow-hidden rounded-[6px] bg-[#06090b]", className)}>
      {p.primaryImageKey ? (
        // eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route
        <img src={mediaUrl(p.primaryImageKey)} alt="" className="size-full object-cover" loading="lazy" />
      ) : (
        <NoPhoto small />
      )}
    </div>
  );
}

export default async function ProductsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("catalog.edit");
  const sp = await searchParams;
  const query = parseProductQuery(sp);
  // A bare /admin/products opens on Draft and Published, written into the address so the filters, the phone panel
  // and the export all see it. status=ALL (or an unreadable status) shows every status.
  if (sp.status === undefined) redirect(href({ ...query, status: DEFAULT_STATUS }));
  const r = await listProducts(actor, query);
  if (!r.ok) throw new Error(r.error);
  const [canPublish, canArchive, mayImport] = await Promise.all([
    isActorAllowed(actor, "catalog.publish"),
    isActorAllowed(actor, "catalog.archive"),
    canImport(actor),
  ]);
  const view = query.view;
  const total = r.counts.DRAFT + r.counts.PUBLISHED + r.counts.ARCHIVED;
  const single = query.status?.length === 1 ? query.status[0] : undefined;
  const current = same(query.status, DEFAULT_STATUS);

  const columns: TableColumn[] = [
    { key: "photo", label: "Photo", filter: { kind: "ticks", param: "photos", options: [{ value: "missing", label: "Missing" }] } },
    { key: "name", label: "Name", sort: "name" },
    {
      key: "category",
      label: "Category",
      sort: "category",
      filter: { kind: "ticks", param: "cat", options: r.facets.categories.map((c) => ({ value: c.id, label: c.name, depth: c.depth - 1 })) },
    },
    {
      key: "brand",
      label: "Brand",
      filter: { kind: "ticks", param: "brand", searchable: true, options: r.facets.brands.map((b) => ({ value: b.id, label: b.name })) },
    },
    {
      key: "type",
      label: "Type",
      sort: "type",
      sortWords: { asc: "Counted first", desc: "Unique first" },
      filter: {
        kind: "ticks",
        param: "type",
        options: [
          { value: "QUANTITY", label: TYPE_LABEL.QUANTITY },
          { value: "SPECIMEN", label: TYPE_LABEL.SPECIMEN },
        ],
      },
    },
    { key: "price", label: "Price", sort: "price", filter: { kind: "range", param: "price", unit: "money" } },
    {
      key: "stock",
      label: "Stock",
      sort: "stock",
      filter: { kind: "ticks", param: "stock", options: STOCK_FILTERS.map((s) => ({ value: s, label: STOCK_LABEL[s] })) },
    },
    {
      key: "status",
      label: "Status",
      sort: "status",
      sortWords: { asc: "Draft first", desc: "Archived first" },
      filter: { kind: "ticks", param: "status", none: "ALL", tab: true, options: PRODUCT_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })) },
    },
    { key: "updated", label: "Updated", sort: "updated", filter: { kind: "range", param: "updated", unit: "day" } },
  ];
  const col = (k: string) => columns.find((c) => c.key === k)!;
  const state: TableState = {
    values: { ...Object.fromEntries(productQueryToParams(query)), status: query.status?.length ? query.status.join(",") : "ALL" },
    sort: query.sort,
  };
  const sorts = sortOptions(columns);

  // Chips: every filter except a status the tabs already show.
  const names = { categories: new Map(r.facets.categories.map((c) => [c.id, c.name])), brands: new Map(r.facets.brands.map((b) => [b.id, b.name])) };
  const tabbed = single || current;
  const chips = describeProductFilters({ ...query, status: tabbed ? undefined : query.status }, names).map((c) => ({
    ...c,
    label: c.text.split(":")[0]!,
    ...(c.param === "status" ? { none: "ALL" } : {}),
  }));
  const hidden = [...productQueryToParams({ ...query, q: undefined, status: undefined })];

  const TABS: { label: string; status?: ProductStatusValue[]; n: number }[] = [
    { label: "Current", status: DEFAULT_STATUS, n: r.counts.DRAFT + r.counts.PUBLISHED },
    { label: "Draft", status: ["DRAFT"], n: r.counts.DRAFT },
    { label: "Published", status: ["PUBLISHED"], n: r.counts.PUBLISHED },
    { label: "Archived", status: ["ARCHIVED"], n: r.counts.ARCHIVED },
    { label: "All", n: total },
  ];
  const moveTargets = r.facets.categories.filter((c) => !c.inCorals).map((c) => ({ id: c.id, name: c.name, depth: c.depth }));
  const ids = r.products.map((p) => p.id);

  return (
    <div className="mx-auto max-w-[1280px]">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Products</h1>
          <p className="mt-1 text-fg-2">Fish, invertebrates, equipment and additives, and the species whose corals are on the Livestock page.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/brands" className="inline-flex h-11 items-center rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow">
            Brands
          </Link>
          {mayImport && (
            <Link
              href="/admin/products/import"
              className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
            >
              <Upload className="size-4" aria-hidden />
              Import
            </Link>
          )}
          <Link
            href="/admin/products/new"
            className="inline-flex h-11 items-center gap-2 rounded-[6px] bg-accent px-4 font-semibold text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]"
          >
            <Plus className="size-4" aria-hidden />
            New product
          </Link>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1 basis-60">
          {/* Searching looks across every status, whichever tab is open; other filters stay. */}
          <input type="hidden" name="status" value="ALL" />
          {hidden.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label htmlFor="product-q" className="sr-only">
            Search by name, brand or SKU
          </label>
          <input
            id="product-q"
            name="q"
            defaultValue={query.q}
            placeholder="Search by name, brand or SKU"
            className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          />
        </form>
        <ColumnMenu column={{ ...col("category"), sort: undefined }} state={state} trigger="button" count={query.categoryIds?.length} />
        <ColumnMenu column={col("brand")} state={state} trigger="button" count={query.brandIds?.length} />
        <FilterPanel columns={columns} sorts={sorts} defaultSortLabel={DEFAULT_SORT} state={state} alsoClear={["q"]} className="md:hidden" />
        {view === "grid" && (
          <div className="hidden md:block">
            <SortMenu options={sorts} defaultLabel={DEFAULT_SORT} state={state} />
          </div>
        )}
        <a
          href={href(query, "/api/products/export")}
          download
          className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          <Download className="size-4" aria-hidden />
          Export to Excel
        </a>
        <div className="flex rounded-[6px] border border-field p-0.5" role="group" aria-label="View">
          <Link
            href={href({ ...query, view: "table" })}
            aria-current={view === "table" ? "true" : undefined}
            aria-label="Table view"
            className={cn("grid size-11 place-items-center rounded-[4px]", view === "table" && "bg-surface-3")}
          >
            <Rows3 className="size-4" aria-hidden />
          </Link>
          <Link
            href={href({ ...query, view: "grid" })}
            aria-current={view === "grid" ? "true" : undefined}
            aria-label="Grid view"
            className={cn("grid size-11 place-items-center rounded-[4px]", view === "grid" && "bg-surface-3")}
          >
            <LayoutGrid className="size-4" aria-hidden />
          </Link>
        </div>
      </div>

      <FilterChips chips={chips} />

      <nav aria-label="Status" className="mt-4 -mx-4 overflow-x-auto px-4">
        <ul className="flex min-w-max gap-1 border-b border-line">
          {TABS.map((t) => {
            const active = t.status ? same(t.status, query.status) : !query.status?.length;
            return (
              <li key={t.label}>
                <Link
                  href={href({ ...query, status: t.status })}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "-mb-px flex h-11 items-center gap-2 border-b-2 px-3 font-medium",
                    active ? "border-gold-text text-fg" : "border-transparent text-fg-2 hover:text-fg",
                  )}
                >
                  {t.label}
                  <span className="tabular rounded-full bg-surface-3 px-1.5 text-xs">{t.n}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {r.products.length === 0 ? (
        <p className="mt-8 text-fg-2">No products here{query.q ? ` matching “${query.q}”` : ""}.</p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 text-[14px] text-fg-2">
            <SelectAll ids={ids} />
            <p>
              {r.products.length} {r.products.length === 1 ? "product" : "products"}
            </p>
          </div>
          {view === "grid" ? (
            <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-6">
              {r.products.map((p) => (
                <li key={p.id} data-product-id={p.id} className="relative overflow-hidden rounded-[10px] border border-line bg-surface-2">
                  <div className="absolute top-0 left-0 z-10 rounded-br-[10px] bg-surface-2/90">
                    <SelectBox id={p.id} name={p.name} />
                  </div>
                  <Link href={editHref(p)} className="block hover:bg-surface-3/50">
                    <Thumb p={p} className="aspect-square rounded-none" />
                    <div className="space-y-1 p-3">
                      <p className="font-semibold">{p.name}</p>
                      <p className="text-[13px] text-fg-2">
                        {p.topCategory}
                        {p.subCategory ? ` › ${p.subCategory}` : ""}
                      </p>
                      <p className="tabular text-[14px]">
                        <Price p={p} />
                      </p>
                      <StatusPill status={p.status} />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <Card className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left">
                <thead className="text-xs text-fg-2">
                  <tr className="border-b border-line">
                    <th scope="col" className="w-12 px-2 py-0.5">
                      <span className="sr-only">Select</span>
                    </th>
                    {columns
                      .filter((c) => c.key !== "brand")
                      .map((c) => (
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
                  {r.products.map((p) => (
                    <tr key={p.id} data-product-id={p.id} className="hover:bg-surface-3/50">
                      <td className="px-2 py-1">
                        <SelectBox id={p.id} name={p.name} />
                      </td>
                      <td className="px-4 py-2">
                        <Thumb p={p} className="size-12" />
                      </td>
                      <td className="px-4 py-2">
                        <Link href={editHref(p)} className="font-semibold text-fg hover:underline">
                          {p.name}
                        </Link>
                        {p.brandName && <p className="text-[12px] text-fg-2">{p.brandName}</p>}
                      </td>
                      <td className="px-4 py-2">
                        {p.topCategory}
                        {p.subCategory && <p className="text-[12px] text-fg-2">{p.subCategory}</p>}
                      </td>
                      <td className="px-4 py-2">{TYPE_LABEL[p.type]}</td>
                      <td className="tabular px-4 py-2">
                        <Price p={p} />
                      </td>
                      <td className="px-4 py-2">
                        <Stock p={p} />
                      </td>
                      <td className="px-4 py-2">
                        <StatusPill status={p.status} />
                      </td>
                      <td className="px-4 py-2 text-fg-2">{date(p.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}
        </>
      )}

      <BulkBar
        shown={r.products.map((p) => ({ id: p.id, status: p.status }))}
        can={{ publish: canPublish, archive: canArchive, edit: true }}
        categories={moveTargets}
      />
    </div>
  );
}
