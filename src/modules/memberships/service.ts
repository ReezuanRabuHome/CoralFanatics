import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { normalisePhone, PHONE_MESSAGE } from "@/modules/checkout/contact";
import { NO_PDPA } from "@/modules/customers/service";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { sgDay } from "@/modules/shared/table-query";
import type { MemberQuery } from "./query";
import { isCode, MAX_RATE, membershipState, MIN_RATE, normaliseCode, renewalEnd, yearLessADay, type Coverage, type MemberState } from "./rules";

/**
 * Memberships (memberships design): add, edit, change the code, renew, end, choose what a membership covers, and the
 * Owner's Remove details; the Members list and one member's page.
 *
 * - `members.manage` (Owner; Staff unless the Owner switches it off) for add, edit, code, renew and end;
 *   `members.coverage` (Owner only) for anything but Everything; `customers.pdpa` for Remove details; `customers.view`
 *   to read. Every change writes an AuditLog row (entityType `membership`). Name, email, phone and note values are
 *   never written there, only which of them changed.
 * - Every code ever issued has a MembershipCode row, so a retired code is never issued again: two people giving the
 *   same new code at once meet on its primary key (or Membership.code's unique index), and one is told CODE_TAKEN.
 * - Each change to an existing membership takes its row FOR UPDATE first, and no other lock, so it can't deadlock
 *   with checkout's FOR SHARE on the same row.
 * - Days are `YYYY-MM-DD`: today is the Singapore day; the `@db.Date` columns are written at UTC midnight.
 */

type Tx = Prisma.TransactionClient;

export const NO_VIEW = "You don't have permission to see customers.";
export const NO_MANAGE = "You don't have permission to manage memberships.";
export const NO_COVERAGE = "Only the Owner can choose what a membership covers.";
export const CODE_TAKEN = "That code is already in use, or was used before. Choose another.";
export const CODE_FORMAT = "Use 4 to 20 letters and numbers, no spaces.";
export const RATE_RANGE = "Enter a whole percentage from 1 to 50.";
export const NEED_CONTACT = "Add an email or a phone number.";
export const NEED_NAME = "Enter the member's full name.";
export const BAD_EMAIL = "Please enter a valid email address.";
export const END_REASON = "Say why the membership is ending.";
export const ALREADY_ENDED = "This membership has already ended.";
export const NOT_ENDED = "End this membership before removing its details.";
export const DETAILS_GONE = "This membership's details were removed. Add a new member instead.";
export const PICK_SECTIONS = "Choose at least one section, or Everything.";
export const BAD_SECTION = "Choose sections from the list.";
export const TYPE_CODE = "Type the membership's code exactly as it is shown.";
export const BAD_DATES = "The end date must be on or after the start date.";
export const NOT_FOUND = "That membership doesn't exist.";

/** The most rows the list shows on one page. */
export const MEMBERS_PAGE_SIZE = 200;

/** Orders that count towards "orders" and "saved": paid, including those refunded since (the discount was given). */
const COUNTED: readonly string[] = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"];

const NAME_MAX = 200;
const NOTE_MAX = 2000;
const REASON_MAX = 200;

const today = () => sgDay(new Date());
const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (day: string) => new Date(`${day}T00:00:00Z`);
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && dayOf(dateOf(s)) === s;

const isCodeClash = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && /code/i.test(JSON.stringify(e.meta ?? {}) + e.message);

/** Runs a write; a unique clash on a code (Membership.code or MembershipCode.code) becomes CODE_TAKEN. */
async function claimingCode<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (isCodeClash(e)) refuse(CODE_TAKEN);
    throw e;
  }
}

// ── Input ──

const idSchema = z.string({ error: NOT_FOUND }).min(1, NOT_FOUND).max(100, NOT_FOUND);
const text = z.string().max(5000).optional().nullable();
const coverageSchema = z.union([z.object({ all: z.literal(true) }), z.object({ all: z.literal(false), sectionIds: z.array(z.string().max(100)).max(50) })], {
  error: PICK_SECTIONS,
});

const detailsSchema = z.object({
  name: z.string({ error: NEED_NAME }),
  email: text,
  phone: text,
  note: text,
  ratePercent: z.unknown(),
});

type Details = { name: string; email: string | null; phone: string | null; note: string | null; ratePercent: number };

/** The person's details and the rate, checked: a name, an email or a phone (or both), a rate from 1 to 50. */
function checkDetails(d: z.infer<typeof detailsSchema>): Details {
  const name = d.name.trim().replace(/\s+/g, " ");
  if (!name || name.length > NAME_MAX) refuse(NEED_NAME);
  const emailRaw = d.email?.trim().toLowerCase() ?? "";
  const phoneRaw = d.phone?.trim() ?? "";
  if (!emailRaw && !phoneRaw) refuse(NEED_CONTACT);
  if (emailRaw && (emailRaw.length > 254 || !z.email().safeParse(emailRaw).success)) refuse(BAD_EMAIL);
  const phone = phoneRaw ? (normalisePhone(phoneRaw) ?? refuse(PHONE_MESSAGE)) : null;
  const note = d.note?.trim() || null;
  if (note && note.length > NOTE_MAX) refuse(`Keep the note under ${NOTE_MAX} characters.`);
  const rate = d.ratePercent;
  if (typeof rate !== "number" || !Number.isInteger(rate) || rate < MIN_RATE || rate > MAX_RATE) refuse(RATE_RANGE);
  return { name, email: emailRaw || null, phone, note, ratePercent: rate as number };
}

function checkCode(raw: unknown): string {
  const code = typeof raw === "string" ? normaliseCode(raw) : "";
  return isCode(code) ? code : refuse(CODE_FORMAT);
}

/** A chosen set of sections: at least one, each a top-level category; repeats dropped, order kept. */
async function checkCoverage(db: Tx | typeof prisma, coverage: Coverage): Promise<Coverage> {
  if (coverage.all) return { all: true };
  const ids = [...new Set(coverage.sectionIds)];
  if (!ids.length) refuse(PICK_SECTIONS);
  const found = await db.category.count({ where: { id: { in: ids }, parentId: null } });
  if (found !== ids.length) refuse(BAD_SECTION);
  return { all: false, sectionIds: ids };
}

const coverageOf = (m: { coversAll: boolean; coverSectionIds: string[] }): Coverage =>
  m.coversAll ? { all: true } : { all: false, sectionIds: m.coverSectionIds };

/** Which personal fields hold a value (or differ), by name only: what the audit log may say about them. */
const PERSONAL = ["name", "email", "phone", "note"] as const;
type Personal = Record<(typeof PERSONAL)[number], string | null>;
const filled = (p: Personal) => PERSONAL.filter((k) => p[k] !== null);
const changed = (a: Personal, b: Personal) => PERSONAL.filter((k) => a[k] !== b[k]);

const requireManage = (actor: Actor) => requireCan(actor, "members.manage", NO_MANAGE);
const requireCoverage = (actor: Actor) => requireCan(actor, "members.coverage", NO_COVERAGE);

const audit = (tx: Tx, actor: Actor, action: string, id: string, before: object | undefined, after: object | undefined) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "membership", entityId: id, before, after }, tx);

type Locked = {
  id: string;
  code: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  note: string | null;
  ratePercent: number;
  coversAll: boolean;
  coverSectionIds: string[];
  startsOn: Date;
  endsOn: Date;
  endedAt: Date | null;
  endReason: string | null;
  detailsRemovedAt: Date | null;
};

/** Takes the membership's row FOR UPDATE (the only lock a membership change takes) and reads it. */
async function lockMember(tx: Tx, id: string): Promise<Locked> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "Membership" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) refuse(NOT_FOUND);
  return tx.membership.findUniqueOrThrow({ where: { id } });
}

const stateOf = (m: { startsOn: Date; endsOn: Date; endedAt: Date | null }, day: string): MemberState =>
  membershipState({ startsOn: dayOf(m.startsOn), endsOn: dayOf(m.endsOn), endedAt: m.endedAt }, day);

// ── Changes ──

export type AddMemberInput = {
  name: string;
  email?: string;
  phone?: string;
  code: string;
  ratePercent: number;
  startsOn?: string;
  endsOn?: string;
  note?: string;
  coverage?: Coverage;
};

const addSchema = detailsSchema.extend({
  code: z.unknown(),
  startsOn: z.string().max(20).optional().nullable(),
  endsOn: z.string().max(20).optional().nullable(),
  coverage: coverageSchema.optional(),
});

/** A new membership: starts today unless given, ends a year less a day after its start unless given, covers Everything unless the Owner chooses. */
export function addMember(actor: Actor, input: AddMemberInput | unknown): Promise<Result<{ id: string; code: string }>> {
  return run(async () => {
    await requireManage(actor);
    const d = parse(addSchema, input);
    if (d.coverage && !d.coverage.all) await requireCoverage(actor);
    const details = checkDetails(d);
    const code = checkCode(d.code);
    const startsOn = d.startsOn || today();
    if (!isDay(startsOn)) refuse(BAD_DATES);
    const endsOn = d.endsOn || yearLessADay(startsOn);
    if (!isDay(endsOn) || endsOn < startsOn) refuse(BAD_DATES);
    const coverage = await checkCoverage(prisma, d.coverage ?? { all: true });

    return claimingCode(() =>
      prisma.$transaction(async (tx) => {
        const m = await tx.membership.create({
          data: {
            code,
            ...details,
            coversAll: coverage.all,
            coverSectionIds: coverage.all ? [] : coverage.sectionIds,
            startsOn: dateOf(startsOn),
            endsOn: dateOf(endsOn),
          },
        });
        await tx.membershipCode.create({ data: { code, membershipId: m.id } });
        await audit(tx, actor, "member.added", m.id, undefined, {
          code,
          ratePercent: details.ratePercent,
          startsOn,
          endsOn,
          covers: coverage,
          details: filled(details),
        });
        return { id: m.id, code };
      }),
    );
  });
}

const updateSchema = detailsSchema.extend({ id: idSchema });

/** The person's details and the rate. Fields left out are cleared. Dates change only through Renew and End now. */
export function updateMember(
  actor: Actor,
  input: { id: string; name: string; email?: string; phone?: string; note?: string; ratePercent: number } | unknown,
): Promise<Result> {
  return run(async () => {
    await requireManage(actor);
    const d = parse(updateSchema, input);
    return prisma.$transaction(async (tx) => {
      const m = await lockMember(tx, d.id);
      if (m.detailsRemovedAt) refuse(DETAILS_GONE);
      const next = checkDetails(d);
      const diff = changed(m, next);
      if (!diff.length && next.ratePercent === m.ratePercent) return {};
      await tx.membership.update({ where: { id: m.id }, data: next });
      await audit(tx, actor, "member.updated", m.id, { ratePercent: m.ratePercent }, { ratePercent: next.ratePercent, changed: diff });
      return {};
    });
  });
}

/** A new code: the old one is retired at once and for good (it stays in MembershipCode). */
export function changeMemberCode(actor: Actor, input: { id: string; code: string } | unknown): Promise<Result<{ code: string }>> {
  return run(async () => {
    await requireManage(actor);
    const d = parse(z.object({ id: idSchema, code: z.unknown() }), input);
    const code = checkCode(d.code);
    return claimingCode(() =>
      prisma.$transaction(async (tx) => {
        const m = await lockMember(tx, d.id);
        if (m.detailsRemovedAt) refuse(DETAILS_GONE);
        if (m.code === code) return { code };
        // Membership.code first, as addMember does, so two claims on one new code wait on the same index entry
        // (one then gets CODE_TAKEN) instead of each holding what the other needs.
        await tx.membership.update({ where: { id: m.id }, data: { code } });
        const now = new Date();
        await tx.membershipCode.upsert({
          where: { code: m.code },
          update: { retiredAt: now },
          create: { code: m.code, membershipId: m.id, retiredAt: now },
        });
        await tx.membershipCode.create({ data: { code, membershipId: m.id } });
        await audit(tx, actor, "member.code_changed", m.id, { code: m.code }, { code });
        return { code };
      }),
    );
  });
}

/** A year more: from the current end, or from today (or the start, if later) once it has ended. Clears End now. */
export function renewMember(actor: Actor, input: { id: string } | unknown): Promise<Result<{ endsOn: string }>> {
  return run(async () => {
    await requireManage(actor);
    const d = parse(z.object({ id: idSchema }), input);
    return prisma.$transaction(async (tx) => {
      const m = await lockMember(tx, d.id);
      if (m.detailsRemovedAt) refuse(DETAILS_GONE);
      const endsOn = renewalEnd({ startsOn: dayOf(m.startsOn), endsOn: dayOf(m.endsOn), ended: m.endedAt !== null }, today());
      await tx.membership.update({ where: { id: m.id }, data: { endsOn: dateOf(endsOn), endedAt: null, endReason: null } });
      await audit(
        tx,
        actor,
        "member.renewed",
        m.id,
        { endsOn: dayOf(m.endsOn), ...(m.endedAt ? { endedAt: m.endedAt.toISOString(), reason: m.endReason } : {}) },
        { endsOn },
      );
      return { endsOn };
    });
  });
}

/** End now, with a reason (1 to 200 characters). The code stops working at once. */
export function endMember(actor: Actor, input: { id: string; reason: string } | unknown): Promise<Result> {
  return run(async () => {
    await requireManage(actor);
    const d = parse(z.object({ id: idSchema, reason: z.string({ error: END_REASON }).max(1000, END_REASON) }), input);
    const reason = d.reason.trim();
    if (!reason || reason.length > REASON_MAX) refuse(END_REASON);
    return prisma.$transaction(async (tx) => {
      const m = await lockMember(tx, d.id);
      if (m.endedAt) refuse(ALREADY_ENDED);
      const endedAt = new Date();
      await tx.membership.update({ where: { id: m.id }, data: { endedAt, endReason: reason } });
      await audit(tx, actor, "member.ended", m.id, { endsOn: dayOf(m.endsOn) }, { endedAt: endedAt.toISOString(), reason });
      return {};
    });
  });
}

/** What a membership covers: Everything, or a set of top-level categories. The Owner's only. */
export function setMemberCoverage(actor: Actor, input: { id: string; coverage: Coverage } | unknown): Promise<Result> {
  return run(async () => {
    await requireCoverage(actor);
    const d = parse(z.object({ id: idSchema, coverage: coverageSchema }), input);
    return prisma.$transaction(async (tx) => {
      const m = await lockMember(tx, d.id);
      if (m.detailsRemovedAt) refuse(DETAILS_GONE);
      const coverage = await checkCoverage(tx, d.coverage);
      const before = coverageOf(m);
      if (JSON.stringify(before) === JSON.stringify(coverage)) return {};
      await tx.membership.update({
        where: { id: m.id },
        data: { coversAll: coverage.all, coverSectionIds: coverage.all ? [] : coverage.sectionIds },
      });
      await audit(tx, actor, "member.coverage_changed", m.id, { covers: before }, { covers: coverage });
      return {};
    });
  });
}

/**
 * The Owner's Remove details, for a PDPA request: an ended membership only, with its code typed to confirm. Clears the
 * name, email, phone and note; the code stays retired, and the rate, dates and orders stay.
 */
export function removeMemberDetails(actor: Actor, input: { id: string; confirm: string } | unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "customers.pdpa", NO_PDPA);
    const d = parse(z.object({ id: idSchema, confirm: z.string({ error: TYPE_CODE }).max(100, TYPE_CODE) }), input);
    return prisma.$transaction(async (tx) => {
      const m = await lockMember(tx, d.id);
      if (m.detailsRemovedAt) refuse(DETAILS_GONE);
      if (stateOf(m, today()) !== "ENDED") refuse(NOT_ENDED);
      if (normaliseCode(d.confirm) !== m.code) refuse(TYPE_CODE);
      await tx.membership.update({ where: { id: m.id }, data: { name: null, email: null, phone: null, note: null, detailsRemovedAt: new Date() } });
      await audit(tx, actor, "member.details_removed", m.id, undefined, { removed: filled(m) });
      return {};
    });
  });
}

// ── Reading ──

export type MemberRow = {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  code: string;
  ratePercent: number;
  /** "Everything", or the sections' names joined. */
  covers: string;
  startsOn: string;
  endsOn: string;
  state: MemberState;
  /** Paid orders with this membership (PAID, PARTIALLY_REFUNDED, REFUNDED), over its whole life. */
  orders: number;
  /** Their discounts, in cents. */
  savedCents: number;
  detailsRemoved: boolean;
};

export type MemberOrder = { id: string; number: string; placedAt: Date; paymentStatus: string; code: string | null; discountCents: number };

export type MemberDetail = MemberRow & {
  note: string | null;
  endReason: string | null;
  coverage: Coverage;
  /** Codes it had before, newest first. */
  pastCodes: string[];
  /** Every order with the membership, any status, newest first. */
  orderList: MemberOrder[];
};

const memberSelect = {
  id: true,
  code: true,
  name: true,
  email: true,
  phone: true,
  note: true,
  ratePercent: true,
  coversAll: true,
  coverSectionIds: true,
  startsOn: true,
  endsOn: true,
  endedAt: true,
  endReason: true,
  detailsRemovedAt: true,
} satisfies Prisma.MembershipSelect;
type MemberRecord = Prisma.MembershipGetPayload<{ select: typeof memberSelect }>;

/** Orders and saved, per membership, from the counted orders. */
async function totals(ids: string[] | null): Promise<Map<string, { orders: number; saved: number }>> {
  const rows = await prisma.order.groupBy({
    by: ["membershipId"],
    where: { membershipId: ids ? { in: ids } : { not: null }, paymentStatus: { in: COUNTED as ("PAID" | "PARTIALLY_REFUNDED" | "REFUNDED")[] } },
    _count: { _all: true },
    _sum: { discountCents: true },
  });
  return new Map(rows.map((r) => [r.membershipId!, { orders: r._count._all, saved: r._sum.discountCents ?? 0 }]));
}

/** The sections a membership can cover: the top-level categories, in the admin's order (public names, no actor needed). */
export function memberSections(): Promise<{ id: string; name: string }[]> {
  return prisma.category.findMany({ where: { parentId: null }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } });
}

async function sectionNames(): Promise<Map<string, string>> {
  const rows = await prisma.category.findMany({ where: { parentId: null }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

function toRow(m: MemberRecord, day: string, t: { orders: number; saved: number } | undefined, names: Map<string, string>): MemberRow {
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    phone: m.phone,
    code: m.code,
    ratePercent: m.ratePercent,
    covers: m.coversAll
      ? "Everything"
      : m.coverSectionIds
          .map((id) => names.get(id))
          .filter((n): n is string => !!n)
          .join(", "),
    startsOn: dayOf(m.startsOn),
    endsOn: dayOf(m.endsOn),
    state: stateOf(m, day),
    orders: t?.orders ?? 0,
    savedCents: t?.saved ?? 0,
    detailsRemoved: m.detailsRemovedAt !== null,
  };
}

const digitsOf = (s: string) => s.replace(/\D/g, "");

/** Name, email, phone (also by its digits) or code. */
function matches(r: MemberRow, q: string): boolean {
  const needle = q.toLowerCase();
  if ([r.name, r.email, r.phone, r.code].some((v) => v?.toLowerCase().includes(needle))) return true;
  const digits = digitsOf(q);
  return digits.length >= 3 && /^[\d\s+()-]+$/.test(q) && !!r.phone && digitsOf(r.phone).includes(digits);
}

function inRange<T extends number | string>(v: T, r: { from?: T; to?: T } | undefined): boolean {
  return (r?.from === undefined || v >= r.from) && (r?.to === undefined || v <= r.to);
}

const byName = (a: MemberRow, b: MemberRow) => {
  // Removed details sort last by name.
  if (a.name === null || b.name === null) return a.name === b.name ? 0 : a.name === null ? 1 : -1;
  return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
};

function sortRows(rows: MemberRow[], sort: MemberQuery["sort"]): MemberRow[] {
  const tie = (a: MemberRow, b: MemberRow) => byName(a, b) || a.id.localeCompare(b.id);
  const sign = sort?.dir === "desc" ? -1 : 1;
  const cmp = (a: MemberRow, b: MemberRow): number => {
    switch (sort?.key) {
      case "name":
        return sign * byName(a, b) || a.id.localeCompare(b.id);
      case "orders":
        return sign * (a.orders - b.orders) || tie(a, b);
      case "saved":
        return sign * (a.savedCents - b.savedCents) || tie(a, b);
      case "ends":
        return sign * a.endsOn.localeCompare(b.endsOn) || tie(a, b);
      default:
        return a.endsOn.localeCompare(b.endsOn) || tie(a, b);
    }
  };
  return rows.sort(cmp);
}

/**
 * The Members list (the page and the export read this). The shop has a few members, so the rows are filtered, sorted
 * and paged here with the same rules (membershipState) the checkout uses. `total` counts the filtered rows.
 */
export function listMembers(
  actor: Actor,
  query: MemberQuery,
  opts: { skip?: number; take?: number } = {},
): Promise<Result<{ members: MemberRow[]; total: number }>> {
  return run(async () => {
    await requireCan(actor, "customers.view", NO_VIEW);
    const day = today();
    const [records, t, names] = await Promise.all([prisma.membership.findMany({ select: memberSelect }), totals(null), sectionNames()]);
    const ends = query.ends && { from: query.ends.from && sgDay(query.ends.from), to: query.ends.to && sgDay(query.ends.to) };
    const q = query.q?.trim();
    const rows = records
      .map((m) => toRow(m, day, t.get(m.id), names))
      .filter(
        (r) =>
          (!query.status?.length || query.status.includes(r.state)) && inRange(r.ratePercent, query.rate) && inRange(r.endsOn, ends) && (!q || matches(r, q)),
      );
    const sorted = sortRows(rows, query.sort);
    const skip = opts.skip ?? 0;
    return { members: sorted.slice(skip, opts.take === undefined ? undefined : skip + opts.take), total: sorted.length };
  });
}

/** One membership, its past codes and every order that used it. */
export function getMember(actor: Actor, id: string): Promise<Result<{ member: MemberDetail }>> {
  return run(async () => {
    await requireCan(actor, "customers.view", NO_VIEW);
    const m = typeof id === "string" && id.length <= 100 ? await prisma.membership.findUnique({ where: { id }, select: memberSelect }) : null;
    if (!m) refuse(NOT_FOUND);
    const record = m as MemberRecord;
    const [t, names, codes, orders] = await Promise.all([
      totals([record.id]),
      sectionNames(),
      prisma.membershipCode.findMany({
        where: { membershipId: record.id, retiredAt: { not: null } },
        orderBy: [{ retiredAt: "desc" }, { code: "asc" }],
        select: { code: true },
      }),
      prisma.order.findMany({
        where: { membershipId: record.id },
        orderBy: [{ createdAt: "desc" }, { number: "desc" }],
        select: { id: true, number: true, createdAt: true, paymentStatus: true, memberCode: true, discountCents: true },
      }),
    ]);
    return {
      member: {
        ...toRow(record, today(), t.get(record.id), names),
        note: record.note,
        endReason: record.endReason,
        coverage: coverageOf(record),
        pastCodes: codes.map((c) => c.code),
        orderList: orders.map((o) => ({
          id: o.id,
          number: o.number,
          placedAt: o.createdAt,
          paymentStatus: o.paymentStatus,
          code: o.memberCode,
          discountCents: o.discountCents,
        })),
      },
    };
  });
}
