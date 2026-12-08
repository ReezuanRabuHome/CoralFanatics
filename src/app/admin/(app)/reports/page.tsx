import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { requirePermission } from "@/modules/auth/session";
import { ORDER_LABEL, PAYMENT_LABEL } from "@/modules/orders/fulfilment";
import { cappedNote, CHANNEL_LABEL, LIVESTOCK_SCOPE, noCostNote, PAYMENTS_SCOPE_NOTE, REFUND_PERIOD_NOTE, SECTIONS_NOTE } from "@/modules/reports/export";
import { livestockReport } from "@/modules/reports/livestock";
import {
  addDays,
  describeRange,
  GROUP_LABEL,
  GROUPS,
  REPORT_LABEL,
  REPORTS,
  monthStart,
  parseReportQuery,
  reportQueryToParams,
  type ReportQuery,
} from "@/modules/reports/range";
import { paymentsReconciliation } from "@/modules/reports/reconciliation";
import { MEMBER_CODE_ORDERS_LABEL, salesBySection, salesReport } from "@/modules/reports/sales";
import { inventoryValuation } from "@/modules/reports/valuation";
import type { Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { placedAtLong } from "../orders/format";
import { Figures, None, ReportTable } from "./table";
import { paymentMethodLabel } from "@/modules/payments/method-label";

export const metadata: Metadata = { title: "Reports" };

/** Reports (Deliverable 6 §8, Phase 6 Goal 6): Owner and Developer. Every report exports to Excel with the same rows. */

/** What each tab shows, under the page title. */
const SUBTITLE: Record<ReportQuery["report"], string> = {
  sales: "Paid orders by Singapore day, week or month. Money in S$.",
  sections: "What the paid orders bought, by shop section, with delivery fees and refunds. Money in S$.",
  livestock: LIVESTOCK_SCOPE,
  valuation: "Stock on hand now, valued at cost. Money in S$.",
  payments: "Each payment HitPay took, for matching HitPay's payouts. Money in S$.",
};

const href = (q: ReportQuery, path = "/admin/reports") => `${path}?${reportQueryToParams(q)}`;
const money = (cents: number | null) => (cents === null ? <None /> : formatPrice(cents));
const days = (d: number | null) => (d === null ? <None /> : d.toFixed(1));
const ok = <T extends object>(r: Result<T>): T => {
  if (!r.ok) throw new Error(r.error);
  return r;
};
const methodText = (m: string | null) => paymentMethodLabel(m) ?? <None />;

function Capped({ show, snapshot = false }: { show: boolean; snapshot?: boolean }) {
  return show ? <p className="mt-3 text-[14px] text-attention">{cappedNote(snapshot)}</p> : null;
}

const pill = (active: boolean) =>
  cn(
    "inline-flex h-11 items-center rounded-[6px] border px-4 font-semibold",
    active ? "border-gold-text bg-surface-3 text-fg" : "border-field text-fg-2 hover:border-glow hover:text-fg",
  );

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("reports.view");
  const now = new Date();
  const q = parseReportQuery(await searchParams, now);
  const today = sgDay(now);
  const snapshot = q.report === "valuation";
  const presets: { label: string; from: string; to: string }[] = [
    { label: "Last 30 days", from: addDays(today, -29), to: today },
    { label: "This month", from: monthStart(today), to: today },
    { label: "Last month", from: monthStart(addDays(monthStart(today), -1)), to: addDays(monthStart(today), -1) },
  ];

  return (
    <div className="mx-auto max-w-[1280px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Reports</h1>
      <p className="mt-1 text-fg-2" data-report-subtitle>
        {SUBTITLE[q.report]}
      </p>

      <nav aria-label="Reports" className="mt-4 -mx-4 overflow-x-auto px-4">
        <ul className="flex min-w-max gap-1 border-b border-line">
          {REPORTS.map((r) => (
            <li key={r}>
              <Link
                href={href({ ...q, report: r })}
                aria-current={r === q.report ? "page" : undefined}
                className={cn(
                  "-mb-px flex h-11 items-center border-b-2 px-3 font-medium",
                  r === q.report ? "border-gold-text text-fg" : "border-transparent text-fg-2 hover:text-fg",
                )}
              >
                {REPORT_LABEL[r]}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-5 flex flex-wrap items-end gap-3">
        {snapshot ? (
          <p className="min-w-0 flex-1 basis-60 text-fg-2">Not tied to a date range.</p>
        ) : (
          <form className="flex min-w-0 flex-1 basis-72 flex-wrap items-end gap-3" aria-label="Date range">
            <input type="hidden" name="report" value={q.report} />
            <input type="hidden" name="group" value={q.group} />
            {(["from", "to"] as const).map((side) => (
              <div key={side}>
                <label htmlFor={`range-${side}`} className="block text-[13px] text-fg-2">
                  {side === "from" ? "From" : "To"}
                </label>
                <input
                  id={`range-${side}`}
                  name={side}
                  type="date"
                  required
                  defaultValue={q[side]}
                  className="h-11 rounded-[6px] border border-field bg-surface-2 px-3 text-fg [color-scheme:dark] focus:border-focus focus:outline-none"
                />
              </div>
            ))}
            <button
              type="submit"
              className="inline-flex h-11 items-center rounded-[6px] bg-accent px-4 font-semibold text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]"
            >
              Show
            </button>
          </form>
        )}
        <a
          href={href(q, "/api/reports/export")}
          download
          className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
        >
          <Download className="size-4" aria-hidden />
          Export to Excel
        </a>
      </div>

      {!snapshot && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="font-semibold" data-report-range>
            {describeRange(q)}
          </p>
          {presets.map((p) => (
            <Link key={p.label} href={href({ ...q, from: p.from, to: p.to })} className="inline-flex min-h-11 items-center text-fg-2 underline hover:text-fg">
              {p.label}
            </Link>
          ))}
        </div>
      )}

      <section data-report={q.report} aria-labelledby="report-title" className="mt-4">
        <h2 id="report-title" className="font-heading text-[22px] font-medium">
          {REPORT_LABEL[q.report]}
        </h2>
        {q.report === "sales" && <Sales q={q} actor={actor} />}
        {q.report === "sections" && <Sections q={q} actor={actor} />}
        {q.report === "livestock" && <Livestock q={q} actor={actor} />}
        {q.report === "valuation" && <Valuation actor={actor} />}
        {q.report === "payments" && <Payments q={q} actor={actor} />}
      </section>
    </div>
  );
}

type Actor = Awaited<ReturnType<typeof requirePermission>>;

async function Sales({ actor, q }: { actor: Actor; q: ReportQuery }) {
  const r = ok(await salesReport(actor, q));
  const t = r.total;
  return (
    <>
      <p className="mt-1 text-fg-2">
        Each paid order counts once, in the day, week or month of its first payment. Gross includes delivery; net is gross less refunds.
        {q.group === "week" && " Weeks run Monday to Sunday; the first and last weeks count only the days inside the range."}
      </p>
      <p className="mt-1 text-fg-2">{REFUND_PERIOD_NOTE}</p>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Group by">
        {GROUPS.map((g) => (
          <Link key={g} href={href({ ...q, group: g })} aria-current={g === q.group ? "true" : undefined} className={pill(g === q.group)}>
            {GROUP_LABEL[g]}
          </Link>
        ))}
      </div>
      <Figures
        items={[
          { label: "Orders", value: t.orders },
          { label: "Gross", value: formatPrice(t.grossCents) },
          { label: "Net", value: formatPrice(t.netCents), note: `${formatPrice(t.refundsCents)} refunded` },
          { label: "Average order", value: money(t.averageCents) },
        ]}
      />
      <ReportTable
        caption={`Sales by ${q.group}`}
        columns={[
          { label: "Period" },
          { label: "Orders", numeric: true },
          { label: "Gross", numeric: true },
          { label: "Refunds", numeric: true },
          { label: "Net", numeric: true },
          { label: "Average order", numeric: true },
        ]}
        rows={r.rows.map((x) => ({
          key: x.key,
          id: x.key,
          cells: [x.label, x.orders, money(x.grossCents), money(x.refundsCents), money(x.netCents), money(x.averageCents)],
        }))}
        foot={["Total", t.orders, money(t.grossCents), money(t.refundsCents), money(t.netCents), money(t.averageCents)]}
      />
      <Capped show={r.capped} />
    </>
  );
}

async function Sections({ actor, q }: { actor: Actor; q: ReportQuery }) {
  const r = ok(await salesBySection(actor, q));
  return (
    <>
      <p className="mt-1 text-fg-2">{SECTIONS_NOTE}</p>
      <ReportTable
        caption="Sales by section"
        columns={[{ label: "Section" }, { label: "Quantity", numeric: true }, { label: "Amount", numeric: true }]}
        rows={r.rows.map((x) => ({ key: x.key, id: x.key, cells: [x.label, x.quantity ?? null, formatPrice(x.amountCents)] }))}
        foot={["Total (gross)", null, formatPrice(r.totalCents)]}
        after={[
          { key: "refunds", cells: ["Refunds", null, formatPrice(-r.refundsCents)] },
          { key: "net", cells: ["Net", null, formatPrice(r.netCents)] },
        ]}
      />
      <p className="mt-4 text-fg-2" data-member-code-orders="">
        {MEMBER_CODE_ORDERS_LABEL}: <span className="tabular text-fg">{r.memberCodeOrders}</span>
      </p>
    </>
  );
}

async function Livestock({ actor, q }: { actor: Actor; q: ReportQuery }) {
  const r = ok(await livestockReport(actor, q));
  const t = r.total;
  const figureCells = (f: typeof t) => [f.listed, f.soldOnline, f.soldInStore, days(f.averageDaysToSell), f.losses, money(f.soldValueCents)];
  return (
    <>
      <p className="mt-1 text-fg-2">
        Listed means first published in the range. Days to sell run from first published to sold. Losses are marked lost in the range and still lost.
      </p>
      <Figures
        items={[
          { label: "Listed", value: t.listed },
          { label: "Sold", value: t.sold, note: `${t.soldOnline} online, ${t.soldInStore} in store` },
          { label: "Average days to sell", value: days(t.averageDaysToSell) },
          { label: "Losses", value: t.losses },
        ]}
      />
      <h3 className="mt-6 font-semibold">By section</h3>
      {r.sections.length === 0 ? (
        <p className="mt-2 text-fg-2">No unique livestock yet.</p>
      ) : (
        <ReportTable
          caption="Unique livestock by section"
          columns={[
            { label: "Section" },
            { label: "Listed", numeric: true },
            { label: "Sold online", numeric: true },
            { label: "Sold in store", numeric: true },
            { label: "Average days to sell", numeric: true },
            { label: "Losses", numeric: true },
            { label: "Sold value", numeric: true },
          ]}
          rows={r.sections.map((x) => ({ key: x.key, id: `section-${x.key}`, cells: [x.label, ...figureCells(x)] }))}
          foot={["Total", ...figureCells(t)]}
        />
      )}
      <h3 className="mt-6 font-semibold">Sold</h3>
      {r.items.length === 0 ? (
        <p className="mt-2 text-fg-2">No unique livestock sold in this range.</p>
      ) : (
        <ReportTable
          caption="Unique livestock sold"
          columns={[
            { label: "ID" },
            { label: "Section" },
            { label: "Species" },
            { label: "Channel" },
            { label: "Sold" },
            { label: "Price", numeric: true },
            { label: "Days to sell", numeric: true },
          ]}
          rows={r.items.map((c) => ({
            key: c.code,
            id: c.code,
            cells: [
              <Link key="code" href={`/admin/livestock/${c.code}`} className="inline-flex min-h-11 items-center font-mono hover:underline md:min-h-0">
                {c.code}
              </Link>,
              c.section,
              c.species,
              CHANNEL_LABEL[c.channel],
              placedAtLong(c.soldAt),
              money(c.priceCents),
              days(c.daysToSell),
            ],
          }))}
          foot={[`Total (${t.sold} sold)`, null, null, null, null, money(t.soldValueCents), days(t.averageDaysToSell)]}
        />
      )}
      <Capped show={r.capped} />
    </>
  );
}

async function Valuation({ actor }: { actor: Actor }) {
  const r = ok(await inventoryValuation(actor));
  return (
    <>
      <p className="mt-1 text-fg-2">Active sizes with a cost price, valued at on hand × cost. Unique livestock (with its own ID) isn&apos;t included.</p>
      <Figures
        items={[
          { label: "Value at cost", value: formatPrice(r.totalCents) },
          { label: "Units on hand", value: r.units },
          ...r.byOutlet.map((o) => ({ label: `At ${o.outlet}`, value: `${formatPrice(o.valueCents)} (${o.units} units)` })),
        ]}
      />
      {r.noCost > 0 && (
        <p className="mt-3" data-no-cost>
          {noCostNote(r.noCost)}
        </p>
      )}
      {r.rows.length === 0 ? (
        <p className="mt-4 text-fg-2">No sizes have a cost price yet. Add cost prices on the product pages to value stock.</p>
      ) : (
        <ReportTable
          caption="Inventory valuation"
          columns={[
            { label: "Product" },
            { label: "Size" },
            { label: "SKU" },
            { label: "Outlet" },
            { label: "On hand", numeric: true },
            { label: "Cost", numeric: true },
            { label: "Value", numeric: true },
          ]}
          rows={r.rows.map((x) => ({
            key: `${x.sku}-${x.outlet}`,
            id: x.sku,
            cells: [x.product, x.size, x.sku, x.outlet, x.onHand, formatPrice(x.costCents), formatPrice(x.valueCents)],
          }))}
          foot={["Total", null, null, null, r.units, null, formatPrice(r.totalCents)]}
        />
      )}
      <Capped show={r.capped} snapshot />
    </>
  );
}

async function Payments({ actor, q }: { actor: Actor; q: ReportQuery }) {
  const r = ok(await paymentsReconciliation(actor, q));
  const t = r.total;
  return (
    <>
      <p className="mt-1 text-fg-2">
        Each payment HitPay took in the range, for matching against HitPay&apos;s payouts. Fees come from HitPay&apos;s own record of the payment, where it
        gives one.
      </p>
      <p className="mt-1 text-fg-2">{PAYMENTS_SCOPE_NOTE}</p>
      {r.rows.length === 0 ? (
        <p className="mt-4 text-fg-2">No payments in this range.</p>
      ) : (
        <ReportTable
          caption="Payments"
          wide
          columns={[
            { label: "Order" },
            { label: "Paid" },
            { label: "Amount", numeric: true },
            { label: "HitPay payment request", className: "break-all text-[13px]" },
            { label: "HitPay payment", className: "break-all text-[13px]" },
            { label: "Method" },
            { label: "Fee", numeric: true },
            { label: "Refunded", numeric: true },
            { label: "Payment status" },
            { label: "Order status" },
          ]}
          rows={r.rows.map((x) => ({
            key: x.requestId,
            id: x.number,
            cells: [
              <Link key="n" href={`/admin/orders/${x.number}`} className="tabular inline-flex min-h-11 items-center font-semibold hover:underline lg:min-h-0">
                {x.number}
              </Link>,
              placedAtLong(x.paidAt),
              formatPrice(x.amountCents),
              x.requestId,
              x.paymentId ?? <None />,
              methodText(x.method),
              money(x.feeCents),
              formatPrice(x.refundedCents),
              PAYMENT_LABEL[x.paymentStatus],
              ORDER_LABEL[x.orderStatus],
            ],
          }))}
          foot={[
            `Total (${t.payments} payment${t.payments === 1 ? "" : "s"})`,
            null,
            formatPrice(t.amountCents),
            null,
            null,
            null,
            <>
              {formatPrice(t.feeCents)}
              {t.feesKnown < t.payments && (
                <span className="block text-[12px] font-normal whitespace-normal text-fg-2">
                  (fees known for {t.feesKnown} of {t.payments} payments)
                </span>
              )}
            </>,
            formatPrice(t.refundedCents),
            null,
            null,
          ]}
        />
      )}
      <Capped show={r.capped} />
    </>
  );
}
