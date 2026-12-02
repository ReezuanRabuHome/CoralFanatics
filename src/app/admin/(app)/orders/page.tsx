import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Download } from "lucide-react";
import { mediaUrl, NoPhoto } from "@/components/admin/CoralCard";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import { sortOptions, type TableColumn, type TableState } from "@/components/admin/table/types";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { requirePermission } from "@/modules/auth/session";
import { EXPORT_LIMIT, exportTooBig } from "@/modules/orders/export";
import { FULFILMENT_LABEL, FULFILMENT_STATUSES, METHOD_LABEL, METHODS, PAYMENT_LABEL, PAYMENT_STATUSES } from "@/modules/orders/fulfilment";
import { describeOrderFilters, describeOrderSort, ORDER_TABS, orderQueryToParams, parseOrderQuery, TAB_LABEL, type OrderQuery } from "@/modules/orders/query";
import { listOrders, ORDERS_PAGE_SIZE, type OrderRow } from "@/modules/orders/read";
import { FulfilmentPill, PaymentPill } from "../pills";
import { placedAt, scheduledText } from "./format";
import { allOutlets } from "@/modules/outlets/read";

export const metadata: Metadata = { title: "Orders" };

const baseColumns: TableColumn[] = [
  { key: "number", label: "Order", sort: "number" },
  { key: "placed", label: "Placed", sort: "placed", filter: { kind: "range", param: "placed", unit: "day" } },
  { key: "customer", label: "Customer", sort: "customer" },
  { key: "items", label: "Items" },
  { key: "total", label: "Total", sort: "total", filter: { kind: "range", param: "total", unit: "money" } },
  {
    key: "payment",
    label: "Payment",
    sort: "payment",
    sortWords: { asc: "Unpaid first", desc: "Partially refunded first" },
    filter: { kind: "ticks", param: "payment", options: PAYMENT_STATUSES.map((s) => ({ value: s, label: PAYMENT_LABEL[s] })) },
  },
  {
    key: "fulfilment",
    label: "Fulfilment",
    sort: "fulfilment",
    sortWords: { asc: "Unfulfilled first", desc: "Cancelled first" },
    filter: { kind: "ticks", param: "fulfilment", options: FULFILMENT_STATUSES.map((s) => ({ value: s, label: FULFILMENT_LABEL[s] })) },
  },
  {
    key: "method",
    label: "Method",
    sort: "method",
    filter: { kind: "ticks", param: "method", options: METHODS.map((m) => ({ value: m, label: METHOD_LABEL[m] })) },
  },
  { key: "scheduled", label: "Scheduled", sort: "scheduled", filter: { kind: "range", param: "scheduled", unit: "day" } },
];

/** The page's address for a query and page number (page 1 is left out). */
function href(q: Partial<OrderQuery>, page = 1, path = "/admin/orders"): string {
  const p = orderQueryToParams(q);
  if (page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}

function Thumb({ o }: { o: OrderRow }) {
  return (
    <div className="size-10 shrink-0 overflow-hidden rounded-[6px] bg-[#06090b]">
      {o.imageKey ? (
        // eslint-disable-next-line @next/next/no-img-element -- admin-only photo from our own media route
        <img src={mediaUrl(o.imageKey)} alt="" className="size-full object-cover" loading="lazy" />
      ) : (
        <NoPhoto small />
      )}
    </div>
  );
}

export default async function OrdersList({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("orders.view");
  const sp = await searchParams;
  const query = parseOrderQuery(sp);
  const pageText = typeof sp.page === "string" ? sp.page : "";
  const page = /^\d{1,6}$/.test(pageText) && Number(pageText) > 0 ? Number(pageText) : 1;
  const [r, outlets] = await Promise.all([listOrders(actor, query, { skip: (page - 1) * ORDERS_PAGE_SIZE, take: ORDERS_PAGE_SIZE }), allOutlets()]);
  if (!r.ok) throw new Error(r.error);
  // The Outlet filter (outlets design): collections there, and deliveries with a line held there.
  const columns: TableColumn[] = [
    ...baseColumns.slice(0, -1),
    {
      key: "outlet",
      label: "Outlet",
      filter: { kind: "ticks", param: "outlet", options: outlets.map((o) => ({ value: o.id, label: o.active ? o.name : `${o.name} (closed)` })) },
    },
    baseColumns[baseColumns.length - 1]!,
  ];
  const outletNames = new Map(outlets.map((o) => [o.id, o.name]));
  const oneOutlet = query.outletIds?.length === 1 ? outlets.find((o) => o.id === query.outletIds![0]) : undefined;
  const total = r.counts[query.tab];
  // A filter changed while on a later page: start again from the first.
  if (page > 1 && r.orders.length === 0) redirect(href(query));
  const from = total === 0 ? 0 : (page - 1) * ORDERS_PAGE_SIZE + 1;
  const to = Math.min(total, page * ORDERS_PAGE_SIZE);
  const defaultSort = describeOrderSort(undefined, query.tab);

  // What the server applied, for the menus (never the raw address).
  const state: TableState = { values: Object.fromEntries(orderQueryToParams({ ...query, tab: undefined })), sort: query.sort };
  const chips = describeOrderFilters(query, outletNames).map((c) => ({ ...c, label: c.text.split(":")[0]! }));
  const hidden = [...orderQueryToParams({ ...query, q: undefined })];

  return (
    <div className="mx-auto max-w-[1280px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Orders</h1>
      <p className="mt-1 text-fg-2">Payment is set by HitPay. Fulfilment moves one step at a time.</p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1 basis-60">
          {hidden.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label htmlFor="order-q" className="sr-only">
            Search orders
          </label>
          <input
            id="order-q"
            name="q"
            defaultValue={query.q}
            placeholder="Order number, name or phone"
            className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          />
        </form>
        <FilterPanel columns={columns} sorts={sortOptions(columns)} defaultSortLabel={defaultSort} state={state} alsoClear={["q"]} className="lg:hidden" />
        {total > EXPORT_LIMIT ? (
          <p className="max-w-sm text-[13px] text-fg-2">{exportTooBig()}</p>
        ) : (
          <a
            href={href(query, 1, "/api/orders/export")}
            download
            className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
          >
            <Download className="size-4" aria-hidden />
            Export to Excel
          </a>
        )}
      </div>

      <FilterChips chips={chips} />

      <nav aria-label="Order tabs" className="mt-4 -mx-4 overflow-x-auto px-4">
        <ul className="flex min-w-max gap-1 border-b border-line">
          {ORDER_TABS.map((t) => {
            const active = t === query.tab;
            return (
              <li key={t}>
                <Link
                  href={href({ ...query, tab: t })}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "-mb-px flex h-11 items-center gap-2 border-b-2 px-3 font-medium",
                    active ? "border-gold-text text-fg" : "border-transparent text-fg-2 hover:text-fg",
                  )}
                >
                  {TAB_LABEL[t]}
                  <span className="tabular rounded-full bg-surface-3 px-1.5 text-xs">{r.counts[t]}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {query.tab === "collections-today" && outlets.filter((o) => o.active).length > 1 && (
        <nav aria-label="Collections at an outlet" className="mt-4 -mx-4 overflow-x-auto px-4" data-collections-outlet="">
          <ul className="flex min-w-max items-center gap-2">
            <li>
              <Link
                href={href({ ...query, outletIds: undefined })}
                aria-current={!query.outletIds?.length ? "page" : undefined}
                className={cn(
                  "inline-flex h-11 items-center rounded-full border px-4 font-semibold",
                  !query.outletIds?.length ? "border-gold-text bg-surface-3 text-fg" : "border-field text-fg-2 hover:text-fg",
                )}
              >
                Every outlet
              </Link>
            </li>
            {outlets
              .filter((o) => o.active)
              .map((o) => {
                const on = oneOutlet?.id === o.id;
                return (
                  <li key={o.id}>
                    <Link
                      href={href({ ...query, outletIds: [o.id] })}
                      aria-current={on ? "page" : undefined}
                      className={cn(
                        "inline-flex h-11 items-center rounded-full border px-4 font-semibold",
                        on ? "border-gold-text bg-surface-3 text-fg" : "border-field text-fg-2 hover:text-fg",
                      )}
                    >
                      {o.shortName}
                    </Link>
                  </li>
                );
              })}
          </ul>
          {oneOutlet && <h2 className="mt-3 text-[17px] font-semibold">Collections at {oneOutlet.name} today</h2>}
        </nav>
      )}

      {r.orders.length === 0 ? (
        <p className="mt-8 text-fg-2">
          No orders in {TAB_LABEL[query.tab]}
          {query.q ? ` matching “${query.q}”` : ""}.
        </p>
      ) : (
        <>
          {/* Phone and iPad portrait: one card per order (the table needs a wide screen). */}
          <ul className="mt-4 grid gap-2 md:grid-cols-2 lg:hidden">
            {r.orders.map((o) => (
              <li key={o.number} data-order-number={o.number} className="rounded-[10px] border border-line bg-surface-2 p-3">
                <div className="flex items-start gap-3">
                  <Thumb o={o} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <Link href={`/admin/orders/${o.number}`} className="tabular -my-2 inline-flex min-h-11 items-center font-semibold hover:underline">
                        {o.number}
                      </Link>
                      <span className="tabular font-semibold">{formatPrice(o.totalCents)}</span>
                    </div>
                    <p className="truncate">{o.customerName}</p>
                    <p className="text-[13px] text-fg-2">
                      {METHOD_LABEL[o.method]}
                      {o.collectionOutlet ? ` at ${o.collectionOutlet}` : ""} · {scheduledText(o.scheduledDate, o.scheduledWindow)} · {o.itemCount} item
                      {o.itemCount === 1 ? "" : "s"}
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <PaymentPill v={o.paymentStatus} />
                      <FulfilmentPill v={o.fulfilmentStatus} />
                      {o.needsReview && <span className="text-[13px] text-attention">Needs review</span>}
                    </div>
                  </div>
                </div>
              </li>
            ))}
          </ul>

          <Card className="mt-4 hidden overflow-x-auto lg:block">
            <table className="w-full min-w-[1000px] text-left">
              <thead className="text-xs text-fg-2">
                <tr className="border-b border-line">
                  {columns.map((c) => (
                    <th key={c.key} scope="col" className={cn("px-3 py-0.5 font-medium whitespace-nowrap", c.key === "total" && "text-right")}>
                      {c.filter || c.sort ? <ColumnMenu column={c} state={state} /> : <span className="inline-flex h-11 items-center">{c.label}</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.orders.map((o) => (
                  <tr key={o.number} data-order-number={o.number} className="hover:bg-surface-3/50">
                    <td className="px-3 py-2 whitespace-nowrap">
                      <Link href={`/admin/orders/${o.number}`} className="tabular inline-flex min-h-11 items-center font-semibold hover:underline">
                        {o.number}
                      </Link>
                      {o.needsReview && <p className="text-[12px] text-attention">Needs review</p>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-fg-2">{placedAt(o.placedAt)}</td>
                    <td className="px-3 py-2">
                      {o.customerName}
                      {o.phone && <p className="text-[12px] text-fg-2">{o.phone}</p>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2">
                        <Thumb o={o} />
                        <span className="tabular">{o.itemCount}</span>
                      </div>
                    </td>
                    <td className="tabular px-3 py-2 text-right">{formatPrice(o.totalCents)}</td>
                    <td className="px-3 py-2">
                      <PaymentPill v={o.paymentStatus} />
                    </td>
                    <td className="px-3 py-2">
                      <FulfilmentPill v={o.fulfilmentStatus} />
                    </td>
                    <td className="px-3 py-2">{METHOD_LABEL[o.method]}</td>
                    <td className="px-3 py-2" data-outlet-cell="">
                      {o.collectionOutlet ?? "—"}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-fg-2">{scheduledText(o.scheduledDate, o.scheduledWindow)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      {total > ORDERS_PAGE_SIZE && (
        <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-fg-2">
            Showing {from.toLocaleString("en-SG")}–{to.toLocaleString("en-SG")} of {total.toLocaleString("en-SG")}
          </p>
          {page > 1 && (
            <Link href={href(query, page - 1)} className="inline-flex h-11 items-center rounded-[6px] border border-field px-4 font-semibold hover:border-glow">
              Previous
            </Link>
          )}
          {to < total && (
            <Link href={href(query, page + 1)} className="inline-flex h-11 items-center rounded-[6px] border border-field px-4 font-semibold hover:border-glow">
              Next
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
