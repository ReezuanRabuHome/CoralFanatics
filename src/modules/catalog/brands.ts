import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { slugify } from "./categories";
import { NO_DELETE, brandDeleteBlock } from "./delete-rules";

type Tx = Prisma.TransactionClient;
const NO_PERMISSION = "You don't have permission to edit the catalogue.";
const EXISTS = "That brand already exists.";
const name = z.string().trim().min(1, "Enter a brand name.").max(60, "Use a shorter name.");

const audit = (tx: Tx, actor: Actor, action: string, entityId: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "brand", entityId, before, after }, tx);

const isUniqueClash = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/** Names are unique whatever the capitals; the slug (also unique) comes from the name. */
async function checkFree(tx: Tx, n: string, exceptId?: string) {
  const clash = await tx.brand.findFirst({
    where: { OR: [{ name: { equals: n, mode: "insensitive" } }, { slug: slugify(n) }], ...(exceptId ? { id: { not: exceptId } } : {}) },
  });
  if (clash) refuse(EXISTS);
}

export function listBrands(actor: Actor) {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const rows = await prisma.brand.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { products: true } } } });
    return { brands: rows.map((b) => ({ id: b.id, name: b.name, slug: b.slug, productCount: b._count.products })) };
  });
}

export function createBrand(actor: Actor, input: unknown): Promise<Result<{ id: string }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const d = parse(z.object({ name }), input);
    try {
      return await prisma.$transaction(async (tx) => {
        await checkFree(tx, d.name);
        const b = await tx.brand.create({ data: { name: d.name, slug: slugify(d.name) } });
        await audit(tx, actor, "brand.created", b.id, undefined, { name: b.name });
        return { id: b.id };
      });
    } catch (e) {
      return isUniqueClash(e) ? refuse(EXISTS) : Promise.reject(e);
    }
  });
}

export function renameBrand(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const d = parse(z.object({ id: z.string().min(1), name }), input);
    try {
      return await prisma.$transaction(async (tx) => {
        const b = (await tx.brand.findUnique({ where: { id: d.id } })) ?? refuse("That brand no longer exists.");
        if (b.name === d.name) return {};
        await checkFree(tx, d.name, b.id);
        await tx.brand.update({ where: { id: b.id }, data: { name: d.name, slug: slugify(d.name) } });
        await audit(tx, actor, "brand.renamed", b.id, { name: b.name }, { name: d.name });
        return {};
      });
    } catch (e) {
      return isUniqueClash(e) ? refuse(EXISTS) : Promise.reject(e);
    }
  });
}

export function deleteBrand(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.delete", NO_DELETE);
    const d = parse(z.object({ id: z.string().min(1) }), input);
    return prisma.$transaction(async (tx) => {
      // Lock the brand, so a product being saved with it can't slip in between the count and the delete.
      await tx.$queryRaw`SELECT id FROM "Brand" WHERE id = ${d.id} FOR UPDATE`;
      const b = (await tx.brand.findUnique({ where: { id: d.id } })) ?? refuse("That brand no longer exists.");
      const n = await tx.product.count({ where: { brandId: b.id } });
      const block = brandDeleteBlock({ productCount: n });
      if (block) refuse(block);
      await tx.brand.delete({ where: { id: b.id } });
      await audit(tx, actor, "brand.deleted", b.id, { name: b.name, slug: b.slug }, undefined);
      return {};
    });
  });
}
