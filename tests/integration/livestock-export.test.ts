import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@/lib/db";
import { seed } from "../../prisma/seed";
import { exportCorals } from "@/modules/livestock/export";
import type { CoralQuery } from "@/modules/livestock/list-query";
import { listCorals } from "@/modules/livestock/service";
import { GET } from "@/app/api/livestock/export/route";
import { actorOf, createUser, db, headersFor, resetData, signIn } from "./helpers";

type U = Awaited<ReturnType<typeof createUser>>;
let staff: U;

const HEADERS = [
  "ID",
  "Category",
  "Sub-category",
  "Species",
  "Scientific name",
  "Size",
  "Outlet",
  "Status",
  "Reason",
  "Listed price",
  "Listed",
  "Days listed",
  "Sold",
  "Sold where",
  "Price paid",
  "Marked sold by",
  "Order",
  "Notes",
];

async function sheetOf(q: Omit<CoralQuery, "view">) {
  const r = await exportCorals(actorOf(staff), q);
  if (!r.ok) throw new Error(r.error);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(r.file as unknown as ArrayBuffer);
  return { r, wb, ws: wb.worksheets[0]!, about: wb.getWorksheet("About this export")! };
}
const col = (ws: ExcelJS.Worksheet, header: string) => HEADERS.indexOf(header) + 1;
const rowFor = (ws: ExcelJS.Worksheet, code: string) => {
  for (let i = 2; i <= ws.rowCount; i++) if (ws.getRow(i).getCell(1).value === code) return ws.getRow(i);
  throw new Error(`${code} not in sheet`);
};

beforeEach(async () => {
  await resetData();
  await seed(db);
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
});
afterAll(() => db.$disconnect());

describe("Excel export", () => {
  test("the sheet has the table's rows in the table's order", async () => {
    const sps = await db.category.findFirstOrThrow({ where: { name: "SPS" } });
    const q: Omit<CoralQuery, "view"> = { categoryIds: [sps.id], sort: { key: "price", dir: "desc" } };
    const listed = await listCorals(actorOf(staff), q);
    if (!listed.ok) throw new Error(listed.error);
    const { ws, r } = await sheetOf(q);
    const ids = ws.getColumn(1).values.slice(2);
    expect(ids).toEqual(listed.corals.map((c) => c.code));
    expect(r.rows).toBe(listed.corals.length);
    expect(r.filename).toMatch(/^coral-fanatics-corals-\d{4}-\d{2}-\d{2}\.xlsx$/);
  });

  test("columns are in the agreed order", async () => {
    const { ws } = await sheetOf({});
    expect(ws.getRow(1).values).toEqual([undefined, ...HEADERS]);
  });

  test("prices are numbers, dates are dates in Singapore time", async () => {
    await db.specimen.update({
      where: { code: "CF-SPS-0142" },
      data: { status: "SOLD", soldChannel: "IN_STORE", soldAt: new Date("2026-11-30T15:30:00Z"), soldPriceCents: 8000 },
    });
    const { ws } = await sheetOf({ id: "0142" });
    const row = rowFor(ws, "CF-SPS-0142");
    const price = row.getCell(col(ws, "Listed price"));
    expect(price.value).toBe(85);
    expect(price.numFmt).toBe('"S$"#,##0.00');
    expect(row.getCell(col(ws, "Price paid")).value).toBe(80);
    const sold = row.getCell(col(ws, "Sold")).value as Date;
    expect(sold).toBeInstanceOf(Date);
    // Excel dates carry no time zone: the cell holds Singapore wall-clock time.
    expect(sold.toISOString()).toBe("2026-11-30T23:30:00.000Z");
    expect(row.getCell(col(ws, "Listed")).value).toBeInstanceOf(Date);
    expect(row.getCell(col(ws, "Sold where")).value).toBe("In store");
    expect(row.getCell(col(ws, "Category")).value).toBe("SPS");
    expect(row.getCell(col(ws, "Sub-category")).value).toBe("Acropora");
  });

  test("text that looks like a formula stays text", async () => {
    await db.specimen.update({ where: { code: "CF-SPS-0142" }, data: { specimenNotes: '=HYPERLINK("http://x")' } });
    await db.specimen.update({ where: { code: "CF-SPS-0143" }, data: { specimenNotes: "+65 9123 4567" } });
    const { ws } = await sheetOf({ id: "014" });
    expect(rowFor(ws, "CF-SPS-0143").getCell(col(ws, "Notes")).value).toBe("+65 9123 4567");
    const notes = rowFor(ws, "CF-SPS-0142").getCell(col(ws, "Notes"));
    expect(notes.type).toBe(ExcelJS.ValueType.String);
    expect(notes.value).toBe('=HYPERLINK("http://x")');
    expect(notes.formula).toBeUndefined();
    expect(rowFor(ws, "CF-SPS-0143").getCell(col(ws, "Notes")).type).toBe(ExcelJS.ValueType.String);
    expect(rowFor(ws, "CF-SPS-0142").getCell(1).type).toBe(ExcelJS.ValueType.String);
  });

  test("marked sold by names who recorded the in-store sale", async () => {
    const svc = await import("@/modules/livestock/service");
    // At the listed price: Staff without "Change prices" can't record another one (security review L4).
    const r = await svc.changeCoralStatus(actorOf(staff), { code: "CF-SPS-0142", action: "markSoldInStore" });
    expect(r.ok).toBe(true);
    const { ws } = await sheetOf({ id: "0142" });
    expect(rowFor(ws, "CF-SPS-0142").getCell(col(ws, "Marked sold by")).value).toBe("Sam Staff");
    expect(rowFor(ws, "CF-SPS-0142").getCell(col(ws, "Status")).value).toBe("Sold");
  });

  test("the export reads one list", async () => {
    const spy = vi.spyOn(prisma.specimen, "findMany");
    try {
      const { r } = await sheetOf({ status: ["AVAILABLE"] });
      expect(r.rows).toBeGreaterThan(0);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  test("header frozen, Excel filters on, about sheet filled", async () => {
    const sps = await db.category.findFirstOrThrow({ where: { name: "SPS" } });
    const { ws, about, r } = await sheetOf({ categoryIds: [sps.id], status: ["AVAILABLE"] });
    expect(ws.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(ws.autoFilter).toBe(`A1:R${ws.rowCount}`);
    const facts = Object.fromEntries(
      about
        .getSheetValues()
        .slice(1)
        .map((v) => [(v as unknown[])[1], (v as unknown[])[2]]),
    );
    expect(facts["Exported by"]).toBe("Sam Staff (staff@example.test)");
    expect(String(facts.Filters)).toContain("Category: SPS");
    expect(String(facts.Filters)).toContain("Status: Available");
    expect(facts.Rows).toBe(r.rows);
  });

  test("an empty result gives a header-only sheet", async () => {
    const { ws, r } = await sheetOf({ id: "nothing-matches" });
    expect(r.rows).toBe(0);
    expect(ws.rowCount).toBe(1);
  });

  test("every export writes one audit row", async () => {
    await sheetOf({ status: ["SOLD"] });
    const rows = await db.auditLog.findMany({ where: { action: "coral.exported" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ entityType: "coral", entityId: "export", actorUserId: staff.id });
    expect((rows[0]!.after as { rows: number }).rows).toBe(await db.specimen.count({ where: { status: "SOLD" } }));
  });
});

describe("export route", () => {
  const get = (headers: Headers, qs = "status=AVAILABLE") => GET(new Request(`http://localhost:3000/api/livestock/export?${qs}`, { headers }));

  test("signed-out users and an Owner without two-factor get 404; Staff get the file", async () => {
    expect((await get(new Headers())).status).toBe(404);
    await createUser({ email: "owner@example.test", role: "OWNER" });
    const owner = await signIn("owner@example.test");
    expect((await get(headersFor(owner.cookie))).status).toBe(404);
    const { cookie } = await signIn("staff@example.test");
    const res = await get(headersFor(cookie), "status=AVAILABLE&sort=price&dir=asc&price=abc");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="coral-fanatics-corals-\d{4}-\d{2}-\d{2}\.xlsx"$/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    expect(wb.worksheets[0]!.rowCount - 1).toBe(await db.specimen.count({ where: { status: "AVAILABLE" } }));
  });

  test("repeated params: the export and the page agree", async () => {
    const { cookie } = await signIn("staff@example.test");
    const res = await get(headersFor(cookie), "status=SOLD&status=AVAILABLE");
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const statuses = wb.worksheets[0]!.getColumn(HEADERS.indexOf("Status") + 1).values.slice(2);
    expect(statuses.length).toBe(await db.specimen.count({ where: { status: "SOLD" } }));
    expect(new Set(statuses)).toEqual(new Set(["Sold"]));
  });
});
