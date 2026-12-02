import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft, Download } from "lucide-react";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import type { TableColumn, TableState } from "@/components/admin/table/types";
import { Card } from "@/components/ui/card";
import { formatPrice } from "@/lib/money";
import { requirePermission } from "@/modules/auth/session";
import {
  describeMovementFilters,
  MOVEMENT_LABEL,
  MOVEMENT_TYPES,
  movementQueryToParams,
  movementTruncationNote,
  parseMovementQuery,
} from "@/modules/inventory/query";
import { listMovements } from "@/modules/inventory/service";

export const metadata: Metadata = { title: "Stock history" };

const when = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Singapore" }).format(d);
const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `-${Math.abs(n)}` : "0");

export default async function StockHistoryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("inventory.adjust");
  const query = parseMovementQuery(await searchParams);
  const r = await listMovements(actor, query);
  if (!r.ok) throw new Error(r.error);

  const columns: TableColumn[] = [
    { key: "when", label: "Date", filter: { kind: "range", param: "on", unit: "day" } },
    {
      key: "product",
      label: "Product",
      filter: { kind: "ticks", param: "product", searchable: true, options: r.facets.products.map((p) => ({ value: p.id, label: p.name })) },
    },
    {
      key: "outlet",
      label: "Outlet",
      filter: { kind: "ticks", param: "outlet", options: r.facets.outlets.map((o) => ({ value: o.id, label: o.active ? o.name : `${o.name} (closed)` })) },
    },
    { key: "change", label: "Change" },
    {
      key: "type",
      label: "Type",
      filter: { kind: "ticks", param: "type", options: MOVEMENT_TYPES.map((t) => ({ value: t, label: MOVEMENT_LABEL[t] })) },
    },
    { key: "after", label: "On hand after" },
    { key: "price", label: "Price paid" },
    { key: "reference", label: "Reference", filter: { kind: "text", param: "ref" } },
    {
      key: "by",
      label: "By",
      filter: { kind: "ticks", param: "user", options: r.facets.users.map((u) => ({ value: u.id, label: u.name })) },
    },
  ];
  const col = (k: string) => columns.find((c) => c.key === k)!;
  const params = movementQueryToParams(query);
  const state: TableState = { values: Object.fromEntries(params) };
  const names = {
    products: new Map(r.facets.products.map((p) => [p.id, p.name])),
    users: new Map(r.facets.users.map((u) => [u.id, u.name])),
    outlets: new Map(r.facets.outlets.map((o) => [o.id, o.name])),
  };
  const labels: Record<string, string> = { product: "Product", outlet: "Outlet", type: "Type", user: "By", on: "Date", ref: "Reference" };
  const chips = describeMovementFilters(query, names).map((c) => ({ ...c, label: labels[c.param] ?? c.param }));

  return (
    <div className="mx-auto max-w-[1280px]">
      <Link href="/admin/inventory" className="inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Inventory
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Stock history</h1>
          <p className="mt-1 text-fg-2">Every change to stock, newest first. The Excel file is the till sheet for counted items.</p>
        </div>
        <a
          href={`/api/inventory/export?${new URLSearchParams([["sheet", "history"], ...params])}`}
          download
          className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          <Download className="size-4" aria-hidden />
          Export to Excel
        </a>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3 md:hidden">
        <FilterPanel columns={columns} sorts={[]} defaultSortLabel="Newest first" state={state} />
      </div>
      <div className="mt-4 hidden flex-wrap items-center gap-3 md:flex">
        <ColumnMenu column={col("when")} state={state} trigger="button" count={query.on ? 1 : undefined} />
        <ColumnMenu column={col("type")} state={state} trigger="button" count={query.types?.length} />
        <ColumnMenu column={col("product")} state={state} trigger="button" count={query.productIds?.length} />
        <ColumnMenu column={col("outlet")} state={state} trigger="button" count={query.outletIds?.length} />
        <ColumnMenu column={col("by")} state={state} trigger="button" count={query.userIds?.length} />
        <ColumnMenu column={col("reference")} state={state} trigger="button" count={query.reference ? 1 : undefined} />
      </div>

      <FilterChips chips={chips} />

      <section aria-label="Stock changes" className="mt-4">
        {r.rows.length === 0 ? (
          <p className="mt-8 text-fg-2">No stock changes match.</p>
        ) : (
          <>
            <p className="text-[14px] text-fg-2">
              {r.truncated ? movementTruncationNote(r.rows.length) : `${r.rows.length} ${r.rows.length === 1 ? "change" : "changes"}`}
            </p>
            <ul className="mt-2 space-y-3 md:hidden">
              {r.rows.map((m) => (
                <li key={m.id} className="rounded-[10px] border border-line bg-surface-2 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-semibold">
                        {m.productName}, {m.variantName}
                      </p>
                      <p className="text-[13px] text-fg-2">
                        {when(m.at)} · {m.outletName}
                      </p>
                    </div>
                    <p className="tabular font-heading text-[22px]">{signed(m.delta)}</p>
                  </div>
                  <p className="mt-1 text-[14px]">
                    {MOVEMENT_LABEL[m.type]}
                    {m.onHandAfter !== null ? ` · ${m.onHandAfter} on hand after` : ""}
                    {m.amountCents !== null ? ` · ${formatPrice(m.amountCents)}` : ""}
                  </p>
                  {(m.reference || m.note) && (
                    <p className="mt-1 text-[13px] text-fg-2">
                      {m.reference ? `Ref ${m.reference}` : ""}
                      {m.reference && m.note ? " · " : ""}
                      {m.note ?? ""}
                    </p>
                  )}
                  <p className="mt-1 text-[13px] text-fg-2">{m.userName ?? "System"}</p>
                </li>
              ))}
            </ul>
            <Card className="mt-2 hidden overflow-x-auto md:block">
              <table className="w-full min-w-[840px] text-left">
                <thead className="text-xs text-fg-2">
                  <tr className="border-b border-line">
                    {["When", "Product", "Outlet", "Change", "Type", "On hand after", "Price paid", "Reference"].map((h) => (
                      <th key={h} scope="col" className="px-4 py-2 font-medium whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {r.rows.map((m) => (
                    <tr key={m.id} data-movement-id={m.id} className="align-top hover:bg-surface-3/50">
                      <td className="px-4 py-2 whitespace-nowrap text-fg-2">{when(m.at)}</td>
                      <td className="px-4 py-2">
                        <Link href={`/admin/products/${m.productId}`} className="font-semibold text-fg hover:underline">
                          {m.productName}
                        </Link>
                        <p className="text-[12px] text-fg-2">{m.variantName}</p>
                      </td>
                      <td className="px-4 py-2" data-outlet-cell="">
                        {m.outletName}
                      </td>
                      <td className="tabular px-4 py-2">{signed(m.delta)}</td>
                      <td className="px-4 py-2">
                        {MOVEMENT_LABEL[m.type]}
                        <p className="text-[12px] text-fg-2">{m.userName ?? "System"}</p>
                      </td>
                      <td className="tabular px-4 py-2">{m.onHandAfter ?? "—"}</td>
                      <td className="tabular px-4 py-2">{m.amountCents !== null ? formatPrice(m.amountCents) : "—"}</td>
                      <td className="px-4 py-2">
                        {m.reference ?? "—"}
                        {m.note && <p className="max-w-[240px] text-[12px] text-fg-2">{m.note}</p>}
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
