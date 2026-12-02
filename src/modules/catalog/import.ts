import "server-only";
import type { z } from "zod";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { parseDollars } from "@/lib/money";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { refuse, Refusal, requireCan, run, type Result } from "@/modules/shared/service";
import { CsvError, parseCsvRows, type CsvRow } from "./csv";
import { CORALS_ELSEWHERE, NO_IMPORT, type Tx } from "./product-common";
import { createImportedDrafts, normSku, productFields, variantSchema } from "./products";
import { suggestSku } from "./sku";

/**
 * CSV import for counted products (dry goods). The preview reads the file and the catalogue and says what each row
 * would become; nothing is written. The commit reads the file again inside one transaction, re-checks every row
 * against the catalogue as it is then, and writes every product as a draft (with opening stock) or nothing at all.
 * Existing products are never changed. Needs catalog.edit and catalog.price (prices come from the file).
 */

export const COLUMNS = ["category path", "name", "brand", "size", "sku", "price", "compare at", "stock", "low stock at", "description", "livestock"] as const;
/**
 * An optional last column (outlets design): the outlet the size's opening stock is at, by its name or short name.
 * Empty, or a file without the column, means the first open outlet.
 */
export const OUTLET_COLUMN = "outlet";
export const MAX_ROWS = 2000;
export const MAX_BYTES = 1_000_000;
/** The size a product gets when its row leaves "size" empty. */
export const DEFAULT_SIZE = "Standard";
export const OPENING_NOTE = "Opening stock (import)";
export { NO_IMPORT };
export const TOO_BIG = "The file is larger than 1 MB. Split it into smaller files.";
export const NOT_UTF8 = "Save the file as CSV UTF-8 in Excel and try again.";
const RACE = "Another change was saved while importing. Choose the file again to check it.";
const TX_OPTIONS = { maxWait: 15_000, timeout: 120_000 };

export type ImportOutcome = "new product" | "new size" | "error";
export type ImportRow = {
  line: number;
  outcome: ImportOutcome;
  message?: string;
  product?: string;
  size?: string;
  sku?: string;
  priceCents?: number;
  stock?: number;
  /** Where the opening stock goes: the outlet's name. */
  outlet?: string;
};
export type ImportSummary = { products: number; sizes: number; errors: number };
/** `ready`: no row has an error, so Import can be pressed. (Not `ok`, which the Result shape already uses.) */
export type ImportPreview = { rows: ImportRow[]; ready: boolean; summary: ImportSummary };

/** The bytes of an uploaded file as text: at most 1 MB, and UTF-8 only (Excel's "CSV UTF-8"; a BOM is fine). */
export function decodeCsvFile(bytes: Uint8Array): Result<{ text: string }> {
  if (bytes.byteLength > MAX_BYTES) return { ok: false, error: TOO_BIG };
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, error: NOT_UTF8 };
  }
}

async function requireImport(actor: Actor) {
  await requireCan(actor, "catalog.edit", NO_IMPORT);
  await requireCan(actor, "catalog.price", NO_IMPORT);
}

/** For the action and the page: true when this person may import (both permissions, Staff toggles included). */
export async function canImport(actor: Actor): Promise<boolean> {
  try {
    await requireImport(actor);
    return true;
  } catch (e) {
    if (e instanceof Refusal) return false;
    throw e;
  }
}

// ── What the catalogue holds ──

type Category = { id: string; name: string; inCorals: boolean };
type Snapshot = {
  /** By the lower-cased names on the path, joined by "/": "equipment/pumps". Null when two categories share a path. */
  categories: Map<string, Category | null>;
  brands: Map<string, { id: string; name: string }>;
  /** Every SKU in use, upper-cased: SKUs clash whatever the capitals. */
  skus: Set<string>;
  /** Existing products, by category id and lower-cased name. */
  products: Set<string>;
  /** Outlets by lower-cased name, short name and slug. */
  outlets: Map<string, { id: string; name: string; active: boolean }>;
  /** Where opening stock goes when a row names no outlet. */
  firstOpen: { id: string; name: string } | null;
};
const fold = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const productKey = (categoryId: string, name: string) => `${categoryId}\u0000${fold(name)}`;

async function snapshot(db: Tx | typeof prisma): Promise<Snapshot> {
  const [cats, brands, variants, products, outletRows] = await Promise.all([
    db.category.findMany({ select: { id: true, name: true, slug: true, parentId: true } }),
    db.brand.findMany({ select: { id: true, name: true } }),
    db.productVariant.findMany({ select: { sku: true } }),
    db.product.findMany({ select: { categoryId: true, name: true } }),
    db.outlet.findMany({ select: { id: true, name: true, shortName: true, slug: true, active: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] }),
  ]);
  const outlets = new Map<string, { id: string; name: string; active: boolean }>();
  for (const o of outletRows) for (const k of [o.name, o.shortName, o.slug]) outlets.set(fold(k), { id: o.id, name: o.name, active: o.active });
  const open = outletRows.find((o) => o.active);
  const byId = new Map(cats.map((c) => [c.id, c]));
  const categories = new Map<string, Category | null>();
  for (const c of cats) {
    const trail = [c];
    for (let p = c.parentId ? byId.get(c.parentId) : undefined; p && trail.length < 10; p = p.parentId ? byId.get(p.parentId) : undefined) trail.unshift(p);
    const key = trail.map((t) => fold(t.name)).join("/");
    const top = trail[0]!;
    categories.set(key, categories.has(key) ? null : { id: c.id, name: c.name, inCorals: top.parentId === null && top.slug === "corals" });
  }
  return {
    categories,
    brands: new Map(brands.map((b) => [fold(b.name), b])),
    skus: new Set(variants.map((v) => v.sku.toUpperCase())),
    products: new Set(products.map((p) => productKey(p.categoryId, p.name))),
    outlets,
    firstOpen: open ? { id: open.id, name: open.name } : null,
  };
}

// ── Reading one row ──

const firstIssue = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
  r.success ? null : (r.error?.issues[0]?.message ?? "This value isn't valid.");

/**
 * Excel's thousands separators ("1,299.00", "S$1,000", "1,000") are dropped when the grouping is right (threes after
 * the first group); anything else with a comma ("12,90", "1,2999") is left as typed, so it is refused.
 */
const ungroup = (raw: string) => (/^(S?\$)?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw) ? raw.replace(/,/g, "") : raw);

/** A price in S$ ("12.90", "12", "S$12.90", "1,299.00") as cents, within the editor's limit. */
function money(label: string, raw: string, errors: string[]): number | undefined {
  const cents = parseDollars(ungroup(raw));
  if (cents === null) return void errors.push(`The ${label} "${raw}" isn't a price in S$, like 12.90.`);
  // Whole cents of 0 or more by now, so only the editor's top limit can fail.
  if (firstIssue(variantSchema.shape.priceCents.safeParse(cents))) return void errors.push(`The ${label} "${raw}" is too high.`);
  return cents;
}

/** A whole number, 0 or more ("1,000" is fine), within the limit of the editor's own field for it. Empty is 0. */
function whole(label: string, raw: string, field: z.ZodType, errors: string[]): number {
  if (raw === "") return 0;
  const plain = ungroup(raw);
  const n = /^\d+$/.test(plain) ? Number(plain) : NaN;
  if (Number.isNaN(n)) errors.push(`The ${label} "${raw}" must be a whole number, 0 or more.`);
  else if (firstIssue(field.safeParse(n))) errors.push(`The ${label} "${raw}" is too high.`);
  else return n;
  return 0;
}

const YES = new Set(["yes", "y", "true", "1"]);
const NO = new Set(["no", "n", "false", "0"]);

type Parsed = {
  line: number;
  errors: string[];
  category?: Category;
  name: string;
  nameOk: boolean;
  brandText: string;
  brandId: string | null;
  size: string;
  sku?: string;
  priceCents?: number;
  compareAtPriceCents: number | null;
  stock: number;
  lowStock: number;
  description: string;
  livestock?: boolean;
  outlet?: { id: string; name: string };
};

function readRow(row: CsvRow, snap: Snapshot, width: number): Parsed {
  const cell = (i: number) => (row.cells[i] ?? "").trim();
  const errors: string[] = [];
  const out: Parsed = {
    line: row.line,
    errors,
    name: cell(1),
    nameOk: false,
    brandText: fold(cell(2)),
    brandId: null,
    size: cell(3) || DEFAULT_SIZE,
    compareAtPriceCents: null,
    stock: 0,
    lowStock: 0,
    description: cell(9),
  };

  const path = cell(0);
  if (!path) errors.push('Enter the category path, like "Equipment" or "Equipment › Lighting".');
  else {
    const key = path.split(/[›>]/).map(fold).filter(Boolean).join("/");
    const found = snap.categories.get(key);
    if (found === undefined) errors.push(`Unknown category "${path}". Use the names on the Categories page, like "Equipment" or "Equipment › Lighting".`);
    else if (found === null) errors.push(`"${path}" matches more than one category. Rename one on the Categories page.`);
    else if (found.inCorals) errors.push(CORALS_ELSEWHERE);
    else out.category = found;
  }

  const nameIssue = firstIssue(productFields.shape.name.safeParse(out.name));
  if (nameIssue) errors.push(nameIssue);
  else out.nameOk = true;

  if (cell(2)) {
    const b = snap.brands.get(out.brandText);
    if (b) out.brandId = b.id;
    else errors.push(`Unknown brand "${cell(2)}". Add it on the Brands page first.`);
  }

  const sizeIssue = firstIssue(variantSchema.shape.name.safeParse(out.size));
  if (sizeIssue) errors.push(sizeIssue);

  if (cell(4)) {
    const lengthIssue = firstIssue(variantSchema.shape.sku.safeParse(cell(4)));
    if (lengthIssue) errors.push(lengthIssue);
    else {
      try {
        out.sku = normSku(cell(4));
      } catch (e) {
        if (!(e instanceof Refusal)) throw e;
        errors.push(e.message);
      }
    }
  }

  if (!cell(5)) errors.push("Enter the price in S$, like 12.90.");
  else out.priceCents = money("price", cell(5), errors);
  if (cell(6)) out.compareAtPriceCents = money("compare-at price", cell(6), errors) ?? null;
  out.stock = whole("stock", cell(7), variantSchema.shape.openingStock, errors);
  out.lowStock = whole("low-stock number", cell(8), variantSchema.shape.lowStockThreshold, errors);

  const descriptionIssue = firstIssue(productFields.shape.description.safeParse(out.description));
  if (descriptionIssue) errors.push(descriptionIssue);

  const live = fold(cell(10));
  if (YES.has(live)) out.livestock = true;
  else if (NO.has(live)) out.livestock = false;
  else if (live) errors.push(`Livestock should be yes or no, not "${cell(10)}".`);

  if (width > COLUMNS.length) {
    const named = cell(COLUMNS.length);
    if (named) {
      const o = snap.outlets.get(fold(named));
      if (!o) errors.push(`Unknown outlet "${named}". Use an outlet's name from Settings → Outlets, like Changi Road or Yishun.`);
      else if (!o.active) errors.push(`${o.name} is closed. Choose an open outlet for the opening stock.`);
      else out.outlet = { id: o.id, name: o.name };
    }
  }
  out.outlet ??= snap.firstOpen ?? undefined;
  if (!out.outlet && out.stock > 0) errors.push("There is no open outlet for the opening stock. Open one in Settings → Outlets first.");

  if (row.cells.slice(width).some((c) => c.trim())) {
    errors.push("This row has more columns than the header. A comma that isn't inside quotes splits a field.");
  }
  return out;
}

// ── The whole file ──

type Group = {
  key: string;
  category: Category;
  name: string;
  brandText: string;
  brandId: string | null;
  firstLine: number;
  sizes: Map<string, number>;
  description?: { value: string; line: number };
  livestock?: { value: boolean; line: number };
  rows: Parsed[];
};
type Plan = { rows: ImportRow[]; summary: ImportSummary; groups: Group[]; dataRows: number };

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-SG")} ${n === 1 ? one : many}`;

function plan(text: string, snap: Snapshot): Plan {
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) refuse(TOO_BIG);
  let all: CsvRow[];
  try {
    all = parseCsvRows(text);
  } catch (e) {
    if (e instanceof CsvError) return refuse(e.message);
    throw e;
  }
  if (!all.length) refuse("The file is empty.");
  const header = all[0]!.cells.map(fold);
  // The outlet column is optional: files made before it existed still import (their stock goes to the first open outlet).
  const width = header[COLUMNS.length] === OUTLET_COLUMN ? COLUMNS.length + 1 : COLUMNS.length;
  if (COLUMNS.some((c, i) => header[i] !== c) || header.slice(width).some(Boolean)) {
    refuse(`Line ${all[0]!.line} must be the header: ${COLUMNS.join(", ")} (and, if you like, ${OUTLET_COLUMN}). Download the template to start from it.`);
  }
  const data = all.slice(1).filter((r) => r.cells.some((c) => c.trim()));
  if (!data.length) refuse("The file has a header but no products.");
  if (data.length > MAX_ROWS) refuse(`The file has ${plural(data.length, "row")}. Import up to 2,000 at a time.`);

  const parsed = data.map((r) => readRow(r, snap, width));

  // Rows with the same category, name and brand are one product; its sizes, description and livestock must agree.
  const groups = new Map<string, Group>();
  for (const p of parsed) {
    if (!p.category || !p.nameOk) continue;
    const key = productKey(p.category.id, p.name);
    if (snap.products.has(key)) {
      p.errors.push(`"${p.name}" already exists in ${p.category.name}. Add sizes to it in the product editor.`);
      continue;
    }
    let g = groups.get(key);
    if (!g) {
      g = { key, category: p.category, name: p.name, brandText: p.brandText, brandId: p.brandId, firstLine: p.line, sizes: new Map(), rows: [] };
      groups.set(key, g);
    } else if (g.brandText !== p.brandText) {
      p.errors.push(`Another product called "${p.name}" in this category is on line ${g.firstLine} with a different brand. Use one brand for all its sizes.`);
      continue;
    }
    const sizeKey = fold(p.size);
    const sameSize = g.sizes.get(sizeKey);
    if (sameSize !== undefined) p.errors.push(`The size "${p.size}" is also on line ${sameSize} for this product. Each size needs a different name.`);
    else g.sizes.set(sizeKey, p.line);
    if (p.description) {
      if (g.description && g.description.value !== p.description) {
        p.errors.push(`The description differs from line ${g.description.line}. Give a product one description, the same on each of its rows.`);
      } else g.description ??= { value: p.description, line: p.line };
    }
    if (p.livestock !== undefined) {
      if (g.livestock && g.livestock.value !== p.livestock) {
        p.errors.push(`Livestock differs from line ${g.livestock.line}. Give a product one yes or no, the same on each of its rows.`);
      } else g.livestock ??= { value: p.livestock, line: p.line };
    }
    if (sameSize === undefined && g.sizes.size > 20) p.errors.push("A product can have at most 20 sizes.");
    g.rows.push(p);
  }

  // SKUs typed in the file: never one already in use, and never the same twice.
  const typed = new Map<string, number>();
  for (const p of parsed) {
    if (!p.sku) continue;
    if (snap.skus.has(p.sku)) p.errors.push(`The SKU ${p.sku} is already used by another product.`);
    else if (typed.has(p.sku)) p.errors.push(`The SKU ${p.sku} is also on line ${typed.get(p.sku)}. Each size needs its own SKU.`);
    else typed.set(p.sku, p.line);
  }
  // Suggested SKUs come last, so a suggestion never takes one typed further down the file.
  const taken = new Set([...snap.skus, ...typed.keys()]);
  for (const p of parsed) {
    if (p.sku || p.errors.length) continue;
    p.sku = suggestSku(p.name, p.size, taken);
    taken.add(p.sku);
  }

  const rows: ImportRow[] = [];
  const started = new Set<string>();
  const keyOf = new Map<Parsed, string>();
  for (const g of groups.values()) for (const p of g.rows) keyOf.set(p, g.key);
  let sizes = 0;
  for (const p of parsed) {
    const base = { line: p.line, product: p.name || undefined, size: p.size };
    if (p.errors.length) {
      rows.push({ ...base, outcome: "error", message: p.errors.join(" ") });
      continue;
    }
    const key = keyOf.get(p)!;
    rows.push({
      ...base,
      outcome: started.has(key) ? "new size" : "new product",
      sku: p.sku,
      priceCents: p.priceCents,
      stock: p.stock,
      outlet: p.outlet?.name,
    });
    started.add(key);
    sizes++;
  }
  const errors = rows.filter((r) => r.outcome === "error").length;
  return { rows, summary: { products: started.size, sizes, errors }, groups: [...groups.values()], dataRows: data.length };
}

/** What each row would become. Writes nothing. */
export function previewImport(actor: Actor, csvText: string): Promise<Result<ImportPreview>> {
  return run(async () => {
    await requireImport(actor);
    const p = plan(csvText, await snapshot(prisma));
    return { rows: p.rows, ready: p.summary.errors === 0, summary: p.summary };
  });
}

const cleanFileName = (name: string) =>
  (name.split(/[\\/]/).pop() ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 200);

/**
 * Imports the file: every row is checked again inside the transaction (the preview the browser saw isn't trusted),
 * then every product is written as a draft, or nothing is. One audit row for the file: the counts and its name.
 */
export function commitImport(actor: Actor, csvText: string, fileName = ""): Promise<Result<{ products: number; sizes: number }>> {
  return run(async () => {
    await requireImport(actor);
    try {
      return await prisma.$transaction(async (tx) => {
        const p = plan(csvText, await snapshot(tx));
        const bad = p.summary.errors;
        if (bad) refuse(`${plural(bad, "row")} ${bad === 1 ? "has" : "have"} errors, so nothing was imported. Fix them and upload the file again.`);
        const written = await createImportedDrafts(
          tx,
          actor,
          p.groups.map((g) => ({
            categoryId: g.category.id,
            name: g.name,
            brandId: g.brandId,
            isLivestock: g.livestock?.value,
            description: g.description?.value ?? "",
            variants: g.rows.map((r) => ({
              name: r.size,
              sku: r.sku,
              priceCents: r.priceCents,
              compareAtPriceCents: r.compareAtPriceCents,
              lowStockThreshold: r.lowStock,
              openingStock: r.stock,
              openingOutletId: r.outlet?.id,
            })),
          })),
          OPENING_NOTE,
        );
        await writeAudit(
          {
            actorUserId: actor.id,
            actorType: "USER",
            action: "product.imported",
            entityType: "product",
            entityId: "import",
            after: { fileName: cleanFileName(fileName), rows: p.dataRows, products: p.groups.length, sizes: written.sizes, openingStock: written.openingStock },
          },
          tx,
        );
        return { products: p.groups.length, sizes: written.sizes };
      }, TX_OPTIONS);
    } catch (e) {
      // A SKU or slug that a save elsewhere took between our check and our write.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return refuse(RACE);
      throw e;
    }
  });
}
