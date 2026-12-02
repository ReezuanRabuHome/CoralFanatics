import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@/lib/db";
import { seed } from "../../prisma/seed";
import { adjustStock, applyOrRefuse, countStock, listMovements, listStock, lowStockSummary, receiveStock, setThreshold } from "@/modules/inventory/service";
import { MOVEMENT_EXPORT_LIMIT, MOVEMENT_PAGE_LIMIT, movementTruncationNote } from "@/modules/inventory/query";
import { movementsExport, stockExport } from "@/modules/inventory/export";
import { actorOf, createUser, db, resetData, CHANGI_ROAD } from "./helpers";

type U = Awaited<ReturnType<typeof createUser>>;
let owner: U, staff: U, disabled: U;
let equipmentId: string, fishId: string;

let sku = 0;
async function mk(
  name: string,
  o: {
    onHand?: number;
    reserved?: number;
    threshold?: number;
    price?: number;
    livestock?: boolean;
    cat?: string;
    status?: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  } = {},
) {
  const p = await db.product.create({
    data: {
      name,
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      categoryId: o.cat ?? (o.livestock ? fishId : equipmentId),
      inventoryModel: "QUANTITY",
      isLivestock: o.livestock ?? false,
      status: o.status ?? "PUBLISHED",
    },
  });
  const v = await db.productVariant.create({ data: { productId: p.id, name: "Standard", sku: `S-${++sku}`, priceCents: o.price ?? 2500 } });
  const item = await db.inventoryItem.create({
    data: { outletId: CHANGI_ROAD, variantId: v.id, onHand: o.onHand ?? 5, reserved: o.reserved ?? 0, lowStockThreshold: o.threshold ?? 0 },
  });
  return { product: p, variant: v, item };
}
function ok<T extends object>(r: ({ ok: true } & T) | { ok: false; error: string }): { ok: true } & T {
  if (!r.ok) throw new Error(r.error);
  return r;
}
/** Leaves the seeded products out: archived, with nothing on their shelves. */
async function clearSeeded() {
  await db.product.updateMany({ data: { status: "ARCHIVED" } });
  await db.$executeRaw`UPDATE "InventoryItem" SET "onHand" = 0, "reserved" = 0`;
}
const stock = async (id: string) => db.inventoryItem.findUniqueOrThrow({ where: { id } });
const moves = (id: string) => db.inventoryMovement.findMany({ where: { inventoryItemId: id }, orderBy: { createdAt: "asc" } });

beforeEach(async () => {
  await resetData();
  await seed(db);
  owner = await createUser({ email: "owner@example.test", role: "OWNER", name: "Olive Owner" });
  staff = await createUser({ email: "staff@example.test", role: "STAFF", name: "Sam Staff" });
  disabled = await createUser({ email: "off@example.test", role: "STAFF", status: "DISABLED" });
  fishId = (await db.category.findFirstOrThrow({ where: { parent: { slug: "fish" } } })).id;
  equipmentId = (await db.category.findFirstOrThrow({ where: { slug: "equipment", parentId: null } })).id;
});
afterAll(() => db.$disconnect());

describe("adjustments", () => {
  test("two in-store sales of the last one: exactly one succeeds, one movement", async () => {
    const { item } = await mk("Last one", { onHand: 1 });
    const rs = await Promise.all([1, 2].map(() => adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "in_store_sale", quantity: 1 })));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok)).toEqual({ ok: false, error: "Only 0 available." });
    expect((await stock(item.id)).onHand).toBe(0);
    expect(await moves(item.id)).toHaveLength(1);
    expect(await db.auditLog.count({ where: { entityType: "inventory", entityId: item.id } })).toBe(1);
  });

  test("twenty concurrent adjustments never go below zero or below reserved", async () => {
    const { item } = await mk("Busy", { onHand: 10, reserved: 3 });
    const rs = await Promise.all(Array.from({ length: 20 }, () => adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "damaged", quantity: 1 })));
    expect(rs.filter((r) => r.ok)).toHaveLength(7);
    expect(await stock(item.id)).toMatchObject({ onHand: 3, reserved: 3 });
    expect(await moves(item.id)).toHaveLength(7);
  });

  test("a count below what's reserved is refused in plain words", async () => {
    const { item } = await mk("Held", { onHand: 6, reserved: 3 });
    expect(await countStock(actorOf(staff), { inventoryItemId: item.id, counted: 2 })).toEqual({
      ok: false,
      error: "3 are in customers' checkouts, so the count can't be below 3.",
    });
    expect((await stock(item.id)).onHand).toBe(6);
    expect(await moves(item.id)).toHaveLength(0);
  });

  test("a count records the difference as one adjustment; an equal count records nothing", async () => {
    const { item } = await mk("Counted", { onHand: 6 });
    expect(ok(await countStock(actorOf(staff), { inventoryItemId: item.id, counted: 4, note: "Shelf count" })).onHand).toBe(4);
    const [m] = await moves(item.id);
    expect(m).toMatchObject({ type: "ADJUSTMENT", quantityDelta: -2, onHandAfter: 4, userId: staff.id });
    expect(await countStock(actorOf(staff), { inventoryItemId: item.id, counted: 4 })).toEqual({
      ok: true,
      onHand: 4,
      changed: false,
      message: "No change: the count matches.",
    });
    expect(await moves(item.id)).toHaveLength(1);
    expect(ok(await countStock(actorOf(staff), { inventoryItemId: item.id, counted: 3 })).changed).toBe(true);
    ok(await countStock(actorOf(staff), { inventoryItemId: item.id, counted: 0 }));
    expect((await stock(item.id)).onHand).toBe(0);
  });

  test("in-store sale records the price paid, default price × quantity", async () => {
    const { item } = await mk("Pump", { onHand: 10, price: 1999 });
    ok(await adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "in_store_sale", quantity: 3 }));
    ok(await adjustStock(actorOf(owner), { inventoryItemId: item.id, reason: "in_store_sale", quantity: 2, pricePaidCents: 3000, reference: "Receipt 12" }));
    const [a, b] = await moves(item.id);
    expect(a).toMatchObject({ type: "SALE_IN_STORE", quantityDelta: -3, amountCents: 5997, onHandAfter: 7 });
    expect(b).toMatchObject({ amountCents: 3000, onHandAfter: 5, reference: "Receipt 12" });
  });

  test("Staff without Change prices record an in-store sale at the list price only (re-review N2)", async () => {
    const { item } = await mk("Pump", { onHand: 10, price: 1999 });
    expect(await adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "in_store_sale", quantity: 2, pricePaidCents: 100 })).toEqual({
      ok: false,
      error: "Ask the Owner to record a different price: you can't change prices.",
    });
    expect((await stock(item.id)).onHand).toBe(10);
    expect(await moves(item.id)).toHaveLength(0);
    // The list price × quantity, typed out, is fine.
    ok(await adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "in_store_sale", quantity: 2, pricePaidCents: 3998 }));
    // With Change prices on, any price.
    await db.setting.upsert({
      where: { key: "staffPermissions" },
      update: { value: { viewRevenue: false, publish: true, changePrices: true } },
      create: { key: "staffPermissions", value: { viewRevenue: false, publish: true, changePrices: true } },
    });
    ok(await adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "in_store_sale", quantity: 1, pricePaidCents: 1500 }));
    expect((await moves(item.id)).map((m) => m.amountCents)).toEqual([3998, 1500]);
  });

  test("a too-big sale says how many are available", async () => {
    const { item } = await mk("Few", { onHand: 5, reserved: 3 });
    expect(await adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "damaged", quantity: 3 })).toEqual({ ok: false, error: "Only 2 available." });
  });

  test("livestock loss is only for livestock products", async () => {
    const eq = await mk("Heater", { onHand: 5 });
    const fish = await mk("Clownfish", { onHand: 5, livestock: true });
    expect(await adjustStock(actorOf(staff), { inventoryItemId: eq.item.id, reason: "livestock_loss", quantity: 1 })).toEqual({
      ok: false,
      error: "Livestock loss is only for fish and inverts.",
    });
    ok(await adjustStock(actorOf(staff), { inventoryItemId: fish.item.id, reason: "livestock_loss", quantity: 1 }));
    expect((await moves(fish.item.id))[0]).toMatchObject({ type: "LIVESTOCK_LOSS", quantityDelta: -1 });
  });

  test("receive stock adds every line in one go, or none", async () => {
    const a = await mk("A", { onHand: 1 });
    const b = await mk("B", { onHand: 2 });
    ok(
      await receiveStock(actorOf(staff), {
        outletId: CHANGI_ROAD,
        lines: [
          { inventoryItemId: a.item.id, quantity: 4 },
          { inventoryItemId: b.item.id, quantity: 5 },
        ],
        reference: "PO 7",
      }),
    );
    expect((await stock(a.item.id)).onHand).toBe(5);
    expect((await stock(b.item.id)).onHand).toBe(7);
    expect((await moves(a.item.id))[0]).toMatchObject({ type: "RECEIVED", quantityDelta: 4, onHandAfter: 5, reference: "PO 7" });

    const bad = await receiveStock(actorOf(staff), {
      outletId: CHANGI_ROAD,
      lines: [
        { inventoryItemId: a.item.id, quantity: 3 },
        { inventoryItemId: "zzzzzzzzzzzzzzzzzzzzzzzz", quantity: 1 }, // sorts last: the good line is applied first, then rolled back
      ],
    });
    expect(bad).toEqual({ ok: false, error: "That size no longer exists." });
    expect((await stock(a.item.id)).onHand).toBe(5);
    expect(await moves(a.item.id)).toHaveLength(1);
    expect((await receiveStock(actorOf(staff), { outletId: CHANGI_ROAD, lines: [] })).ok).toBe(false);
  });

  test("stock can't be changed on a unique product's old sizes", async () => {
    const u = await mk("Old unique", { onHand: 3 });
    await db.product.update({ where: { id: u.product.id }, data: { inventoryModel: "SPECIMEN" } });
    const msg = "This product is sold as unique pieces; its stock isn't counted here.";
    expect(await adjustStock(actorOf(staff), { inventoryItemId: u.item.id, reason: "received", quantity: 1 })).toEqual({ ok: false, error: msg });
    expect((await countStock(actorOf(staff), { inventoryItemId: u.item.id, counted: 9 })).ok).toBe(false);
    expect((await receiveStock(actorOf(staff), { outletId: CHANGI_ROAD, lines: [{ inventoryItemId: u.item.id, quantity: 1 }] })).ok).toBe(false);
    const q = await mk("Counted", { onHand: 3 });
    await db.productVariant.update({ where: { id: q.variant.id }, data: { status: "ARCHIVED" } });
    expect(await adjustStock(actorOf(staff), { inventoryItemId: q.item.id, reason: "received", quantity: 1 })).toEqual({
      ok: false,
      error: "This size is archived. Restore it before adding stock.",
    });
    expect((await stock(u.item.id)).onHand).toBe(3);
  });

  test("messages: singular for one reserved; a size deleted mid-adjustment", async () => {
    const { item } = await mk("One held", { onHand: 4, reserved: 1 });
    expect(await countStock(actorOf(staff), { inventoryItemId: item.id, counted: 0 })).toEqual({
      ok: false,
      error: "1 is in a customer's checkout, so the count can't be below 1.",
    });
    const gone = db.$transaction((tx) => applyOrRefuse(tx, "zzzzzzzzzzzzzzzzzzzzzzzz", -1));
    await expect(gone).rejects.toThrow("That size no longer exists.");
  });

  test("history can't be edited or deleted", async () => {
    const { item } = await mk("Audit", { onHand: 3 });
    ok(await adjustStock(actorOf(staff), { inventoryItemId: item.id, reason: "damaged", quantity: 1 }));
    const [m] = await moves(item.id);
    await expect(prisma.inventoryMovement.update({ where: { id: m!.id }, data: { quantityDelta: 5 } })).rejects.toThrow();
    await expect(prisma.inventoryMovement.delete({ where: { id: m!.id } })).rejects.toThrow();
    expect(await moves(item.id)).toHaveLength(1);
  });

  test("threshold changes are saved; negative is refused", async () => {
    const { item } = await mk("Thr", { onHand: 3 });
    ok(await setThreshold(actorOf(staff), { inventoryItemId: item.id, lowStockThreshold: 4 }));
    expect((await stock(item.id)).lowStockThreshold).toBe(4);
    expect((await setThreshold(actorOf(staff), { inventoryItemId: item.id, lowStockThreshold: -1 })).ok).toBe(false);
  });

  test("staff without inventory.adjust are refused", async () => {
    const { item } = await mk("Locked", { onHand: 3 });
    const a = actorOf(disabled);
    for (const r of [
      await adjustStock(a, { inventoryItemId: item.id, reason: "damaged", quantity: 1 }),
      await countStock(a, { inventoryItemId: item.id, counted: 1 }),
      await receiveStock(a, { outletId: CHANGI_ROAD, lines: [{ inventoryItemId: item.id, quantity: 1 }] }),
      await setThreshold(a, { inventoryItemId: item.id, lowStockThreshold: 1 }),
      await listStock(a, {}),
      await listMovements(a, {}),
      await stockExport(a, {}),
      await movementsExport(a, {}),
      await lowStockSummary(a),
    ])
      expect(r.ok).toBe(false);
    expect((await stock(item.id)).onHand).toBe(3);
  });
});

async function sheet(file: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file as unknown as ArrayBuffer);
  const ws = wb.worksheets[0]!;
  const rows: unknown[][] = [];
  ws.eachRow((r, i) => i > 1 && rows.push((r.values as unknown[]).slice(1)));
  return rows;
}

async function aboutSheet(file: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(file as unknown as ArrayBuffer);
  const rows: string[] = [];
  wb.getWorksheet("About this export")!.eachRow((r) => rows.push(String((r.values as unknown[])[2] ?? "")));
  return rows;
}

describe("archived sizes and products", () => {
  const archive = (id: string) => db.productVariant.update({ where: { id }, data: { status: "ARCHIVED" } });

  test("an archived size with stock stays in the stock list, marked archived", async () => {
    await clearSeeded();
    const a = await mk("Old filter", { onHand: 4 });
    await archive(a.variant.id);
    const empty = await mk("Empty old", { onHand: 0 });
    await archive(empty.variant.id);
    const held = await mk("Held old", { onHand: 0, reserved: 0 });
    await archive(held.variant.id);
    await db.$executeRaw`UPDATE "InventoryItem" SET "onHand" = 2, "reserved" = 2 WHERE id = ${held.item.id}`;
    const live = await mk("Live filter", { onHand: 6 });

    const rows = ok(await listStock(actorOf(staff), {})).rows;
    expect(rows.map((r) => [r.productName, r.archived]).sort()).toEqual([
      ["Held old", true],
      ["Live filter", false],
      ["Old filter", true],
    ]);
    expect(live.item.id).toBeTruthy();
    const x = ok(await stockExport(actorOf(staff), {}));
    // Column 13 since the Outlet column (outlets design).
    const cols = (await sheet(x.file)).map((r) => [r[0], r[12] ?? null]);
    expect(cols.sort()).toEqual([
      ["Held old", "Archived"],
      ["Live filter", null],
      ["Old filter", "Archived"],
    ]);
  });

  test("an archived product's stock stays listed", async () => {
    await clearSeeded();
    const a = await mk("Gone product", { onHand: 3, status: "ARCHIVED" });
    await mk("Gone empty", { onHand: 0, status: "ARCHIVED" });
    const rows = ok(await listStock(actorOf(staff), {})).rows;
    expect(rows.map((r) => [r.productName, r.archived])).toEqual([["Gone product", true]]);
    expect(ok(await listStock(actorOf(staff), { productIds: [a.product.id] })).rows).toHaveLength(1);
    // The Overview only counts published, active sizes.
    const s = ok(await lowStockSummary(actorOf(staff)));
    expect(s).toMatchObject({ low: 0, out: 0 });
  });

  test("an in-store sale and a count work on an archived size; receiving is refused", async () => {
    const a = await mk("Old filter", { onHand: 5 });
    await archive(a.variant.id);
    ok(await adjustStock(actorOf(staff), { inventoryItemId: a.item.id, reason: "in_store_sale", quantity: 2 }));
    ok(await adjustStock(actorOf(staff), { inventoryItemId: a.item.id, reason: "damaged", quantity: 1 }));
    ok(await countStock(actorOf(staff), { inventoryItemId: a.item.id, counted: 1 }));
    expect((await stock(a.item.id)).onHand).toBe(1);
    const msg = "This size is archived. Restore it before adding stock.";
    expect(await adjustStock(actorOf(staff), { inventoryItemId: a.item.id, reason: "received", quantity: 1 })).toEqual({ ok: false, error: msg });
    expect(await adjustStock(actorOf(staff), { inventoryItemId: a.item.id, reason: "return", quantity: 1 })).toEqual({ ok: false, error: msg });
    expect(await receiveStock(actorOf(staff), { outletId: CHANGI_ROAD, lines: [{ inventoryItemId: a.item.id, quantity: 1 }] })).toEqual({
      ok: false,
      error: msg,
    });
    expect((await stock(a.item.id)).onHand).toBe(1);

    // The same for a size whose product is archived.
    const b = await mk("Old product", { onHand: 3, status: "ARCHIVED" });
    ok(await adjustStock(actorOf(staff), { inventoryItemId: b.item.id, reason: "in_store_sale", quantity: 1 }));
    expect(await adjustStock(actorOf(staff), { inventoryItemId: b.item.id, reason: "received", quantity: 1 })).toEqual({ ok: false, error: msg });
  });

  test("unique products stay refused", async () => {
    const a = await mk("Unique fish", { onHand: 3, livestock: true });
    await db.product.update({ where: { id: a.product.id }, data: { inventoryModel: "SPECIMEN" } });
    expect(await adjustStock(actorOf(staff), { inventoryItemId: a.item.id, reason: "damaged", quantity: 1 })).toEqual({
      ok: false,
      error: "This product is sold as unique pieces; its stock isn't counted here.",
    });
    expect((await stock(a.item.id)).onHand).toBe(3);
  });

  test("lowStockSummary counts only published products, not drafts or archived stock", async () => {
    await clearSeeded();
    await mk("Draft never stocked", { onHand: 0, status: "DRAFT" });
    const old = await mk("Old stocked", { onHand: 2, threshold: 5 });
    await archive(old.variant.id);
    await mk("Published gone", { onHand: 0 });
    const summary = ok(await lowStockSummary(actorOf(staff)));
    expect(summary).toMatchObject({ low: 0, out: 1 });
    // The Overview links to the list with the same filter, and the rows match its count.
    const listed = ok(await listStock(actorOf(staff), { state: ["low", "out"], published: true })).rows;
    expect(listed.map((r) => r.productName)).toEqual(["Published gone"]);
  });
});

describe("the movement export", () => {
  async function seedMoves(n: number) {
    const a = await mk("Busy", { onHand: 0 });
    await db.inventoryMovement.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        inventoryItemId: a.item.id,
        type: "RECEIVED" as const,
        quantityDelta: 1,
        onHandAfter: i + 1,
        createdAt: new Date(Date.now() - (n - i) * 1000),
      })),
    });
  }

  test("the page view shows the newest 500 and says so when cut", async () => {
    await seedMoves(MOVEMENT_PAGE_LIMIT + 1);
    const r = ok(await listMovements(actorOf(staff), {}));
    expect(r.rows).toHaveLength(MOVEMENT_PAGE_LIMIT);
    expect(r.truncated).toBe(true);
    expect(movementTruncationNote(MOVEMENT_PAGE_LIMIT)).toBe("Showing the newest 500. Export or narrow the dates to see more.");
  });

  test("an export is cut at its own cap and the About sheet says so", async () => {
    await seedMoves(8);
    const cut = ok(await movementsExport(actorOf(staff), {}, 5));
    expect(cut.rows).toBe(5);
    expect(await aboutSheet(cut.file)).toContain("Only the newest 5 matching changes. Narrow the dates to see the rest.");
    const all = ok(await movementsExport(actorOf(staff), {}, 5000));
    expect(all.rows).toBe(8);
    expect((await aboutSheet(all.file)).some((t) => t.startsWith("Only the newest"))).toBe(false);
    // The real cap is higher than the page's 500, so the till sheet isn't silently cut there.
    expect(MOVEMENT_EXPORT_LIMIT).toBe(5000);
  });
});

describe("lists", () => {
  test("stock list filters: low, out, category, product; export matches", async () => {
    await clearSeeded(); // leave the seeded products out
    const okp = await mk("Fine pump", { onHand: 20, threshold: 3 });
    await mk("Low pump", { onHand: 3, threshold: 3 });
    const out = await mk("Out pump", { onHand: 0 });
    await mk("Tang", { onHand: 9, livestock: true });
    const names = async (q: Parameters<typeof listStock>[1]) =>
      ok(await listStock(actorOf(staff), q))
        .rows.map((r) => r.productName)
        .sort();

    expect(await names({})).toEqual(["Fine pump", "Low pump", "Out pump", "Tang"]);
    expect(await names({ state: ["low"] })).toEqual(["Low pump"]);
    expect(await names({ state: ["out"] })).toEqual(["Out pump"]);
    expect(await names({ state: ["low", "out"] })).toEqual(["Low pump", "Out pump"]);
    expect(await names({ categoryIds: [fishId] })).toEqual(["Tang"]);
    expect(await names({ productIds: [okp.product.id, out.product.id] })).toEqual(["Fine pump", "Out pump"]);
    expect(await names({ q: "pump" })).toEqual(["Fine pump", "Low pump", "Out pump"]);

    const listed = ok(await listStock(actorOf(staff), { state: ["low", "out"], sort: { key: "available", dir: "asc" } }));
    expect(listed.rows[0]).toMatchObject({ productName: "Out pump", available: 0, state: "out" });
    expect(listed.facets.products.map((p) => p.name)).toContain("Tang");

    const x = ok(await stockExport(actorOf(staff), { state: ["low", "out"], sort: { key: "available", dir: "asc" } }));
    expect(x.rows).toBe(2);
    expect(x.filename).toMatch(/^coral-fanatics-stock-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect((await sheet(x.file)).map((r) => r[0])).toEqual(["Out pump", "Low pump"]);
    expect(await db.auditLog.count({ where: { action: "stock.exported" } })).toBe(1);
  });

  test("movement list filters by type, user, day range; export matches", async () => {
    const a = await mk("Alpha", { onHand: 10 });
    const b = await mk("Beta", { onHand: 10 });
    ok(await adjustStock(actorOf(staff), { inventoryItemId: a.item.id, reason: "damaged", quantity: 1 }));
    await new Promise((r) => setTimeout(r, 20));
    ok(await adjustStock(actorOf(owner), { inventoryItemId: a.item.id, reason: "received", quantity: 2, reference: "PO-9" }));
    await new Promise((r) => setTimeout(r, 20));
    ok(await adjustStock(actorOf(owner), { inventoryItemId: b.item.id, reason: "in_store_sale", quantity: 1 }));
    const old = await db.inventoryMovement.findFirstOrThrow({ where: { type: "DAMAGE" } });
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE "InventoryMovement" DISABLE TRIGGER USER`);
      await tx.$executeRaw`UPDATE "InventoryMovement" SET "createdAt" = '2026-01-15T04:00:00Z' WHERE id = ${old.id}`;
      await tx.$executeRawUnsafe(`ALTER TABLE "InventoryMovement" ENABLE TRIGGER USER`);
    });

    const list = async (q: Parameters<typeof listMovements>[1]) => ok(await listMovements(actorOf(staff), q)).rows;
    expect((await list({})).map((r) => r.type)).toEqual(["SALE_IN_STORE", "RECEIVED", "DAMAGE"]);
    expect((await list({ types: ["RECEIVED"] })).map((r) => r.reference)).toEqual(["PO-9"]);
    expect((await list({ userIds: [staff.id] })).map((r) => r.type)).toEqual(["DAMAGE"]);
    expect((await list({ productIds: [b.product.id] })).map((r) => r.productName)).toEqual(["Beta"]);
    expect(await list({ reference: "po-9" })).toHaveLength(1);
    expect((await list({ on: { from: new Date("2026-01-14T16:00:00Z"), to: new Date("2026-01-15T15:59:59Z") } })).map((r) => r.type)).toEqual(["DAMAGE"]);
    expect((await list({}))[0]).toMatchObject({ userName: "Olive Owner", amountCents: 2500, onHandAfter: 9, delta: -1 });

    const x = ok(await movementsExport(actorOf(staff), { types: ["RECEIVED", "SALE_IN_STORE"] }));
    expect(x.rows).toBe(2);
    expect(await sheet(x.file)).toHaveLength(2);
    expect(await db.auditLog.count({ where: { action: "stock.movements.exported" } })).toBe(1);
  });

  test("lowStockSummary counts low and out and lists the first five", async () => {
    await clearSeeded();
    for (let i = 0; i < 6; i++) await mk(`Low ${i}`, { onHand: 2, threshold: 3 });
    await mk("Gone", { onHand: 0 });
    await mk("Plenty", { onHand: 50, threshold: 3 });
    const s = ok(await lowStockSummary(actorOf(staff)));
    expect(s).toMatchObject({ low: 6, out: 1 });
    expect(s.items).toHaveLength(5);
    expect(s.items[0]).toMatchObject({ name: "Gone", available: 0 });
  });
});
