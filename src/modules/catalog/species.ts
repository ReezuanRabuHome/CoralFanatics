import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { deleteQuietly } from "@/modules/media/storage";
import { slugify } from "./categories";
import { HELD, NO_DELETE, speciesDeleteBlock } from "./delete-rules";
import { TX, lockProduct, lockStockRows, removeSizes, stockHeld } from "./product-common";

/**
 * A species is the template every coral of that kind inherits (name, Latin name, care, description).
 * Stored as a Product with inventoryModel SPECIMEN.
 */
type Tx = Prisma.TransactionClient;
const NO_PERMISSION = "You don't have permission to edit the catalogue.";

const LEVEL = ["Low", "Low–Medium", "Medium", "Medium–High", "High"] as const;
export const CARE_OPTIONS = {
  lighting: LEVEL,
  flow: LEVEL,
  placement: ["Lower", "Middle", "Upper"],
  difficulty: ["Beginner", "Intermediate", "Expert"],
  growth: ["Slow", "Moderate", "Fast"],
  temperament: ["Peaceful", "Semi-aggressive", "Aggressive"],
} as const;

const opt = <T extends readonly [string, ...string[]]>(values: T) => z.enum(values).optional();
const speciesSchema = z.object({
  name: z.string().trim().min(1, "Enter the species name.").max(100, "Use a shorter name."),
  scientificName: z.string().trim().max(120).optional(),
  categoryId: z.string().min(1, "Choose a category."),
  care: z
    .object({
      lighting: opt(CARE_OPTIONS.lighting),
      flow: opt(CARE_OPTIONS.flow),
      placement: opt(CARE_OPTIONS.placement),
      difficulty: opt(CARE_OPTIONS.difficulty),
      growth: opt(CARE_OPTIONS.growth),
      temperament: opt(CARE_OPTIONS.temperament),
      reefSafe: z.boolean().optional(),
    })
    .default({}),
  colourTags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
  description: z.string().max(5000, "Keep the description under 5000 characters.").default(""),
  highlights: z.array(z.string().trim().min(1).max(80)).max(6, "Up to 6 highlights.").default([]),
});
export type SpeciesInput = z.infer<typeof speciesSchema>;

/**
 * The category's path below its group (e.g. "SPS › Acropora", "Fish › Clownfish"), or null if it isn't under
 * Corals or Marine life: those are the two groups that hold unique pieces.
 */
export async function uniqueCategoryPath(tx: Tx, categoryId: string): Promise<string | null> {
  const names: string[] = [];
  let cur = await tx.category.findUnique({ where: { id: categoryId } });
  while (cur?.parentId) {
    names.unshift(cur.name);
    cur = await tx.category.findUnique({ where: { id: cur.parentId } });
  }
  return cur && (cur.slug === "corals" || cur.slug === "marine-life") && names.length ? names.join(" › ") : null;
}

/** Which top group a category sits in, if it is one that holds unique pieces. */
export async function uniqueGroupOf(tx: Tx, categoryId: string): Promise<"corals" | "marine-life" | null> {
  let cur = await tx.category.findUnique({ where: { id: categoryId } });
  while (cur?.parentId) cur = await tx.category.findUnique({ where: { id: cur.parentId } });
  return cur && (cur.slug === "corals" || cur.slug === "marine-life") ? cur.slug : null;
}

export const MOVE_CORAL = "Corals move between the Corals categories only.";
export const MOVE_MARINE = "Fish and inverts move between the Marine life categories only.";

/** A unique species stays in its own top group: Corals with Corals, Marine life with Marine life. */
export async function requireSameGroup(tx: Tx, fromCategoryId: string, toCategoryId: string): Promise<void> {
  const from = await uniqueGroupOf(tx, fromCategoryId);
  if (from && from !== (await uniqueGroupOf(tx, toCategoryId))) refuse(from === "corals" ? MOVE_CORAL : MOVE_MARINE);
}

/**
 * Where a unique piece's ID code comes from: the category or its first ancestor with a code. Null when none
 * has one yet; `topName` is then the category the owner should give a code (the one directly under the group).
 */
export async function codedCategory(tx: Tx | typeof prisma, categoryId: string): Promise<{ id: string; code: string } | { code: null; topName: string }> {
  let cur = await tx.category.findUnique({ where: { id: categoryId } });
  let topName = cur?.name ?? "this category";
  while (cur && !cur.specimenCode && cur.parentId) {
    const parent = await tx.category.findUnique({ where: { id: cur.parentId } });
    if (parent?.parentId) topName = parent.name;
    cur = parent;
  }
  return cur?.specimenCode ? { id: cur.id, code: cur.specimenCode } : { code: null, topName };
}

export const needsCodeMessage = (topName: string) => `Give ${topName} an ID code on the Categories page first.`;

/** Refuses a category that unique pieces can't be given an ID for. */
export async function requireCodedCategory(tx: Tx | typeof prisma, categoryId: string): Promise<void> {
  const c = await codedCategory(tx, categoryId);
  if (c.code === null) refuse(needsCodeMessage(c.topName));
}

export async function uniqueProductSlug(tx: Tx, base: string, exceptId?: string): Promise<string> {
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const clash = await tx.product.findFirst({ where: { slug, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (!clash) return slug;
  }
}

const fields = (d: SpeciesInput) => ({
  name: d.name,
  scientificName: d.scientificName || null,
  categoryId: d.categoryId,
  careProfile: d.care,
  colourTags: d.colourTags,
  descriptionJson: { text: d.description },
  highlights: d.highlights,
});

/** Equal as JSON, whatever the key order (the database stores objects with their own key order). */
const canonical = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, x]) => x !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, canonical(x)]),
        )
      : v;
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

const audit = (tx: Tx, actor: Actor, action: string, entityId: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "species", entityId, before, after }, tx);

export type SpeciesRow = {
  id: string;
  name: string;
  scientificName: string | null;
  categoryPath: string;
  status: string;
  counts: Partial<Record<string, number>>;
};

export function listSpecies(actor: Actor, input: { q?: string } = {}): Promise<Result<{ species: SpeciesRow[] }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const q = input.q?.trim();
    const rows = await prisma.product.findMany({
      where: {
        inventoryModel: "SPECIMEN",
        ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { scientificName: { contains: q, mode: "insensitive" } }] } : {}),
      },
      orderBy: { name: "asc" },
      include: { specimens: { select: { status: true } } },
    });
    const species: SpeciesRow[] = [];
    for (const p of rows) {
      const counts: Partial<Record<string, number>> = {};
      for (const s of p.specimens) counts[s.status] = (counts[s.status] ?? 0) + 1;
      species.push({
        id: p.id,
        name: p.name,
        scientificName: p.scientificName,
        categoryPath: (await uniqueCategoryPath(prisma, p.categoryId)) ?? "",
        status: p.status,
        counts,
      });
    }
    return { species };
  });
}

export function getSpecies(actor: Actor, id: string) {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const p = (await prisma.product.findFirst({ where: { id, inventoryModel: "SPECIMEN" } })) ?? refuse("That species no longer exists.");
    const care = (p.careProfile ?? {}) as SpeciesInput["care"];
    const [coralCount, orderCount] = await Promise.all([
      prisma.specimen.count({ where: { productId: p.id } }),
      prisma.orderItem.count({ where: { productId: p.id } }),
    ]);
    return {
      species: {
        id: p.id,
        name: p.name,
        scientificName: p.scientificName ?? "",
        categoryId: p.categoryId,
        care,
        colourTags: p.colourTags,
        description: ((p.descriptionJson as { text?: string } | null)?.text ?? "") as string,
        highlights: p.highlights,
        status: p.status,
        deleteBlock: speciesDeleteBlock({ coralCount, orderCount }),
      },
    };
  });
}

export function createSpecies(actor: Actor, input: unknown): Promise<Result<{ id: string }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const d = parse(speciesSchema, input);
    return prisma.$transaction(async (tx) => {
      if (!(await uniqueCategoryPath(tx, d.categoryId))) refuse("Choose a coral, fish or invertebrate category.");
      await requireCodedCategory(tx, d.categoryId);
      const created = await tx.product.create({
        data: {
          ...fields(d),
          slug: await uniqueProductSlug(tx, slugify(d.name)),
          inventoryModel: "SPECIMEN",
          isLivestock: true,
          status: "PUBLISHED",
          publishedAt: new Date(),
        },
      });
      await audit(tx, actor, "species.created", created.id, undefined, { name: d.name, categoryId: d.categoryId });
      return { id: created.id };
    });
  });
}

export function updateSpecies(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const d = parse(speciesSchema.extend({ id: z.string().min(1) }), input);
    return prisma.$transaction(async (tx) => {
      const before = (await tx.product.findFirst({ where: { id: d.id, inventoryModel: "SPECIMEN" } })) ?? refuse("That species no longer exists.");
      if (!(await uniqueCategoryPath(tx, d.categoryId))) refuse("Choose a coral, fish or invertebrate category.");
      await requireCodedCategory(tx, d.categoryId);
      await requireSameGroup(tx, before.categoryId, d.categoryId);
      const next = fields(d);
      const same =
        before.name === next.name &&
        before.scientificName === next.scientificName &&
        before.categoryId === next.categoryId &&
        sameJson(before.careProfile ?? {}, next.careProfile) &&
        sameJson(before.colourTags, next.colourTags) &&
        sameJson(before.highlights, next.highlights) &&
        sameJson((before.descriptionJson as { text?: string } | null)?.text ?? "", next.descriptionJson.text);
      if (same) return {};
      // Existing corals keep their IDs if the species moves category: codes are fixed at creation.
      await tx.product.update({ where: { id: d.id }, data: fields(d) });
      await audit(tx, actor, "species.updated", d.id, { name: before.name, categoryId: before.categoryId }, { name: d.name, categoryId: d.categoryId });
      return {};
    });
  });
}

export function archiveSpecies(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.archive", "You don't have permission to archive.");
    const { id } = parse(z.object({ id: z.string().min(1) }), input);
    return prisma.$transaction(async (tx) => {
      const p = (await tx.product.findFirst({ where: { id, inventoryModel: "SPECIMEN" } })) ?? refuse("That species no longer exists.");
      if (await tx.specimen.count({ where: { productId: id, status: { in: ["AVAILABLE", "RESERVED"] } } }))
        refuse("This species still has corals on sale or in a checkout.");
      await tx.product.update({ where: { id }, data: { status: "ARCHIVED" } });
      await audit(tx, actor, "species.archived", id, { status: p.status }, { status: "ARCHIVED" });
      return {};
    });
  });
}

/**
 * Deletes a species that has no corals and is on no order, with its photos, inside the caller's transaction. Returns
 * the photo keys, for the caller to remove after the commit. The product row is taken FOR UPDATE first: a new coral
 * takes it FOR SHARE, so it either waits for this delete or is counted. A product switched from counted to unique can
 * still carry its old sizes and stock rows: they go too (their stock rows locked after the product, ADR 0006).
 */
export async function applySpeciesDelete(tx: Tx, actor: Actor, id: string, extra: object = {}): Promise<string[]> {
  await lockProduct(tx, id);
  const p = (await tx.product.findFirst({ where: { id, inventoryModel: "SPECIMEN" } })) ?? refuse("That species no longer exists.");
  const itemIds = await lockStockRows(tx, { productId: id });
  const [coralCount, orderCount] = await Promise.all([tx.specimen.count({ where: { productId: id } }), tx.orderItem.count({ where: { productId: id } })]);
  const block = speciesDeleteBlock({ coralCount, orderCount }) ?? ((await stockHeld(tx, itemIds)) ? HELD : null);
  if (block) refuse(block);
  const images = await tx.productImage.findMany({ where: { productId: id }, select: { r2KeyBase: true } });
  const variantIds = (await tx.productVariant.findMany({ where: { productId: id }, select: { id: true } })).map((v) => v.id);
  await removeSizes(tx, variantIds, itemIds);
  await tx.productImage.deleteMany({ where: { productId: id } });
  await tx.product.delete({ where: { id } });
  await audit(
    tx,
    actor,
    "species.deleted",
    id,
    { name: p.name, scientificName: p.scientificName, categoryId: p.categoryId, photos: images.length, ...extra },
    undefined,
  );
  return images.map((i) => i.r2KeyBase);
}

export function deleteSpecies(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.delete", NO_DELETE);
    const { id } = parse(z.object({ id: z.string().min(1) }), input);
    const keys = await prisma.$transaction((tx) => applySpeciesDelete(tx, actor, id), TX);
    // After the commit: a storage failure is logged and leaves orphan files, never a failed delete.
    for (const key of keys) await deleteQuietly(key);
    return {};
  });
}
