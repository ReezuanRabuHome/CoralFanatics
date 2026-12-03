import { readFileSync } from "node:fs";
import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { ensureBaseCatalogue } from "@/modules/catalog/base-catalogue";
import { parseCsvRows } from "@/modules/catalog/csv";
import { COLUMNS, commitImport, OUTLET_COLUMN, previewImport } from "@/modules/catalog/import";
import { actorOf, CHANGI_ROAD, createUser, db, resetData, YISHUN } from "./helpers";

/**
 * The catalogue import kit (docs/catalogue-kit/, built by npm run catalogue:kit): its template must import as it is
 * on a fresh shop (the base catalogue, the founding outlets) once the example brand is added, as the README says.
 */

const CSV = "docs/catalogue-kit/products-template.csv";
const XLSX = "docs/catalogue-kit/products-template.xlsx";

const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};

beforeEach(async () => {
  await resetData();
  await ensureBaseCatalogue(db);
});
afterAll(() => db.$disconnect());

describe("the catalogue import kit", () => {
  test("the template has exactly the importer's columns, with the outlet column last", () => {
    const [header] = parseCsvRows(readFileSync(CSV, "utf8"));
    expect(header!.cells).toEqual([...COLUMNS, OUTLET_COLUMN]);
  });

  test("on a fresh shop, only the example brand is missing; with it added, every example row previews with no errors", async () => {
    const owner = actorOf(await createUser({ email: "owner@example.test", role: "OWNER" }));
    const text = readFileSync(CSV, "utf8");

    const before = ok(await previewImport(owner, text));
    expect(before.rows.filter((r) => r.outcome === "error" && !/^Unknown brand "Example brand"/.test(r.message ?? ""))).toEqual([]);

    await db.brand.create({ data: { name: "Example brand", slug: "example-brand" } });
    const r = ok(await previewImport(owner, text));
    expect(r.rows.filter((x) => x.outcome === "error")).toEqual([]);
    expect(r.ready).toBe(true);
    expect(r.summary).toEqual({ products: 3, sizes: 4, errors: 0 });
    expect(r.rows.map((x) => [x.outcome, x.size, x.priceCents, x.stock, x.outlet])).toEqual([
      ["new product", "Standard", 18900, 3, "Changi Road (Hexacube)"],
      ["new product", "500 ml", 2490, 10, "Yishun"],
      ["new size", "1 L", 3990, 6, "Changi Road (Hexacube)"],
      // No outlet given: the first open outlet.
      ["new product", "Pack of 5", 1500, 8, "Changi Road (Hexacube)"],
    ]);
  });

  test("importing it makes drafts, with the opening stock at the outlet each row names", async () => {
    const owner = actorOf(await createUser({ email: "owner@example.test", role: "OWNER" }));
    await db.brand.create({ data: { name: "Example brand", slug: "example-brand" } });
    expect(ok(await commitImport(owner, readFileSync(CSV, "utf8"), "products-template.csv"))).toEqual({ ok: true, products: 3, sizes: 4 });

    const products = await db.product.findMany({ select: { name: true, status: true, isLivestock: true }, orderBy: { name: "asc" } });
    expect(products.every((p) => p.status === "DRAFT")).toBe(true);
    expect(products.find((p) => p.name.includes("snail"))?.isLivestock).toBe(true);
    const items = await db.inventoryItem.findMany({ select: { outletId: true, onHand: true, variant: { select: { name: true } } } });
    expect(items.map((i) => [i.variant.name, i.outletId, i.onHand]).sort()).toEqual(
      [
        ["1 L", CHANGI_ROAD, 6],
        ["500 ml", YISHUN, 10],
        ["Pack of 5", CHANGI_ROAD, 8],
        ["Standard", CHANGI_ROAD, 3],
      ].sort(),
    );
  });

  test("the Excel version's first sheet holds the same header and rows as the CSV", async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync(XLSX) as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Products", "How to fill this in"]);
    const sheet = wb.worksheets[0]!;
    const width = COLUMNS.length + 1;
    const rows: string[][] = [];
    sheet.eachRow((row) => {
      const cells: string[] = [];
      for (let i = 1; i <= width; i++) {
        const v = row.getCell(i).value;
        const fmt = row.getCell(i).numFmt;
        // As Excel's CSV would show it: prices with two decimals.
        cells.push(v === null || v === undefined ? "" : typeof v === "number" && fmt === "0.00" ? v.toFixed(2) : String(v));
      }
      rows.push(cells);
    });
    expect(rows).toEqual(parseCsvRows(readFileSync(CSV, "utf8")).map((r) => r.cells));
    // The guide sheet explains every column.
    const guide = wb.worksheets[1]!;
    const explained: string[] = [];
    guide.eachRow((row, n) => n > 1 && explained.push(String(row.getCell(1).value ?? "")));
    for (const c of [...COLUMNS, OUTLET_COLUMN]) expect(explained).toContain(c);
  });
});
