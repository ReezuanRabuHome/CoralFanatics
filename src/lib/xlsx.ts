import "server-only";
import ExcelJS from "exceljs";

/**
 * Writes an Excel workbook for admin exports: one data sheet, or several (header row frozen, Excel's filter buttons
 * on), and an "About this export" sheet. Shared by every admin list that exports, and by Reports.
 *
 * - money: integer cents in, dollars out, formatted S$.
 * - number: as it is (Excel's General format); decimal: one decimal place shown.
 * - date / datetime: UTC instants in, written as Singapore wall-clock time (Excel dates have no time zone).
 * - text: always written as a plain string, so a value starting with "=" can never become a formula.
 */
export type SheetColumn = { header: string; key: string; type: "text" | "money" | "int" | "number" | "decimal" | "date" | "datetime"; width?: number };
export type SheetValue = string | number | Date | null;

const SGT_MS = 8 * 3_600_000;
const FORMAT: Record<SheetColumn["type"], string | undefined> = {
  text: "@",
  money: '"S$"#,##0.00',
  int: "0",
  number: "General",
  decimal: "0.0",
  date: "d mmm yyyy",
  datetime: "d mmm yyyy hh:mm",
};

function cellValue(type: SheetColumn["type"], v: SheetValue): ExcelJS.CellValue {
  if (v === null || v === undefined || v === "") return null;
  switch (type) {
    case "money":
      return (v as number) / 100;
    case "int":
    case "number":
    case "decimal":
      return v as number;
    case "date":
    case "datetime":
      return new Date((v as Date).getTime() + SGT_MS);
    case "text":
      // A plain string is stored as text; exceljs only writes a formula for an explicit { formula } value.
      return String(v);
  }
}

export type Sheet = { name: string; columns: SheetColumn[]; rows: Record<string, SheetValue>[] };

export async function writeWorkbook(sheets: Sheet | Sheet[], about: [string, string | number][]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Coral Fanatics admin";
  for (const sheet of Array.isArray(sheets) ? sheets : [sheets]) {
    const ws = wb.addWorksheet(sheet.name, { views: [{ state: "frozen", ySplit: 1 }] });
    ws.columns = sheet.columns.map((c) => ({
      header: c.header,
      key: c.key,
      width: c.width ?? Math.max(10, c.header.length + 2),
      style: { numFmt: FORMAT[c.type] },
    }));
    ws.getRow(1).font = { bold: true };
    for (const r of sheet.rows) ws.addRow(Object.fromEntries(sheet.columns.map((c) => [c.key, cellValue(c.type, r[c.key] ?? null)])));
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: sheet.rows.length + 1, column: sheet.columns.length } };
  }

  const info = wb.addWorksheet("About this export");
  info.columns = [
    { key: "k", width: 16 },
    { key: "v", width: 80 },
  ];
  for (const [k, v] of about) info.addRow({ k, v });
  info.getColumn(1).font = { bold: true };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
