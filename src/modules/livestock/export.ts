import "server-only";
import { prisma } from "@/lib/db";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { describeCoralFilters, describeCoralSort, STATUS_LABEL, type CoralQuery } from "./list-query";
import { listCorals } from "./service";

/** The Livestock list as an Excel sheet: exactly the rows the table shows, in the same order. */
const COLUMNS: SheetColumn[] = [
  { header: "ID", key: "code", type: "text", width: 14 },
  { header: "Category", key: "category", type: "text", width: 14 },
  { header: "Sub-category", key: "subCategory", type: "text", width: 18 },
  { header: "Species", key: "species", type: "text", width: 28 },
  { header: "Scientific name", key: "scientificName", type: "text", width: 26 },
  { header: "Size", key: "size", type: "text" },
  { header: "Status", key: "status", type: "text", width: 13 },
  { header: "Reason", key: "reason", type: "text", width: 13 },
  { header: "Listed price", key: "price", type: "money", width: 13 },
  { header: "Listed", key: "listed", type: "date", width: 13 },
  { header: "Days listed", key: "days", type: "int", width: 12 },
  { header: "Sold", key: "sold", type: "datetime", width: 18 },
  { header: "Sold where", key: "soldWhere", type: "text", width: 12 },
  { header: "Price paid", key: "paid", type: "money", width: 12 },
  { header: "Marked sold by", key: "soldBy", type: "text", width: 18 },
  { header: "Order", key: "order", type: "text", width: 12 },
  { header: "Notes", key: "notes", type: "text", width: 40 },
];
const REASON: Record<string, string> = { HOLD: "Hold", QUARANTINE: "Quarantine", LOST: "Lost", NOT_FOR_SALE: "Not for sale" };

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

export function exportCorals(actor: Actor, query: Omit<CoralQuery, "view">): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "livestock.status", "You don't have permission to see livestock.");
    const listed = await listCorals(actor, query);
    if (!listed.ok) throw new Error(listed.error);
    const { corals, facets } = listed;

    // Details only the sheet needs: size, notes, reason, who marked an in-store sale, the order of an online sale.
    const extra = await prisma.specimen.findMany({
      where: { code: { in: corals.map((c) => c.code) } },
      select: { id: true, code: true, sizeNote: true, specimenNotes: true, unavailableReason: true, soldOrderItemId: true },
    });
    const byCode = new Map(extra.map((e) => [e.code, e]));
    const sales = await prisma.inventoryMovement.findMany({
      where: { specimenId: { in: extra.map((e) => e.id) }, type: "SALE_IN_STORE" },
      orderBy: { createdAt: "desc" },
      select: { specimenId: true, userId: true },
    });
    const lastSaleBy = new Map<string, string | null>();
    for (const m of sales) if (!lastSaleBy.has(m.specimenId!)) lastSaleBy.set(m.specimenId!, m.userId);
    const users = new Map(
      (await prisma.user.findMany({ where: { id: { in: [...lastSaleBy.values()].filter((v): v is string => !!v) } }, select: { id: true, name: true } })).map(
        (u) => [u.id, u.name],
      ),
    );
    const orderItems = await prisma.orderItem.findMany({
      where: { id: { in: extra.map((e) => e.soldOrderItemId).filter((v): v is string => !!v) } },
      select: { id: true, order: { select: { number: true } } },
    });
    const orderOf = new Map(orderItems.map((o) => [o.id, o.order.number]));

    const rows: Record<string, SheetValue>[] = corals.map((c) => {
      const e = byCode.get(c.code);
      const by = e ? lastSaleBy.get(e.id) : undefined;
      return {
        code: c.code,
        category: c.topCategory,
        subCategory: c.subCategory,
        species: c.species,
        scientificName: c.scientificName,
        size: e?.sizeNote ?? null,
        status: STATUS_LABEL[c.status],
        reason: c.status === "UNAVAILABLE" && e?.unavailableReason ? REASON[e.unavailableReason]! : null,
        price: c.priceCents,
        listed: c.publishedAt,
        days: c.daysListed,
        sold: c.status === "SOLD" ? c.soldAt : null,
        soldWhere: c.status === "SOLD" ? (c.soldChannel === "IN_STORE" ? "In store" : c.soldChannel === "ONLINE" ? "Online" : null) : null,
        paid: c.status === "SOLD" ? c.soldPriceCents : null,
        soldBy: c.status === "SOLD" && c.soldChannel === "IN_STORE" && by ? (users.get(by) ?? null) : null,
        order: c.status === "SOLD" && e?.soldOrderItemId ? (orderOf.get(e.soldOrderItemId) ?? null) : null,
        notes: e?.specimenNotes ?? null,
      };
    });

    const names = {
      categories: new Map(facets.categories.map((c) => [c.id, c.name])),
      species: new Map(facets.species.map((s) => [s.id, s.name])),
    };
    const filters =
      describeCoralFilters(query, names)
        .map((f) => f.text)
        .join("; ") || "None (all corals)";
    const now = new Date();
    const file = await writeWorkbook({ name: "Corals", columns: COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      ["Filters", filters],
      ["Sort", describeCoralSort(query.sort)],
      ["Rows", rows.length],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "coral.exported",
      entityType: "coral",
      entityId: "export",
      after: { filters, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-corals-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
