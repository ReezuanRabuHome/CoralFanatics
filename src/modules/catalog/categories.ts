import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { categoryDeleteBlock, NO_DELETE } from "@/modules/catalog/delete-rules";
import { isValidCategoryCode } from "@/modules/livestock/codes";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";

/**
 * Category tree: group (Corals, Marine life, Equipment, Additives) → category → sub-category.
 * Coral categories (directly under Corals), and Fish and Invertebrates (directly under Marine life), carry the
 * three-letter ID code used in CF-<CODE>-NNNN.
 */
export const MAX_DEPTH = 3;
const NO_PERMISSION = "You don't have permission to edit the catalogue.";
const NOT_CODED = "Only coral, fish and invertebrate categories have an ID code.";
const CODE_HELP = "Choose a three-letter code in capital letters, e.g. SFT.";

type Tx = Prisma.TransactionClient;
const id = z.string().min(1).max(100);
const name = z.string().trim().min(1, "Enter a name.").max(60, "Use a shorter name.");

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "category";

async function depthOf(tx: Tx, categoryId: string): Promise<number> {
  let depth = 0;
  let cur: string | null = categoryId;
  while (cur) {
    depth++;
    cur = (await tx.category.findUniqueOrThrow({ where: { id: cur }, select: { parentId: true } })).parentId;
  }
  return depth;
}

const isCoralsGroup = (c: { slug: string; parentId: string | null }) => c.parentId === null && c.slug === "corals";
const isMarineGroup = (c: { slug: string; parentId: string | null }) => c.parentId === null && c.slug === "marine-life";
/** Categories directly under Corals or Marine life are the ones that can carry an ID code. */
const takesCode = (parent: { slug: string; parentId: string | null }) => isCoralsGroup(parent) || isMarineGroup(parent);

/**
 * True once any coral ID has been issued with this code, even if those corals have since moved to
 * another category or been discarded: IDs are never reused, so the code is spent for good.
 */
async function codeIssued(tx: Tx, code: string): Promise<boolean> {
  return ((await tx.specimenSequence.findUnique({ where: { prefix: code } }))?.nextValue ?? 1) > 1;
}

async function uniqueSlug(tx: Tx, parentId: string | null, base: string, exceptId?: string): Promise<string> {
  for (let n = 1; ; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const clash = await tx.category.findFirst({ where: { parentId, slug, ...(exceptId ? { id: { not: exceptId } } : {}) } });
    if (!clash) return slug;
  }
}

async function checkCode(tx: Tx, code: string, exceptId?: string) {
  if (!isValidCategoryCode(code)) refuse(CODE_HELP);
  const clash = await tx.category.findFirst({ where: { specimenCode: code, ...(exceptId ? { id: { not: exceptId } } : {}) } });
  if (clash) refuse("That code is already used by another category.");
  if (await codeIssued(tx, code)) refuse("That code was used for earlier IDs and can't be reused.");
}

const audit = (tx: Tx, actor: Actor, action: string, entityId: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "category", entityId, before, after }, tx);

export type CategoryNode = {
  id: string;
  name: string;
  slug: string;
  status: "ACTIVE" | "HIDDEN";
  specimenCode: string | null;
  isLivestock: boolean;
  codeLocked: boolean;
  specimenCount: number;
  /** Products in this category and its sub-categories. */
  productCount: number;
  depth: number;
  /** One of the four groups (no parent): renamed or hidden, never deleted. */
  isGroup: boolean;
  /** Why this row can't be deleted right now, or null when it can. */
  deleteBlock: string | null;
  children: CategoryNode[];
};

export function listCategoryTree(actor: Actor): Promise<Result<{ groups: CategoryNode[] }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const all = await prisma.category.findMany({
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      include: { _count: { select: { products: true } }, products: { select: { _count: { select: { specimens: true } } } } },
    });
    const own = new Map(all.map((c) => [c.id, c.products.reduce((n, p) => n + p._count.specimens, 0)]));
    const issued = new Set((await prisma.specimenSequence.findMany({ where: { nextValue: { gt: 1 } } })).map((r) => r.prefix));
    const build = (parentId: string | null, depth: number): CategoryNode[] =>
      all
        .filter((c) => c.parentId === parentId)
        .map((c) => {
          const children = build(c.id, depth + 1);
          const specimenCount = (own.get(c.id) ?? 0) + children.reduce((n, k) => n + k.specimenCount, 0);
          const productCount = c._count.products + children.reduce((n, k) => n + k.productCount, 0);
          const isGroup = c.parentId === null;
          return {
            id: c.id,
            name: c.name,
            slug: c.slug,
            status: c.status,
            specimenCode: c.specimenCode,
            isLivestock: c.isLivestock,
            codeLocked: c.specimenCode !== null && issued.has(c.specimenCode),
            specimenCount,
            productCount,
            depth,
            isGroup,
            deleteBlock: categoryDeleteBlock({ isGroup, childCount: children.length, productCount: c._count.products }),
            children,
          };
        });
    return { groups: build(null, 1) };
  });
}

export function createCategory(actor: Actor, input: unknown): Promise<Result<{ id: string }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const data = parse(z.object({ parentId: id, name, code: z.string().optional() }), input);
    return prisma.$transaction(async (tx) => {
      // The parent can't be deleted under us: Category_parentId_fkey is ON DELETE SET NULL, so a child made during
      // its parent's delete would otherwise become a top-level group.
      await tx.$queryRaw`SELECT id FROM "Category" WHERE id = ${data.parentId} FOR SHARE`;
      const parent = (await tx.category.findUnique({ where: { id: data.parentId } })) ?? refuse("That parent category no longer exists.");
      if ((await depthOf(tx, parent.id)) >= MAX_DEPTH) refuse("Categories go at most three levels deep.");
      const coral = isCoralsGroup(parent);
      if (!takesCode(parent) && data.code) refuse(NOT_CODED);
      // Corals always get a code; Fish and Invertebrates take one when first needed.
      const coded = coral || (isMarineGroup(parent) && !!data.code);
      if (coded) await checkCode(tx, data.code ?? "");
      const created = await tx.category.create({
        data: {
          parentId: parent.id,
          name: data.name,
          slug: await uniqueSlug(tx, parent.id, slugify(data.name)),
          isLivestock: parent.isLivestock,
          sortOrder: await tx.category.count({ where: { parentId: parent.id } }),
          specimenCode: coded ? data.code! : null,
        },
      });
      await audit(tx, actor, "category.created", created.id, undefined, { name: created.name, parentId: parent.id, specimenCode: created.specimenCode });
      return { id: created.id };
    });
  });
}

export function renameCategory(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const data = parse(z.object({ id, name }), input);
    return prisma.$transaction(async (tx) => {
      const c = (await tx.category.findUnique({ where: { id: data.id } })) ?? refuse("That category no longer exists.");
      await tx.category.update({ where: { id: c.id }, data: { name: data.name } });
      await audit(tx, actor, "category.renamed", c.id, { name: c.name }, { name: data.name });
      return {};
    });
  });
}

export function setCategoryCode(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const data = parse(z.object({ id, code: z.string() }), input);
    return prisma.$transaction(async (tx) => {
      // Wait for any coral being created in this category, then check whether the code has issued an ID.
      await tx.$queryRaw`SELECT id FROM "Category" WHERE id = ${data.id} FOR UPDATE`;
      const c = (await tx.category.findUnique({ where: { id: data.id }, include: { parent: true } })) ?? refuse("That category no longer exists.");
      if (!c.parent || !takesCode(c.parent)) refuse(NOT_CODED);
      if (c.specimenCode === data.code) return {};
      if (c.specimenCode && (await codeIssued(tx, c.specimenCode))) refuse("This code is already used in IDs and can't change.");
      await checkCode(tx, data.code, c.id);
      await tx.category.update({ where: { id: c.id }, data: { specimenCode: data.code } });
      await audit(tx, actor, "category.code_changed", c.id, { specimenCode: c.specimenCode }, { specimenCode: data.code });
      return {};
    });
  });
}

export function moveCategory(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const data = parse(z.object({ id, direction: z.enum(["up", "down"]) }), input);
    return prisma.$transaction(async (tx) => {
      const c = (await tx.category.findUnique({ where: { id: data.id } })) ?? refuse("That category no longer exists.");
      const siblings = await tx.category.findMany({ where: { parentId: c.parentId }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
      const i = siblings.findIndex((s) => s.id === c.id);
      const j = data.direction === "up" ? i - 1 : i + 1;
      if (j < 0 || j >= siblings.length) return {};
      [siblings[i], siblings[j]] = [siblings[j]!, siblings[i]!];
      for (const [n, s] of siblings.entries()) await tx.category.update({ where: { id: s.id }, data: { sortOrder: n } });
      await audit(tx, actor, "category.moved", c.id, { position: i }, { position: j });
      return {};
    });
  });
}

export function setCategoryHidden(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const data = parse(z.object({ id, hidden: z.boolean() }), input);
    return prisma.$transaction(async (tx) => {
      const c = (await tx.category.findUnique({ where: { id: data.id } })) ?? refuse("That category no longer exists.");
      const status = data.hidden ? "HIDDEN" : "ACTIVE";
      if (c.status === status) return {};
      await tx.category.update({ where: { id: c.id }, data: { status } });
      await audit(tx, actor, data.hidden ? "category.hidden" : "category.shown", c.id, { status: c.status }, { status });
      return {};
    });
  });
}

const isForeignKeyBlock = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003";

/**
 * Deletes an empty category or sub-category (catalog.delete). The four groups stay; a category with sub-categories
 * or products says how many to move or delete first. A coral code it carried stays spent: SpecimenSequence is never
 * touched, so checkCode keeps refusing it.
 */
export function deleteCategory(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.delete", NO_DELETE);
    const data = parse(z.object({ id }), input);
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Category" WHERE id = ${data.id} FOR UPDATE`;
        const c = (await tx.category.findUnique({ where: { id: data.id } })) ?? refuse("That category no longer exists.");
        const [childCount, productCount] = await Promise.all([
          tx.category.count({ where: { parentId: c.id } }),
          tx.product.count({ where: { categoryId: c.id } }),
        ]);
        const block = categoryDeleteBlock({ isGroup: c.parentId === null, childCount, productCount });
        if (block) refuse(block);
        await tx.category.delete({ where: { id: c.id } });
        await audit(tx, actor, "category.deleted", c.id, {
          name: c.name,
          slug: c.slug,
          parentId: c.parentId,
          specimenCode: c.specimenCode,
          status: c.status,
        });
        return {};
      });
    } catch (e) {
      // A product moved in after the count: the foreign key keeps it, and the delete rolls back.
      if (isForeignKeyBlock(e)) refuse("Move or delete its items first.");
      throw e;
    }
  });
}
