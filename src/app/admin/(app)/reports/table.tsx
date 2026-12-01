import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";

/**
 * A report's plain table: the table on wider screens, one card per row on phones (and, for the widest reports, on iPads
 * held upright), so the page never scrolls sideways. Numbers are right-aligned with tabular figures. The foot row
 * holds the totals.
 */

export type Column = { label: string; numeric?: boolean; className?: string };
export type TableRow = { key: string; cells: ReactNode[]; id?: string };

/** "–" for a figure that doesn't exist (an average with no orders), read out as "none". */
export function None() {
  return (
    <>
      <span aria-hidden>–</span>
      <span className="sr-only">none</span>
    </>
  );
}

export function ReportTable({
  caption,
  columns,
  rows,
  foot,
  after = [],
  wide = false,
}: {
  caption: string;
  columns: Column[];
  rows: TableRow[];
  foot?: ReactNode[];
  /** Rows after the total, in the foot (Refunds and Net below a gross total, say). */
  after?: TableRow[];
  /** Many columns: cards below desktop width rather than below iPad width. */
  wide?: boolean;
}) {
  return (
    <>
      <ul aria-label={caption} className={cn("mt-4 grid gap-2", wide ? "md:grid-cols-2 lg:hidden" : "md:hidden")}>
        {[
          ...rows.map((r) => ({ ...r, total: false })),
          ...(foot ? [{ key: "total", cells: foot, id: "total", total: true }] : []),
          ...after.map((r) => ({ ...r, id: r.id ?? r.key, total: true })),
        ].map((r) => (
          <li
            key={r.key}
            data-report-row={r.id}
            className={cn("rounded-[10px] border border-line bg-surface-2 px-3 py-2", r.total && "border-field font-semibold")}
          >
            <div className="font-semibold">{r.cells[0]}</div>
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[14px]">
              {columns.slice(1).map((c, i) =>
                r.cells[i + 1] === null || r.cells[i + 1] === undefined ? null : (
                  <div key={c.label} className="contents">
                    <dt className="text-fg-2">{c.label}</dt>
                    <dd className={cn("min-w-0 break-words", c.numeric && "tabular text-right")}>{r.cells[i + 1]}</dd>
                  </div>
                ),
              )}
            </dl>
          </li>
        ))}
      </ul>
      <Card className={cn("mt-4 hidden overflow-x-auto", wide ? "lg:block" : "md:block")}>
        <table className="w-full text-left">
          <caption className="sr-only">{caption}</caption>
          <thead className="text-xs text-fg-2">
            <tr className="border-b border-line">
              {columns.map((c) => (
                <th key={c.label} scope="col" className={cn("h-11 px-3 font-medium whitespace-nowrap", c.numeric && "text-right", c.className)}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((r) => (
              <tr key={r.key} data-report-row={r.id} className="hover:bg-surface-3/50">
                {r.cells.map((cell, i) => (
                  <td key={columns[i]!.label} className={cn("px-3 py-2", columns[i]!.numeric && "tabular text-right whitespace-nowrap", columns[i]!.className)}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {foot && (
            <tfoot>
              <tr data-report-row="total" className="border-t border-field font-semibold">
                {foot.map((cell, i) => (
                  <td key={columns[i]!.label} className={cn("px-3 py-2", columns[i]!.numeric && "tabular text-right whitespace-nowrap", columns[i]!.className)}>
                    {cell}
                  </td>
                ))}
              </tr>
              {after.map((r) => (
                <tr key={r.key} data-report-row={r.id ?? r.key} className="font-semibold">
                  {r.cells.map((cell, i) => (
                    <td
                      key={columns[i]!.label}
                      className={cn("px-3 py-2", columns[i]!.numeric && "tabular text-right whitespace-nowrap", columns[i]!.className)}
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tfoot>
          )}
        </table>
      </Card>
    </>
  );
}

/** A row of headline figures above a report. */
export function Figures({ items }: { items: { label: string; value: ReactNode; note?: string }[] }) {
  return (
    <dl className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-4">
      {items.map((f) => (
        <div key={f.label} className="rounded-[10px] border border-line bg-surface-2 px-3 py-2">
          <dt className="text-[13px] text-fg-2">{f.label}</dt>
          <dd className="tabular text-[22px] font-semibold">{f.value}</dd>
          {f.note && <dd className="text-[13px] text-fg-2">{f.note}</dd>}
        </div>
      ))}
    </dl>
  );
}
