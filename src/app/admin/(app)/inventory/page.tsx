import type { Metadata } from "next";
import Link from "next/link";
import { Download, History, PackagePlus } from "lucide-react";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import { sortOptions, type TableColumn, type TableState } from "@/components/admin/table/types";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { describeStockFilters, parseStockQuery, STATE_LABEL, STOCK_SORT_LABEL, stockQueryToParams, type StockQuery } from "@/modules/inventory/query";
import { listStock, type StockRow } from "@/modules/inventory/service";
import type { StockState } from "@/modules/inventory/stock";
import { activeOutlets } from "@/modules/outlets/read";
import { AdjustDialog } from "./AdjustDialog";
import { MoveStockDialog } from "./MoveStockDialog";
import { StatePill } from "./StatePill";

export const metadata: Metadata = { title: "Inventory" };

const DEFAULT_SORT = "Product, A to Z";
const href = (q: Partial<StockQuery>, path = "/admin/inventory") => {
  const p = stockQueryToParams(q).toString();
  return p ? `${path}?${p}` : path;
};
const sameList = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && b.every((x) => a.includes(x));

const target = (r: StockRow, canSetPrice: boolean) => ({
  canSetPrice,
  inventoryItemId: r.inventoryItemId,
  productName: r.productName,
  variantName: r.variantName,
  outletName: r.outletName,
  onHand: r.onHand,
  reserved: r.reserved,
  priceCents: r.priceCents,
  isLivestock: r.isLivestock,
  archived: r.archived,
});

function ArchivedLabel() {
  return <span className="text-[12px] font-semibold text-fg-2">Archived</span>;
}

function Actions({ r, canSetPrice, outlets }: { r: StockRow; canSetPrice: boolean; outlets: { id: string; name: string }[] }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <AdjustDialog target={target(r, canSetPrice)} />
      <MoveStockDialog
        target={{
          inventoryItemId: r.inventoryItemId,
          productName: r.productName,
          variantName: r.variantName,
          outletId: r.outletId,
          outletName: r.outletName,
          onHand: r.onHand,
          reserved: r.reserved,
        }}
        outlets={outlets}
      />
      <Link
        href={`/admin/inventory/history?product=${r.productId}`}
        aria-label={`History for ${r.productName}`}
        className="inline-flex h-11 items-center rounded-[6px] px-3 font-semibold text-fg-2 hover:bg-surface-3 hover:text-fg"
      >
        History
      </Link>
    </div>
  );
}

export default async function InventoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("inventory.adjust");
  const canSetPrice = await isActorAllowed(actor, "catalog.price");
  const query = parseStockQuery(await searchParams);
  const r = await listStock(actor, query);
  if (!r.ok) throw new Error(r.error);
  const open = (await activeOutlets()).map((o) => ({ id: o.id, name: o.name }));

  const columns: TableColumn[] = [
    {
      key: "product",
      label: "Product",
      sort: "product",
      filter: { kind: "ticks", param: "product", searchable: true, options: r.facets.products.map((p) => ({ value: p.id, label: p.name })) },
    },
    { key: "size", label: "Size", sort: "size" },
    { key: "sku", label: "SKU", sort: "sku" },
    {
      key: "outlet",
      label: "Outlet",
      filter: { kind: "ticks", param: "outlet", options: r.facets.outlets.map((o) => ({ value: o.id, label: o.active ? o.name : `${o.name} (closed)` })) },
    },
    { key: "onHand", label: "On hand", sort: "onHand" },
    { key: "reserved", label: "Reserved", sort: "reserved" },
    { key: "available", label: "Available", sort: "available" },
    { key: "threshold", label: "Low-stock number", sort: "threshold" },
    {
      key: "state",
      label: "Stock",
      sort: "state",
      sortWords: { asc: "Out first", desc: "In stock first" },
      filter: { kind: "ticks", param: "state", options: (["low", "out", "ok"] as const).map((s) => ({ value: s, label: STATE_LABEL[s] })) },
    },
    {
      key: "category",
      label: "Category",
      sort: "category",
      filter: { kind: "ticks", param: "cat", options: r.facets.categories.map((c) => ({ value: c.id, label: c.name })) },
    },
  ];
  const col = (k: string) => columns.find((c) => c.key === k)!;
  const state: TableState = { values: Object.fromEntries(stockQueryToParams(query)), sort: query.sort };
  const sorts = sortOptions(columns);
  const names = {
    categories: new Map(r.facets.categories.map((c) => [c.id, c.name])),
    products: new Map(r.facets.products.map((p) => [p.id, p.name])),
    outlets: new Map(r.facets.outlets.map((o) => [o.id, o.name])),
  };
  const chips = describeStockFilters(query, names).map((c) => ({ ...c, label: c.text.split(":")[0]! }));
  const hidden = [...stockQueryToParams({ ...query, q: undefined })];

  const quick: { label: string; value: StockState }[] = [
    { label: "Low", value: "low" },
    { label: "Out", value: "out" },
  ];

  return (
    <div className="mx-auto max-w-[1280px]">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Inventory</h1>
          <p className="mt-1 text-fg-2">Stock for every size of the counted products. Unique corals are on the Livestock page.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/admin/inventory/history"
            className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
          >
            <History className="size-4" aria-hidden />
            History
          </Link>
          <Link
            href="/admin/inventory/receive"
            className="inline-flex h-11 items-center gap-2 rounded-[6px] bg-accent px-4 font-semibold text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]"
          >
            <PackagePlus className="size-4" aria-hidden />
            Receive stock
          </Link>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1 basis-60">
          {hidden.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label htmlFor="stock-q" className="sr-only">
            Search by product, size or SKU
          </label>
          <input
            id="stock-q"
            name="q"
            defaultValue={query.q}
            placeholder="Search by product, size or SKU"
            className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          />
        </form>
        <div className="flex gap-2" role="group" aria-label="Quick filters">
          {quick.map((qf) => {
            const on = sameList(query.state, [qf.value]);
            return (
              <Link
                key={qf.value}
                href={href({ ...query, state: on ? undefined : [qf.value] })}
                aria-current={on ? "true" : undefined}
                className={cn(
                  "inline-flex h-11 items-center rounded-full border px-4 font-semibold hover:border-glow",
                  on ? "border-gold-text bg-surface-3 text-fg" : "border-field text-fg-2 hover:text-fg",
                )}
              >
                {qf.label}
              </Link>
            );
          })}
        </div>
        <ColumnMenu column={col("outlet")} state={state} trigger="button" count={query.outletIds?.length} />
        <ColumnMenu column={{ ...col("category"), sort: undefined }} state={state} trigger="button" count={query.categoryIds?.length} />
        <FilterPanel columns={columns} sorts={sorts} defaultSortLabel={DEFAULT_SORT} state={state} alsoClear={["q", "published"]} className="md:hidden" />
        <a
          href={`/api/inventory/export?${new URLSearchParams([["sheet", "stock"], ...stockQueryToParams(query)])}`}
          download
          className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          <Download className="size-4" aria-hidden />
          Export to Excel
        </a>
      </div>

      <FilterChips chips={chips} />

      <section aria-label="Stock levels" className="mt-4">
        {r.rows.length === 0 ? (
          <p className="mt-8 text-fg-2">No sizes here{query.q ? ` matching “${query.q}”` : ""}.</p>
        ) : (
          <>
            <p className="text-[14px] text-fg-2">
              {r.rows.length} {r.rows.length === 1 ? "stock row" : "stock rows"} (a size at an outlet)
              {query.sort ? `, sorted by ${STOCK_SORT_LABEL[query.sort.key].toLowerCase()}` : ""}
            </p>
            {/* Phone and iPad portrait: one card per stock row (the table needs a wide screen). */}
            <ul className="mt-2 grid gap-3 md:grid-cols-2 lg:hidden">
              {r.rows.map((row) => (
                <li
                  key={row.inventoryItemId}
                  data-stock-card=""
                  data-variant={row.variantId}
                  className="min-w-0 rounded-[10px] border border-line bg-surface-2 p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link href={`/admin/products/${row.productId}`} className="font-semibold text-fg hover:underline">
                        {row.productName}
                      </Link>
                      <p className="text-[14px] text-fg-2">
                        {row.variantName} · {row.sku}
                      </p>
                      <p className="text-[14px]" data-outlet-cell="">
                        At {row.outletName}
                        {!row.outletActive && " (closed)"}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <StatePill state={row.state} />
                      {row.archived && <ArchivedLabel />}
                    </div>
                  </div>
                  <dl className="tabular mt-3 grid grid-cols-3 gap-2 text-[14px]">
                    <div>
                      <dt className="text-[12px] text-fg-2">On hand</dt>
                      <dd>{row.onHand}</dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-fg-2">Reserved</dt>
                      <dd>{row.reserved}</dd>
                    </div>
                    <div>
                      <dt className="text-[12px] text-fg-2">Available</dt>
                      <dd>{row.available}</dd>
                    </div>
                  </dl>
                  <p className="mt-1 text-[12px] text-fg-2">
                    {formatPrice(row.priceCents)} · Low-stock number {row.lowStockThreshold || "not set"}
                  </p>
                  <div className="mt-3">
                    <Actions r={row} canSetPrice={canSetPrice} outlets={open} />
                  </div>
                </li>
              ))}
            </ul>
            <Card className="mt-2 hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[860px] text-left">
                <thead className="text-xs text-fg-2">
                  <tr className="border-b border-line">
                    {columns
                      .filter((c) => c.key !== "category" && c.key !== "sku")
                      .map((c) => (
                        <th key={c.key} scope="col" className="px-3 py-0.5 font-medium ">
                          <ColumnMenu column={c} state={state} />
                        </th>
                      ))}
                    <th scope="col" className="px-3 py-0.5 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {r.rows.map((row) => (
                    <tr key={row.inventoryItemId} data-stock-row="" data-variant={row.variantId} className="hover:bg-surface-3/50">
                      <td className="px-3 py-2">
                        <Link href={`/admin/products/${row.productId}`} className="font-semibold text-fg hover:underline">
                          {row.productName}
                        </Link>
                        <p className="text-[12px] text-fg-2">
                          {row.topCategory}
                          {row.subCategory ? ` › ${row.subCategory}` : ""}
                        </p>
                      </td>
                      <td className="px-3 py-2">
                        {row.variantName}
                        <p className="text-[12px] break-all text-fg-2">{row.sku}</p>
                        {row.archived && <ArchivedLabel />}
                      </td>
                      <td className="px-3 py-2" data-outlet-cell="">
                        {row.outletName}
                        {!row.outletActive && <p className="text-[12px] text-fg-2">Closed</p>}
                      </td>
                      <td className="tabular px-3 py-2">{row.onHand}</td>
                      <td className="tabular px-3 py-2">{row.reserved}</td>
                      <td className="tabular px-3 py-2">{row.available}</td>
                      <td className="tabular px-3 py-2">{row.lowStockThreshold || "—"}</td>
                      <td className="px-3 py-2">
                        <StatePill state={row.state} />
                      </td>
                      <td className="px-3 py-1">
                        <Actions r={row} canSetPrice={canSetPrice} outlets={open} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </>
        )}
      </section>
    </div>
  );
}
