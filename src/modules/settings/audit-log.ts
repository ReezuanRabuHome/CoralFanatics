import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { writeWorkbook, type SheetColumn, type SheetValue } from "@/lib/xlsx";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import { ACTOR_TYPE_LABEL, ACTOR_TYPES, describeAuditFilters, describeAuditSort, type ActorTypeValue, type AuditQuery } from "./audit-query";

/**
 * The audit log (Settings → Audit log, Deliverable 6 §9): every admin change, newest first, for the Owner and the
 * Developer (`audit.view`). The list and its Excel export read the same query, so they always agree. Rows are only
 * read here: the log is append-only.
 */

export const NO_AUDIT = "Only the Owner and the Developer can see the audit log.";
export const AUDIT_PAGE_SIZE = 200;
export const AUDIT_EXPORT_LIMIT = 5000;
export const auditExportTooBig = (limit = AUDIT_EXPORT_LIMIT) =>
  `This export would hold more than ${limit.toLocaleString("en-SG")} audit rows. Narrow the filters (a date range, say) and try again.`;

const ROLE = { OWNER: "Owner", DEVELOPER: "Developer", STAFF: "Staff" } as const;

export type AuditRow = {
  id: string;
  at: Date;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string;
  before: Prisma.JsonValue | null;
  after: Prisma.JsonValue | null;
  ip: string | null;
};
export type AuditList = {
  rows: AuditRow[];
  total: number;
  facets: { actors: { value: string; label: string }[]; actions: string[]; entities: string[] };
};

function where(q: AuditQuery): Prisma.AuditLogWhereInput {
  const and: Prisma.AuditLogWhereInput[] = [];
  const text = q.q?.trim();
  if (text) and.push({ entityId: { contains: text, mode: "insensitive" } });
  if (q.actor?.length) {
    const types = q.actor.filter((a): a is ActorTypeValue => (ACTOR_TYPES as readonly string[]).includes(a));
    const users = q.actor.filter((a) => !types.includes(a as ActorTypeValue));
    and.push({ OR: [...(users.length ? [{ actorUserId: { in: users } }] : []), ...(types.length ? [{ actorUserId: null, actorType: { in: types } }] : [])] });
  }
  if (q.action?.length) and.push({ action: { in: q.action } });
  if (q.entity?.length) and.push({ entityType: { in: q.entity } });
  if (q.at) and.push({ createdAt: { ...(q.at.from ? { gte: q.at.from } : {}), ...(q.at.to ? { lte: q.at.to } : {}) } });
  return and.length ? { AND: and } : {};
}

function orderBy(sort: AuditQuery["sort"]): Prisma.AuditLogOrderByWithRelationInput[] {
  if (!sort) return [{ createdAt: "desc" }, { id: "desc" }];
  if (sort.key === "at") return [{ createdAt: sort.dir }, { id: sort.dir }];
  if (sort.key === "action") return [{ action: sort.dir }, { createdAt: "desc" }, { id: "desc" }];
  return [{ entityType: sort.dir }, { entityId: sort.dir }, { createdAt: "desc" }, { id: "desc" }];
}

/** Names for the users who appear in the log, "Name (Role)". A user who no longer exists reads as "Unknown user". */
async function userLabels(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, role: true } });
  return new Map(users.map((u) => [u.id, `${u.name} (${ROLE[u.role]})`]));
}

const labelOf = (r: { actorUserId: string | null; actorType: string }, names: Map<string, string>) =>
  r.actorUserId ? (names.get(r.actorUserId) ?? "Unknown user") : (ACTOR_TYPE_LABEL[r.actorType as ActorTypeValue] ?? "Unknown");

/** Who appears in the whole log (for the Who filter): users by name, then System, HitPay webhook and Customer. */
async function actorFacets(): Promise<{ value: string; label: string }[]> {
  const [users, types] = await Promise.all([
    prisma.auditLog.groupBy({ by: ["actorUserId"], where: { actorUserId: { not: null } } }),
    prisma.auditLog.groupBy({ by: ["actorType"], where: { actorUserId: null } }),
  ]);
  const names = await userLabels(users.map((u) => u.actorUserId!));
  const people = users
    .map((u) => ({ value: u.actorUserId!, label: names.get(u.actorUserId!) ?? "Unknown user" }))
    .sort((a, b) => a.label.localeCompare(b.label, "en-SG"));
  const present = new Set(types.map((t) => t.actorType));
  return [...people, ...ACTOR_TYPES.filter((t) => present.has(t)).map((t) => ({ value: t, label: ACTOR_TYPE_LABEL[t] }))];
}

type Found = Awaited<ReturnType<typeof prisma.auditLog.findMany>>;

/** Rows as the page and the export show them, with who acted in words. */
async function toRows(found: Found): Promise<AuditRow[]> {
  const names = await userLabels([...new Set(found.flatMap((r) => (r.actorUserId ? [r.actorUserId] : [])))]);
  return found.map((r) => ({
    id: r.id,
    at: r.createdAt,
    actorLabel: labelOf(r, names),
    action: r.action,
    entityType: r.entityType,
    entityId: r.entityId,
    before: r.before,
    after: r.after,
    ip: r.ip,
  }));
}

export function listAuditLog(actor: Actor, query: AuditQuery, opts: { skip?: number; take?: number } = {}): Promise<Result<AuditList>> {
  return run(async () => {
    await requireCan(actor, "audit.view", NO_AUDIT);
    const w = where(query);
    const [found, total, actions, entities, actors] = await Promise.all([
      prisma.auditLog.findMany({ where: w, orderBy: orderBy(query.sort), skip: opts.skip ?? 0, take: opts.take ?? AUDIT_PAGE_SIZE }),
      prisma.auditLog.count({ where: w }),
      prisma.auditLog.groupBy({ by: ["action"], orderBy: { action: "asc" } }),
      prisma.auditLog.groupBy({ by: ["entityType"], orderBy: { entityType: "asc" } }),
      actorFacets(),
    ]);
    return {
      rows: await toRows(found),
      total,
      facets: { actors, actions: actions.map((a) => a.action), entities: entities.map((e) => e.entityType) },
    };
  });
}

const COLUMNS: SheetColumn[] = [
  { header: "When", key: "at", type: "datetime", width: 18 },
  { header: "Who", key: "who", type: "text", width: 26 },
  { header: "Action", key: "action", type: "text", width: 30 },
  { header: "Entity", key: "entity", type: "text", width: 12 },
  { header: "Entity id", key: "entityId", type: "text", width: 28 },
  { header: "Before", key: "before", type: "text", width: 50 },
  { header: "After", key: "after", type: "text", width: 50 },
  { header: "IP address", key: "ip", type: "text", width: 16 },
];

/** JSON as one line of text for a cell (Excel holds at most 32,767 characters in one). */
export const jsonText = (v: Prisma.JsonValue | null): string | null => {
  if (v === null || v === undefined) return null;
  const s = JSON.stringify(v);
  return s.length > 32_000 ? `${s.slice(0, 32_000)}… (cut short)` : s;
};

const sgTime = (d: Date) =>
  new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Singapore" }).format(
    d,
  );

/** The whole filtered log (every page of it) as an Excel file, up to `limit` rows, with an audit row of its own. */
export function exportAuditLog(
  actor: Actor,
  query: AuditQuery,
  opts: { now?: Date; limit?: number } = {},
): Promise<Result<{ file: Buffer; filename: string; rows: number }>> {
  return run(async () => {
    await requireCan(actor, "audit.view", NO_AUDIT);
    const limit = opts.limit ?? AUDIT_EXPORT_LIMIT;
    // The list's own filter and order, in one query: no count and no facets.
    const found = await prisma.auditLog.findMany({ where: where(query), orderBy: orderBy(query.sort), take: limit + 1 });
    if (found.length > limit) refuse(auditExportTooBig(limit));
    const rows: Record<string, SheetValue>[] = (await toRows(found)).map((r) => ({
      at: r.at,
      who: r.actorLabel,
      action: r.action,
      entity: r.entityType,
      entityId: r.entityId,
      before: jsonText(r.before),
      after: jsonText(r.after),
      ip: r.ip,
    }));
    const now = opts.now ?? new Date();
    // Names for the Who filter's values, for the About sheet.
    const names = new Map<string, string>([
      ...ACTOR_TYPES.map((t) => [t, ACTOR_TYPE_LABEL[t]] as [string, string]),
      ...(await userLabels((query.actor ?? []).filter((a) => !(ACTOR_TYPES as readonly string[]).includes(a)))),
    ]);
    const file = await writeWorkbook({ name: "Audit log", columns: COLUMNS, rows }, [
      ["Exported by", `${actor.name} (${actor.email})`],
      ["Exported at", sgTime(now)],
      [
        "Filters",
        describeAuditFilters(query, names)
          .map((f) => f.text)
          .join("; ") || "None",
      ],
      ["Sort", describeAuditSort(query.sort)],
      ["Rows", rows.length],
    ]);
    await writeAudit({
      actorUserId: actor.id,
      actorType: "USER",
      action: "audit.exported",
      entityType: "audit",
      entityId: "export",
      // The filters by name only, as the other exports record them.
      after: { filters: describeAuditFilters(query, names).map((f) => f.param), sort: query.sort ?? null, rows: rows.length },
    });
    return { file, filename: `coral-fanatics-audit-log-${sgDay(now)}.xlsx`, rows: rows.length };
  });
}
