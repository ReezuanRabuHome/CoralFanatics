import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { MovementType, Prisma, ProductStatus } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { MOVEMENT_PAGE_LIMIT, type MovementQuery, type StockQuery } from "./query";
import { ADJUST_REASONS, availableOf, stockState, type AdjustReason, type StockState } from "./stock";

/**
 * Lock order for anything that changes a size's stock (every writer, now and later):
 *   1. the product's row, FOR SHARE (so a type change, archive or SKU change can't slip in between a check and a write);
 *   2. then the InventoryItem rows, sorted by id (receiveStock sorts its lines; one item at a time elsewhere).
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
const receiveSchema = z.object({
  lines: z
    .array(z.object({ inventoryItemId: id, quantity }))
    .min(1, "Add at least one line.")
    .max(100, "A delivery can have up to 100 lines."),
  reference,
  note,
});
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

/** A delivery: every line is added in one transaction, or none is. */
export function receiveStock(actor: Actor, input: unknown): Promise<Result<{ lines: number }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", NO_PERMISSION);
    const d = parse(receiveSchema, input);
    // Same order every time, so two deliveries never wait on each other in a circle.
    const lines = [...d.lines].sort((a, b) => (a.inventoryItemId < b.inventoryItemId ? -1 : a.inventoryItemId > b.inventoryItemId ? 1 : 0));
    return prisma.$transaction(async (tx) => {
      for (const l of lines) {
        await adjustInTx(tx, actor, { inventoryItemId: l.inventoryItemId, reason: "received", quantity: l.quantity, note: d.note, reference: d.reference });
      }
      return { lines: lines.length };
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
  variantName: string;
  sku: string;
  priceCents: number;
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
  facets: { categories: { id: string; name: string }[]; products: { id: string; name: string }[] };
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

async function stockRows(query: StockQuery): Promise<StockList> {
  const cats = await categories();
  const text = query.q?.trim();
  // Active sizes of live products, and any archived size (or size of an archived product) that still has stock.
  const holdsStock: Prisma.InventoryItemWhereInput = { OR: [{ onHand: { gt: 0 } }, { reserved: { gt: 0 } }] };
  const variantWhere: Prisma.ProductVariantWhereInput = {
    inventoryItem: { isNot: null },
    product: {
      inventoryModel: "QUANTITY",
      ...(query.categoryIds?.length ? { categoryId: { in: cats.within(query.categoryIds) } } : {}),
      ...(query.productIds?.length ? { id: { in: query.productIds } } : {}),
    },
    AND: [
      {
        OR: [{ status: "ACTIVE", product: { status: { not: "ARCHIVED" } } }, { inventoryItem: holdsStock }],
      },
      ...(text
        ? [
            {
              OR: [
                { sku: { contains: text, mode: "insensitive" as const } },
                { name: { contains: text, mode: "insensitive" as const } },
                { product: { name: { contains: text, mode: "insensitive" as const } } },
              ],
            },
          ]
        : []),
    ],
  };
  const [variants, products] = await Promise.all([
    prisma.productVariant.findMany({
      where: variantWhere,
      select: {
        name: true,
        sku: true,
        priceCents: true,
        sortOrder: true,
        status: true,
        inventoryItem: { select: { id: true, onHand: true, reserved: true, lowStockThreshold: true } },
        product: { select: { id: true, name: true, status: true, isLivestock: true, categoryId: true } },
      },
    }),
    prisma.product.findMany({
      where: {
        inventoryModel: "QUANTITY",
        OR: [{ status: { not: "ARCHIVED" } }, { variants: { some: { inventoryItem: holdsStock } } }],
      },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const order = new Map(variants.map((v) => [v.inventoryItem!.id, v.sortOrder]));
  let rows: StockRow[] = variants.map((v) => {
    const i = v.inventoryItem!;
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
      variantName: v.name,
      sku: v.sku,
      priceCents: v.priceCents,
      onHand: i.onHand,
      reserved: i.reserved,
      available: availableOf(i),
      lowStockThreshold: i.lowStockThreshold,
      state: stockState(i),
      archived: v.status === "ARCHIVED" || v.product.status === "ARCHIVED",
    };
  });
  if (query.state?.length) rows = rows.filter((r) => query.state!.includes(r.state));
  if (query.published) rows = rows.filter((r) => !r.archived && r.productStatus === "PUBLISHED");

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
      order.get(a.inventoryItemId)! - order.get(b.inventoryItemId)! ||
      cmp(a.sku, b.sku),
  );

  return {
    rows,
    facets: { categories: cats.all.map((c) => ({ id: c.id, name: cats.path(c.id).join(" › ") })), products },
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
  facets: { products: { id: string; name: string }[]; users: { id: string; name: string }[] };
};

export function listMovements(actor: Actor, query: MovementQuery = {}, limit: number = MOVEMENT_PAGE_LIMIT): Promise<Result<MovementList>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", "You don't have permission to see stock.");
    const ref = query.reference?.trim();
    const where: Prisma.InventoryMovementWhereInput = {
      inventoryItemId: { not: null },
      ...(query.productIds?.length ? { inventoryItem: { variant: { productId: { in: query.productIds } } } } : {}),
      ...(query.types?.length ? { type: { in: query.types } } : {}),
      ...(query.userIds?.length ? { userId: { in: query.userIds } } : {}),
      ...(query.on ? { createdAt: { ...(query.on.from ? { gte: query.on.from } : {}), ...(query.on.to ? { lte: query.on.to } : {}) } } : {}),
      ...(ref ? { reference: { contains: ref, mode: "insensitive" } } : {}),
    };
    const [found, products, staff] = await Promise.all([
      prisma.inventoryMovement.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit + 1,
        include: { inventoryItem: { select: { variant: { select: { name: true, sku: true, product: { select: { id: true, name: true } } } } } } },
      }),
      prisma.product.findMany({ where: { inventoryModel: "QUANTITY" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
      prisma.user.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
    ]);
    const names = new Map(staff.map((u) => [u.id, u.name]));
    const rows: MovementRow[] = found.slice(0, limit).map((m) => ({
      id: m.id,
      at: m.createdAt,
      type: m.type,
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
    return { rows, truncated: found.length > limit, facets: { products, users: staff } };
  });
}

/** For the dashboard: how many sizes are low and out, and the five with the least available. */
export function lowStockSummary(actor: Actor): Promise<Result<{ low: number; out: number; items: { name: string; size: string; available: number }[] }>> {
  return run(async () => {
    await requireCan(actor, "inventory.adjust", "You don't have permission to see stock.");
    // Published products' active sizes only: a draft that was never stocked, or old stock, isn't a shortage.
    const { rows } = await stockRows({ published: true });
    const flagged = rows.filter((r) => r.state !== "ok").sort((a, b) => a.available - b.available || cmp(a.productName, b.productName));
    return {
      low: rows.filter((r) => r.state === "low").length,
      out: rows.filter((r) => r.state === "out").length,
      items: flagged.slice(0, 5).map((r) => ({ name: r.productName, size: r.variantName, available: r.available })),
    };
  });
}
