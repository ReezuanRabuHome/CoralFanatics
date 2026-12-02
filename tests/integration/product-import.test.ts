import { readFileSync } from "node:fs";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

/**
 * The race path: a save elsewhere takes a SKU between the commit's check and its write. The real writer runs, then
 * (when `race.on`) the same transaction inserts a SKU it has just used, so PostgreSQL itself raises the unique clash.
 */
const race = vi.hoisted(() => ({ on: false }));
vi.mock("@/modules/catalog/products", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/catalog/products")>();
  return {
    ...real,
    createImportedDrafts: async (...args: Parameters<typeof real.createImportedDrafts>) => {
      const out = await real.createImportedDrafts(...args);
      if (race.on) {
        const [tx] = args;
        const v = await tx.productVariant.findFirstOrThrow({ where: { sku: "PUMP-1" } });
        await tx.productVariant.create({ data: { productId: v.productId, name: "Clash", sku: "PUMP-1", priceCents: 100 } });
      }
      return out;
    },
  };
});

const { seed } = await import("../../prisma/seed");
const imp = await import("@/modules/catalog/import");
const products = await import("@/modules/catalog/products");
const { actorOf, CHANGI_ROAD, createUser, db, resetData, YISHUN } = await import("./helpers");

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U;

const HEADER = "category path,name,brand,size,sku,price,compare at,stock,low stock at,description,livestock";
const csv = (...rows: string[]) => [HEADER, ...rows].join("\r\n") + "\r\n";
const ok = <T extends { ok: boolean }>(r: T) => {
  if (!r.ok) throw new Error((r as unknown as { error: string }).error);
  return r as Extract<T, { ok: true }>;
};
const fail = <T extends { ok: boolean }>(r: T) => (r.ok ? "(it succeeded)" : (r as unknown as { error: string }).error);

/** What the import could touch: a preview or a refused import must leave every count as it was. */
const counts = async () => ({
  products: await db.product.count(),
  variants: await db.productVariant.count(),
  items: await db.inventoryItem.count(),
  movements: await db.inventoryMovement.count(),
  audits: await db.auditLog.count(),
  brands: await db.brand.count(),
  categories: await db.category.count(),
});
const errorsOf = (r: { rows: { line: number; outcome: string; message?: string }[] }) =>
  r.rows.filter((x) => x.outcome === "error").map((x) => [x.line, x.message]);

beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF" });
});
afterAll(async () => {
  await db.$disconnect();
});

const GOOD = csv(
  'Equipment > Pumps,Wavemaker 4000,Sample Brand,,,129.00,149.00,4,1,"Quiet, with ""eco"" mode",no',
  "Additives › Balling,Magnesium Supplement,sample brand,500 ml,MAG-500,24.90,,10,3,Liquid magnesium.,",
  "additives›balling,Magnesium Supplement,Sample Brand,1 L,,39.9,,0,,Liquid magnesium.,",
  "Marine life › Invertebrates › Snails,Nassarius Snail Pack,,Pack of 5,,S$15,,6,2,,yes",
);

describe("product import: the outlet column (outlets design)", () => {
  const WITH_OUTLET = `${HEADER},outlet`;
  const file = (...rows: string[]) => [WITH_OUTLET, ...rows].join("\r\n") + "\r\n";

  test("each row's opening stock goes to the outlet it names; empty is the first open outlet; files without the column still import", async () => {
    const r = ok(
      await imp.commitImport(
        actorOf(owner),
        file("Equipment > Pumps,Wavemaker 4000,Sample Brand,,,129.00,,4,1,,no,Yishun", "Equipment > Pumps,Wavemaker 6000,Sample Brand,,,149.00,,2,1,,no,"),
      ),
    );
    expect(r).toMatchObject({ products: 2, sizes: 2 });
    const at = async (name: string) =>
      (await db.inventoryItem.findMany({ where: { variant: { product: { name } } }, select: { outletId: true, onHand: true } })).map((i) => [
        i.outletId,
        i.onHand,
      ]);
    expect(await at("Wavemaker 4000")).toEqual([[YISHUN, 4]]);
    expect(await at("Wavemaker 6000")).toEqual([[CHANGI_ROAD, 2]]);
    ok(await imp.commitImport(actorOf(owner), csv("Equipment > Pumps,Wavemaker 8000,Sample Brand,,,169.00,,1,1,,no")));
    expect(await at("Wavemaker 8000")).toEqual([[CHANGI_ROAD, 1]]);
  });

  test("an unknown or closed outlet is a row error; the preview names the outlet", async () => {
    await db.outlet.update({ where: { id: YISHUN }, data: { active: false } });
    const r = ok(
      await imp.previewImport(
        actorOf(owner),
        file(
          "Equipment > Pumps,Wavemaker 4000,Sample Brand,,,129.00,,4,1,,no,Tampines",
          "Equipment > Pumps,Wavemaker 5000,Sample Brand,,,129.00,,4,1,,no,yishun",
          "Equipment > Pumps,Wavemaker 6000,Sample Brand,,,129.00,,4,1,,no,changi road",
        ),
      ),
    );
    expect(errorsOf(r)).toEqual([
      [2, 'Unknown outlet "Tampines". Use an outlet\'s name from Settings → Outlets, like Changi Road or Yishun.'],
      [3, "Yishun is closed. Choose an open outlet for the opening stock."],
    ]);
    expect(r.rows.find((x) => x.line === 4)).toMatchObject({ outcome: "new product", outlet: "Changi Road (Hexacube)" });
  });
});

describe("product import", () => {
  test("preview writes nothing", async () => {
    const before = await counts();
    const r = ok(await imp.previewImport(actorOf(owner), GOOD));
    expect(r.ready).toBe(true);
    expect(r.rows.map((x) => [x.line, x.outcome, x.product, x.size, x.message])).toEqual([
      [2, "new product", "Wavemaker 4000", "Standard", undefined],
      [3, "new product", "Magnesium Supplement", "500 ml", undefined],
      [4, "new size", "Magnesium Supplement", "1 L", undefined],
      [5, "new product", "Nassarius Snail Pack", "Pack of 5", undefined],
    ]);
    expect(r.summary).toEqual({ products: 3, sizes: 4, errors: 0 });
    expect(r.rows.map((x) => x.sku)).toEqual(["WAV-400-STA", "MAG-500", "MAG-SUP-1", "NAS-SNA-PAC-PAC"]);
    expect(await counts()).toEqual(before);
  });

  test("commit creates drafts with sizes and opening stock movements", async () => {
    const before = await counts();
    const r = ok(await imp.commitImport(actorOf(owner), GOOD, "range.csv"));
    expect(r).toMatchObject({ products: 3, sizes: 4 });

    const made = await db.product.findMany({
      where: { name: { in: ["Wavemaker 4000", "Magnesium Supplement", "Nassarius Snail Pack"] } },
      include: { brand: true, category: true, variants: { include: { inventoryItems: { include: { movements: true } } }, orderBy: { sortOrder: "asc" } } },
      orderBy: { name: "asc" },
    });
    expect(made.map((p) => [p.name, p.status, p.inventoryModel, p.isLivestock, p.brand?.name ?? null, p.category.name, p.slug])).toEqual([
      ["Magnesium Supplement", "DRAFT", "QUANTITY", false, "Sample Brand", "Balling", "magnesium-supplement"],
      ["Nassarius Snail Pack", "DRAFT", "QUANTITY", true, null, "Snails", "nassarius-snail-pack"],
      ["Wavemaker 4000", "DRAFT", "QUANTITY", false, "Sample Brand", "Pumps", "wavemaker-4000"],
    ]);
    expect(made.every((p) => p.firstPublishedAt === null && p.publishedAt === null)).toBe(true);
    expect(made[2]!.descriptionJson).toEqual({ text: 'Quiet, with "eco" mode' });
    expect(made[1]!.descriptionJson).toBeNull();
    const sizes = made.flatMap((p) =>
      p.variants.map((v) => [
        p.name,
        v.name,
        v.sku,
        v.priceCents,
        v.compareAtPriceCents,
        v.status,
        v.inventoryItems[0]?.onHand,
        v.inventoryItems[0]?.lowStockThreshold,
      ]),
    );
    expect(sizes).toEqual([
      ["Magnesium Supplement", "500 ml", "MAG-500", 2490, null, "ACTIVE", 10, 3],
      ["Magnesium Supplement", "1 L", "MAG-SUP-1", 3990, null, "ACTIVE", 0, 0],
      ["Nassarius Snail Pack", "Pack of 5", "NAS-SNA-PAC-PAC", 1500, null, "ACTIVE", 6, 2],
      ["Wavemaker 4000", "Standard", "WAV-400-STA", 12900, 14900, "ACTIVE", 4, 1],
    ]);
    // Opening stock: one RECEIVED movement per size with stock, none for the size that starts at 0.
    const moves = made.flatMap((p) =>
      p.variants.flatMap((v) => v.inventoryItems[0]!.movements.map((m) => [v.sku, m.type, m.quantityDelta, m.onHandAfter, m.reason, m.userId])),
    );
    expect(moves.sort()).toEqual(
      [
        ["MAG-500", "RECEIVED", 10, 10, "Opening stock (import)", owner.id],
        ["NAS-SNA-PAC-PAC", "RECEIVED", 6, 6, "Opening stock (import)", owner.id],
        ["WAV-400-STA", "RECEIVED", 4, 4, "Opening stock (import)", owner.id],
      ].sort(),
    );
    // One audit row for the whole import: counts and the file name, never the file's content.
    const after = await counts();
    expect(after.audits - before.audits).toBe(1);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "product.imported" } });
    expect(audit).toMatchObject({ actorUserId: owner.id, entityType: "product", entityId: "import" });
    expect(audit.after).toEqual({ fileName: "range.csv", rows: 4, products: 3, sizes: 4, openingStock: 20 });
    expect(JSON.stringify(audit)).not.toContain("Wavemaker");
    expect(after.brands).toBe(before.brands);
    expect(after.categories).toBe(before.categories);

    // The same file again: every product now exists, so nothing more is written.
    const again = ok(await imp.previewImport(actorOf(owner), GOOD));
    expect(again.ready).toBe(false);
    expect(errorsOf(again).map(([l]) => l)).toEqual([2, 3, 4, 5]);
    expect(errorsOf(again)[0]![1]).toBe('"Wavemaker 4000" already exists in Pumps. Add sizes to it in the product editor.');
    const n = await counts();
    expect(fail(await imp.commitImport(actorOf(owner), GOOD, "range.csv"))).toBe(
      "4 rows have errors, so nothing was imported. Fix them and upload the file again.",
    );
    expect(await counts()).toEqual(n);
  });

  test("duplicate or existing SKU is a row error and nothing is written", async () => {
    // The seed has the SKU reef-salt-mix-rs-7 (lower case): SKUs match whatever the capitals.
    const file = csv(
      "Equipment > Pumps,Pump A,,,PUMP-1,10,,1,,,no",
      "Equipment > Pumps,Pump B,,,pump-1,10,,1,,,no",
      "Equipment > Pumps,Pump C,,,REEF-SALT-MIX-RS-7,10,,1,,,no",
      "Equipment > Pumps,Pump D,,,bad sku!,10,,1,,,no",
    );
    const before = await counts();
    const r = ok(await imp.previewImport(actorOf(owner), file));
    expect(r.ready).toBe(false);
    expect(errorsOf(r)).toEqual([
      [3, "The SKU PUMP-1 is also on line 2. Each size needs its own SKU."],
      [4, "The SKU REEF-SALT-MIX-RS-7 is already used by another product."],
      [5, "SKUs use letters, numbers, dashes and dots."],
    ]);
    expect(r.summary).toEqual({ products: 1, sizes: 1, errors: 3 });
    expect(fail(await imp.commitImport(actorOf(owner), file, "skus.csv"))).toBe(
      "3 rows have errors, so nothing was imported. Fix them and upload the file again.",
    );
    expect(await counts()).toEqual(before);

    // A suggested SKU never takes one typed further down the file.
    const suggested = ok(
      await imp.previewImport(actorOf(owner), csv("Equipment > Pumps,Wave Pump,,Small,,10,,0,,,no", "Equipment > Pumps,Other,,,WAV-PUM-SMA,10,,0,,,no")),
    );
    expect(suggested.ready).toBe(true);
    expect(suggested.rows.map((x) => x.sku)).toEqual(["WAV-PUM-SMA-2", "WAV-PUM-SMA"]);
  });

  test("the commit checks again: a SKU taken after the preview stops the whole import", async () => {
    const file = csv("Equipment > Pumps,Pump A,,,PUMP-1,10,,1,,,no", "Equipment > Pumps,Pump B,,,PUMP-2,10,,1,,,no");
    expect(ok(await imp.previewImport(actorOf(owner), file)).ready).toBe(true);
    const product = await db.product.findFirstOrThrow({ where: { inventoryModel: "QUANTITY" } });
    await db.productVariant.create({ data: { productId: product.id, name: "Taken", sku: "PUMP-2", priceCents: 100 } });
    const before = await counts();
    expect(fail(await imp.commitImport(actorOf(owner), file, "late.csv"))).toBe(
      "1 row has errors, so nothing was imported. Fix them and upload the file again.",
    );
    expect(await counts()).toEqual(before);
    expect(await db.product.count({ where: { name: "Pump A" } })).toBe(0);
  });

  test("a SKU taken by a save elsewhere while importing refuses in words and writes nothing", async () => {
    const file = csv("Equipment > Pumps,Pump A,,,PUMP-1,10,,1,,,no", "Equipment > Pumps,Pump B,,,,10,,1,,,no");
    const before = await counts();
    race.on = true;
    try {
      expect(fail(await imp.commitImport(actorOf(owner), file, "race.csv"))).toBe(
        "Another change was saved while importing. Choose the file again to check it.",
      );
    } finally {
      race.on = false;
    }
    expect(await counts()).toEqual(before);
  });

  test("the writer checks the permissions itself", async () => {
    const input = [
      {
        categoryId: (await db.category.findFirstOrThrow({ where: { slug: "pumps" } })).id,
        name: "Direct",
        variants: [{ name: "One", priceCents: 100, lowStockThreshold: 0 }],
      },
    ];
    await expect(db.$transaction((tx) => products.createImportedDrafts(tx, actorOf(staff), input, "Opening stock (import)"))).rejects.toThrow(
      "You don't have permission to import products.",
    );
    expect(await db.product.count({ where: { name: "Direct" } })).toBe(0);
  });

  test("prices: thousands separators and spaces are fine, a minus is not", async () => {
    const r = ok(
      await imp.previewImport(
        actorOf(owner),
        csv(
          'Equipment > Pumps,Pump A,,,,"1,299.00",,"1,000",,,no',
          "Equipment > Pumps,Pump B,,,, 12.90 ,,1,,,no",
          "Equipment > Pumps,Pump C,,,,-1,,1,,,no",
          'Equipment > Pumps,Pump D,,,,"12,90",,1,,,no',
          'Equipment > Pumps,Pump E,,,,"1,2999",,"10,00",,,no',
        ),
      ),
    );
    expect(r.rows.map((x) => [x.line, x.outcome, x.priceCents, x.stock, x.message])).toEqual([
      [2, "new product", 129900, 1000, undefined],
      [3, "new product", 1290, 1, undefined],
      [4, "error", undefined, undefined, 'The price "-1" isn\'t a price in S$, like 12.90.'],
      [5, "error", undefined, undefined, 'The price "12,90" isn\'t a price in S$, like 12.90.'],
      [6, "error", undefined, undefined, 'The price "1,2999" isn\'t a price in S$, like 12.90. The stock "10,00" must be a whole number, 0 or more.'],
    ]);
  });

  test("unknown category path is a row error", async () => {
    const r = ok(
      await imp.previewImport(
        actorOf(owner),
        csv("Equipment > Wavemakers,Pump A,,,,10,,1,,,no", "Corals > SPS,Frag,,,,10,,1,,,no", "Equipment,Pump B,,,,10,,1,,,no", ",Pump C,,,,10,,1,,,no"),
      ),
    );
    expect(r.ready).toBe(false);
    expect(errorsOf(r)).toEqual([
      [2, 'Unknown category "Equipment > Wavemakers". Use the names on the Categories page, like "Equipment" or "Equipment › Lighting".'],
      [3, "Corals are listed as unique pieces on the Livestock page."],
      [5, 'Enter the category path, like "Equipment" or "Equipment › Lighting".'],
    ]);
    // A top-level category on its own is a real category.
    expect(r.rows[2]).toMatchObject({ line: 4, outcome: "new product" });
  });

  test("every other row error says what is wrong in plain words", async () => {
    const long = "x".repeat(101);
    const r = ok(
      await imp.previewImport(
        actorOf(owner),
        csv(
          "Equipment > Pumps,Pump A,No Such Brand,,,10,,1,,,no",
          "Equipment > Pumps,Pump B,,,,12.345,,1,,,no",
          "Equipment > Pumps,Pump C,,,,,,1,,,no",
          "Equipment > Pumps,Pump D,,,,10,,-2,,,no",
          "Equipment > Pumps,Pump E,,,,10,,1.5,,,no",
          "Equipment > Pumps,Pump F,,Small,,10,,1,,Small pump.,no",
          "Equipment > Pumps,Pump F,,small,,10,,1,,,no",
          "Equipment > Pumps,,,,,10,,1,,,no",
          `Equipment > Pumps,${long},,,,10,,1,,,no`,
          "Equipment > Pumps,Pump G,,,,10,abc,1,x,,maybe",
          "Equipment > Salt & Testing,reef salt mix,,,,10,,1,,,no",
          "Equipment > Pumps,Pump H,,,,10,,1,,,no,extra",
          "Equipment > Pumps,Pump I,Sample Brand,,,10,,1,,,no",
          "Equipment > Pumps,Pump I,,Large,,10,,1,,,no",
          "Equipment > Pumps,Pump F,,Large,,10,,1,,Different words,no",
        ),
      ),
    );
    expect(r.ready).toBe(false);
    expect(errorsOf(r)).toEqual([
      [2, 'Unknown brand "No Such Brand". Add it on the Brands page first.'],
      [3, 'The price "12.345" isn\'t a price in S$, like 12.90.'],
      [4, "Enter the price in S$, like 12.90."],
      [5, 'The stock "-2" must be a whole number, 0 or more.'],
      [6, 'The stock "1.5" must be a whole number, 0 or more.'],
      [8, 'The size "small" is also on line 7 for this product. Each size needs a different name.'],
      [9, "Enter the product name."],
      [10, "Use a shorter name."],
      [
        11,
        'The compare-at price "abc" isn\'t a price in S$, like 12.90. The low-stock number "x" must be a whole number, 0 or more. Livestock should be yes or no, not "maybe".',
      ],
      [12, '"reef salt mix" already exists in Salt & Testing. Add sizes to it in the product editor.'],
      [13, "This row has more columns than the header. A comma that isn't inside quotes splits a field."],
      [15, 'Another product called "Pump I" in this category is on line 14 with a different brand. Use one brand for all its sizes.'],
      [16, "The description differs from line 7. Give a product one description, the same on each of its rows."],
    ]);
  });

  test("blank rows are skipped and the header must match", async () => {
    const r = ok(await imp.previewImport(actorOf(owner), csv(",,,,,,,,,,", "Equipment > Pumps,Pump A,,,,10,,1,,,no", "")));
    expect(r.rows.map((x) => [x.line, x.outcome])).toEqual([[3, "new product"]]);
    expect(fail(await imp.previewImport(actorOf(owner), "name,price\nPump,10\n"))).toBe(
      "Line 1 must be the header: category path, name, brand, size, sku, price, compare at, stock, low stock at, description, livestock (and, if you like, outlet). Download the template to start from it.",
    );
    expect(fail(await imp.previewImport(actorOf(owner), ""))).toBe("The file is empty.");
    expect(fail(await imp.previewImport(actorOf(owner), csv()))).toBe("The file has a header but no products.");
    expect(fail(await imp.previewImport(actorOf(owner), csv('Equipment > Pumps,"Pump A,,,,10,,1,,,no')))).toBe(
      "Line 2: a quote is opened and never closed. Check that line in the file.",
    );
  });

  test("staff without price permission can't import", async () => {
    const before = await counts();
    expect(fail(await imp.previewImport(actorOf(staff), GOOD))).toBe("You don't have permission to import products.");
    expect(fail(await imp.commitImport(actorOf(staff), GOOD, "range.csv"))).toBe("You don't have permission to import products.");
    expect(await counts()).toEqual(before);
    // With "Change prices" switched on for Staff, they can.
    await db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { changePrices: true } },
      create: { key: "staffPermissions", value: { changePrices: true } },
    });
    expect(ok(await imp.commitImport(actorOf(staff), GOOD, "range.csv"))).toMatchObject({ products: 3 });
  });

  test("2,001 rows are refused", async () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `Equipment > Pumps,Pump ${i},,,,10,,1,,,no`);
    const before = await counts();
    expect(fail(await imp.previewImport(actorOf(owner), csv(...rows(2001))))).toBe("The file has 2,001 rows. Import up to 2,000 at a time.");
    expect(fail(await imp.commitImport(actorOf(owner), csv(...rows(2001)), "big.csv"))).toBe("The file has 2,001 rows. Import up to 2,000 at a time.");
    expect(await counts()).toEqual(before);
    // 2,000 is fine (preview only: a full commit is timed by hand, see the report).
    expect(ok(await imp.previewImport(actorOf(owner), csv(...rows(2000)))).summary).toEqual({ products: 2000, sizes: 2000, errors: 0 });
    // Over 1 MB is refused whatever the row count.
    const big = csv(`Equipment > Pumps,Pump,,,,10,,1,,"${"d".repeat(1_000_001)}",no`);
    expect(fail(await imp.previewImport(actorOf(owner), big))).toBe("The file is larger than 1 MB. Split it into smaller files.");
  });

  test("the file's bytes must be UTF-8", () => {
    expect(imp.decodeCsvFile(new TextEncoder().encode("a,b\n"))).toEqual({ ok: true, text: "a,b\n" });
    // "Café" saved as Windows-1252: é is the single byte 0xE9.
    expect(imp.decodeCsvFile(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x0a]))).toEqual({
      ok: false,
      error: "Save the file as CSV UTF-8 in Excel and try again.",
    });
    expect(imp.decodeCsvFile(new Uint8Array(1_000_001))).toEqual({ ok: false, error: "The file is larger than 1 MB. Split it into smaller files." });
  });

  test("the template imports cleanly into the TEST seed", async () => {
    const text = readFileSync("public/templates/products-import-template.csv", "utf8");
    const r = ok(await imp.previewImport(actorOf(owner), text));
    expect(errorsOf(r)).toEqual([]);
    expect(r.summary).toEqual({ products: 2, sizes: 3, errors: 0 });
  });
});
