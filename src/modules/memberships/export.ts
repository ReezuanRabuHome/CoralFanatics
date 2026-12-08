import "server-only";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { NO_EXPORT } from "@/modules/customers/export";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { describeMemberFilters, describeMemberSort, type MemberQuery } from "./query";
import { DETAILS_REMOVED, STATE_LABEL } from "./rules";
import { listMembers } from "./service";

/**
 * The Members list as an Excel sheet, the Owner's only (`customers.export`, as the customers export): exactly the rows
 * the list shows, in its order. The audit row names the filters by param only (the search can be a member's name).
 */

const COLUMNS: SheetColumn[] = [
  { header: "Name", key: "name", type: "text", width: 26 },
  { header: "Email", key: "email", type: "text", width: 30 },
  { header: "Phone", key: "phone", type: "text", width: 16 },
  { header: "Code", key: "code", type: "text", width: 14 },
  { header: "Rate (%)", key: "rate", type: "int", width: 10 },
  { header: "Covers", key: "covers", type: "text", width: 26 },
  { header: "Starts", key: "starts", type: "date", width: 13 },
  { header: "Ends", key: "ends", type: "date", width: 13 },
  { header: "Status", key: "status", type: "text", width: 13 },
  { header: "Orders", key: "orders", type: "int", width: 9 },
  { header: "Saved", key: "saved", type: "money", width: 12 },
];

const sgDate = (day: string) => new Date(`${day}T00:00:00+08:00`);
const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

export function exportMembers(actor: Actor, query: MemberQuery, opts: { now?: Date } = {}): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "customers.export", NO_EXPORT);
    // The shop has a few members (the list reads them all), so the export holds every filtered row.
    const listed = await listMembers(actor, query);
    if (!listed.ok) throw new Error(listed.error);
    const rows: Record<string, SheetValue>[] = listed.members.map((m) => ({
      name: m.detailsRemoved ? DETAILS_REMOVED : m.name,
      email: m.email,
      phone: m.phone,
      code: m.code,
      rate: m.ratePercent,
      covers: m.covers,
      starts: sgDate(m.startsOn),
      ends: sgDate(m.endsOn),
      status: STATE_LABEL[m.state],
      orders: m.orders,
      saved: m.savedCents,
    }));
    const now = opts.now ?? new Date();
    const filters = describeMemberFilters(query);
    const file = await writeWorkbook({ name: "Members", columns: COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ["Filters", filters.map((f) => f.text).join("; ") || "None"],
      ["Sort", describeMemberSort(query.sort)],
      ["Rows", rows.length],
      ["Totals", "Orders and Saved count paid orders with the membership, including those refunded since, over its whole life."],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "member.exported",
      entityType: "membership",
      entityId: "export",
      after: { filters: filters.map((f) => f.param), sort: query.sort ?? null, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-members-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
