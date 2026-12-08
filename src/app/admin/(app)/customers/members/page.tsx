import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Download, Plus } from "lucide-react";
import { ColumnMenu } from "@/components/admin/table/ColumnMenu";
import { FilterChips } from "@/components/admin/table/FilterChips";
import { FilterPanel } from "@/components/admin/table/FilterPanel";
import { sortOptions, type TableColumn, type TableState } from "@/components/admin/table/types";
import { Pill } from "@/components/StatusBadge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { formatPrice } from "@/lib/money";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { DEFAULT_SORT_LABEL, describeMemberFilters, MEMBER_STATES, memberQueryToParams, parseMemberQuery, type MemberQuery } from "@/modules/memberships/query";
import { listMembers, MEMBERS_PAGE_SIZE, type MemberRow } from "@/modules/memberships/service";
import { CustomersTabs } from "../CustomersTabs";
import { DETAILS_REMOVED, memberDay, STATE_LABEL, STATE_TONE } from "./format";

export const metadata: Metadata = { title: "Members" };

const COLUMNS: TableColumn[] = [
  { key: "name", label: "Name", sort: "name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "code", label: "Code" },
  { key: "rate", label: "Rate", filter: { kind: "range", param: "rate", unit: "int" } },
  { key: "covers", label: "Covers" },
  { key: "starts", label: "Starts" },
  {
    key: "ends",
    label: "Ends",
    sort: "ends",
    filter: { kind: "range", param: "ends", unit: "day" },
    sortWords: { asc: "soonest first", desc: "latest first" },
  },
  {
    key: "status",
    label: "Status",
    filter: { kind: "ticks", param: "status", options: MEMBER_STATES.map((s) => ({ value: s, label: STATE_LABEL[s] })) },
  },
  { key: "orders", label: "Orders", sort: "orders", sortWords: { asc: "fewest first", desc: "most first" } },
  { key: "saved", label: "Saved", sort: "saved", sortWords: { asc: "least first", desc: "most first" } },
];

const RIGHT = new Set(["rate", "orders", "saved"]);

/** The page's address for a query and page number (page 1 is left out). */
function href(q: MemberQuery, page = 1, path = "/admin/customers/members"): string {
  const p = memberQueryToParams(q);
  if (page > 1) p.set("page", String(page));
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}

function NameLink({ m, className }: { m: MemberRow; className?: string }) {
  return (
    <Link
      href={`/admin/customers/members/${m.id}`}
      className={cn("inline-flex min-h-11 items-center font-semibold hover:underline", m.detailsRemoved && "text-fg-2", className)}
    >
      {m.detailsRemoved ? DETAILS_REMOVED : m.name}
    </Link>
  );
}

const Code = ({ code }: { code: string }) => <span className="font-mono text-[13px]">{code}</span>;

export default async function MembersList({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePermission("customers.view");
  const [mayManage, mayExport] = await Promise.all([isActorAllowed(actor, "members.manage"), isActorAllowed(actor, "customers.export")]);
  const sp = await searchParams;
  const query = parseMemberQuery(sp);
  const pageText = typeof sp.page === "string" ? sp.page : "";
  const page = /^\d{1,6}$/.test(pageText) && Number(pageText) > 0 ? Number(pageText) : 1;
  const r = await listMembers(actor, query, { skip: (page - 1) * MEMBERS_PAGE_SIZE, take: MEMBERS_PAGE_SIZE });
  if (!r.ok) throw new Error(r.error);
  if (page > 1 && r.members.length === 0) redirect(href(query));
  const from = r.total === 0 ? 0 : (page - 1) * MEMBERS_PAGE_SIZE + 1;
  const to = Math.min(r.total, page * MEMBERS_PAGE_SIZE);

  const state: TableState = { values: Object.fromEntries(memberQueryToParams(query)), sort: query.sort };
  const chips = describeMemberFilters(query).map((c) => ({ ...c, label: c.text.split(":")[0]! }));
  const hidden = [...memberQueryToParams({ ...query, q: undefined })];

  return (
    <div className="mx-auto max-w-[1280px]">
      <h1 className="font-heading text-[30px] leading-tight font-medium">Members</h1>
      <CustomersTabs active="members" />
      <p className="mt-4 text-fg-2">
        Memberships given in the shop. A member types their code at checkout for their discount. Orders and Saved count paid orders with the code, including
        those refunded since.
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <form role="search" className="min-w-0 flex-1 basis-60">
          {hidden.map(([k, v]) => (
            <input key={k} type="hidden" name={k} value={v} />
          ))}
          <label htmlFor="member-q" className="sr-only">
            Search members
          </label>
          <input
            id="member-q"
            name="q"
            defaultValue={query.q}
            placeholder="Name, email, phone or code"
            className="h-11 w-full max-w-md rounded-[6px] border border-field bg-surface-2 px-3 text-fg placeholder:text-fg-3 focus:border-focus focus:outline-none"
          />
        </form>
        <FilterPanel
          columns={COLUMNS}
          sorts={sortOptions(COLUMNS)}
          defaultSortLabel={DEFAULT_SORT_LABEL}
          state={state}
          alsoClear={["q"]}
          className="lg:hidden"
        />
        {mayExport && (
          <a
            href={href(query, 1, "/api/members/export")}
            download
            className="inline-flex h-11 items-center gap-2 rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow"
          >
            <Download className="size-4" aria-hidden />
            Export to Excel
          </a>
        )}
        {mayManage && (
          <Link
            href="/admin/customers/members/new"
            className="inline-flex h-11 items-center gap-2 rounded-[6px] bg-accent px-4 font-semibold text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]"
          >
            <Plus className="size-4" aria-hidden />
            Add member
          </Link>
        )}
      </div>

      <FilterChips chips={chips} />

      {r.members.length === 0 ? (
        <p className="mt-8 text-fg-2">
          {query.q || chips.length ? "No members match these filters." : "No members yet. Add one when a customer takes a membership in the shop."}
        </p>
      ) : (
        <>
          {/* Phone and iPad portrait: one card per member (the table needs a wide screen). */}
          <ul className="mt-4 grid gap-2 md:grid-cols-2 lg:hidden">
            {r.members.map((m) => (
              <li key={m.id} data-member-code={m.code} className="rounded-[10px] border border-line bg-surface-2 px-3 py-2">
                <div className="flex items-baseline justify-between gap-2">
                  <NameLink m={m} className="-my-1 min-w-0 truncate" />
                  <Pill tone={STATE_TONE[m.state]} className="shrink-0">
                    {STATE_LABEL[m.state]}
                  </Pill>
                </div>
                <p className="text-[13px] text-fg-2">
                  <Code code={m.code} /> · {m.ratePercent}% off {m.covers === "Everything" ? "everything" : m.covers}
                </p>
                {m.email && <p className="truncate text-[13px] text-fg-2">{m.email}</p>}
                {m.phone && <p className="text-[13px] text-fg-2">{m.phone}</p>}
                <p className="mt-1 text-[13px] text-fg-2">
                  {memberDay(m.startsOn)} to {memberDay(m.endsOn)} · {m.orders} paid order{m.orders === 1 ? "" : "s"}
                  {m.savedCents > 0 && ` · saved ${formatPrice(m.savedCents)}`}
                </p>
              </li>
            ))}
          </ul>

          <Card className="mt-4 hidden overflow-x-auto lg:block">
            <table className="w-full min-w-[1100px] text-left">
              <thead className="text-xs text-fg-2">
                <tr className="border-b border-line">
                  {COLUMNS.map((c) => (
                    <th key={c.key} scope="col" className={cn("px-3 py-0.5 font-medium whitespace-nowrap", RIGHT.has(c.key) && "text-right")}>
                      {c.filter || c.sort ? <ColumnMenu column={c} state={state} /> : <span className="inline-flex h-11 items-center">{c.label}</span>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {r.members.map((m) => (
                  <tr key={m.id} data-member-code={m.code} className="hover:bg-surface-3/50">
                    <td className="px-3 py-1">
                      <NameLink m={m} />
                    </td>
                    <td className="px-3 py-1 break-all text-fg-2">{m.email}</td>
                    <td className="px-3 py-1 whitespace-nowrap">{m.phone}</td>
                    <td className="px-3 py-1">
                      <Code code={m.code} />
                    </td>
                    <td className="tabular px-3 py-1 text-right">{m.ratePercent}%</td>
                    <td className="px-3 py-1">{m.covers}</td>
                    <td className="px-3 py-1 whitespace-nowrap text-fg-2">{memberDay(m.startsOn)}</td>
                    <td className="px-3 py-1 whitespace-nowrap">{memberDay(m.endsOn)}</td>
                    <td className="px-3 py-1">
                      <Pill tone={STATE_TONE[m.state]}>{STATE_LABEL[m.state]}</Pill>
                    </td>
                    <td className="tabular px-3 py-1 text-right">{m.orders}</td>
                    <td className="tabular px-3 py-1 text-right">{formatPrice(m.savedCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}

      {r.total > MEMBERS_PAGE_SIZE && (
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
