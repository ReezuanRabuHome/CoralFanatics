import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { Prisma, type ProductStatus } from "@/generated/prisma/client";
import type { Actor } from "@/modules/auth/session";
import { attachUploads, MAX_PHOTOS } from "@/modules/media/attach";
import { parse, refuse, Refusal, requireCan, run, type Result } from "@/modules/shared/service";
import { slugify } from "./categories";
import {
  audit,
  CHANGED,
  CORALS_ELSEWHERE,
  PRE_ORDER_LIVESTOCK,
  PRE_ORDER_UNIQUE,
  PRE_ORDER_WAIT,
  UNIQUE_ELSEWHERE,
  loadProductLocked,
  lockProduct,
  lockStockRows,
  NO_EDIT,
  removeSizes,
  stockHeld,
  TX,
  type Tx,
} from "./product-common";
import { HELD, NO_DELETE, productDeleteBlock, sizeDeleteBlock } from "./delete-rules";
import { deleteQuietly } from "@/modules/media/storage";
import { combineRows, rollUpStock, type StockState } from "@/modules/inventory/stock";
import { lockOpenOutlet } from "@/modules/outlets/service";
import type { ProductQuery, ProductSortKey, ProductType } from "./product-query";
import { applySpeciesDelete, requireCodedCategory, requireSameGroup, uniqueCategoryPath, sameJson, uniqueProductSlug, CARE_OPTIONS } from "./species";
import { suggestSku } from "./sku";

/**
 * Counted products (fish, invertebrates, equipment, additives): a product with sizes, and a stock count per size.
 * Corals are unique pieces and live in the livestock service. Every change is one transaction under the
 * product's row lock and writes one AuditLog row (entityType "product").
 */
export * from "./product-photos";

const SKU_USED = "That SKU is already used.";
const HISTORY_NOTE = "This size has history, so it is archived instead.";

// ── Input ──

const opt = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values).optional();
const careSchema = z.object({
  lighting: opt(CARE_OPTIONS.lighting),
  flow: opt(CARE_OPTIONS.flow),
  placement: opt(CARE_OPTIONS.placement),
  difficulty: opt(CARE_OPTIONS.difficulty),
  growth: opt(CARE_OPTIONS.growth),
  temperament: opt(CARE_OPTIONS.temperament),
  reefSafe: z.boolean().optional(),
});
const cents = z.number().int("Use a whole number of cents.").min(0, "Prices can't be negative.").max(100_000_000, "That price is too high.");
const count = (message: string) => z.number().int("Use a whole number.").min(0, message).max(1_000_000, "That number is too high.");

const variantSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1, "Name each size.").max(60, "Keep the size name short."),
  sku: z.string().trim().max(40, "Keep the SKU to 40 characters.").optional(),
  priceCents: cents,
  compareAtPriceCents: cents.nullable().optional(),
  lowStockThreshold: count("The low-stock number can't be negative."),
  openingStock: count("Stock can't be negative.").optional(),
  /** Where a new size's opening stock goes (outlets design). Left out: the first open outlet. */
  openingOutletId: z.string().min(1).max(40).optional(),
  archived: z.boolean().optional(),
});
export type VariantInput = z.input<typeof variantSchema>;
const variantsSchema = z.array(variantSchema).min(1, "Add at least one size.").max(20, "A product can have at most 20 sizes.");

const productFields = z.object({
  categoryId: z.string().min(1, "Choose a category."),
  name: z.string().trim().min(1, "Enter the product name.").max(100, "Use a shorter name."),
  brandId: z.string().min(1).nullable().optional(),
  isLivestock: z.boolean().optional(),
  maxPerOrder: z.number().int().min(1, "At least 1.").max(999).nullable().optional(),
  collectionOnly: z.boolean().default(false),
  /** Ordered in for each customer, never stocked (pre-order design, 29 Dec). Counted, non-livestock products only. */
  preOrder: z.boolean().default(false),
  preOrderWait: z.string().trim().max(60, "Keep the wait under 60 characters, e.g. usually 2–3 weeks.").default(""),
  careProfile: careSchema.nullable().optional(),
  description: z.string().max(5000, "Keep the description under 5000 characters.").default(""),
  highlights: z.array(z.string().trim().min(1).max(80)).max(6, "Up to 6 highlights.").default([]),
  specs: z
    .array(
      z.object({ label: z.string().trim().min(1, "Give each detail a label.").max(40), value: z.string().trim().min(1, "Give each detail a value.").max(120) }),
    )
    .max(20, "Up to 20 details.")
    .default([]),
  variants: variantsSchema,
});
const photoFields = {
  uploadIds: z
    .array(z.string().min(1))
    .max(MAX_PHOTOS, "A product can have at most 8 photos.")
    .refine((ids) => new Set(ids).size === ids.length, "Each photo can only be added once.")
    .default([]),
  representative: z.array(z.string().min(1)).default([]),
};
const createSchema = productFields.extend({ inventoryModel: z.literal("QUANTITY").default("QUANTITY"), ...photoFields });
const updateSchema = productFields.extend({ id: z.string().min(1), ...photoFields });
type Fields = z.infer<typeof productFields>;

// ── Shared checks ──

/** Throws unless the category exists and is not Corals (or below it). Returns the category's livestock default. */
async function checkCategory(tx: Tx, categoryId: string): Promise<boolean> {
  let cur = (await tx.category.findUnique({ where: { id: categoryId } })) ?? refuse("Choose a category.");
  const livestock = cur.isLivestock;
  while (cur.parentId) cur = (await tx.category.findUnique({ where: { id: cur.parentId } })) ?? refuse("Choose a category.");
  if (cur.slug === "corals") refuse(CORALS_ELSEWHERE);
  return livestock;
}

async function checkBrand(tx: Tx, brandId: string | null | undefined) {
  if (!brandId) return;
  // Held still until we're saved, so the brand can't be deleted between this check and the product's save.
  await tx.$queryRaw`SELECT id FROM "Brand" WHERE id = ${brandId} FOR SHARE`;
  if (!(await tx.brand.findUnique({ where: { id: brandId } }))) refuse("That brand no longer exists.");
}

function checkVariantNames(variants: { name: string }[]) {
  const names = variants.map((v) => v.name.toLowerCase());
  if (new Set(names).size !== names.length) refuse("Each size needs a different name.");
}

const normSku = (sku: string) => {
  const s = sku.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._-]*$/.test(s)) refuse("SKUs use letters, numbers, dashes and dots.");
  return s;
};

const isUniqueClash = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
/** A unique-constraint clash on a SKU or slug that a concurrent save won becomes a plain message. */
async function transact<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, TX);
  } catch (e) {
    if (isUniqueClash(e)) return refuse(SKU_USED);
    throw e;
  }
}

/** Care data belongs to livestock only: a product that isn't livestock keeps none. One rule for edits and bulk moves. */
const careFor = <T extends object>(care: T | null | undefined, livestock: boolean): T | null => (livestock && care && Object.keys(care).length ? care : null);
const careOf = (d: Fields, livestock: boolean) => careFor(d.careProfile, livestock);
const dataOf = (d: Fields, livestock: boolean) => ({
  name: d.name,
  categoryId: d.categoryId,
  brandId: d.brandId ?? null,
  isLivestock: livestock,
  maxPerOrder: d.maxPerOrder ?? null,
  collectionOnly: d.collectionOnly,
  // Livestock is never a pre-order; a product that becomes livestock stops being one (the database check agrees).
  preOrder: !livestock && d.preOrder,
  preOrderWait: !livestock && d.preOrder ? d.preOrderWait : null,
  careProfile: careOf(d, livestock),
  descriptionJson: d.description ? { text: d.description } : null,
  highlights: d.highlights,
  specs: d.specs,
});
type Data = ReturnType<typeof dataOf>;
/** Details are stored as {label, value}; the first seed stored [label, value] pairs. */
const readSpecs = (v: unknown): { label: string; value: string }[] =>
  (Array.isArray(v) ? v : []).map((x) =>
    Array.isArray(x) ? { label: String(x[0] ?? ""), value: String(x[1] ?? "") } : (x as { label: string; value: string }),
  );
const toJson = (v: unknown) => (v === null ? Prisma.DbNull : (v as Prisma.InputJsonValue));

async function takenSkus(tx: Tx): Promise<Set<string>> {
  return new Set((await tx.productVariant.findMany({ select: { sku: true } })).map((v) => v.sku));
}

/** The first open outlet in the shop's order: where a new size's stock row goes when none is chosen. */
async function firstOpenOutlet(tx: Tx): Promise<string> {
  const o = await tx.outlet.findFirst({ where: { active: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true } });
  return o?.id ?? refuse("There is no open outlet. Open one in Settings → Outlets first.");
}

/**
 * A new size: its stock row at the chosen outlet (opening stock, low-stock number) and, if there is opening stock, one
 * RECEIVED movement. The outlet must be open (FOR SHARE, so a close waits for us; a close never waits on a product, so
 * taking it after the product here can't form a cycle).
 */
async function createVariant(
  tx: Tx,
  actor: Actor,
  productId: string,
  productName: string,
  v: z.infer<typeof variantSchema>,
  sortOrder: number,
  taken: Set<string>,
  productArchived = false,
) {
  const stock = v.openingStock ?? 0;
  if (stock > 0 && productArchived) refuse("This product is archived. Restore it before adding stock.");
  if (stock > 0 && v.archived) refuse("An archived size can't start with stock.");
  const sku = v.sku ? normSku(v.sku) : suggestSku(productName, v.name, taken);
  if (taken.has(sku)) refuse(SKU_USED);
  taken.add(sku);
  const created = await tx.productVariant.create({
    data: {
      productId,
      name: v.name,
      sku,
      priceCents: v.priceCents,
      compareAtPriceCents: v.compareAtPriceCents ?? null,
      sortOrder,
      status: v.archived ? "ARCHIVED" : "ACTIVE",
    },
  });
  const outlet = await lockOpenOutlet(tx, v.openingOutletId ?? (await firstOpenOutlet(tx)));
  const item = await tx.inventoryItem.create({ data: { variantId: created.id, outletId: outlet.id, onHand: stock, lowStockThreshold: v.lowStockThreshold } });
  if (stock > 0) {
    await tx.inventoryMovement.create({
      data: {
        inventoryItemId: item.id,
        type: "RECEIVED",
        quantityDelta: stock,
        onHandAfter: stock,
        reason: "Opening stock",
        userId: actor.id,
      },
    });
  }
  return created;
}

// ── Create ──

/** Refuses a pre-order that can't be one: livestock, or no wait to show shoppers. */
function checkPreOrder(d: Fields, livestock: boolean) {
  if (!d.preOrder) return;
  if (livestock) refuse(PRE_ORDER_LIVESTOCK);
  if (!d.preOrderWait) refuse(PRE_ORDER_WAIT);
}

/** A new counted product as a draft, with its sizes and their opening stock. The caller has checked the category and brand. */
async function insertDraft(tx: Tx, actor: Actor, d: Fields, livestock: boolean, taken: Set<string>) {
  checkPreOrder(d, livestock);
  const fields = dataOf(d, livestock);
  const p = await tx.product.create({
    data: {
      ...fields,
      careProfile: toJson(fields.careProfile),
      descriptionJson: toJson(fields.descriptionJson),
      slug: await uniqueProductSlug(tx, slugify(d.name)),
      inventoryModel: "QUANTITY",
      status: "DRAFT",
    },
  });
  for (const [i, v] of d.variants.entries()) await createVariant(tx, actor, p.id, d.name, v, i, taken);
  return p;
}

export function createProduct(actor: Actor, input: unknown): Promise<Result<{ id: string }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(createSchema, input);
    checkVariantNames(d.variants);
    return transact(async (tx) => {
      const categoryLivestock = await checkCategory(tx, d.categoryId);
      await checkBrand(tx, d.brandId);
      const livestock = d.isLivestock ?? categoryLivestock;
      if (d.representative.length) {
        if (!livestock) refuse("Only livestock photos can be marked representative.");
        if (d.representative.some((r) => !d.uploadIds.includes(r))) refuse("Mark representative photos from the ones you're adding.");
      }
      const p = await insertDraft(tx, actor, d, livestock, await takenSkus(tx));
      await attachUploads(tx, actor, { productId: p.id }, d.uploadIds, 0, d.name, new Set(d.representative));
      await audit(tx, actor, "product.created", p.id, undefined, {
        name: d.name,
        categoryId: d.categoryId,
        sizes: d.variants.length,
        photos: d.uploadIds.length,
        openingStock: d.variants.reduce((n, v) => n + (v.openingStock ?? 0), 0),
      });
      return { id: p.id };
    });
  });
}

// ── Update ──

/** Clears the "representative photo" flag on a product's photos (it only means something for livestock). Returns how many were cleared. */
async function clearRepresentative(tx: Tx, productId: string): Promise<number> {
  const r = await tx.productImage.updateMany({ where: { productId, isRepresentative: true }, data: { isRepresentative: false } });
  return r.count;
}

/** How a size is used, at every outlet: history stops it being deleted (and, with movements or orders, its SKU changing). */
async function usage(tx: Tx | typeof prisma, variantId: string, onHand: number) {
  const movements = await tx.inventoryMovement.count({ where: { inventoryItem: { variantId } } });
  const reservations = await tx.stockReservation.count({ where: { inventoryItem: { variantId } } });
  const orders = await tx.orderItem.count({ where: { variantId } });
  const carts = await tx.cartItem.count({ where: { variantId } });
  return {
    orders,
    reservations,
    skuLocked: movements > 0 || orders > 0,
    hasHistory: movements > 0 || reservations > 0 || orders > 0 || carts > 0 || onHand > 0,
  };
}

type Change<T> = { from: T; to: T };
/** What changed on one size, for the audit row: the old and new price and SKU, so the Owner can see who changed a price from what to what. */
export type SizeChange = {
  size: string;
  name?: Change<string>;
  priceCents?: Change<number>;
  compareAtPriceCents?: Change<number | null>;
  sku?: Change<string>;
};
type VariantChanges = {
  added: string[];
  changed: string[];
  archived: string[];
  deleted: string[];
  notes: string[];
  priceChanged: boolean;
  changes: SizeChange[];
};

/** Brings the product's sizes in line with the list sent. Price changes are checked by the caller before anything is written. */
async function syncVariants(
  tx: Tx,
  actor: Actor,
  product: { id: string; name: string; firstPublishedAt: Date | null; status: string },
  input: z.infer<typeof variantSchema>[],
  dry: boolean,
) {
  const existing = (
    await tx.productVariant.findMany({
      where: { productId: product.id },
      include: { inventoryItems: { orderBy: { id: "asc" } } },
      orderBy: { sortOrder: "asc" },
    })
  ).map((v) => ({ ...v, stock: v.inventoryItems.length ? combineRows(v.inventoryItems) : null }));
  const byId = new Map(existing.map((v) => [v.id, v]));
  const ids = input.filter((v) => v.id).map((v) => v.id!);
  if (new Set(ids).size !== ids.length || ids.some((i) => !byId.has(i))) refuse(CHANGED);
  const out: VariantChanges = { added: [], changed: [], archived: [], deleted: [], notes: [], priceChanged: false, changes: [] };
  const taken = await takenSkus(tx);
  const kept: { v: z.infer<typeof variantSchema>; cur: (typeof existing)[number]; index: number }[] = [];
  for (const [index, v] of input.entries()) if (v.id) kept.push({ v, cur: byId.get(v.id)!, index });

  // Sizes left out of the list: archived if they have history, otherwise deleted.
  for (const cur of existing.filter((e) => !ids.includes(e.id))) {
    const u = await usage(tx, cur.id, cur.stock?.onHand ?? 0);
    if (u.hasHistory) {
      if (cur.status === "ARCHIVED") continue;
      out.archived.push(cur.name);
      out.notes.push(HISTORY_NOTE);
      if (!dry) await tx.productVariant.update({ where: { id: cur.id }, data: { status: "ARCHIVED" } });
    } else {
      out.deleted.push(cur.name);
      if (!dry) {
        await tx.inventoryItem.deleteMany({ where: { variantId: cur.id } });
        await tx.productVariant.delete({ where: { id: cur.id } });
      }
    }
  }

  for (const { v, cur, index } of kept) {
    const item = cur.stock;
    const status = v.archived ? "ARCHIVED" : "ACTIVE";
    // Unchanged means exactly as stored: seeded or older SKUs may not be upper case.
    const sku = v.sku && v.sku.trim() !== cur.sku ? normSku(v.sku) : cur.sku;
    const data = {
      ...(v.name !== cur.name ? { name: v.name } : {}),
      ...(sku !== cur.sku ? { sku } : {}),
      ...(v.priceCents !== cur.priceCents ? { priceCents: v.priceCents } : {}),
      ...((v.compareAtPriceCents ?? null) !== cur.compareAtPriceCents ? { compareAtPriceCents: v.compareAtPriceCents ?? null } : {}),
      ...(index !== cur.sortOrder ? { sortOrder: index } : {}),
      ...(status !== cur.status ? { status: status as "ACTIVE" | "ARCHIVED" } : {}),
    };
    const thresholdChanged = !item || item.lowStockThreshold !== v.lowStockThreshold;
    if (!Object.keys(data).length && !thresholdChanged) continue;
    if ("priceCents" in data || "compareAtPriceCents" in data) out.priceChanged = true;
    if (data.sku) {
      // Every stock writer updates this row, so holding it makes the movement count below final: a first movement can't land after the check.
      // Every outlet's row, ascending id.
      await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE "variantId" = ${cur.id} ORDER BY id FOR UPDATE`;
      const u = await usage(tx, cur.id, item?.onHand ?? 0);
      if (u.skuLocked) refuse("This SKU is in use and can't change.");
      if (taken.has(sku)) refuse(SKU_USED);
      taken.add(sku);
    }
    if (data.status === "ARCHIVED") out.archived.push(cur.name);
    else out.changed.push(cur.name);
    const detail: SizeChange = {
      size: v.name,
      ...(data.name ? { name: { from: cur.name, to: data.name } } : {}),
      ...(data.priceCents !== undefined ? { priceCents: { from: cur.priceCents, to: data.priceCents } } : {}),
      ...("compareAtPriceCents" in data ? { compareAtPriceCents: { from: cur.compareAtPriceCents, to: data.compareAtPriceCents ?? null } } : {}),
      ...(data.sku ? { sku: { from: cur.sku, to: data.sku } } : {}),
    };
    if (Object.keys(detail).length > 1) out.changes.push(detail);
    if (dry) continue;
    if (Object.keys(data).length) await tx.productVariant.update({ where: { id: cur.id }, data });
    if (thresholdChanged) {
      // The editor's low-stock number is each outlet's (the stock list can set one outlet's on its own).
      if (item) await tx.inventoryItem.updateMany({ where: { variantId: cur.id }, data: { lowStockThreshold: v.lowStockThreshold } });
      else {
        const outlet = await lockOpenOutlet(tx, v.openingOutletId ?? (await firstOpenOutlet(tx)));
        await tx.inventoryItem.create({ data: { variantId: cur.id, outletId: outlet.id, lowStockThreshold: v.lowStockThreshold } });
      }
    }
  }

  for (const [index, v] of input.entries()) {
    if (v.id) continue;
    out.added.push(v.name);
    if (!dry) await createVariant(tx, actor, product.id, product.name, v, index, taken, product.status === "ARCHIVED");
  }
  return out;
}

export function updateProduct(actor: Actor, input: unknown): Promise<Result<{ notes: string[] }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(updateSchema, input);
    checkVariantNames(d.variants);
    return transact(async (tx) => {
      const before = await loadProductLocked(tx, d.id);
      const categoryLivestock = await checkCategory(tx, d.categoryId);
      if (d.brandId !== before.brandId) await checkBrand(tx, d.brandId);
      const livestock = d.isLivestock ?? (d.categoryId !== before.categoryId ? categoryLivestock : before.isLivestock);
      if (d.representative.length) {
        if (!livestock) refuse("Only livestock photos can be marked representative.");
        if (d.representative.some((r) => !d.uploadIds.includes(r))) refuse("Mark representative photos from the ones you're adding.");
      }
      if (d.preOrder && before.inventoryModel === "SPECIMEN") refuse(PRE_ORDER_UNIQUE);
      checkPreOrder(d, livestock);
      const next = dataOf(d, livestock);
      const prev: Data = {
        name: before.name,
        categoryId: before.categoryId,
        brandId: before.brandId,
        isLivestock: before.isLivestock,
        maxPerOrder: before.maxPerOrder,
        collectionOnly: before.collectionOnly,
        preOrder: before.preOrder,
        preOrderWait: before.preOrderWait,
        careProfile: (before.careProfile ?? null) as Data["careProfile"],
        descriptionJson: (before.descriptionJson ?? null) as Data["descriptionJson"],
        highlights: before.highlights,
        specs: readSpecs(before.specs),
      };
      const changedKeys = (Object.keys(next) as (keyof Data)[]).filter((k) => !sameJson(prev[k], next[k]));

      // Find what would change first, so a price change can be refused before anything is written.
      const preview = await syncVariants(tx, actor, { ...before, name: d.name }, d.variants, true);
      // A new size carries a price too: once published, only someone who may change prices can add one.
      if ((preview.priceChanged || preview.added.length) && before.firstPublishedAt)
        await requireCan(actor, "catalog.price", "Ask the Owner to change prices.");
      const photosAdded = d.uploadIds.length;
      if (!changedKeys.length && !preview.added.length && !preview.changed.length && !preview.archived.length && !preview.deleted.length && !photosAdded) {
        return { notes: [] };
      }

      const result = await syncVariants(tx, actor, { ...before, name: d.name }, d.variants, false);
      if (before.status === "PUBLISHED" && !(await tx.productVariant.count({ where: { productId: before.id, status: "ACTIVE" } }))) {
        refuse("A published product needs at least one active size.");
      }
      if (changedKeys.length) {
        await tx.product.update({
          where: { id: before.id },
          data: {
            ...Object.fromEntries(changedKeys.map((k) => [k, k === "careProfile" || k === "descriptionJson" ? toJson(next[k]) : next[k]])),
          },
        });
      }
      // A product that is no longer livestock can't have representative photos.
      const unmarked = before.isLivestock && !livestock ? await clearRepresentative(tx, before.id) : 0;
      if (photosAdded) {
        const existingPhotos = await tx.productImage.count({ where: { productId: before.id } });
        await attachUploads(tx, actor, { productId: before.id }, d.uploadIds, existingPhotos, d.name, new Set(d.representative));
      }
      await audit(tx, actor, "product.updated", before.id, Object.fromEntries(changedKeys.map((k) => [k, prev[k]])), {
        ...Object.fromEntries(changedKeys.map((k) => [k, next[k]])),
        sizes: { added: result.added, changed: result.changed, archived: result.archived, deleted: result.deleted, changes: result.changes },
        ...(photosAdded ? { photosAdded } : {}),
        ...(unmarked ? { representativeCleared: unmarked } : {}),
      });
      return { notes: result.notes };
    });
  });
}

// ── The type (counted or unique) ──

const LOCKED = "This product has sales or stock, so its type is locked.";

export function setInventoryModel(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ id: z.string().min(1), model: z.enum(["QUANTITY", "SPECIMEN"]), variants: variantsSchema.optional() }), input);
    if (d.model === "QUANTITY" && d.variants) checkVariantNames(d.variants);
    return transact(async (tx) => {
      await lockProduct(tx, d.id);
      const p = (await tx.product.findUnique({ where: { id: d.id } })) ?? refuse("That product no longer exists.");
      if (p.inventoryModel === d.model) return {};
      if (d.model === "SPECIMEN") {
        if (!p.isLivestock) refuse("Only fish and inverts can be sold as unique pieces.");
        if (p.preOrder) refuse(PRE_ORDER_UNIQUE);
        await requireCodedCategory(tx, p.categoryId);
        if (p.status === "PUBLISHED") refuse("Unpublish this product before changing its type.");
        if (p.firstPublishedAt) await requireCan(actor, "catalog.publish", "You don't have permission to publish.");
      } else if (p.firstPublishedAt) {
        await requireCan(actor, "catalog.price", "Ask the Owner to change prices.");
      }
      const stock = await tx.inventoryItem.aggregate({ where: { variant: { productId: p.id } }, _sum: { onHand: true } });
      const locked =
        (await tx.orderItem.count({ where: { productId: p.id } })) > 0 ||
        (await tx.specimen.count({ where: { productId: p.id } })) > 0 ||
        (await tx.inventoryMovement.count({
          where: { type: { in: ["SALE_ONLINE", "SALE_IN_STORE"] }, inventoryItem: { variant: { productId: p.id } } },
        })) > 0 ||
        (stock._sum.onHand ?? 0) > 0;
      if (locked) refuse(LOCKED);
      if (d.model === "SPECIMEN") {
        await tx.productVariant.updateMany({ where: { productId: p.id }, data: { status: "ARCHIVED" } });
      } else {
        if (!d.variants?.length) refuse("Add at least one size.");
        await checkCategory(tx, p.categoryId);
        const taken = await takenSkus(tx);
        const start = await tx.productVariant.count({ where: { productId: p.id } });
        for (const [i, v] of d.variants!.entries()) {
          if (v.id) refuse(CHANGED);
          await createVariant(tx, actor, p.id, p.name, v, start + i, taken, p.status === "ARCHIVED");
        }
      }
      await tx.product.update({ where: { id: p.id }, data: { inventoryModel: d.model } });
      await audit(tx, actor, "product.type_changed", p.id, { inventoryModel: p.inventoryModel }, { inventoryModel: d.model });
      return {};
    });
  });
}

// ── Status ──

type Step = {
  action: string;
  perm: "catalog.publish" | "catalog.archive";
  denied: string;
  from: ProductStatus[];
  to: ProductStatus;
  wrong: Partial<Record<ProductStatus, string>>;
};
const PUBLISH_DENIED = "You don't have permission to publish.";
const ARCHIVE_DENIED = "You don't have permission to archive.";
const STEPS = {
  publish: {
    action: "product.published",
    perm: "catalog.publish",
    denied: PUBLISH_DENIED,
    from: ["DRAFT"],
    to: "PUBLISHED",
    wrong: { PUBLISHED: "This product is already published.", ARCHIVED: "Restore this product before publishing it." },
  },
  unpublish: {
    action: "product.unpublished",
    perm: "catalog.publish",
    denied: PUBLISH_DENIED,
    from: ["PUBLISHED"],
    to: "DRAFT",
    wrong: { DRAFT: "This product isn't published.", ARCHIVED: "This product is archived." },
  },
  archive: {
    action: "product.archived",
    perm: "catalog.archive",
    denied: ARCHIVE_DENIED,
    from: ["DRAFT", "PUBLISHED"],
    to: "ARCHIVED",
    wrong: { ARCHIVED: "This product is already archived." },
  },
  restore: {
    action: "product.restored",
    perm: "catalog.archive",
    denied: ARCHIVE_DENIED,
    from: ["ARCHIVED"],
    to: "DRAFT",
    wrong: { DRAFT: "This product isn't archived.", PUBLISHED: "This product isn't archived." },
  },
} satisfies Record<string, Step>;

const NO_PHOTO = "Add at least one photo before publishing.";
const NO_ACTIVE_SIZE = "Add at least one active size before publishing.";

/** One status step on one product, inside the caller's transaction. Refuses (throws) when the rules say no. */
async function applyStep(tx: Tx, actor: Actor, kind: keyof typeof STEPS, id: string, extra: object = {}): Promise<void> {
  const s: Step = STEPS[kind];
  const p = await loadProductLocked(tx, id);
  if (!s.from.includes(p.status)) refuse(s.wrong[p.status] ?? CHANGED);
  const now = new Date();
  if (kind === "publish") {
    if (!(await tx.productImage.count({ where: { productId: p.id } }))) refuse(NO_PHOTO);
    if (!(await tx.productVariant.count({ where: { productId: p.id, status: "ACTIVE" } }))) refuse(NO_ACTIVE_SIZE);
  }
  const r = await tx.product.updateMany({
    where: { id: p.id, status: p.status },
    data: {
      status: s.to,
      ...(kind === "publish" ? { publishedAt: p.publishedAt ?? now, firstPublishedAt: p.firstPublishedAt ?? now } : {}),
    },
  });
  if (r.count !== 1) refuse(CHANGED);
  await audit(tx, actor, s.action, p.id, { status: p.status }, { status: s.to, ...extra });
}

function step(kind: keyof typeof STEPS, actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, STEPS[kind].perm, STEPS[kind].denied);
    const d = parse(z.object({ id: z.string().min(1) }), input);
    await prisma.$transaction((tx) => applyStep(tx, actor, kind, d.id), TX);
    return {};
  });
}

export const publishProduct = (actor: Actor, input: unknown) => step("publish", actor, input);
export const unpublishProduct = (actor: Actor, input: unknown) => step("unpublish", actor, input);
export const archiveProduct = (actor: Actor, input: unknown) => step("archive", actor, input);
export const restoreProduct = (actor: Actor, input: unknown) => step("restore", actor, input);

// ── Delete (owner controls) ──

const PRODUCT_GONE = "That product no longer exists.";
const SIZE_GONE = "That size no longer exists.";

/** Each stock row of these sizes, by outlet name, for the delete's audit row. */
const stockOf = (variants: { sku: string; inventoryItems: { onHand: number; outlet: { name: string } }[] }[]) =>
  variants.flatMap((v) => v.inventoryItems.map((i) => ({ sku: v.sku, outlet: i.outlet.name, onHand: i.onHand })));
const withStock = { inventoryItems: { orderBy: { id: "asc" as const }, select: { onHand: true, outlet: { select: { name: true } } } } };

/**
 * Deletes a never-ordered, unheld counted product with its sizes, stock rows at every outlet, their history, cart lines
 * and photos, inside the caller's transaction. Returns the photo keys, for the caller to remove after the commit.
 * Locks (ADR 0006, catalogue edit): the product FOR UPDATE, then its stock rows FOR UPDATE ascending; counts are read
 * only after both, so a checkout or stock writer either waits for this delete or is seen by it.
 */
async function applyProductDelete(tx: Tx, actor: Actor, id: string, extra: object = {}): Promise<string[]> {
  await lockProduct(tx, id);
  const p = (await tx.product.findUnique({ where: { id } })) ?? refuse(PRODUCT_GONE);
  if (p.inventoryModel === "SPECIMEN") refuse(UNIQUE_ELSEWHERE);
  const itemIds = await lockStockRows(tx, { productId: id });
  const block = productDeleteBlock({ orderCount: await tx.orderItem.count({ where: { productId: id } }), held: await stockHeld(tx, itemIds) });
  if (block) refuse(block);
  const variants = await tx.productVariant.findMany({ where: { productId: id }, orderBy: { sortOrder: "asc" }, include: withStock });
  const images = await tx.productImage.findMany({ where: { productId: id }, select: { r2KeyBase: true } });
  const before = {
    name: p.name,
    slug: p.slug,
    status: p.status,
    categoryId: p.categoryId,
    brandId: p.brandId,
    skus: variants.map((v) => v.sku),
    stock: stockOf(variants),
    photos: images.length,
    ...extra,
  };
  await removeSizes(
    tx,
    variants.map((v) => v.id),
    itemIds,
  );
  await tx.productImage.deleteMany({ where: { productId: id } });
  await tx.product.delete({ where: { id } });
  await audit(tx, actor, "product.deleted", id, before, undefined);
  return images.map((i) => i.r2KeyBase);
}

/** One delete from the bulk bar: a counted product or an empty species, whichever it is under its lock. */
async function applyDelete(tx: Tx, actor: Actor, id: string, extra: object = {}): Promise<string[]> {
  await lockProduct(tx, id);
  const p = (await tx.product.findUnique({ where: { id }, select: { inventoryModel: true } })) ?? refuse(PRODUCT_GONE);
  return p.inventoryModel === "SPECIMEN" ? applySpeciesDelete(tx, actor, id, extra) : applyProductDelete(tx, actor, id, extra);
}

/** Removes photo files after the commit: a storage failure is logged and leaves orphan files, never a failed delete. */
async function removeFiles(keys: string[]) {
  for (const key of keys) await deleteQuietly(key);
}

export function deleteProduct(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.delete", NO_DELETE);
    const { id } = parse(z.object({ id: z.string().min(1) }), input);
    await removeFiles(await prisma.$transaction((tx) => applyProductDelete(tx, actor, id), TX));
    return {};
  });
}

/** Deletes one never-ordered, unheld size with its stock rows, their history and cart lines. A product keeps at least one size. */
export function deleteProductSize(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.delete", NO_DELETE);
    const d = parse(z.object({ productId: z.string().min(1), variantId: z.string().min(1) }), input);
    await prisma.$transaction(async (tx) => {
      const p = await loadProductLocked(tx, d.productId);
      const v = (await tx.productVariant.findFirst({ where: { id: d.variantId, productId: p.id } })) ?? refuse(SIZE_GONE);
      const itemIds = await lockStockRows(tx, { variantId: v.id });
      const block = sizeDeleteBlock({
        orderCount: await tx.orderItem.count({ where: { variantId: v.id } }),
        held: await stockHeld(tx, itemIds),
        lastSize: (await tx.productVariant.count({ where: { productId: p.id } })) === 1,
      });
      if (block) refuse(block);
      const stock = (await tx.inventoryItem.findMany({ where: { id: { in: itemIds } }, orderBy: { id: "asc" }, select: withStock.inventoryItems.select })).map(
        (i) => ({ outlet: i.outlet.name, onHand: i.onHand }),
      );
      await removeSizes(tx, [v.id], itemIds);
      if (p.status === "PUBLISHED" && !(await tx.productVariant.count({ where: { productId: p.id, status: "ACTIVE" } }))) {
        refuse("A published product needs at least one active size.");
      }
      await audit(tx, actor, "product.size_deleted", p.id, { size: v.name, sku: v.sku, priceCents: v.priceCents, stock }, undefined);
    }, TX);
    return {};
  });
}

// ── Reading ──

export function getProduct(actor: Actor, id: string) {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const p =
      (await prisma.product.findUnique({
        where: { id },
        include: {
          category: { select: { name: true } },
          brand: { select: { name: true } },
          variants: {
            orderBy: { sortOrder: "asc" },
            include: { inventoryItems: { include: { outlet: { select: { id: true, name: true, active: true, sortOrder: true } } } } },
          },
          images: { orderBy: { sortOrder: "asc" } },
        },
      })) ?? refuse("That product no longer exists.");
    if (p.inventoryModel === "SPECIMEN") refuse(UNIQUE_ELSEWHERE);
    // The delete blocks are a preview, read without locks: the delete re-checks under its locks.
    const usages = new Map(await Promise.all(p.variants.map(async (v) => [v.id, await usage(prisma, v.id, combineRows(v.inventoryItems).onHand)] as const)));
    const heldSize = (v: (typeof p.variants)[number]) => v.inventoryItems.some((i) => i.reserved > 0) || usages.get(v.id)!.reservations > 0;
    const deleteBlock = productDeleteBlock({ orderCount: await prisma.orderItem.count({ where: { productId: id } }), held: p.variants.some(heldSize) });
    const rows = await prisma.auditLog.findMany({
      where: { entityType: "product", entityId: id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 100,
    });
    const userIds = [...new Set(rows.map((r) => r.actorUserId).filter((u): u is string => !!u))];
    const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
    return {
      product: {
        id: p.id,
        name: p.name,
        slug: p.slug,
        status: p.status,
        categoryId: p.categoryId,
        categoryName: p.category.name,
        brandId: p.brandId,
        brandName: p.brand?.name ?? null,
        isLivestock: p.isLivestock,
        inventoryModel: p.inventoryModel,
        maxPerOrder: p.maxPerOrder,
        collectionOnly: p.collectionOnly,
        preOrder: p.preOrder,
        preOrderWait: p.preOrderWait,
        careProfile: (p.careProfile ?? null) as Data["careProfile"],
        description: ((p.descriptionJson as { text?: string } | null)?.text ?? "") as string,
        highlights: p.highlights,
        specs: readSpecs(p.specs),
        publishedAt: p.publishedAt,
        firstPublishedAt: p.firstPublishedAt,
        updatedAt: p.updatedAt,
        /** Why it can't be deleted (ordered, held), or null. */
        deleteBlock,
      },
      variants: await Promise.all(
        p.variants.map(async (v) => {
          const all = combineRows(v.inventoryItems);
          const { onHand, reserved } = all;
          const u = usages.get(v.id)!;
          return {
            id: v.id,
            name: v.name,
            sku: v.sku,
            priceCents: v.priceCents,
            compareAtPriceCents: v.compareAtPriceCents,
            lowStockThreshold: all.lowStockThreshold,
            archived: v.status === "ARCHIVED",
            onHand,
            reserved,
            available: onHand - reserved,
            /** Each outlet's row: the product shows the total, and each outlet's stock below it. */
            outlets: v.inventoryItems
              .sort((a, b) => Number(b.outlet.active) - Number(a.outlet.active) || a.outlet.sortOrder - b.outlet.sortOrder)
              .map((i) => ({
                inventoryItemId: i.id,
                outletId: i.outlet.id,
                outletName: i.outlet.name,
                outletActive: i.outlet.active,
                onHand: i.onHand,
                reserved: i.reserved,
                available: i.onHand - i.reserved,
                lowStockThreshold: i.lowStockThreshold,
              })),
            /** False once stock, an order or a cart has touched the size: it is then archived instead of removed. */
            hasHistory: u.hasHistory,
            /** True once a movement or order uses the SKU: it can't change. */
            skuLocked: u.skuLocked,
            /** Why this size can't be deleted (ordered, held, the last one), or null. */
            deleteBlock: sizeDeleteBlock({ orderCount: u.orders, held: heldSize(v), lastSize: p.variants.length === 1 }),
          };
        }),
      ),
      photos: p.images.map((i) => ({
        id: i.id,
        r2KeyBase: i.r2KeyBase,
        width: i.width,
        height: i.height,
        altText: i.altText,
        sortOrder: i.sortOrder,
        isPrimary: i.isPrimary,
        isRepresentative: i.isRepresentative,
      })),
      history: rows.map((r) => ({
        id: r.id,
        action: r.action,
        at: r.createdAt,
        actorName: users.find((u) => u.id === r.actorUserId)?.name ?? null,
        before: r.before,
        after: r.after,
      })),
    };
  });
}

// ── The list ──

export type ProductListItem = {
  id: string;
  name: string;
  status: ProductStatus;
  type: ProductType;
  categoryId: string;
  /** The top category, e.g. "Fish". */
  topCategory: string;
  /** The path below the top category, e.g. "Tangs", or null. */
  subCategory: string | null;
  brandId: string | null;
  brandName: string | null;
  /** Counted: the cheapest and dearest active size. Unique: the pieces on sale. Null when there is none. */
  lowestPriceCents: number | null;
  highestPriceCents: number | null;
  /** Active sizes (counted) or pieces on sale (unique). */
  sizes: number;
  /** Counted only: archived sizes that still have stock. The columns here count active sizes (what is on sale). */
  archivedWithStock: number;
  /** Counted only (null for unique products, whose pieces are on the Livestock page). */
  available: number | null;
  reserved: number | null;
  onHand: number | null;
  stock: StockState | null;
  photos: number;
  primaryImageKey: string | null;
  updatedAt: Date;
};
export type ProductCategoryOption = { id: string; name: string; depth: 1 | 2 | 3; parentId: string | null; isLivestock: boolean; inCorals: boolean };
export type ProductList = {
  products: ProductListItem[];
  counts: Record<ProductStatus, number>;
  facets: { categories: ProductCategoryOption[]; brands: { id: string; name: string }[] };
};

type Tree = { options: ProductCategoryOption[]; path: Map<string, string[]>; withDescendants: (ids: string[]) => string[] };

/** The whole category tree, in tree order (up to 3 levels), with each category's path. */
async function categoryTree(): Promise<Tree> {
  const all = await prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  const options: ProductCategoryOption[] = [];
  const path = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const c of all) if (c.parentId) children.set(c.parentId, [...(children.get(c.parentId) ?? []), c.id]);
  const walk = (parentId: string | null, depth: number, trail: string[], inCorals: boolean) => {
    for (const c of all.filter((k) => k.parentId === parentId)) {
      const here = [...trail, c.name];
      const corals = inCorals || (c.parentId === null && c.slug === "corals");
      options.push({ id: c.id, name: c.name, depth: depth as 1 | 2 | 3, parentId: c.parentId, isLivestock: c.isLivestock, inCorals: corals });
      path.set(c.id, here);
      if (depth < 3) walk(c.id, depth + 1, here, corals);
    }
  };
  walk(null, 1, [], false);
  const withDescendants = (ids: string[]) => {
    const out = new Set(ids);
    const queue = [...ids];
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      for (const k of children.get(id) ?? []) {
        if (out.has(k)) continue;
        out.add(k);
        queue.push(k);
      }
    }
    return [...out];
  };
  return { options, path, withDescendants };
}

const STATUS_ORDER: Record<ProductStatus, number> = { DRAFT: 0, PUBLISHED: 1, ARCHIVED: 2 };
const between = <T>(r: { from?: T; to?: T } | undefined) =>
  r ? { ...(r.from !== undefined ? { gte: r.from } : {}), ...(r.to !== undefined ? { lte: r.to } : {}) } : undefined;

/**
 * The products list: every product (counted and unique) matching the query. The database narrows by search,
 * category, type, brand, photos and updated; price and stock are worked out here from each product's active
 * sizes (one stock rule, in modules/inventory/stock.ts). Tab counts ignore the status filter itself.
 */
export function listProducts(actor: Actor, query: Omit<ProductQuery, "view"> & { view?: ProductQuery["view"] } = {}): Promise<Result<ProductList>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const tree = await categoryTree();
    const and: Prisma.ProductWhereInput[] = [];
    const text = query.q?.trim();
    if (text) {
      and.push({
        OR: [
          { name: { contains: text, mode: "insensitive" } },
          { scientificName: { contains: text, mode: "insensitive" } },
          { brand: { name: { contains: text, mode: "insensitive" } } },
          { variants: { some: { sku: { contains: text, mode: "insensitive" } } } },
        ],
      });
    }
    if (query.categoryIds?.length) and.push({ categoryId: { in: tree.withDescendants(query.categoryIds) } });
    if (query.types?.length) and.push({ inventoryModel: { in: query.types } });
    if (query.brandIds?.length) and.push({ brandId: { in: query.brandIds } });
    if (query.photos) and.push({ inventoryModel: "QUANTITY", images: { none: {} } });
    if (query.updated) and.push({ updatedAt: between(query.updated) });
    // Stock filters are about counted products only.
    if (query.stock?.length) and.push({ inventoryModel: "QUANTITY" });

    const [found, pieces, brands] = await Promise.all([
      prisma.product.findMany({
        where: and.length ? { AND: and } : {},
        select: {
          id: true,
          name: true,
          status: true,
          inventoryModel: true,
          categoryId: true,
          brandId: true,
          updatedAt: true,
          brand: { select: { name: true } },
          images: { orderBy: { sortOrder: "asc" }, select: { r2KeyBase: true, isPrimary: true } },
          variants: {
            select: { status: true, priceCents: true, inventoryItems: { select: { onHand: true, reserved: true, lowStockThreshold: true } } },
          },
        },
      }),
      prisma.specimen.groupBy({
        by: ["productId"],
        where: { status: { in: ["AVAILABLE", "RESERVED"] } },
        _min: { priceCents: true },
        _max: { priceCents: true },
        _count: true,
      }),
      prisma.brand.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ]);
    const onSale = new Map(pieces.map((g) => [g.productId, g]));

    const items: ProductListItem[] = found.map((p) => {
      const path = tree.path.get(p.categoryId) ?? [];
      const unique = p.inventoryModel === "SPECIMEN";
      const active = p.variants.filter((v) => v.status === "ACTIVE");
      const archivedWithStock = unique
        ? 0
        : p.variants.filter((v) => v.status === "ARCHIVED" && v.inventoryItems.some((i) => i.onHand > 0 || i.reserved > 0)).length;
      const prices = active.map((v) => v.priceCents);
      const roll = unique ? null : rollUpStock(active.map((v) => combineRows(v.inventoryItems)));
      const mine = onSale.get(p.id);
      return {
        id: p.id,
        name: p.name,
        status: p.status,
        type: p.inventoryModel,
        categoryId: p.categoryId,
        topCategory: path[0] ?? "",
        subCategory: path.length > 1 ? path.slice(1).join(" › ") : null,
        brandId: p.brandId,
        brandName: p.brand?.name ?? null,
        lowestPriceCents: unique ? (mine?._min.priceCents ?? null) : prices.length ? Math.min(...prices) : null,
        highestPriceCents: unique ? (mine?._max.priceCents ?? null) : prices.length ? Math.max(...prices) : null,
        sizes: unique ? (mine?._count ?? 0) : active.length,
        archivedWithStock,
        available: roll?.available ?? null,
        reserved: roll?.reserved ?? null,
        onHand: roll?.onHand ?? null,
        stock: roll?.state ?? null,
        photos: p.images.length,
        primaryImageKey: (p.images.find((i) => i.isPrimary) ?? p.images[0])?.r2KeyBase ?? null,
        updatedAt: p.updatedAt,
      };
    });

    const rest = items.filter((p) => {
      if (query.price) {
        const low = p.lowestPriceCents;
        if (low === null) return false;
        if (query.price.from !== undefined && low < query.price.from) return false;
        if (query.price.to !== undefined && low > query.price.to) return false;
      }
      if (query.stock?.length && !(p.stock && (query.stock as string[]).includes(p.stock))) return false;
      return true;
    });
    const counts: Record<ProductStatus, number> = { DRAFT: 0, PUBLISHED: 0, ARCHIVED: 0 };
    for (const p of rest) counts[p.status]++;
    const shown = query.status?.length ? rest.filter((p) => query.status!.includes(p.status)) : rest;

    const place = new Map(tree.options.map((c, i) => [c.id, i]));
    const sign = query.sort?.dir === "desc" ? -1 : 1;
    // Rows without a value (no price, no stock figure) come last whichever way the column is sorted.
    const num = (a: number | null, b: number | null): number | null => (a === null || b === null ? (a === b ? 0 : a === null ? 1 : -1) : null);
    const by: Record<ProductSortKey, (a: ProductListItem, b: ProductListItem) => number> = {
      name: (a, b) => sign * a.name.localeCompare(b.name),
      category: (a, b) => sign * ((place.get(a.categoryId) ?? 1e9) - (place.get(b.categoryId) ?? 1e9)),
      type: (a, b) => sign * a.type.localeCompare(b.type),
      price: (a, b) => num(a.lowestPriceCents, b.lowestPriceCents) ?? sign * (a.lowestPriceCents! - b.lowestPriceCents!),
      stock: (a, b) => num(a.available, b.available) ?? sign * (a.available! - b.available!),
      status: (a, b) => sign * (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]),
      updated: (a, b) => sign * (a.updatedAt.getTime() - b.updatedAt.getTime()),
    };
    const key = query.sort?.key;
    shown.sort((a, b) => (key ? by[key](a, b) : b.updatedAt.getTime() - a.updatedAt.getTime()) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));

    return { products: shown, counts, facets: { categories: tree.options, brands } };
  });
}

// ── Bulk actions ──

const BULK_ACTIONS = ["publish", "unpublish", "archive", "restore", "move", "delete"] as const;
const bulkSchema = z.object({
  ids: z.array(z.string().min(1)).min(1, "Choose at least one product.").max(200, "Choose up to 200 products at a time."),
  action: z.enum(BULK_ACTIONS),
  categoryId: z.string().min(1).optional(),
});
export type BulkProductsResult = { changed: string[]; skipped: { id: string; name: string; reason: string }[] };

const ALREADY_THERE = "Already in that category";
const UNIQUE_CATEGORY_MOVE_OUT = "Unique livestock moves between the coral, fish and invertebrate categories only.";
const UNIQUE_MOVE = "Unique products can't move to a non-livestock category";
/** The short words the bulk summary uses for the reasons the single-product rules give. */
const SHORT_REASON: Record<string, string> = {
  [NO_PHOTO]: "No photo",
  [NO_ACTIVE_SIZE]: "No active size",
  [STEPS.publish.wrong.PUBLISHED!]: "Already published",
  [STEPS.publish.wrong.ARCHIVED!]: "Archived",
  [STEPS.unpublish.wrong.ARCHIVED!]: "Archived",
  [HELD]: "Held in a checkout",
};
/** The short words for a refusal; the delete messages that carry a count are matched by their words around it. */
function shortReason(message: string): string {
  if (SHORT_REASON[message]) return SHORT_REASON[message];
  if (message.startsWith("In ") && message.endsWith("can only be archived.")) return "In orders";
  if (message.startsWith("Delete or move its ")) return "Has corals";
  return message;
}

/** Moves one product to another category, inside the caller's transaction. Counted products keep the single-product rule (never into Corals). */
async function applyMove(tx: Tx, actor: Actor, id: string, categoryId: string): Promise<void> {
  await lockProduct(tx, id);
  const p = (await tx.product.findUnique({ where: { id } })) ?? refuse("That product no longer exists.");
  if (p.categoryId === categoryId) refuse(ALREADY_THERE);
  let isLivestock: boolean;
  if (p.inventoryModel === "SPECIMEN") {
    const target = (await tx.category.findUnique({ where: { id: categoryId } })) ?? refuse("Choose a category.");
    if (!target.isLivestock) refuse(UNIQUE_MOVE);
    // A unique species stays among the coral, fish and invertebrate categories (that is where its ID codes come from).
    if (!(await uniqueCategoryPath(tx, categoryId))) refuse(UNIQUE_CATEGORY_MOVE_OUT);
    await requireSameGroup(tx, p.categoryId, categoryId);
    await requireCodedCategory(tx, categoryId);
    isLivestock = p.isLivestock;
  } else {
    isLivestock = await checkCategory(tx, categoryId);
  }
  // The same consequences as editing the category: livestock follows the category, care data goes with it.
  const care = careFor(p.careProfile as object | null, isLivestock);
  const r = await tx.product.updateMany({
    where: { id: p.id, categoryId: p.categoryId },
    data: {
      categoryId,
      isLivestock,
      ...(care === null && p.careProfile !== null ? { careProfile: Prisma.DbNull } : {}),
      // Moved among livestock, a pre-order stops being one: livestock is never ordered in (pre-order design).
      ...(isLivestock && p.preOrder ? { preOrder: false, preOrderWait: null } : {}),
    },
  });
  if (r.count !== 1) refuse(CHANGED);
  const unmarked = p.isLivestock && !isLivestock ? await clearRepresentative(tx, p.id) : 0;
  await audit(
    tx,
    actor,
    "product.moved",
    p.id,
    { categoryId: p.categoryId, isLivestock: p.isLivestock },
    {
      categoryId,
      isLivestock,
      ...(care === null && p.careProfile !== null ? { careProfile: null } : {}),
      ...(unmarked ? { representativeCleared: unmarked } : {}),
      ...(isLivestock && p.preOrder ? { preOrder: false } : {}),
      bulk: true,
    },
  );
}

/**
 * One action on up to 200 products. The action's permission is checked first, for the whole selection; then each
 * product changes (in its own transaction, with one audit row) or is skipped with a reason, so one failure never
 * undoes the others. Uses the same rules as the single-product actions.
 */
export function bulkProducts(actor: Actor, input: unknown): Promise<Result<BulkProductsResult>> {
  return run(async () => {
    const d = parse(bulkSchema, input);
    const action = d.action;
    if (action === "move") await requireCan(actor, "catalog.edit", NO_EDIT);
    else if (action === "delete") await requireCan(actor, "catalog.delete", NO_DELETE);
    else await requireCan(actor, STEPS[action].perm, STEPS[action].denied);
    if (d.action === "move" && !d.categoryId) refuse("Choose a category.");
    const ids = [...new Set(d.ids)];
    const names = new Map((await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    const result: BulkProductsResult = { changed: [], skipped: [] };
    for (const id of ids) {
      try {
        if (action === "delete") {
          await removeFiles(await prisma.$transaction((tx) => applyDelete(tx, actor, id, { bulk: true }), TX));
        } else {
          await prisma.$transaction(
            (tx) => (action === "move" ? applyMove(tx, actor, id, d.categoryId!) : applyStep(tx, actor, action, id, { bulk: true })),
            TX,
          );
        }
        result.changed.push(id);
      } catch (e) {
        const name = names.get(id) ?? "(removed)";
        if (e instanceof Refusal) {
          result.skipped.push({ id, name, reason: shortReason(e.message) });
        } else {
          // Not a rule: report this product as not changed and carry on with the rest.
          console.error("bulkProducts: unexpected error", id, e);
          result.skipped.push({ id, name, reason: "Couldn't change it. Try again." });
        }
      }
    }
    return result;
  });
}
