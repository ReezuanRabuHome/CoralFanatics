/**
 * Builds the catalogue import kit's two spreadsheets from one list, so they always agree:
 *   docs/catalogue-kit/products-template.csv   (the file Products > Import reads: header + example rows)
 *   docs/catalogue-kit/products-template.xlsx  (the same rows to fill in Excel, and a "How to fill this in" sheet)
 *   npm run catalogue:kit
 *
 * The columns are the importer's (src/modules/catalog/import.ts: COLUMNS, then the optional "outlet"); the
 * categories are the base catalogue's (src/modules/catalog/base-catalogue.ts), corals left out because they aren't
 * imported. tests/integration/catalogue-kit.test.ts checks both files against the real importer.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "docs", "catalogue-kit");

/** The category paths a fresh shop has after `npm run catalogue:base`, corals left out. */
const CATEGORIES = ["Equipment", "Additives", "Marine life > Fish", "Marine life > Invertebrates"];

/** Each column: its header (exactly as the importer reads it), the Excel format and width, and the guide's notes. */
const COLUMNS = [
  {
    header: "category path",
    numFmt: "@",
    width: 28,
    required: "Yes",
    format: "The category's names, top first, with > between them. A fresh shop has: " + CATEGORIES.join(", ") + ".",
    example: "Marine life > Invertebrates",
    wrong: "The row is refused: Unknown category. Corals are refused too: they are added one by one on the Livestock page.",
  },
  {
    header: "name",
    numFmt: "@",
    width: 36,
    required: "Yes",
    format: "Up to 100 characters. Rows with the same category and name are one product with several sizes.",
    example: "Magnesium supplement",
    wrong: "Empty or too long: the row is refused. A name already in that category: the row is refused (add sizes in the product editor instead).",
  },
  {
    header: "brand",
    numFmt: "@",
    width: 18,
    required: "No",
    format: "A brand already on the Brands page, spelt the same (capitals don't matter). Empty for none.",
    example: "Red Sea",
    wrong: "A brand that isn't on the Brands page is refused. It is not added for you, so add the brands first. Every size of a product needs the same brand.",
  },
  {
    header: "size",
    numFmt: "@",
    width: 14,
    required: "No",
    format: 'Up to 60 characters. Empty means the product has one size, called "Standard".',
    example: "500 ml",
    wrong: "The same size twice for one product is refused. A product can have up to 20 sizes.",
  },
  {
    header: "sku",
    numFmt: "@",
    width: 14,
    required: "No",
    format: "Up to 40 characters. Leave it empty and one is made from the name and size.",
    example: "MAG-500",
    wrong: "A SKU already used, or used twice in the file, is refused.",
  },
  {
    header: "price",
    numFmt: "0.00",
    width: 10,
    required: "Yes",
    format: "Singapore dollars, not cents. 24.90, 24 and S$24.90 all work.",
    example: "24.90",
    wrong: 'Empty or not a price (for example "24,90") is refused.',
  },
  {
    header: "compare at",
    numFmt: "0.00",
    width: 11,
    required: "No",
    format: "The usual price, shown crossed out when this one is lower. Dollars, like the price.",
    example: "29.90",
    wrong: "Not a price: the row is refused.",
  },
  {
    header: "stock",
    numFmt: "0",
    width: 8,
    required: "No",
    format: "How many you have now, a whole number. Empty is 0. Saved as opening stock.",
    example: "10",
    wrong: "A negative number or a decimal is refused.",
  },
  {
    header: "low stock at",
    numFmt: "0",
    width: 12,
    required: "No",
    format: "The number at which the admin warns you stock is low. Empty is 0.",
    example: "3",
    wrong: "A negative number or a decimal is refused.",
  },
  {
    header: "description",
    numFmt: "@",
    width: 44,
    required: "No",
    format: "Plain text, up to 5,000 characters. Give it on the product's first row, or the same on every row of the product.",
    example: "Liquid magnesium for reef tanks.",
    wrong: "Two different descriptions for one product: the row is refused.",
  },
  {
    header: "livestock",
    numFmt: "@",
    width: 10,
    required: "No",
    format: "yes or no. Empty follows the category (Marine life is livestock). Livestock asks shoppers to accept the livestock terms at checkout.",
    example: "no",
    wrong: "Anything other than yes or no is refused. Two different answers for one product: refused.",
  },
  {
    header: "outlet",
    numFmt: "@",
    width: 14,
    required: "No",
    format: "Where this size's opening stock is: an outlet's name from Settings > Outlets, like Changi Road or Yishun. Empty is the first outlet listed there.",
    example: "Yishun",
    wrong: "An unknown or closed outlet is refused.",
  },
];

/** Clearly fake rows: one product with one size, one with two sizes, one livestock pack with no brand. */
const ROWS = [
  ["Equipment", "EXAMPLE – Return pump 3000", "Example brand", "", "", "189.00", "209.00", "3", "1", "A quiet DC return pump, 3,000 L/h.", "no", "Changi Road"],
  ["Additives", "EXAMPLE – Magnesium supplement", "Example brand", "500 ml", "", "24.90", "", "10", "3", "Liquid magnesium for reef tanks.", "no", "Yishun"],
  ["Additives", "EXAMPLE – Magnesium supplement", "Example brand", "1 L", "", "39.90", "", "6", "2", "Liquid magnesium for reef tanks.", "no", "Changi Road"],
  ["Marine life > Invertebrates", "EXAMPLE – Nassarius snail", "", "Pack of 5", "", "15.00", "", "8", "2", "", "yes", ""],
];

const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** As Excel's "CSV UTF-8" saves it: a byte order mark, commas, CRLF line ends. */
function csv() {
  return "﻿" + [COLUMNS.map((c) => c.header), ...ROWS].map((r) => r.map(quote).join(",")).join("\r\n") + "\r\n";
}

const FIXED_DATE = new Date(Date.UTC(2026, 11, 3));

async function xlsx() {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Coral Fanatics";
  wb.created = FIXED_DATE;
  wb.modified = FIXED_DATE;

  // The products sheet comes first: Excel's "Save as CSV UTF-8" saves the sheet that is open.
  const ws = wb.addWorksheet("Products", { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = COLUMNS.map((c) => ({ header: c.header, key: c.header, width: c.width, style: { numFmt: c.numFmt } }));
  ws.getRow(1).font = { bold: true };
  for (const r of ROWS) {
    ws.addRow(
      Object.fromEntries(
        COLUMNS.map((c, i) => {
          const v = r[i];
          // Numbers as numbers (so Excel can add them up); text as text, so a size like "1/2" never becomes a date.
          return [c.header, v !== "" && c.numFmt !== "@" ? Number(v) : v || null];
        }),
      ),
    );
  }
  const last = 2001;
  const col = (header) => ws.getColumn(COLUMNS.findIndex((c) => c.header === header) + 1).letter;
  ws.dataValidations.add(`${col("category path")}2:${col("category path")}${last}`, {
    type: "list",
    allowBlank: true,
    formulae: [`"${CATEGORIES.join(",")}"`],
    showErrorMessage: true,
    errorStyle: "information",
    errorTitle: "Category",
    error: "Not one of the base categories. That is fine if you added it on the Categories page.",
  });
  ws.dataValidations.add(`${col("livestock")}2:${col("livestock")}${last}`, {
    type: "list",
    allowBlank: true,
    formulae: ['"yes,no"'],
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "Livestock",
    error: "Enter yes or no, or leave it empty.",
  });

  const guide = wb.addWorksheet("How to fill this in");
  guide.columns = [
    { header: "Column", key: "header", width: 16 },
    { header: "Required?", key: "required", width: 11 },
    { header: "What to enter", key: "format", width: 60 },
    { header: "Example", key: "example", width: 26 },
    { header: "If it's wrong", key: "wrong", width: 60 },
  ];
  guide.getRow(1).font = { bold: true };
  for (const c of COLUMNS) guide.addRow(c);
  guide.addRow({});
  for (const line of [
    "Delete the EXAMPLE rows before you import. Keep the header row exactly as it is.",
    "One row is one size of a product. A product with three sizes has three rows with the same category and name.",
    "To import: open the Products sheet, choose File > Save As > CSV UTF-8 (Comma delimited), then upload that file in the admin under Products > Import.",
    "Everything is imported as a draft. Check each product, add its photos, then publish it.",
    "The Import page checks the whole file first and lists any row with a problem. Nothing is saved until every row is right.",
  ]) {
    const row = guide.addRow({ header: line });
    guide.mergeCells(row.number, 1, row.number, 5);
  }
  guide.eachRow((row) => (row.alignment = { vertical: "top", wrapText: true }));

  return Buffer.from(await wb.xlsx.writeBuffer());
}

mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "products-template.csv"), csv(), "utf8");
writeFileSync(join(OUT, "products-template.xlsx"), await xlsx());
console.log("Wrote docs/catalogue-kit/products-template.csv and products-template.xlsx");
