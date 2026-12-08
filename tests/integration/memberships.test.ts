import ExcelJS from "exceljs";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { actorOf, createUser, db, resetData } from "./helpers";

// The server actions run outside Next here: the signed-in actor is given by the test, and revalidation is a no-op.
const ACTION = vi.hoisted(() => ({ actor: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/modules/auth/session", async (real) => ({ ...(await real<object>()), requireActor: async () => ACTION.actor }));

import { addMemberAction, endMemberAction } from "@/modules/memberships/actions";
import { exportMembers } from "@/modules/memberships/export";
import { yearLessADay } from "@/modules/memberships/rules";
import {
  addMember,
  BAD_DATES,
  BAD_SECTION,
  changeMemberCode,
  CODE_FORMAT,
  CODE_TAKEN,
  DETAILS_GONE,
  END_REASON,
  endMember,
  getMember,
  listMembers,
  NEED_CONTACT,
  NO_COVERAGE,
  NO_MANAGE,
  NOT_ENDED,
  PICK_SECTIONS,
  RATE_RANGE,
  removeMemberDetails,
  renewMember,
  setMemberCoverage,
  TYPE_CODE,
  updateMember,
} from "@/modules/memberships/service";
import { updateStaffPermissions } from "@/modules/settings/service";

/**
 * Memberships (memberships design, Task 2) against the real test database: the rules for adding, changing, renewing
 * and ending a membership, who may do what, the audit trail without personal data, and the list's counts and filters.
 */

afterAll(async () => {
  await db.$disconnect();
});

type U = Awaited<ReturnType<typeof createUser>>;
let ownerU: U, staffU: U, devU: U;
let sections: { corals: string; equipment: string; additives: string; fish: string };
const owner = () => actorOf(ownerU);
const staff = () => actorOf(staffU);
const dev = () => actorOf(devU);

/** 8 Dec 2026, 10am in Singapore. */
const NOW = new Date("2026-12-08T10:00:00+08:00");
const TODAY = "2026-12-08";

beforeEach(async () => {
  await resetData();
  ownerU = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
  staffU = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
  devU = await createUser({ email: "dev@example.test", role: "DEVELOPER", name: "Dee Dev" });
  const corals = await db.category.create({ data: { name: "Corals", slug: "corals", isLivestock: true, sortOrder: 0 } });
  const marine = await db.category.create({ data: { name: "Marine life", slug: "marine-life", isLivestock: true, sortOrder: 1 } });
  const fish = await db.category.create({ data: { name: "Fish", slug: "fish", parentId: marine.id, isLivestock: true } });
  const equipment = await db.category.create({ data: { name: "Equipment", slug: "equipment", sortOrder: 2 } });
  const additives = await db.category.create({ data: { name: "Additives", slug: "additives", sortOrder: 3 } });
  sections = { corals: corals.id, equipment: equipment.id, additives: additives.id, fish: fish.id };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const tan = { name: "Tan Wei Ming", phone: "9123 4567", code: "tan88", ratePercent: 10 };
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};
const refused = (error: string) => ({ ok: false, error });

describe("adding a member", () => {
  test("Staff add a member: capitals, a year less a day, Everything, audited without personal data", async () => {
    const r = ok(await addMember(staff(), tan));
    expect(r.code).toBe("TAN88");
    const m = await db.membership.findUniqueOrThrow({ where: { id: r.id } });
    expect(m).toMatchObject({ code: "TAN88", name: "Tan Wei Ming", phone: "+6591234567", email: null, ratePercent: 10, coversAll: true, coverSectionIds: [] });
    expect(m.startsOn.toISOString().slice(0, 10)).toBe(TODAY);
    expect(m.endsOn.toISOString().slice(0, 10)).toBe(yearLessADay(TODAY));
    expect(await db.membershipCode.findMany()).toMatchObject([{ code: "TAN88", membershipId: r.id, retiredAt: null }]);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "member.added" } });
    expect(audit).toMatchObject({ actorUserId: staffU.id, entityType: "membership", entityId: r.id });
    const json = JSON.stringify(audit);
    for (const personal of ["Tan Wei Ming", "Tan", "9123", "91234567"]) expect(json).not.toContain(personal);
    expect(audit.after).toMatchObject({ code: "TAN88", ratePercent: 10, startsOn: TODAY, endsOn: "2027-12-07", covers: { all: true } });

    // Email lower-cased; dates as given; the action wraps the service.
    ACTION.actor = owner();
    const a = ok(
      await addMemberAction({ name: "Ana Lim", email: " Ana@Example.COM ", code: "ANA01", ratePercent: 5, startsOn: "2027-01-01", endsOn: "2027-06-30" }),
    );
    const ana = await db.membership.findUniqueOrThrow({ where: { id: a.id } });
    expect(ana.email).toBe("ana@example.com");
    expect(ana.endsOn.toISOString().slice(0, 10)).toBe("2027-06-30");
  });

  test("Staff can't choose what a membership covers; the Owner can", async () => {
    const equipOnly = { all: false as const, sectionIds: [sections.equipment] };
    expect(await addMember(staff(), { ...tan, coverage: equipOnly })).toEqual(refused(NO_COVERAGE));
    const { id } = ok(await addMember(staff(), tan));
    expect(await setMemberCoverage(staff(), { id, coverage: equipOnly })).toEqual(refused(NO_COVERAGE));
    expect(await setMemberCoverage(dev(), { id, coverage: equipOnly })).toEqual(refused(NO_COVERAGE));
    ok(await setMemberCoverage(owner(), { id, coverage: { all: false, sectionIds: [sections.equipment, sections.additives] } }));
    expect(await db.membership.findUniqueOrThrow({ where: { id } })).toMatchObject({
      coversAll: false,
      coverSectionIds: [sections.equipment, sections.additives],
    });
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "member.coverage_changed" } })).toMatchObject({
      actorUserId: ownerU.id,
      before: { covers: { all: true } },
      after: { covers: { all: false, sectionIds: [sections.equipment, sections.additives] } },
    });
    expect(await setMemberCoverage(owner(), { id, coverage: { all: false, sectionIds: [sections.fish] } })).toEqual(refused(BAD_SECTION));
    expect(await setMemberCoverage(owner(), { id, coverage: { all: false, sectionIds: ["nope"] } })).toEqual(refused(BAD_SECTION));
    expect(await setMemberCoverage(owner(), { id, coverage: { all: false, sectionIds: [] } })).toEqual(refused(PICK_SECTIONS));
    ok(await setMemberCoverage(owner(), { id, coverage: { all: true } }));
    expect(await db.membership.findUniqueOrThrow({ where: { id } })).toMatchObject({ coversAll: true, coverSectionIds: [] });
    // The Owner may choose it when adding.
    const o = ok(await addMember(owner(), { ...tan, code: "TAN77", coverage: equipOnly }));
    expect(await db.membership.findUniqueOrThrow({ where: { id: o.id } })).toMatchObject({ coversAll: false, coverSectionIds: [sections.equipment] });
  });

  test("rate, code and contact rules", async () => {
    expect(await addMember(staff(), { ...tan, ratePercent: 0 })).toEqual(refused(RATE_RANGE));
    expect(await addMember(staff(), { ...tan, ratePercent: 51 })).toEqual(refused(RATE_RANGE));
    expect(await addMember(staff(), { ...tan, ratePercent: 7.5 })).toEqual(refused(RATE_RANGE));
    expect(await addMember(staff(), { ...tan, code: "AB1" })).toEqual(refused(CODE_FORMAT));
    expect(await addMember(staff(), { ...tan, code: "TAN 88" })).toEqual(refused(CODE_FORMAT));
    expect(await addMember(staff(), { ...tan, phone: undefined })).toEqual(refused(NEED_CONTACT));
    expect(await addMember(staff(), { ...tan, phone: "  ", email: "" })).toEqual(refused(NEED_CONTACT));
    expect(await addMember(staff(), { ...tan, phone: "123" })).toEqual(refused("Please enter an 8-digit Singapore phone number."));
    expect(await addMember(staff(), { ...tan, startsOn: "2027-01-10", endsOn: "2027-01-09" })).toEqual(refused(BAD_DATES));
    expect(await addMember(staff(), { ...tan, startsOn: "2027-02-30" })).toEqual(refused(BAD_DATES));
    expect(await addMember(dev(), tan)).toEqual(refused(NO_MANAGE));
    expect(await db.membership.count()).toBe(0);
  });
});

describe("codes", () => {
  test("a changed code is retired for good", async () => {
    const { id } = ok(await addMember(staff(), tan));
    expect(await changeMemberCode(staff(), { id, code: "tan99" })).toEqual({ ok: true, code: "TAN99" });
    expect((await db.membership.findUniqueOrThrow({ where: { id } })).code).toBe("TAN99");
    const codes = await db.membershipCode.findMany({ orderBy: { issuedAt: "asc" } });
    expect(codes.map((c) => [c.code, c.retiredAt !== null])).toEqual([
      ["TAN88", true],
      ["TAN99", false],
    ]);
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "member.code_changed" } })).toMatchObject({
      entityId: id,
      before: { code: "TAN88" },
      after: { code: "TAN99" },
    });
    expect(await addMember(owner(), { ...tan, code: "TAN88" })).toEqual(refused(CODE_TAKEN));
    expect(await changeMemberCode(staff(), { id, code: "TAN88" })).toEqual(refused(CODE_TAKEN));
    const other = ok(await addMember(owner(), { ...tan, code: "OTHER1" }));
    expect(await changeMemberCode(staff(), { id: other.id, code: "TAN99" })).toEqual(refused(CODE_TAKEN));
    expect(await changeMemberCode(staff(), { id, code: "X" })).toEqual(refused(CODE_FORMAT));
    expect(await db.membership.count()).toBe(2);
  });

  test("two memberships can't take the same code at once", async () => {
    const [a, b] = await Promise.all([addMember(staff(), { ...tan, code: "SAME01" }), addMember(owner(), { ...tan, name: "Other", code: "same01" })]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect([a, b].find((r) => !r.ok)).toEqual(refused(CODE_TAKEN));
    expect(await db.membership.count()).toBe(1);

    // Add and Change code racing for one new code.
    const { id } = ok(await addMember(staff(), { ...tan, code: "FIRST1" }));
    const [c, d] = await Promise.all([changeMemberCode(staff(), { id, code: "RACE01" }), addMember(owner(), { ...tan, code: "RACE01" })]);
    expect([c.ok, d.ok].sort()).toEqual([false, true]);
    expect([c, d].find((r) => !r.ok)).toEqual(refused(CODE_TAKEN));
    expect(await db.membershipCode.count({ where: { code: "RACE01" } })).toBe(1);
  });
});

describe("renew, end and remove details", () => {
  test("renew extends from the end, or from today once ended", async () => {
    const { id } = ok(await addMember(staff(), tan));
    expect(await renewMember(staff(), { id })).toEqual({ ok: true, endsOn: "2028-12-07" });
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "member.renewed" } })).toMatchObject({
      before: { endsOn: "2027-12-07" },
      after: { endsOn: "2028-12-07" },
    });
    ok(await endMember(staff(), { id, reason: "Moved away" }));
    const ended = await db.membership.findUniqueOrThrow({ where: { id } });
    expect(ended).toMatchObject({ endReason: "Moved away" });
    expect(ended.endedAt).not.toBeNull();
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "member.ended" } })).toMatchObject({ after: { reason: "Moved away" } });
    vi.setSystemTime(new Date("2027-03-01T09:00:00+08:00"));
    expect(await renewMember(staff(), { id })).toEqual({ ok: true, endsOn: "2028-02-29" });
    expect(await db.membership.findUniqueOrThrow({ where: { id } })).toMatchObject({ endedAt: null, endReason: null });
    expect(await renewMember(dev(), { id })).toEqual(refused(NO_MANAGE));
  });

  test("end needs a reason; remove details needs an ended membership, the Owner and the code typed", async () => {
    const { id } = ok(await addMember(staff(), { ...tan, email: "tan@example.com", note: "Likes zoas" }));
    expect(await endMember(staff(), { id, reason: "" })).toEqual(refused(END_REASON));
    expect(await endMember(staff(), { id, reason: "   " })).toEqual(refused(END_REASON));
    expect(await endMember(staff(), { id, reason: "x".repeat(201) })).toEqual(refused(END_REASON));
    expect(await removeMemberDetails(owner(), { id, confirm: "TAN88" })).toEqual(refused(NOT_ENDED));
    ACTION.actor = staff();
    ok(await endMemberAction({ id, reason: "Asked us to delete their data" }));
    expect(await removeMemberDetails(staff(), { id, confirm: "TAN88" })).toEqual(refused("Only the Owner can use the PDPA tools."));
    expect(await removeMemberDetails(dev(), { id, confirm: "TAN88" })).toEqual(refused("Only the Owner can use the PDPA tools."));
    expect(await removeMemberDetails(owner(), { id, confirm: "TAN8" })).toEqual(refused(TYPE_CODE));
    ok(await removeMemberDetails(owner(), { id, confirm: "TAN88" }));
    const m = await db.membership.findUniqueOrThrow({ where: { id } });
    expect(m).toMatchObject({ name: null, email: null, phone: null, note: null, code: "TAN88", ratePercent: 10 });
    expect(m.detailsRemovedAt).not.toBeNull();
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "member.details_removed" } });
    expect(JSON.stringify(audit)).not.toMatch(/Tan Wei|tan@example|Likes zoas|9123/);
    expect(await addMember(owner(), { ...tan, code: "TAN88" })).toEqual(refused(CODE_TAKEN));
    expect(await renewMember(owner(), { id })).toEqual(refused(DETAILS_GONE));
    expect(await updateMember(owner(), { id, name: "Back", phone: "91234567", ratePercent: 10 })).toEqual(refused(DETAILS_GONE));
    expect(await changeMemberCode(owner(), { id, code: "NEW001" })).toEqual(refused(DETAILS_GONE));
  });

  test("edit details and rate: audited by which fields changed, never their values", async () => {
    const { id } = ok(await addMember(staff(), { ...tan, note: "First note" }));
    ok(await updateMember(staff(), { id, name: "Tan Wei Ming", email: "TAN@example.com", phone: "9123 4567", note: "Second note", ratePercent: 12 }));
    expect(await db.membership.findUniqueOrThrow({ where: { id } })).toMatchObject({ email: "tan@example.com", note: "Second note", ratePercent: 12 });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "member.updated" } });
    expect(audit).toMatchObject({ before: { ratePercent: 10 }, after: { ratePercent: 12, changed: ["email", "note"] } });
    expect(JSON.stringify(audit)).not.toMatch(/tan@example|Second note|First note/);
    expect(await updateMember(staff(), { id, name: "Tan", ratePercent: 12 })).toEqual(refused(NEED_CONTACT));
    expect(await updateMember(staff(), { id, name: "Tan", phone: "91234567", ratePercent: 60 })).toEqual(refused(RATE_RANGE));
  });

  test("the Owner's switch takes members.manage from Staff", async () => {
    ok(await updateStaffPermissions(owner(), { viewRevenue: false, publish: true, changePrices: false, manageMembers: false }));
    expect(await addMember(staff(), tan)).toEqual(refused(NO_MANAGE));
    expect((await listMembers(staff(), {})).ok).toBe(true);
    const { id } = ok(await addMember(owner(), tan));
    expect(await renewMember(staff(), { id })).toEqual(refused(NO_MANAGE));
    expect(await endMember(staff(), { id, reason: "x" })).toEqual(refused(NO_MANAGE));
    expect(await changeMemberCode(staff(), { id, code: "TAN11" })).toEqual(refused(NO_MANAGE));
    expect(await updateMember(staff(), { id, name: "Tan", phone: "91234567", ratePercent: 10 })).toEqual(refused(NO_MANAGE));
  });
});

describe("the Members list", () => {
  async function order(
    membership: { id: string; code: string },
    n: number,
    paymentStatus: "PAID" | "UNPAID" | "REFUNDED",
    discountCents: number,
    status = "CONFIRMED",
  ) {
    const customer = await db.customer.upsert({ where: { email: "buyer@example.test" }, update: {}, create: { email: "buyer@example.test", name: "Buyer" } });
    return db.order.create({
      data: {
        number: `CF-${n}`,
        customerId: customer.id,
        contactEmail: customer.email,
        contactName: "Buyer",
        fulfilmentMethod: "COLLECTION",
        status: status as "CONFIRMED",
        paymentStatus,
        subtotalCents: 20_000,
        discountCents,
        totalCents: 20_000 - discountCents,
        membershipId: membership.id,
        memberCode: membership.code,
        memberRatePercent: 10,
        memberCovers: { all: true },
        createdAt: new Date(`2026-12-0${n % 10}T02:00:00Z`),
      },
    });
  }

  test("the list counts paid orders with the code and what they saved", async () => {
    const tanM = ok(await addMember(staff(), tan));
    const ana = ok(
      await addMember(staff(), { name: "Ana Lim", email: "ana@example.com", code: "ANA01", ratePercent: 5, startsOn: "2026-01-01", endsOn: "2026-12-20" }),
    );
    const zed = ok(await addMember(staff(), { name: "Zed Koh", phone: "8765 4321", code: "ZED01", ratePercent: 20, startsOn: "2027-02-01" }));
    const old = ok(
      await addMember(staff(), { name: "Old Ng", phone: "6123 4567", code: "OLD01", ratePercent: 15, startsOn: "2025-01-01", endsOn: "2025-12-31" }),
    );

    await order({ id: tanM.id, code: "TAN88" }, 10_001, "PAID", 1_630);
    await order({ id: tanM.id, code: "TAN88" }, 10_002, "REFUNDED", 500);
    await order({ id: tanM.id, code: "TAN88" }, 10_003, "UNPAID", 900, "EXPIRED");

    const all = ok(await listMembers(staff(), {}));
    expect(all.total).toBe(4);
    // Default: ends, soonest first.
    expect(all.members.map((m) => m.code)).toEqual(["OLD01", "ANA01", "TAN88", "ZED01"]);
    const t = all.members.find((m) => m.id === tanM.id)!;
    expect(t).toMatchObject({
      name: "Tan Wei Ming",
      phone: "+6591234567",
      email: null,
      code: "TAN88",
      ratePercent: 10,
      covers: "Everything",
      startsOn: TODAY,
      endsOn: "2027-12-07",
      state: "ACTIVE",
      orders: 2,
      savedCents: 2_130,
      detailsRemoved: false,
    });
    expect(all.members.find((m) => m.id === ana.id)).toMatchObject({ state: "ENDING_SOON", orders: 0, savedCents: 0 });
    expect(all.members.find((m) => m.id === zed.id)).toMatchObject({ state: "NOT_STARTED" });
    expect(all.members.find((m) => m.id === old.id)).toMatchObject({ state: "ENDED" });

    const detail = ok(await getMember(dev(), tanM.id)).member;
    expect(detail.orderList.map((o) => [o.number, o.paymentStatus, o.code, o.discountCents])).toEqual([
      ["CF-10003", "UNPAID", "TAN88", 900],
      ["CF-10002", "REFUNDED", "TAN88", 500],
      ["CF-10001", "PAID", "TAN88", 1_630],
    ]);
    expect(detail).toMatchObject({ coverage: { all: true }, pastCodes: [], note: null, endReason: null, orders: 2, savedCents: 2_130 });
    ok(await changeMemberCode(staff(), { id: tanM.id, code: "TAN99" }));
    expect(ok(await getMember(staff(), tanM.id)).member.pastCodes).toEqual(["TAN88"]);
    expect(await getMember(staff(), "nope")).toEqual(refused("That membership doesn't exist."));

    // Covers shows the sections' names.
    ok(await setMemberCoverage(owner(), { id: ana.id, coverage: { all: false, sectionIds: [sections.equipment, sections.additives] } }));
    expect(ok(await getMember(staff(), ana.id)).member).toMatchObject({
      covers: "Equipment, Additives",
      coverage: { all: false, sectionIds: [sections.equipment, sections.additives] },
    });

    const ids = async (q: Parameters<typeof listMembers>[1]) => ok(await listMembers(staff(), q)).members.map((m) => m.code);
    expect(await ids({ status: ["ACTIVE", "ENDING_SOON"] })).toEqual(["ANA01", "TAN99"]);
    expect(await ids({ status: ["NOT_STARTED"] })).toEqual(["ZED01"]);
    expect(await ids({ q: "ana@" })).toEqual(["ANA01"]);
    expect(await ids({ q: "lim" })).toEqual(["ANA01"]);
    expect(await ids({ q: "87654321" })).toEqual(["ZED01"]);
    expect(await ids({ q: "8765 4321" })).toEqual(["ZED01"]);
    expect(await ids({ q: "tan9" })).toEqual(["TAN99"]);
    expect(await ids({ rate: { from: 10, to: 15 } })).toEqual(["OLD01", "TAN99"]);
    expect(await ids({ ends: { from: new Date("2026-12-19T16:00:00Z"), to: new Date("2027-12-07T15:59:59.999Z") } })).toEqual(["ANA01", "TAN99"]);
    expect(await ids({ sort: { key: "name", dir: "asc" } })).toEqual(["ANA01", "OLD01", "TAN99", "ZED01"]);
    expect(await ids({ sort: { key: "name", dir: "desc" } })).toEqual(["ZED01", "TAN99", "OLD01", "ANA01"]);
    expect(await ids({ sort: { key: "ends", dir: "desc" } })).toEqual(["ZED01", "TAN99", "ANA01", "OLD01"]);
    expect((await ids({ sort: { key: "orders", dir: "desc" } }))[0]).toBe("TAN99");
    expect((await ids({ sort: { key: "saved", dir: "desc" } }))[0]).toBe("TAN99");
    expect((await ids({ sort: { key: "saved", dir: "asc" } })).at(-1)).toBe("TAN99");
    const page = ok(await listMembers(staff(), {}, { skip: 1, take: 2 }));
    expect([page.total, page.members.map((m) => m.code)]).toEqual([4, ["ANA01", "TAN99"]]);
  });
});

describe("the members export", () => {
  test("the members export is the Owner's, rows as listed, audited", async () => {
    const tanM = ok(await addMember(staff(), { ...tan, note: "Prefers WhatsApp" }));
    ok(await addMember(staff(), { name: "Ana Lim", email: "ana@example.com", code: "ANA01", ratePercent: 5, startsOn: "2026-01-01", endsOn: "2026-12-20" }));
    const old = ok(
      await addMember(staff(), { name: "Old Ng", phone: "6123 4567", code: "OLD01", ratePercent: 15, startsOn: "2025-01-01", endsOn: "2025-12-31" }),
    );
    ok(await removeMemberDetails(owner(), { id: old.id, confirm: "old01" }));
    ok(await setMemberCoverage(owner(), { id: tanM.id, coverage: { all: false, sectionIds: [sections.equipment, sections.additives] } }));

    expect(await exportMembers(staff(), {})).toEqual(refused("Only the Owner can export customer data."));
    expect(await exportMembers(dev(), {})).toEqual(refused("Only the Owner can export customer data."));

    const q = { sort: { key: "name" as const, dir: "asc" as const } };
    const listed = ok(await listMembers(owner(), q)).members;
    const r = ok(await exportMembers(owner(), q));
    expect(r.filename).toBe(`coral-fanatics-members-${TODAY}.xlsx`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(r.file as unknown as ArrayBuffer);
    const ws = wb.worksheets[0]!;
    expect(ws.getRow(1).values).toEqual([undefined, "Name", "Email", "Phone", "Code", "Rate (%)", "Covers", "Starts", "Ends", "Status", "Orders", "Saved"]);
    // The list's rows, in its order (codes are unique).
    expect(ws.getColumn(4).values.slice(2)).toEqual(listed.map((m) => m.code));
    expect(ws.getColumn(4).values.slice(2)).toEqual(["ANA01", "TAN88", "OLD01"]);
    const tanRow = ws.getRow(3);
    expect([tanRow.getCell(1).value, tanRow.getCell(3).value, tanRow.getCell(5).value, tanRow.getCell(6).value, tanRow.getCell(9).value]).toEqual([
      "Tan Wei Ming",
      "+6591234567",
      10,
      "Equipment, Additives",
      "Active",
    ]);
    expect((tanRow.getCell(8).value as Date).toISOString().slice(0, 10)).toBe("2027-12-07");
    expect(ws.getRow(4).getCell(1).value).toBe("Details removed");
    expect(ws.getRow(4).getCell(3).value).toBeNull();

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "member.exported" } });
    expect(audit).toMatchObject({ entityType: "membership", entityId: "export" });
    expect(audit.after).toMatchObject({ rows: 3, filters: [], sort: { key: "name", dir: "asc" } });
    const json = JSON.stringify(audit);
    for (const personal of ["Tan Wei Ming", "Ana Lim", "ana@example.com", "6591234567", "WhatsApp"]) expect(json).not.toContain(personal);
  });
});
