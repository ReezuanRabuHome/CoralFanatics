import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { Prisma, type ProductStatus } from "@/generated/prisma/client";
import type { Actor } from "@/modules/auth/session";
import { attachUploads, MAX_PHOTOS } from "@/modules/media/attach";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { slugify } from "./categories";
import { audit, CHANGED, CORALS_ELSEWHERE, loadProductLocked, lockProduct, NO_EDIT, TX, type Tx } from "./product-common";
import { sameJson, uniqueProductSlug, CARE_OPTIONS } from "./species";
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

const careOf = (d: Fields, livestock: boolean) => (livestock && d.careProfile && Object.keys(d.careProfile).length ? d.careProfile : null);
const dataOf = (d: Fields, livestock: boolean) => ({
  name: d.name,
  categoryId: d.categoryId,
  brandId: d.brandId ?? null,
  isLivestock: livestock,
  maxPerOrder: d.maxPerOrder ?? null,
  collectionOnly: d.collectionOnly,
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

/** A new size: its inventory item (opening stock, low-stock number) and, if there is opening stock, one RECEIVED movement. */
async function createVariant(
  tx: Tx,
  actor: Actor,
  productId: string,
  productName: string,
  v: z.infer<typeof variantSchema>,
  sortOrder: number,
  taken: Set<string>,
) {
  const sku = v.sku ? normSku(v.sku) : suggestSku(productName, v.name, taken);
  if (taken.has(sku)) refuse(SKU_USED);
  taken.add(sku);
  const stock = v.openingStock ?? 0;
  const created = await tx.productVariant.create({
    data: {
      productId,
      name: v.name,
      sku,
      priceCents: v.priceCents,
      compareAtPriceCents: v.compareAtPriceCents ?? null,
      sortOrder,
      status: v.archived ? "ARCHIVED" : "ACTIVE",
      inventoryItem: { create: { onHand: stock, lowStockThreshold: v.lowStockThreshold } },
    },
    include: { inventoryItem: true },
  });
  if (stock > 0) {
    await tx.inventoryMovement.create({
      data: {
        inventoryItemId: created.inventoryItem!.id,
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
      const taken = await takenSkus(tx);
      for (const [i, v] of d.variants.entries()) await createVariant(tx, actor, p.id, d.name, v, i, taken);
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

/** How a size is used: history stops it being deleted (and, with movements or orders, its SKU changing). */
async function usage(tx: Tx | typeof prisma, variantId: string, itemId: string | undefined, onHand: number) {
  const movements = itemId ? await tx.inventoryMovement.count({ where: { inventoryItemId: itemId } }) : 0;
  const reservations = itemId ? await tx.stockReservation.count({ where: { inventoryItemId: itemId } }) : 0;
  const orders = await tx.orderItem.count({ where: { variantId } });
  const carts = await tx.cartItem.count({ where: { variantId } });
  return { skuLocked: movements > 0 || orders > 0, hasHistory: movements > 0 || reservations > 0 || orders > 0 || carts > 0 || onHand > 0 };
}

type VariantChanges = { added: string[]; changed: string[]; archived: string[]; deleted: string[]; notes: string[]; priceChanged: boolean };

/** Brings the product's sizes in line with the list sent. Price changes are checked by the caller before anything is written. */
async function syncVariants(
  tx: Tx,
  actor: Actor,
  product: { id: string; name: string; firstPublishedAt: Date | null },
  input: z.infer<typeof variantSchema>[],
  dry: boolean,
) {
  const existing = await tx.productVariant.findMany({ where: { productId: product.id }, include: { inventoryItem: true }, orderBy: { sortOrder: "asc" } });
  const byId = new Map(existing.map((v) => [v.id, v]));
  const ids = input.filter((v) => v.id).map((v) => v.id!);
  if (new Set(ids).size !== ids.length || ids.some((i) => !byId.has(i))) refuse(CHANGED);
  const out: VariantChanges = { added: [], changed: [], archived: [], deleted: [], notes: [], priceChanged: false };
  const taken = await takenSkus(tx);
  const kept: { v: z.infer<typeof variantSchema>; cur: (typeof existing)[number]; index: number }[] = [];
  for (const [index, v] of input.entries()) if (v.id) kept.push({ v, cur: byId.get(v.id)!, index });

  // Sizes left out of the list: archived if they have history, otherwise deleted.
  for (const cur of existing.filter((e) => !ids.includes(e.id))) {
    const u = await usage(tx, cur.id, cur.inventoryItem?.id, cur.inventoryItem?.onHand ?? 0);
    if (u.hasHistory) {
      if (cur.status === "ARCHIVED") continue;
      out.archived.push(cur.name);
      out.notes.push(HISTORY_NOTE);
      if (!dry) await tx.productVariant.update({ where: { id: cur.id }, data: { status: "ARCHIVED" } });
    } else {
      out.deleted.push(cur.name);
      if (!dry) {
        if (cur.inventoryItem) await tx.inventoryItem.delete({ where: { id: cur.inventoryItem.id } });
        await tx.productVariant.delete({ where: { id: cur.id } });
      }
    }
  }

  for (const { v, cur, index } of kept) {
    const item = cur.inventoryItem;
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
      const u = await usage(tx, cur.id, item?.id, item?.onHand ?? 0);
      if (u.skuLocked) refuse("This SKU is in use and can't change.");
      if (taken.has(sku)) refuse(SKU_USED);
      taken.add(sku);
    }
    if (data.status === "ARCHIVED") out.archived.push(cur.name);
    else out.changed.push(cur.name);
    if (dry) continue;
    if (Object.keys(data).length) await tx.productVariant.update({ where: { id: cur.id }, data });
    if (thresholdChanged) {
      if (item) await tx.inventoryItem.update({ where: { id: item.id }, data: { lowStockThreshold: v.lowStockThreshold } });
      else await tx.inventoryItem.create({ data: { variantId: cur.id, lowStockThreshold: v.lowStockThreshold } });
    }
  }

  for (const [index, v] of input.entries()) {
    if (v.id) continue;
    out.added.push(v.name);
    if (!dry) await createVariant(tx, actor, product.id, product.name, v, index, taken);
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
      const next = dataOf(d, livestock);
      const prev: Data = {
        name: before.name,
        categoryId: before.categoryId,
        brandId: before.brandId,
        isLivestock: before.isLivestock,
        maxPerOrder: before.maxPerOrder,
        collectionOnly: before.collectionOnly,
        careProfile: (before.careProfile ?? null) as Data["careProfile"],
        descriptionJson: (before.descriptionJson ?? null) as Data["descriptionJson"],
        highlights: before.highlights,
        specs: readSpecs(before.specs),
      };
      const changedKeys = (Object.keys(next) as (keyof Data)[]).filter((k) => !sameJson(prev[k], next[k]));

      // Find what would change first, so a price change can be refused before anything is written.
      const preview = await syncVariants(tx, actor, before, d.variants, true);
      // A new size carries a price too: once published, only someone who may change prices can add one.
      if ((preview.priceChanged || preview.added.length) && before.firstPublishedAt)
        await requireCan(actor, "catalog.price", "Ask the Owner to change prices.");
      const photosAdded = d.uploadIds.length;
      if (!changedKeys.length && !preview.added.length && !preview.changed.length && !preview.archived.length && !preview.deleted.length && !photosAdded) {
        return { notes: [] };
      }

      const result = await syncVariants(tx, actor, before, d.variants, false);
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
      if (photosAdded) {
        const existingPhotos = await tx.productImage.count({ where: { productId: before.id } });
        await attachUploads(tx, actor, { productId: before.id }, d.uploadIds, existingPhotos, d.name, new Set(d.representative));
      }
      await audit(tx, actor, "product.updated", before.id, Object.fromEntries(changedKeys.map((k) => [k, prev[k]])), {
        ...Object.fromEntries(changedKeys.map((k) => [k, next[k]])),
        sizes: { added: result.added, changed: result.changed, archived: result.archived, deleted: result.deleted },
        ...(photosAdded ? { photosAdded } : {}),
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
        // TODO(Task 9): also check the coded category once unique fish and inverts exist.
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
          await createVariant(tx, actor, p.id, p.name, v, start + i, taken);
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

function step(kind: keyof typeof STEPS, actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const s: Step = STEPS[kind];
    await requireCan(actor, s.perm, s.denied);
    const d = parse(z.object({ id: z.string().min(1) }), input);
    return prisma.$transaction(async (tx) => {
      const p = await loadProductLocked(tx, d.id);
      if (!s.from.includes(p.status)) refuse(s.wrong[p.status] ?? CHANGED);
      const now = new Date();
      if (kind === "publish") {
        if (!(await tx.productImage.count({ where: { productId: p.id } }))) refuse("Add at least one photo before publishing.");
        if (!(await tx.productVariant.count({ where: { productId: p.id, status: "ACTIVE" } }))) refuse("Add at least one active size before publishing.");
      }
      const r = await tx.product.updateMany({
        where: { id: p.id, status: p.status },
        data: {
          status: s.to,
          ...(kind === "publish" ? { publishedAt: p.publishedAt ?? now, firstPublishedAt: p.firstPublishedAt ?? now } : {}),
        },
      });
      if (r.count !== 1) refuse(CHANGED);
      await audit(tx, actor, s.action, p.id, { status: p.status }, { status: s.to });
      return {};
    });
  });
}

export const publishProduct = (actor: Actor, input: unknown) => step("publish", actor, input);
export const unpublishProduct = (actor: Actor, input: unknown) => step("unpublish", actor, input);
export const archiveProduct = (actor: Actor, input: unknown) => step("archive", actor, input);
export const restoreProduct = (actor: Actor, input: unknown) => step("restore", actor, input);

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
          variants: { orderBy: { sortOrder: "asc" }, include: { inventoryItem: true } },
          images: { orderBy: { sortOrder: "asc" } },
        },
      })) ?? refuse("That product no longer exists.");
    if (p.inventoryModel === "SPECIMEN") refuse(CORALS_ELSEWHERE);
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
        careProfile: (p.careProfile ?? null) as Data["careProfile"],
        description: ((p.descriptionJson as { text?: string } | null)?.text ?? "") as string,
        highlights: p.highlights,
        specs: readSpecs(p.specs),
        publishedAt: p.publishedAt,
        firstPublishedAt: p.firstPublishedAt,
        updatedAt: p.updatedAt,
      },
      variants: await Promise.all(
        p.variants.map(async (v) => {
          const onHand = v.inventoryItem?.onHand ?? 0;
          const reserved = v.inventoryItem?.reserved ?? 0;
          const u = await usage(prisma, v.id, v.inventoryItem?.id, onHand);
          return {
            id: v.id,
            name: v.name,
            sku: v.sku,
            priceCents: v.priceCents,
            compareAtPriceCents: v.compareAtPriceCents,
            lowStockThreshold: v.inventoryItem?.lowStockThreshold ?? 0,
            archived: v.status === "ARCHIVED",
            onHand,
            reserved,
            available: onHand - reserved,
            /** False once stock, an order or a cart has touched the size: it is then archived instead of removed. */
            hasHistory: u.hasHistory,
            /** True once a movement or order uses the SKU: it can't change. */
            skuLocked: u.skuLocked,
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

/** A plain list of counted products, until the products list screen with filters (Task 6) replaces it. */
export function listProductsBasic(actor: Actor) {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const rows = await prisma.product.findMany({
      where: { inventoryModel: "QUANTITY" },
      orderBy: [{ updatedAt: "desc" }, { name: "asc" }],
      take: 200,
      select: { id: true, name: true, status: true, category: { select: { name: true } }, _count: { select: { variants: true } } },
    });
    return { products: rows.map((p) => ({ id: p.id, name: p.name, status: p.status, categoryName: p.category.name, sizes: p._count.variants })) };
  });
}
