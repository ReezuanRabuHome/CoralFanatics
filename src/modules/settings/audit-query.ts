import { first, formatRange, parseDayRange, parseList, parseSort, type Range, type SearchParams, type Sort } from "@/modules/shared/table-query";

/**
 * The audit log's filters and sort, as read (and checked) from its page address (Settings → Audit log, Deliverable 6
 * §9). Pure, so the page, the export and the tests read the address the same way.
 */

export const AUDIT_SORTS = ["at", "action", "entity"] as const;
export type AuditSortKey = (typeof AUDIT_SORTS)[number];
export const SORT_LABEL: Record<AuditSortKey, string> = { at: "When", action: "Action", entity: "Entity" };

/** Rows with no user behind them, by who acted. */
export const ACTOR_TYPES = ["SYSTEM", "WEBHOOK", "CUSTOMER"] as const;
export type ActorTypeValue = (typeof ACTOR_TYPES)[number];
export const ACTOR_TYPE_LABEL: Record<ActorTypeValue, string> = { SYSTEM: "System", WEBHOOK: "HitPay webhook", CUSTOMER: "Customer" };

export type AuditQuery = {
  /** The entity id (an order's id, a coral's ID code, a setting's key) contains this. */
  q?: string;
  /** User ids, or SYSTEM / WEBHOOK / CUSTOMER for rows no user made. */
  actor?: string[];
  action?: string[];
  /** Entity types: order, coral, product, setting… */
  entity?: string[];
  /** Singapore days the change was made. */
  at?: Range<Date>;
  sort?: Sort<AuditSortKey>;
};

/**
 * A user id: the app creates users with Prisma's cuid2 (24 lower-case letters and digits); Better Auth's own generator,
 * if it ever made one, uses 32 letters and digits in both cases. Any id-like token is accepted (it only ever reaches a
 * bound query parameter), so the Who filter never drops a real user.
 */
const isUserId = (v: string) => /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isActor = (v: string) => (ACTOR_TYPES as readonly string[]).includes(v) || isUserId(v);
const isAction = (v: string) => /^[a-z][a-z0-9_.]{0,59}$/i.test(v);
const isEntity = (v: string) => /^[a-z][a-z0-9_.-]{0,39}$/i.test(v);

export function parseAuditQuery(sp: SearchParams): AuditQuery {
  const out: AuditQuery = {
    q: first(sp.q)?.slice(0, 100),
    actor: parseList(first(sp.actor), isActor),
    action: parseList(first(sp.action), isAction),
    entity: parseList(first(sp.entity), isEntity),
    at: parseDayRange(first(sp.at)),
    sort: parseSort(first(sp.sort), first(sp.dir), AUDIT_SORTS),
  };
  for (const k of Object.keys(out) as (keyof AuditQuery)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/** The address form of a query (inverse of parseAuditQuery); empty values are left out. */
export function auditQueryToParams(q: AuditQuery): URLSearchParams {
  const p = new URLSearchParams();
  const set = (k: string, v: string | undefined) => v && p.set(k, v);
  set("q", q.q);
  set("actor", q.actor?.join(","));
  set("action", q.action?.join(","));
  set("entity", q.entity?.join(","));
  set("at", formatRange(q.at, "day"));
  if (q.sort) {
    p.set("sort", q.sort.key);
    p.set("dir", q.sort.dir);
  }
  return p;
}

const day = (d: Date) => new Intl.DateTimeFormat("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Singapore" }).format(d);
function rangeText(r: Range<Date>): string {
  if (r.from && r.to) return `${day(r.from)} – ${day(r.to)}`;
  return r.from ? `from ${day(r.from)}` : `up to ${day(r.to!)}`;
}

/** The active filters in plain words, one per address param (the chips and the export's "About" sheet). Names come from the caller. */
export function describeAuditFilters(q: AuditQuery, actorNames: Map<string, string>): { param: string; text: string }[] {
  const out: { param: string; text: string }[] = [];
  if (q.q) out.push({ param: "q", text: `Entity id contains: ${q.q}` });
  if (q.actor?.length) out.push({ param: "actor", text: `Who: ${q.actor.map((a) => actorNames.get(a) ?? "(unknown)").join(", ")}` });
  if (q.action?.length) out.push({ param: "action", text: `Action: ${q.action.join(", ")}` });
  if (q.entity?.length) out.push({ param: "entity", text: `Entity: ${q.entity.join(", ")}` });
  if (q.at) out.push({ param: "at", text: `When: ${rangeText(q.at)}` });
  return out;
}

export const DEFAULT_SORT_LABEL = "Newest first";

export function describeAuditSort(sort: AuditQuery["sort"]): string {
  if (!sort) return DEFAULT_SORT_LABEL;
  if (sort.key === "at") return sort.dir === "asc" ? "Oldest first" : "Newest first";
  return `${SORT_LABEL[sort.key]}, ${sort.dir === "asc" ? "A to Z" : "Z to A"}`;
}
