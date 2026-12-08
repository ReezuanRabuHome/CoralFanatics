import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Download } from "lucide-react";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import { sortOptions, type TableColumn, type TableState } from "@/components/admin/table/types";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { EXPORT_LIMIT, exportTooBig } from "@/modules/customers/export";
import {
  CONSENT_LABEL,
  CONSENT_VALUES,
  customerQueryToParams,
  DEFAULT_SORT_LABEL,
  describeCustomerFilters,
  parseCustomerQuery,
  type CustomerQuery,
} from "@/modules/customers/query";
import { CUSTOMERS_PAGE_SIZE, listCustomers, type CustomerRow } from "@/modules/customers/service";
import { placedAt } from "../orders/format";
import { CustomersTabs } from "./CustomersTabs";

export const metadata: Metadata = { title: "Customers" };

/** The columns this viewer may see: email and marketing consent need customers.viewFull, total spent dashboard.revenue. */
function columnsFor(viewFull: boolean, revenue: boolean): TableColumn[] {
  return [
    { key: "name", label: "Name", sort: "name" },
    ...(viewFull ? [{ key: "email", label: "Email" }] : []),
    { key: "phone", label: "Phone" },
    { key: "orders", label: "Orders", sort: "orders", filter: { kind: "range", param: "orders", unit: "int" } },
    ...(revenue ? [{ key: "spent", label: "Total spent", sort: "spent", filter: { kind: "range", param: "spent", unit: "money" } } satisfies TableColumn] : []),
    { key: "last", label: "Last order", sort: "last", filter: { kind: "range", param: "last", unit: "day" } },
    ...(viewFull
      ? [
          {
            key: "consent",
            label: "Marketing consent",
            filter: { kind: "ticks", param: "consent", options: CONSENT_VALUES.map((v) => ({ value: v, label: CONSENT_LABEL[v] })) },
          } satisfies TableColumn,
        ]
      : []),
  ];
}

/** The page's address for a query and page number (page 1 is left out). */
function href(q: CustomerQuery, page = 1, path = "/admin/customers"): string {
  const p = customerQueryToParams(q);
  if (page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}

const consentText = (c: CustomerRow) => (c.marketingConsent === null ? "" : c.marketingConsent ? "Yes" : "No");

function NameLink({ c, className }: { c: CustomerRow; className?: string }) {
  return (
    <Link
      href={`/admin/customers/${c.id}`}
      className={cn("inline-flex min-h-11 items-center font-semibold hover:underline", c.anonymised && "text-fg-2", className)}
    >
      {c.name}
    </Link>
  );
}

export default async function CustomersList({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("customers.view");
  const [viewFull, mayExport, revenue] = await Promise.all([
    isActorAllowed(actor, "customers.viewFull"),
    isActorAllowed(actor, "customers.export"),
    isActorAllowed(actor, "dashboard.revenue"),
  ]);
  const sp = await searchParams;
  const query = parseCustomerQuery(sp);
  // Staff can't filter on what they can't see (the service ignores it too).
  if (!viewFull) delete query.consent;
  if (!revenue) {
    delete query.spent;
    if (query.sort?.key === "spent") delete query.sort;
  }
  const pageText = typeof sp.page === "string" ? sp.page : "";
  const page = /^\d{1,6}$/.test(pageText) && Number(pageText) > 0 ? Number(pageText) : 1;
  const r = await listCustomers(actor, query, { skip: (page - 1) * CUSTOMERS_PAGE_SIZE, take: CUSTOMERS_PAGE_SIZE });
  if (!r.ok) throw new Error(r.error);
  if (page > 1 && r.customers.length === 0) redirect(href(query));
  const from = r.total === 0 ? 0 : (page - 1) * CUSTOMERS_PAGE_SIZE + 1;
  const to = Math.min(r.total, page * CUSTOMERS_PAGE_SIZE);

  const columns = columnsFor(viewFull, revenue);
  const state: TableState = { values: Object.fromEntries(customerQueryToParams(query)), sort: query.sort };
  const chips = describeCustomerFilters(query).map((c) => ({ ...c, label: c.text.split(":")[0]! }));
  const hidden = [...customerQueryToParams({ ...query, q: undefined })];

  return (
    <div className="mx-auto max-w-[1280px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Customers</h1>
      <CustomersTabs active="online" />
      <p className="mt-4 text-fg-2">
        One record per email address used at checkout.{" "}
        {revenue
          ? "Orders counts paid orders, not those refunded in full. Total spent is paid less refunded."
          : "Orders counts paid orders, not those refunded in full."}
        {!viewFull && " Staff see each customer's name and phone."}
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1 basis-60">
          {hidden.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label htmlFor="customer-q" className="sr-only">
            Search customers
          </label>
          <input
            id="customer-q"
            name="q"
            defaultValue={query.q}
            placeholder={viewFull ? "Name, email or phone" : "Name or phone"}
            className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          />
        </form>
        <FilterPanel
          columns={columns}
          sorts={sortOptions(columns)}
          defaultSortLabel={DEFAULT_SORT_LABEL}
          state={state}
          alsoClear={["q"]}
          className="lg:hidden"
        />
        {mayExport &&
          (r.total > EXPORT_LIMIT ? (
            <p className="max-w-sm text-[13px] text-fg-2">{exportTooBig()}</p>
          ) : (
            <a
              href={href(query, 1, "/api/customers/export")}
              download
              className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
            >
              <Download className="size-4" aria-hidden />
              Export to Excel
            </a>
          ))}
      </div>

      <FilterChips chips={chips} />

      {r.customers.length === 0 ? (
        <p className="mt-8 text-fg-2">
          {query.q || chips.length ? "No customers match these filters." : "No customers yet. A customer record is made at checkout."}
        </p>
      ) : (
        <>
          {/* Phone and iPad portrait: one card per customer (the table needs a wide screen). */}
          <ul className="mt-4 grid gap-2 md:grid-cols-2 lg:hidden">
            {r.customers.map((c) => (
              <li key={c.id} data-customer-id={c.id} className="rounded-[10px] border border-line bg-surface-2 px-3 py-2">
                <div className="flex items-baseline justify-between gap-2">
                  <NameLink c={c} className="-my-1 min-w-0 truncate" />
                  {c.spentCents !== null && <span className="tabular shrink-0 font-semibold">{formatPrice(c.spentCents)}</span>}
                </div>
                {c.email && <p className="truncate text-[13px] text-fg-2">{c.email}</p>}
                {c.phone && <p className="text-[13px] text-fg-2">{c.phone}</p>}
                <p className="mt-1 text-[13px] text-fg-2">
                  {c.orders} paid order{c.orders === 1 ? "" : "s"}
                  {c.lastOrderAt ? ` · last ${placedAt(c.lastOrderAt)}` : ""}
                  {c.marketingConsent !== null && ` · marketing ${consentText(c).toLowerCase()}`}
                </p>
              </li>
            ))}
          </ul>

          <Card className="mt-4 hidden overflow-x-auto lg:block">
            <table className="w-full min-w-[900px] text-left">
              <thead className="text-xs text-fg-2">
                <tr className="border-b border-line">
                  {columns.map((c) => (
                    <th
                      key={c.key}
                      scope="col"
                      className={cn("px-3 py-0.5 font-medium whitespace-nowrap", (c.key === "spent" || c.key === "orders") && "text-right")}
                    >
                      {c.filter || c.sort ? <ColumnMenu column={c} state={state} /> : <span className="inline-flex h-11 items-center">{c.label}</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.customers.map((c) => (
                  <tr key={c.id} data-customer-id={c.id} className="hover:bg-surface-3/50">
                    <td className="px-3 py-1">
                      <NameLink c={c} />
                    </td>
                    {viewFull && <td className="px-3 py-1 break-all text-fg-2">{c.email}</td>}
                    <td className="px-3 py-1 whitespace-nowrap">{c.phone}</td>
                    <td className="tabular px-3 py-1 text-right">{c.orders}</td>
                    {c.spentCents !== null && <td className="tabular px-3 py-1 text-right">{formatPrice(c.spentCents)}</td>}
                    <td className="px-3 py-1 whitespace-nowrap text-fg-2">{c.lastOrderAt ? placedAt(c.lastOrderAt) : "None"}</td>
                    {viewFull && <td className="px-3 py-1">{consentText(c)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      {r.total > CUSTOMERS_PAGE_SIZE && (
        <nav aria-label="Pages" className="mt-4 flex flex-wrap items-center gap-3">
          <p className="text-fg-2">
            Showing {from.toLocaleString("en-SG")}–{to.toLocaleString("en-SG")} of {r.total.toLocaleString("en-SG")}
          </p>
          {page > 1 && (
            <Link href={href(query, page - 1)} className="inline-flex h-11 items-center rounded-[6px] border border-field px-4 font-semibold hover:border-glow">
              Previous
            </Link>
          )}
          {to < r.total && (
            <Link href={href(query, page + 1)} className="inline-flex h-11 items-center rounded-[6px] border border-field px-4 font-semibold hover:border-glow">
              Next
            </Link>
          )}
        </nav>
      )}
    </div>
  );
}
