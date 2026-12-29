import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { MovementType, Prisma, ProductStatus } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { lockOpenOutlet } from "@/modules/outlets/service";
import { MOVEMENT_PAGE_LIMIT, type MovementQuery, type StockQuery } from "./query";
import { ADJUST_REASONS, availableOf, stockState, type AdjustReason, type StockState } from "./stock";

/**
 * Lock order for anything that changes a size's stock (every writer, now and later; ADR 0006):
 *   0. an outlet that stock goes to (receive, move), FOR SHARE, checked open (lockOpenOutlet);
 *   1. the product's row, FOR SHARE (so a type change, archive or SKU change can't slip in between a check and a write);
 *   2. missing stock rows are made (one per size and outlet, ensureRows), in (size, outlet) order, before any row is
 *      locked for a change;
 *   3. then the InventoryItem rows, sorted by id (receiveStock and transferStock sort theirs; one item at a time elsewhere).
 * Read the size's status and the product's type only after taking the product lock, never before.
 * System writers (Phase 5 online sale, reservation expiry release, refunds) must take the same locks in the same
 * order, but skip the staff-only refusals below (archived sizes, unique products): a customer's order, release or
 * refund on an archived size still has to go through.
 */
type Tx = Prisma.TransactionClient;
const TX = { maxWait: 15_000, timeout: 30_000 };
const NO_PERMISSION = "You don't have permission to change stock.";

const id = z.string().min(1).max(40);
const note = z.string().trim().max(500).optional();
const reference = z.string().trim().max(100).optional();
const reasonKeys = Object.keys(ADJUST_REASONS) as [AdjustReason, ...AdjustReason[]];
const wholeNumber = z.number({ error: "Enter a whole number." }).int("Enter a whole number.");
const quantity = wholeNumber.min(1, "Enter a quantity of 1 or more.").max(100_000, "That quantity is too large.");

const adjustSchema = z.object({
  inventoryItemId: id,
  reason: z.enum(reasonKeys),
  quantity,
  note,
  reference,
  pricePaidCents: wholeNumber.min(0, "The price can't be negative.").max(100_000_000).optional(),
});
const countSchema = z.object({
  inventoryItemId: id,
  counted: wholeNumber.min(0, "The count can't be negative.").max(1_000_000),
  note,
});
/** A delivery at one outlet: each line names a size (its row at that outlet is made if needed), or an existing stock row. */
const receiveSchema = z.object({
  outletId: z.string({ error: "Choose the outlet the delivery arrived at." }).min(1, "Choose the outlet the delivery arrived at.").max(40),
  lines: z
    .array(z.union([z.object({ inventoryItemId: id, quantity }), z.object({ variantId: id, quantity })]))
    .min(1, "Add at least one line.")
    .max(100, "A delivery can have up to 100 lines."),
  reference,
  note,
});
const transferSchema = z.object({ inventoryItemId: id, toOutletId: id, quantity, note });
const thresholdSchema = z.object({
  inventoryItemId: id,
  lowStockThreshold: wholeNumber.min(0, "The low-stock number can't be negative.").max(100_000),
});

const ARCHIVED_RECEIVE = "This size is archived. Restore it before adding stock.";

/**
 * Locks a size's product (share lock), then loads the size and checks it. Staff may take stock off, and count,
 * an archived size or a size of an archived product (it can still be on the shelf); adding stock needs the size
 * restored. A unique product's stock isn't counted here at all.
 */
async function lockItem(tx: Tx, itemId: string, use: "add" | "remove" | "edit") {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "InventoryItem" i
    JOIN "ProductVariant" v ON v.id = i."variantId"
    JOIN "Product" p ON p.id = v."productId"
    WHERE i.id = ${itemId} FOR SHARE OF p`;
  if (!locked.length) return refuse("That size no longer exists.");
  const found = await tx.inventoryItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      variant: {
        select: {
          id: true,
          name: true,
          priceCents: true,
          status: true,
          productId: true,
          product: { select: { name: true, isLivestock: true, inventoryModel: true, status: true } },
        },
      },
    },
  });
  if (!found) return refuse("That size no longer exists.");
  if (found.variant.product.inventoryModel !== "QUANTITY") refuse("This product is sold as unique pieces; its stock isn't counted here.");
  const archived = found.variant.status === "ARCHIVED" || found.variant.product.status === "ARCHIVED";
  if (archived && use === "add") refuse(ARCHIVED_RECEIVE);
  if (archived && use === "edit") refuse("This size is archived.");
  return found;
}

const label = (i: { variant: { name: string; product: { name: string } } }) => `${i.variant.product.name} (${i.variant.name})`;

async function addMovement(
  tx: Tx,
  actor: Actor,
  itemId: string,
  m: { type: MovementType; delta: number; onHandAfter: number; amountCents?: number | null; note?: string; reference?: string },
) {
  await tx.inventoryMovement.create({
    data: {
      inventoryItemId: itemId,
      type: m.type,
      quantityDelta: m.delta,
      amountCents: m.amountCents ?? null,
      onHandAfter: m.onHandAfter,
      reason: m.note || null,
      reference: m.reference || null,
      userId: actor.id,
    },
  });
}

const auditStock = (tx: Tx, actor: Actor, action: string, itemId: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "inventory", entityId: itemId, before, after }, tx);

/**
 * The one conditional write: onHand moves by delta only if that leaves it at or above what customers have in
 * their checkouts (and so above zero). No row back means there wasn't enough.
 */
async function applyDelta(tx: Tx, itemId: string, delta: number): Promise<number | null> {
  const rows = await tx.$queryRaw<{ onHand: number }[]>`
    UPDATE "InventoryItem" SET "onHand" = "onHand" + ${delta}, "updatedAt" = (now() AT TIME ZONE 'UTC')
    WHERE id = ${itemId} AND "onHand" + ${delta} >= "reserved"
    RETURNING "onHand"`;
  return rows[0]?.onHand ?? null;
}

/** @internal exported for tests */
export async function applyOrRefuse(tx: Tx, itemId: string, delta: number): Promise<number> {
  const after = await applyDelta(tx, itemId, delta);
  if (after !== null) return after;
  const now = await tx.inventoryItem.findUnique({ where: { id: itemId }, select: { onHand: true, reserved: true } });
  if (!now) return refuse("That size no longer exists.");
  return refuse(`Only ${Math.max(0, availableOf(now))} available.`);
}

const OTHER_PRICE = "Ask the Owner to record a different price: you can't change prices.";

async function adjustInTx(
  tx: Tx,
  actor: Actor,
  d: { inventoryItemId: string; reason: AdjustReason; quantity: number; note?: string; reference?: string; pricePaidCents?: number },
) {
  const r = ADJUST_REASONS[d.reason];
  if (r.sign === 0) return refuse("Use a count to correct the stock.");
  // Adding stock (a delivery, a return) needs an open outlet (review M1): the outlet first (ADR 0006, step 0).
  if (r.sign > 0) {
    const row = await tx.inventoryItem.findUnique({ where: { id: d.inventoryItemId }, select: { outletId: true } });
    if (row) await lockOpenOutlet(tx, row.outletId);
  }
  const item = await lockItem(tx, d.inventoryItemId, r.sign > 0 ? "add" : "remove");
  if ("livestockOnly" in r && r.livestockOnly && !item.variant.product.isLivestock) refuse("Livestock loss is only for fish and inverts.");
  const listCents = item.variant.priceCents * d.quantity;
  // The same rule as a coral's in-store sale (security review L4, re-review N2): another price than the list price
  // needs "Change prices". Checked before anything is written.
  if (r.type === "SALE_IN_STORE" && d.pricePaidCents !== undefined && d.pricePaidCents !== listCents) await requireCan(actor, "catalog.price", OTHER_PRICE);
  const delta = r.sign * d.quantity;
  const onHand = await applyOrRefuse(tx, item.id, delta);
  const amountCents = r.type === "SALE_IN_STORE" ? (d.pricePaidCents ?? listCents) : null;
  await addMovement(tx, actor, item.id, { type: r.type, delta, onHandAfter: onHand, amountCents, note: d.note, reference: d.reference });
  await auditStock(
    tx,
    actor,
    "inventory.adjusted",
    item.id,
    { onHand: onHand - delta },
    {
      onHand,
      reason: r.label,
      quantity: delta,
      item: label(item),
      ...(amountCents !== null ? { amountCents } : {}),
    },
  );
  return { onHand };
}

/** One change to a size's stock: received, sold in store, damaged, lost, returned. */
export function adjustStock(actor: Actor, input: unknown): Promise<Result<{ onHand: number }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", NO_PERMISSION);
    const d = parse(adjustSchema, input);
    return prisma.$transaction((tx) => adjustInTx(tx, actor, d), TX);
  });
}

/** Sets the shelf count. Recorded as one adjustment for the difference; refused below what's in checkouts. */
export function countStock(actor: Actor, input: unknown): Promise<Result<{ onHand: number; changed: boolean; message?: string }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", NO_PERMISSION);
    const d = parse(countSchema, input);
    return prisma.$transaction(async (tx) => {
      const item = await lockItem(tx, d.inventoryItemId, "remove");
      const rows = await tx.$queryRaw<{ onHand: number; reserved: number }[]>`
        SELECT "onHand", "reserved" FROM "InventoryItem" WHERE id = ${item.id} FOR UPDATE`;
      const cur = rows[0] ?? refuse("That size no longer exists.");
      if (d.counted < cur.reserved)
        refuse(
          cur.reserved === 1
            ? "1 is in a customer's checkout, so the count can't be below 1."
            : `${cur.reserved} are in customers' checkouts, so the count can't be below ${cur.reserved}.`,
        );
      const delta = d.counted - cur.onHand;
      if (delta === 0) return { onHand: cur.onHand, changed: false, message: "No change: the count matches." };
      const onHand = await applyOrRefuse(tx, item.id, delta);
      await addMovement(tx, actor, item.id, { type: "ADJUSTMENT", delta, onHandAfter: onHand, note: d.note });
      await auditStock(tx, actor, "inventory.counted", item.id, { onHand: cur.onHand }, { onHand, counted: d.counted, item: label(item) });
      return { onHand, changed: true };
    }, TX);
  });
}

/**
 * The stock row of each (size, outlet), made with nothing on hand where it doesn't exist yet (a size's first delivery
 * at an outlet, or a move there). Made in (size, outlet) order, before any row is locked for a change (ADR 0006,
 * step 2), so two writers making rows can't wait on each other in a circle. A new row starts with the size's largest
 * low-stock number elsewhere. Returns the row ids by "variantId:outletId".
 */
export async function ensureRows(tx: Tx, pairs: { variantId: string; outletId: string }[]): Promise<Map<string, string>> {
  const key = (p: { variantId: string; outletId: string }) => `${p.variantId}:${p.outletId}`;
  const unique = [...new Map(pairs.map((p) => [key(p), p])).values()].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const out = new Map<string, string>();
  for (const p of unique) {
    const threshold = await tx.inventoryItem.aggregate({ where: { variantId: p.variantId }, _max: { lowStockThreshold: true } });
    // INSERT … ON CONFLICT DO NOTHING: a row another writer is making at the same time is waited for, then used.
    await tx.inventoryItem.createMany({
      data: [{ variantId: p.variantId, outletId: p.outletId, lowStockThreshold: threshold._max.lowStockThreshold ?? 0 }],
      skipDuplicates: true,
    });
    const row = await tx.inventoryItem.findUniqueOrThrow({
      where: { variantId_outletId: { variantId: p.variantId, outletId: p.outletId } },
      select: { id: true },
    });
    out.set(key(p), row.id);
  }
  return out;
}

/** The product share lock taken through a size (ADR 0006, step 1), before its rows are made or changed. */
async function lockVariantProduct(tx: Tx, variantId: string): Promise<void> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM "ProductVariant" v JOIN "Product" p ON p.id = v."productId" WHERE v.id = ${variantId} FOR SHARE OF p`;
  if (!locked.length) refuse("That size no longer exists.");
}

/**
 * A delivery at one outlet: every line is added in one transaction, or none is. A line may name a size (its row at
 * the outlet is made if the outlet never held it) or a stock row (which must be at that outlet, when one is given).
 */
export function receiveStock(actor: Actor, input: unknown): Promise<Result<{ lines: number }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", NO_PERMISSION);
    const d = parse(receiveSchema, input);
    return prisma.$transaction(async (tx) => {
      // 0. The outlet the delivery arrives at: open, held still until we commit.
      await lockOpenOutlet(tx, d.outletId);
      const byVariant = d.lines.flatMap((l) => ("variantId" in l ? [l] : []));
      // 1–2. Product share locks through the sizes, then the missing rows.
      for (const v of [...new Set(byVariant.map((l) => l.variantId))].sort()) await lockVariantProduct(tx, v);
      const made = await ensureRows(
        tx,
        byVariant.map((l) => ({ variantId: l.variantId, outletId: d.outletId! })),
      );
      const lines = d.lines.map((l) => ({
        quantity: l.quantity,
        inventoryItemId: "variantId" in l ? made.get(`${l.variantId}:${d.outletId}`)! : l.inventoryItemId,
      }));
      const elsewhere = await tx.inventoryItem.count({ where: { id: { in: lines.map((l) => l.inventoryItemId) }, outletId: { not: d.outletId } } });
      if (elsewhere) refuse("A line is for another outlet. Refresh and try again.");
      // 3. Same order every time, so two deliveries never wait on each other in a circle.
      lines.sort((a, b) => (a.inventoryItemId < b.inventoryItemId ? -1 : a.inventoryItemId > b.inventoryItemId ? 1 : 0));
      for (const l of lines) {
        await adjustInTx(tx, actor, { inventoryItemId: l.inventoryItemId, reason: "received", quantity: l.quantity, note: d.note, reference: d.reference });
      }
      return { lines: lines.length };
    }, TX);
  });
}

/**
 * "Move stock" between outlets (outlets design): one transaction, two TRANSFER movements (out of one row, into the
 * other, each naming both outlets) and an audit row. The destination must be open; its row is made if needed. A move
 * never takes what customers' checkouts hold at the source. Locks: the destination outlet, the product (share), the
 * new row if any, then both stock rows FOR UPDATE in ascending id.
 */
export function transferStock(actor: Actor, input: unknown): Promise<Result<{ fromOnHand: number; toOnHand: number }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", NO_PERMISSION);
    const d = parse(transferSchema, input);
    return prisma.$transaction(async (tx) => {
      const to = await lockOpenOutlet(tx, d.toOutletId);
      const item = await lockItem(tx, d.inventoryItemId, "remove");
      const src = await tx.inventoryItem.findUniqueOrThrow({ where: { id: item.id }, select: { outletId: true, outlet: { select: { name: true } } } });
      if (src.outletId === to.id) refuse("Choose another outlet to move it to.");
      const destId = (await ensureRows(tx, [{ variantId: item.variant.id, outletId: to.id }])).get(`${item.variant.id}:${to.id}`)!;
      const rows = new Map<string, { onHand: number; reserved: number }>();
      for (const rid of [item.id, destId].sort()) {
        const [r] = await tx.$queryRaw<{ onHand: number; reserved: number }[]>`SELECT "onHand", "reserved" FROM "InventoryItem" WHERE id = ${rid} FOR UPDATE`;
        rows.set(rid, r!);
      }
      const from = rows.get(item.id)!;
      const movable = Math.max(0, from.onHand - from.reserved);
      if (d.quantity > movable)
        refuse(
          from.reserved > 0
            ? `Only ${movable} can move: ${from.reserved} ${from.reserved === 1 ? "is in a customer's checkout" : "are in customers' checkouts"}.`
            : `Only ${movable} on hand at ${src.outlet.name}.`,
        );
      const fromOnHand = await applyOrRefuse(tx, item.id, -d.quantity);
      const [after] = await tx.$queryRaw<{ onHand: number }[]>`
        UPDATE "InventoryItem" SET "onHand" = "onHand" + ${d.quantity}, "updatedAt" = (now() AT TIME ZONE 'UTC') WHERE id = ${destId} RETURNING "onHand"`;
      const toOnHand = after!.onHand;
      const reason = d.note || `Moved from ${src.outlet.name} to ${to.name}`;
      for (const [rowId, delta, onHandAfter] of [
        [item.id, -d.quantity, fromOnHand],
        [destId, d.quantity, toOnHand],
      ] as const)
        await tx.inventoryMovement.create({
          data: {
            inventoryItemId: rowId,
            type: "TRANSFER",
            quantityDelta: delta,
            onHandAfter,
            fromOutletId: src.outletId,
            toOutletId: to.id,
            reason,
            userId: actor.id,
          },
        });
      await auditStock(
        tx,
        actor,
        "inventory.transferred",
        item.id,
        { outlet: src.outlet.name, onHand: fromOnHand + d.quantity },
        { item: label(item), quantity: d.quantity, from: src.outlet.name, to: to.name, toItem: destId },
      );
      return { fromOnHand, toOnHand };
    }, TX);
  });
}

export function setThreshold(actor: Actor, input: unknown): Promise<Result<{ lowStockThreshold: number }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", NO_PERMISSION);
    const d = parse(thresholdSchema, input);
    return prisma.$transaction(async (tx) => {
      const item = await lockItem(tx, d.inventoryItemId, "edit");
      const before = await tx.inventoryItem.findUniqueOrThrow({ where: { id: item.id }, select: { lowStockThreshold: true } });
      if (before.lowStockThreshold !== d.lowStockThreshold) {
        await tx.inventoryItem.update({ where: { id: item.id }, data: { lowStockThreshold: d.lowStockThreshold } });
        await auditStock(
          tx,
          actor,
          "inventory.threshold",
          item.id,
          { lowStockThreshold: before.lowStockThreshold },
          { lowStockThreshold: d.lowStockThreshold, item: label(item) },
        );
      }
      return { lowStockThreshold: d.lowStockThreshold };
    }, TX);
  });
}

// ── Lists ──

export type StockRow = {
  inventoryItemId: string;
  productId: string;
  productName: string;
  productStatus: ProductStatus;
  isLivestock: boolean;
  categoryId: string;
  /** The top category, e.g. "Fish". */
  topCategory: string;
  subCategory: string | null;
  variantId: string;
  variantName: string;
  sku: string;
  priceCents: number;
  /** The outlet this row counts (one row per size and outlet). */
  outletId: string;
  outletName: string;
  outletActive: boolean;
  onHand: number;
  reserved: number;
  available: number;
  lowStockThreshold: number;
  state: StockState;
  /** The size, or its product, is archived but still has stock (or stock in checkouts), so it stays listed. */
  archived: boolean;
};
export type StockList = {
  rows: StockRow[];
  facets: { categories: { id: string; name: string }[]; products: { id: string; name: string }[]; outlets: { id: string; name: string; active: boolean }[] };
};

/** A category's path from the top, plus every category at or under each given id. */
async function categories() {
  const all = await prisma.category.findMany({ select: { id: true, name: true, parentId: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  const byId = new Map(all.map((c) => [c.id, c]));
  const path = (cid: string) => {
    const out: string[] = [];
    for (let c = byId.get(cid); c; c = c.parentId ? byId.get(c.parentId) : undefined) out.unshift(c.name);
    return out;
  };
  const within = (ids: string[]) => {
    const out = new Set(ids);
    for (let grew = true; grew;) {
      grew = false;
      for (const c of all)
        if (c.parentId && out.has(c.parentId) && !out.has(c.id)) {
          out.add(c.id);
          grew = true;
        }
    }
    return [...out];
  };
  return { all, path, within };
}

const cmp = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "en", { sensitivity: "base", numeric: true });
const STATE_RANK: Record<StockState, number> = { out: 0, low: 1, ok: 2 };

/** All outlets for the filters: open ones first, then closed, each in the shop's order. */
const outletFacets = () =>
  prisma.outlet.findMany({ orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, active: true } });

/**
 * One row per size and outlet. Listed: active sizes of live products at open outlets, and any row (an archived size,
 * a closed outlet) that still has stock or stock in checkouts.
 */
async function stockRows(query: StockQuery): Promise<StockList> {
  const cats = await categories();
  const text = query.q?.trim();
  const holdsStock: Prisma.InventoryItemWhereInput = { OR: [{ onHand: { gt: 0 } }, { reserved: { gt: 0 } }] };
  const itemWhere: Prisma.InventoryItemWhereInput = {
    ...(query.outletIds?.length ? { outletId: { in: query.outletIds } } : {}),
    variant: {
      product: {
        inventoryModel: "QUANTITY",
        ...(query.categoryIds?.length ? { categoryId: { in: cats.within(query.categoryIds) } } : {}),
        ...(query.productIds?.length ? { id: { in: query.productIds } } : {}),
      },
      ...(text
        ? {
            OR: [
              { sku: { contains: text, mode: "insensitive" as const } },
              { name: { contains: text, mode: "insensitive" as const } },
              { product: { name: { contains: text, mode: "insensitive" as const } } },
            ],
          }
        : {}),
    },
    OR: [{ variant: { status: "ACTIVE", product: { status: { not: "ARCHIVED" } } }, outlet: { active: true } }, holdsStock],
  };
  const [items, products, outlets] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: itemWhere,
      select: {
        id: true,
        onHand: true,
        reserved: true,
        lowStockThreshold: true,
        outlet: { select: { id: true, name: true, active: true, sortOrder: true } },
        variant: {
          select: {
            id: true,
            name: true,
            sku: true,
            priceCents: true,
            sortOrder: true,
            status: true,
            product: { select: { id: true, name: true, status: true, isLivestock: true, categoryId: true } },
          },
        },
      },
    }),
    prisma.product.findMany({
      where: {
        inventoryModel: "QUANTITY",
        OR: [{ status: { not: "ARCHIVED" } }, { variants: { some: { inventoryItems: { some: holdsStock } } } }],
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    outletFacets(),
  ]);

  const order = new Map(items.map((i) => [i.id, { size: i.variant.sortOrder, outlet: i.outlet.sortOrder }]));
  let rows: StockRow[] = items.map((i) => {
    const v = i.variant;
    const path = cats.path(v.product.categoryId);
    return {
      inventoryItemId: i.id,
      productId: v.product.id,
      productName: v.product.name,
      productStatus: v.product.status,
      isLivestock: v.product.isLivestock,
      categoryId: v.product.categoryId,
      topCategory: path[0] ?? "",
      subCategory: path.length > 1 ? path.slice(1).join(" › ") : null,
      variantId: v.id,
      variantName: v.name,
      sku: v.sku,
      priceCents: v.priceCents,
      outletId: i.outlet.id,
      outletName: i.outlet.name,
      outletActive: i.outlet.active,
      onHand: i.onHand,
      reserved: i.reserved,
      available: availableOf(i),
      lowStockThreshold: i.lowStockThreshold,
      state: stockState(i),
      archived: v.status === "ARCHIVED" || v.product.status === "ARCHIVED",
    };
  });
  if (query.state?.length) rows = rows.filter((r) => query.state!.includes(r.state));
  if (query.published) rows = rows.filter((r) => !r.archived && r.productStatus === "PUBLISHED" && r.outletActive);

  const keyOf: Record<NonNullable<StockQuery["sort"]>["key"], (r: StockRow) => string | number> = {
    product: (r) => r.productName,
    size: (r) => r.variantName,
    sku: (r) => r.sku,
    category: (r) => `${r.topCategory} ${r.subCategory ?? ""}`,
    onHand: (r) => r.onHand,
    reserved: (r) => r.reserved,
    available: (r) => r.available,
    threshold: (r) => r.lowStockThreshold,
    state: (r) => STATE_RANK[r.state],
  };
  const sign = query.sort?.dir === "desc" ? -1 : 1;
  const primary = query.sort ? keyOf[query.sort.key] : null;
  rows.sort(
    (a, b) =>
      (primary ? sign * cmp(primary(a), primary(b)) : 0) ||
      cmp(a.productName, b.productName) ||
      order.get(a.inventoryItemId)!.size - order.get(b.inventoryItemId)!.size ||
      cmp(a.sku, b.sku) ||
      Number(b.outletActive) - Number(a.outletActive) ||
      order.get(a.inventoryItemId)!.outlet - order.get(b.inventoryItemId)!.outlet ||
      cmp(a.outletName, b.outletName),
  );

  return {
    rows,
    facets: { categories: cats.all.map((c) => ({ id: c.id, name: cats.path(c.id).join(" › ") })), products, outlets },
  };
}

export function listStock(actor: Actor, query: StockQuery = {}): Promise<Result<StockList>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", "You don't have permission to see stock.");
    return stockRows(query);
  });
}

export type MovementRow = {
  id: string;
  at: Date;
  type: MovementType;
  /** The outlet whose stock changed. */
  outletId: string;
  outletName: string;
  productId: string;
  productName: string;
  variantName: string;
  sku: string;
  delta: number;
  amountCents: number | null;
  onHandAfter: number | null;
  note: string | null;
  reference: string | null;
  userId: string | null;
  userName: string | null;
};
export type MovementList = {
  rows: MovementRow[];
  /** True when more matched than the rows returned (the newest are shown: 500 on the page, more in the export). */
  truncated: boolean;
  facets: { products: { id: string; name: string }[]; users: { id: string; name: string }[]; outlets: { id: string; name: string; active: boolean }[] };
};

export function listMovements(actor: Actor, query: MovementQuery = {}, limit: number = MOVEMENT_PAGE_LIMIT): Promise<Result<MovementList>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", "You don't have permission to see stock.");
    const ref = query.reference?.trim();
    const where: Prisma.InventoryMovementWhereInput = {
      inventoryItemId: { not: null },
      ...(query.productIds?.length || query.outletIds?.length
        ? {
            inventoryItem: {
              ...(query.productIds?.length ? { variant: { productId: { in: query.productIds } } } : {}),
              ...(query.outletIds?.length ? { outletId: { in: query.outletIds } } : {}),
            },
          }
        : {}),
      ...(query.types?.length ? { type: { in: query.types } } : {}),
      ...(query.userIds?.length ? { userId: { in: query.userIds } } : {}),
      ...(query.on ? { createdAt: { ...(query.on.from ? { gte: query.on.from } : {}), ...(query.on.to ? { lte: query.on.to } : {}) } } : {}),
      ...(ref ? { reference: { contains: ref, mode: "insensitive" } } : {}),
    };
    const [found, products, staff, outlets] = await Promise.all([
      prisma.inventoryMovement.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        include: {
          inventoryItem: {
            select: {
              outlet: { select: { id: true, name: true } },
              variant: { select: { name: true, sku: true, product: { select: { id: true, name: true } } } },
            },
          },
        },
      }),
      prisma.product.findMany({ where: { inventoryModel: "QUANTITY" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.user.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
      outletFacets(),
    ]);
    const names = new Map(staff.map((u) => [u.id, u.name]));
    const rows: MovementRow[] = found.slice(0, limit).map((m) => ({
      id: m.id,
      at: m.createdAt,
      type: m.type,
      outletId: m.inventoryItem!.outlet.id,
      outletName: m.inventoryItem!.outlet.name,
      productId: m.inventoryItem!.variant.product.id,
      productName: m.inventoryItem!.variant.product.name,
      variantName: m.inventoryItem!.variant.name,
      sku: m.inventoryItem!.variant.sku,
      delta: m.quantityDelta,
      amountCents: m.amountCents,
      onHandAfter: m.onHandAfter,
      note: m.reason,
      reference: m.reference,
      userId: m.userId,
      userName: m.userId ? (names.get(m.userId) ?? null) : null,
    }));
    return { rows, truncated: found.length > limit, facets: { products, users: staff, outlets } };
  });
}

/** For the dashboard: how many stock rows (a size at an outlet) are low and out, and the five with the least available. */
export function lowStockSummary(
  actor: Actor,
): Promise<Result<{ low: number; out: number; sizes: number; items: { name: string; size: string; outlet: string; available: number }[] }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", "You don't have permission to see stock.");
    // Published products' active sizes at open outlets only: a draft that was never stocked, or old stock, isn't a
    // shortage. Each outlet's row counts on its own: low at Yishun is low, whatever Changi holds.
    const all = (await stockRows({ published: true })).rows;
    // A pre-order keeps no stock, so its empty rows are never a shortage (pre-order design).
    const preOrders = new Set(
      (
        await prisma.productVariant.findMany({
          where: { id: { in: [...new Set(all.map((r) => r.variantId))] }, product: { preOrder: true } },
          select: { id: true },
        })
      ).map((v) => v.id),
    );
    const rows = all.filter((r) => !preOrders.has(r.variantId));
    const flagged = rows.filter((r) => r.state !== "ok").sort((a, b) => a.available - b.available || cmp(a.productName, b.productName));
    return {
      low: rows.filter((r) => r.state === "low").length,
      out: rows.filter((r) => r.state === "out").length,
      // The sizes concerned, each counted once however many outlets it is low or out at (review M8).
      sizes: new Set(flagged.map((r) => r.variantId)).size,
      items: flagged.slice(0, 5).map((r) => ({ name: r.productName, size: r.variantName, outlet: r.outletName, available: r.available })),
    };
  });
}
