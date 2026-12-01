import "server-only";
import { writeWorkbook, type Sheet, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { PAYMENT_LABEL } from "@/modules/orders/fulfilment";
import { refuse, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { requireReports } from "./common";
import { livestockReport } from "./livestock";
import { describeRange, GROUP_LABEL, REPORT_LABEL, ROW_LIMIT, type ReportQuery } from "./range";
import { paymentsReconciliation } from "./reconciliation";
import { salesBySection, salesReport } from "./sales";
import { inventoryValuation } from "./valuation";

/**
 * Every report as an Excel file, built from the same functions as the screen, so the file has the same rows and
 * totals (a Total row at the foot). Writes a `report.exported` audit row naming the report and range only.
 */

export const CHANNEL_LABEL = { ONLINE: "Online", IN_STORE: "In store" } as const;
/** When a list stops at the row limit (the totals never do). Valuation has no range to narrow. */
export const cappedNote = (snapshot = false, limit = ROW_LIMIT) =>
  snapshot
    ? `Only the ${limit.toLocaleString("en-SG")} highest-value sizes are listed. The totals count every size.`
    : `Only the first ${limit.toLocaleString("en-SG")} rows are listed. The totals cover the whole range; narrow it to see the rest.`;
export const noCostNote = (n: number) => `${n} size${n === 1 ? " has" : "s have"} no cost price and ${n === 1 ? "isn't" : "aren't"} counted.`;

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

const col = (header: string, key: string, type: SheetColumn["type"], width?: number): SheetColumn => ({ header, key, type, width });
type Row = Record<string, SheetValue>;
const unwrap = <T extends object>(r: Result<T>): T => (r.ok ? r : refuse(r.error));

async function build(actor: Actor, q: ReportQuery): Promise<{ sheets: Sheet[]; about: [string, string | number][]; rows: number }> {
  const about: [string, string | number][] = [];
  const capped = (c: boolean) => c && about.push(["Capped", cappedNote(q.report === "valuation")]);
  switch (q.report) {
    case "sales": {
      const r = unwrap(await salesReport(actor, q));
      const line = (label: string, f: (typeof r)["total"]): Row => ({
        period: label,
        orders: f.orders,
        gross: f.grossCents,
        refunds: f.refundsCents,
        net: f.netCents,
        average: f.averageCents,
      });
      capped(r.capped);
      about.push(["Grouped by", GROUP_LABEL[q.group]]);
      about.push(["Counts", "Paid orders, each in the Singapore day, week (from Monday) or month of its first payment. Gross includes delivery."]);
      return {
        rows: r.rows.length,
        about,
        sheets: [
          {
            name: "Sales",
            columns: [
              col("Period", "period", "text", 26),
              col("Orders", "orders", "int", 9),
              col("Gross", "gross", "money", 13),
              col("Refunds", "refunds", "money", 13),
              col("Net", "net", "money", 13),
              col("Average order", "average", "money", 15),
            ],
            rows: [...r.rows.map((x) => line(x.label, x)), line("Total", r.total)],
          },
        ],
      };
    }
    case "sections": {
      const r = unwrap(await salesBySection(actor, q));
      about.push(["Counts", "Item lines of paid orders in the range, by section, then delivery fees. The total equals the Sales gross."]);
      return {
        rows: r.rows.length,
        about,
        sheets: [
          {
            name: "Sales by section",
            columns: [col("Section", "section", "text", 36), col("Quantity", "quantity", "int", 10), col("Amount", "amount", "money", 14)],
            rows: [
              ...r.rows.map((x) => ({ section: x.label, quantity: x.quantity, amount: x.amountCents })),
              { section: "Total", quantity: null, amount: r.totalCents },
            ],
          },
        ],
      };
    }
    case "livestock": {
      const r = unwrap(await livestockReport(actor, q));
      capped(r.capped);
      return {
        rows: r.corals.length,
        about,
        sheets: [
          {
            name: "Livestock",
            columns: [col("Measure", "measure", "text", 24), col("Number", "value", "number", 10)],
            rows: [
              { measure: "Corals listed", value: r.listed },
              { measure: "Corals sold", value: r.sold },
              { measure: "Sold online", value: r.soldOnline },
              { measure: "Sold in store", value: r.soldInStore },
              { measure: "Average days to sell", value: r.averageDaysToSell },
              { measure: "Losses", value: r.losses },
            ],
          },
          {
            name: "Corals sold",
            columns: [
              col("Coral ID", "code", "text", 14),
              col("Species", "species", "text", 30),
              col("Channel", "channel", "text", 10),
              col("Sold", "sold", "datetime", 18),
              col("Price", "price", "money", 12),
              col("Days to sell", "days", "decimal", 13),
            ],
            rows: [
              ...r.corals.map((c) => ({
                code: c.code,
                species: c.species,
                channel: CHANNEL_LABEL[c.channel],
                sold: c.soldAt,
                price: c.priceCents,
                days: c.daysToSell,
              })),
              { code: "Total", species: null, channel: null, sold: null, price: r.soldValueCents, days: r.averageDaysToSell },
            ],
          },
        ],
      };
    }
    case "valuation": {
      const r = unwrap(await inventoryValuation(actor));
      capped(r.capped);
      about.push(["Counts", "Active sizes with a cost price, on hand × cost, as of the export. Corals aren't included."]);
      about.push(["Not counted", noCostNote(r.noCost)]);
      return {
        rows: r.rows.length,
        about,
        sheets: [
          {
            name: "Inventory valuation",
            columns: [
              col("Product", "product", "text", 30),
              col("Size", "size", "text", 16),
              col("SKU", "sku", "text", 16),
              col("On hand", "onHand", "int", 9),
              col("Cost", "cost", "money", 12),
              col("Value", "value", "money", 14),
            ],
            rows: [
              ...r.rows.map((x) => ({ product: x.product, size: x.size, sku: x.sku, onHand: x.onHand, cost: x.costCents, value: x.valueCents })),
              { product: "Total", size: null, sku: null, onHand: r.units, cost: null, value: r.totalCents },
            ],
          },
        ],
      };
    }
    case "payments": {
      const r = unwrap(await paymentsReconciliation(actor, q));
      capped(r.capped);
      about.push(["Counts", "Each payment that took money, for the paid orders of the range. Fees are HitPay's, where its record gives one."]);
      return {
        rows: r.rows.length,
        about,
        sheets: [
          {
            name: "Payments",
            columns: [
              col("Order", "number", "text", 11),
              col("Paid", "paid", "datetime", 18),
              col("Amount", "amount", "money", 12),
              col("HitPay payment request", "request", "text", 38),
              col("HitPay payment", "payment", "text", 38),
              col("Method", "method", "text", 16),
              col("Fee", "fee", "money", 10),
              col("Refunded", "refunded", "money", 12),
              col("Payment status", "status", "text", 18),
            ],
            rows: [
              ...r.rows.map((x) => ({
                number: x.number,
                paid: x.paidAt,
                amount: x.amountCents,
                request: x.requestId,
                payment: x.paymentId,
                method: x.method,
                fee: x.feeCents,
                refunded: x.refundedCents,
                status: PAYMENT_LABEL[x.paymentStatus],
              })),
              {
                number: "Total",
                paid: null,
                amount: r.total.amountCents,
                request: null,
                payment: null,
                method: null,
                fee: r.total.feeCents,
                refunded: r.total.refundedCents,
                status: null,
              },
            ],
          },
        ],
      };
    }
  }
}

/** The report the query names, as an Excel file. Valuation is a snapshot, so its file carries no range. */
export function exportReport(actor: Actor, q: ReportQuery, opts: { now?: Date } = {}): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireReports(actor);
    const now = opts.now ?? new Date();
    const { sheets, about, rows } = await build(actor, q);
    const snapshot = q.report === "valuation";
    const file = await writeWorkbook(sheets, [
      ["Report", REPORT_LABEL[q.report]],
      ...(snapshot ? [] : [["Range", `${describeRange(q)} (Singapore days)`] as [string, string]]),
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ...about,
      ["Money", "Singapore dollars."],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "report.exported",
      entityType: "report",
      entityId: q.report,
      after: snapshot ? { report: q.report, rows } : { report: q.report, from: q.from, to: q.to, ...(q.report === "sales" ? { group: q.group } : {}), rows },
    });
    const name = snapshot ? `inventory-valuation-${sgDay(now)}` : `${q.report}-${q.from}-to-${q.to}`;
    return { file, filename: `coral-fanatics-${name}.xlsx`, rows };
  });
}
