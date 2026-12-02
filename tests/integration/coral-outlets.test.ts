import { afterAll, beforeEach, describe, expect, test } from "vitest";
import ExcelJS from "exceljs";

const { seed } = await import("../../prisma/seed");
const svc = await import("@/modules/livestock/service");
const { exportCorals } = await import("@/modules/livestock/export");
const { parseCoralQuery } = await import("@/modules/livestock/list-query");
const { closeOutlet } = await import("@/modules/outlets/service");
const { actorOf, CHANGI_ROAD, createUser, db, resetData, YISHUN } = await import("./helpers");

/** Corals and unique pieces sit at exactly one outlet (outlets design, decision 2). */

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};
const speciesId = async (slug: string) => (await db.product.findUniqueOrThrow({ where: { slug } })).id;
const outletOf = async (code: string) => (await db.specimen.findUniqueOrThrow({ where: { code }, select: { outletId: true } })).outletId;
const draft = async (u: U, extra: Record<string, unknown> = {}) =>
  ok(await svc.createCoral(actorOf(u), { speciesId: await speciesId("fox-flame-acropora"), priceCents: 8_500, uploadIds: [], publish: false, ...extra })).code;

/** Yishun empty of the seed's pieces, stock and collections, so it can be closed. */
async function emptyYishun() {
  await db.specimen.updateMany({ where: { outletId: YISHUN }, data: { outletId: CHANGI_ROAD } });
  await db.inventoryItem.updateMany({ where: { outletId: YISHUN }, data: { onHand: 0, reserved: 0 } });
  await db.order.updateMany({ where: { collectionOutletId: YISHUN }, data: { collectionOutletId: CHANGI_ROAD } });
}

beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(async () => {
  await db.$disconnect();
});

describe("a coral's outlet", () => {
  test("is set on create: the one chosen, or the first open outlet when none is given", async () => {
    expect(await outletOf(await draft(staff, { outletId: YISHUN }))).toBe(YISHUN);
    expect(await outletOf(await draft(staff))).toBe(CHANGI_ROAD);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "coral.created" }, orderBy: { createdAt: "asc" } });
    expect(log.after).toMatchObject({ outlet: "Yishun" });
  });

  test("a closed outlet takes no new corals", async () => {
    // Yishun is closed (nothing is there yet in this test's own corals: the seed's are moved off first).
    await emptyYishun();
    ok(await closeOutlet(actorOf(owner), { id: YISHUN }));
    expect(await svc.createCoral(actorOf(staff), { speciesId: await speciesId("fox-flame-acropora"), priceCents: 8_500, outletId: YISHUN })).toEqual({
      ok: false,
      error: "Yishun is closed.",
    });
  });

  test("the new-coral form starts at the outlet this person last used, else the first open one", async () => {
    expect(await svc.defaultCoralOutlet(actorOf(staff))).toBe(CHANGI_ROAD);
    await draft(staff, { outletId: YISHUN });
    expect(await svc.defaultCoralOutlet(actorOf(staff))).toBe(YISHUN);
    expect(await svc.defaultCoralOutlet(actorOf(owner))).toBe(CHANGI_ROAD);
  });
});

describe("moving a coral", () => {
  test("staff move a coral: its outlet changes, with a TRANSFER movement and an audit row", async () => {
    const code = await draft(staff);
    expect(await svc.moveCoral(actorOf(staff), { code, outletId: YISHUN })).toEqual({ ok: true, outlet: "Yishun" });
    expect(await outletOf(code)).toBe(YISHUN);
    const s = await db.specimen.findUniqueOrThrow({ where: { code } });
    const m = await db.inventoryMovement.findFirstOrThrow({ where: { specimenId: s.id, type: "TRANSFER" } });
    expect(m).toMatchObject({ fromOutletId: CHANGI_ROAD, toOutletId: YISHUN, quantityDelta: 0, fromStatus: "DRAFT", toStatus: "DRAFT", userId: staff.id });
    const log = await db.auditLog.findFirstOrThrow({ where: { action: "coral.moved", entityId: code } });
    expect(log).toMatchObject({ actorUserId: staff.id });
    expect(log.before).toEqual({ outlet: "Changi Road (Hexacube)" });
    expect(log.after).toEqual({ outlet: "Yishun" });
    const view = ok(await svc.getCoral(actorOf(staff), code));
    expect(view.coral.outlet).toEqual({ id: YISHUN, name: "Yishun" });
    expect(view.coral.history[0]!.label).toBe("Moved from Changi Road (Hexacube) to Yishun");
  });

  test("refused: to where it already is, to a closed outlet, a piece sold in store, and a disabled account", async () => {
    const code = await draft(staff);
    expect(await svc.moveCoral(actorOf(staff), { code, outletId: CHANGI_ROAD })).toEqual({ ok: false, error: "It's already at Changi Road (Hexacube)." });
    const sold = (await db.specimen.findFirstOrThrow({ where: { status: "AVAILABLE", outletId: CHANGI_ROAD } })).code;
    ok(await svc.changeCoralStatus(actorOf(owner), { code: sold, action: "markSoldInStore" }));
    expect(await svc.moveCoral(actorOf(staff), { code: sold, outletId: YISHUN })).toEqual({
      ok: false,
      error: "This piece has left the shop, so it can't be moved.",
    });
    expect(await svc.moveCoral(actorOf({ ...staff, status: "DISABLED" }), { code, outletId: YISHUN })).toEqual({
      ok: false,
      error: "You don't have permission to move livestock.",
    });
    await emptyYishun();
    ok(await closeOutlet(actorOf(owner), { id: YISHUN }));
    expect(await svc.moveCoral(actorOf(staff), { code, outletId: YISHUN })).toEqual({ ok: false, error: "Yishun is closed." });
    expect(await db.inventoryMovement.count({ where: { type: "TRANSFER" } })).toBe(0);
  });

  test("closing an outlet that holds a coral is refused, naming it; once moved, the close goes through", async () => {
    await emptyYishun();
    const code = await draft(staff, { outletId: YISHUN });
    const refused = await closeOutlet(actorOf(owner), { id: YISHUN });
    expect(refused).toEqual({ ok: false, error: `Yishun still holds 1 coral (${code}). Move them to another outlet first.` });
    ok(await svc.moveCoral(actorOf(staff), { code, outletId: CHANGI_ROAD }));
    expect(await closeOutlet(actorOf(owner), { id: YISHUN })).toEqual({ ok: true });
  });

  test("sold and lost pieces don't count as held", async () => {
    await emptyYishun();
    const lost = await draft(staff, { outletId: YISHUN });
    await db.specimen.update({ where: { code: lost }, data: { status: "UNAVAILABLE", unavailableReason: "LOST" } });
    expect(await closeOutlet(actorOf(owner), { id: YISHUN })).toEqual({ ok: true });
  });
});

describe("the livestock board", () => {
  test("shows each coral's outlet, filters by outlet, and the export has an Outlet column", async () => {
    await db.specimen.updateMany({ data: { outletId: CHANGI_ROAD } });
    const code = await draft(staff, { outletId: YISHUN });
    const all = ok(await svc.listCorals(actorOf(staff), { status: undefined }));
    expect(all.corals.find((c) => c.code === code)!.outlet).toBe("Yishun");
    expect(all.facets.outlets.map((o) => o.name)).toEqual(["Changi Road (Hexacube)", "Yishun"]);
    const q = parseCoralQuery({ status: "ALL", outlet: YISHUN });
    expect(q.outletIds).toEqual([YISHUN]);
    const yishun = ok(await svc.listCorals(actorOf(staff), q));
    expect(yishun.corals.map((c) => c.code)).toEqual([code]);
    const file = ok(await exportCorals(actorOf(staff), q));
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file.file as unknown as ArrayBuffer);
    const sheet = book.getWorksheet("Corals")!;
    const header = (sheet.getRow(1).values as unknown[]).slice(1);
    const col = header.indexOf("Outlet") + 1;
    expect(col).toBeGreaterThan(0);
    expect(sheet.getRow(2).getCell(col).value).toBe("Yishun");
  });
});
