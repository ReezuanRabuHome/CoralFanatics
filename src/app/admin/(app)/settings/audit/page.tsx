import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Download } from "lucide-react";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import { sortOptions, type TableColumn, type TableState } from "@/components/admin/table/types";
import { Card } from "@/components/ui/card";
import type { Prisma } from "@/generated/prisma/client";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { AUDIT_EXPORT_LIMIT, AUDIT_PAGE_SIZE, auditExportTooBig, listAuditLog, type AuditRow } from "@/modules/settings/audit-log";
import { auditQueryToParams, DEFAULT_SORT_LABEL, describeAuditFilters, parseAuditQuery, type AuditQuery } from "@/modules/settings/audit-query";
import { placedAtLong } from "../../orders/format";

export const metadata: Metadata = { title: "Audit log" };

/** The page's address for a query and page number (page 1 is left out). */
function href(q: AuditQuery, page = 1, path = "/admin/settings/audit"): string {
  const p = auditQueryToParams(q);
  if (page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}

/** Before or after as indented JSON text. React escapes it: a value is shown as written, never run as HTML. */
function json(v: Prisma.JsonValue | null): string | null {
  if (v === null || v === undefined) return null;
  const s = JSON.stringify(v, null, 2);
  return s.length > 4000 ? `${s.slice(0, 4000)}\n… (cut short; the export has it all)` : s;
}

function Changes({ r }: { r: AuditRow }) {
  const before = json(r.before);
  const after = json(r.after);
  if (!before && !after && !r.ip) return <span className="text-fg-3">None</span>;
  return (
    <details className="group">
      <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-fg-2 hover:text-fg">Show details</summary>
      <div className="mt-1 space-y-2 pb-2">
        {before && (
          <div>
            <p className="text-xs text-fg-2">Before</p>
            <pre className="max-h-72 overflow-auto rounded-[6px] bg-surface-3 p-2 font-mono text-xs break-all whitespace-pre-wrap">{before}</pre>
          </div>
        )}
        {after && (
          <div>
            <p className="text-xs text-fg-2">After</p>
            <pre className="max-h-72 overflow-auto rounded-[6px] bg-surface-3 p-2 font-mono text-xs break-all whitespace-pre-wrap">{after}</pre>
          </div>
        )}
        {r.ip && <p className="text-xs text-fg-2">IP address {r.ip}</p>}
      </div>
    </details>
  );
}

export default async function AuditLogPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("audit.view");
  const settingsLink = await isActorAllowed(actor, "settings.manage");
  const sp = await searchParams;
  const query = parseAuditQuery(sp);
  const pageText = typeof sp.page === "string" ? sp.page : "";
  const page = /^\d{1,6}$/.test(pageText) && Number(pageText) > 0 ? Number(pageText) : 1;
  const r = await listAuditLog(actor, query, { skip: (page - 1) * AUDIT_PAGE_SIZE, take: AUDIT_PAGE_SIZE });
  if (!r.ok) throw new Error(r.error);
  if (page > 1 && r.rows.length === 0) redirect(href(query));
  const from = r.total === 0 ? 0 : (page - 1) * AUDIT_PAGE_SIZE + 1;
  const to = Math.min(r.total, page * AUDIT_PAGE_SIZE);

  const columns: TableColumn[] = [
    { key: "at", label: "When", sort: "at", filter: { kind: "range", param: "at", unit: "day" } },
    { key: "who", label: "Who", filter: { kind: "ticks", param: "actor", options: r.facets.actors } },
    {
      key: "action",
      label: "Action",
      sort: "action",
      filter: { kind: "ticks", param: "action", searchable: true, options: r.facets.actions.map((a) => ({ value: a, label: a })) },
    },
    {
      key: "entity",
      label: "Entity",
      sort: "entity",
      filter: { kind: "ticks", param: "entity", options: r.facets.entities.map((e) => ({ value: e, label: e })) },
    },
    { key: "details", label: "Details" },
  ];
  const state: TableState = { values: Object.fromEntries(auditQueryToParams(query)), sort: query.sort };
  const names = new Map(r.facets.actors.map((a) => [a.value, a.label]));
  const chips = describeAuditFilters(query, names).map((c) => ({ ...c, label: c.text.split(":")[0]! }));
  const hidden = [...auditQueryToParams({ ...query, q: undefined })];

  return (
    <div className="mx-auto max-w-[1280px]">
      {/* The Developer can open the log but not Settings: the way back is only shown to those who can follow it. */}
      {settingsLink && (
        <Link href="/admin/settings" className="inline-flex min-h-11 items-center gap-1.5 text-fg-2 hover:text-fg">
          <ArrowLeft className="size-4" aria-hidden /> Settings
        </Link>
      )}
      <h1 className="font-heading text-[30px] leading-tight font-medium">Audit log</h1>
      <p className="mt-1 text-fg-2">Every change made in the admin, and by the system and HitPay. Rows are never changed or removed.</p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1 basis-60">
          {hidden.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label htmlFor="audit-q" className="sr-only">
            Search by entity id
          </label>
          <input
            id="audit-q"
            name="q"
            defaultValue={query.q}
            placeholder="Entity id: coral ID, order id, setting"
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
        {r.total > AUDIT_EXPORT_LIMIT ? (
          <p className="max-w-sm text-[13px] text-fg-2">{auditExportTooBig()}</p>
        ) : (
          <a
            href={href(query, 1, "/api/settings/audit/export")}
            download
            className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
          >
            <Download className="size-4" aria-hidden />
            Export to Excel
          </a>
        )}
      </div>

      <FilterChips chips={chips} />

      {r.rows.length === 0 ? (
        <p className="mt-8 text-fg-2">{query.q || chips.length ? "No audit rows match these filters." : "Nothing has been recorded yet."}</p>
      ) : (
        <>
          {/* Phone and iPad portrait: one card per row. */}
          <ul className="mt-4 grid gap-2 lg:hidden">
            {r.rows.map((row) => (
              <li key={row.id} data-audit-id={row.id} className="min-w-0 rounded-[10px] border border-line bg-surface-2 px-3 py-2">
                <p className="font-semibold break-all">{row.action}</p>
                <p className="text-[13px] text-fg-2">
                  {placedAtLong(row.at)} · {row.actorLabel}
                </p>
                <p className="text-[13px] break-all text-fg-2">
                  {row.entityType} {row.entityId}
                </p>
                <Changes r={row} />
              </li>
            ))}
          </ul>

          <Card className="mt-4 hidden overflow-x-auto lg:block">
            <table className="w-full min-w-[900px] table-fixed text-left">
              <colgroup>
                <col className="w-[170px]" />
                <col className="w-[190px]" />
                <col className="w-[230px]" />
                <col className="w-[230px]" />
                <col />
              </colgroup>
              <thead className="text-xs text-fg-2">
                <tr className="border-b border-line">
                  {columns.map((c) => (
                    <th key={c.key} scope="col" className="px-3 py-0.5 font-medium whitespace-nowrap">
                      {c.filter || c.sort ? <ColumnMenu column={c} state={state} /> : <span className="inline-flex h-11 items-center">{c.label}</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line align-top">
                {r.rows.map((row) => (
                  <tr key={row.id} data-audit-id={row.id} className="hover:bg-surface-3/50">
                    <td className="px-3 py-3 text-fg-2">{placedAtLong(row.at)}</td>
                    <td className="px-3 py-3">{row.actorLabel}</td>
                    <td className="px-3 py-3 font-semibold break-all">{row.action}</td>
                    <td className="px-3 py-3 break-all">
                      <span className="text-fg-2">{row.entityType}</span> {row.entityId}
                    </td>
                    <td className="px-3 py-1">
                      <Changes r={row} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      {r.total > 0 && (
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
