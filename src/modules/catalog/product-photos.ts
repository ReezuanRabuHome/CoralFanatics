import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { Result } from "@/modules/shared/service";
import { parse, refuse, requireCan, run } from "@/modules/shared/service";
import type { Actor } from "@/modules/auth/session";
import { attachUploads, MAX_PHOTOS } from "@/modules/media/attach";
import { deleteQuietly } from "@/modules/media/storage";
import { audit, CHANGED, loadProductLocked, NO_EDIT, TX, type Tx } from "./product-common";

const id = z.string().min(1);
const GONE = "That photo no longer exists.";

/** Locks the product that owns the photo, then reads the photo again (a change that ran just before ours is seen). */
async function lockedImage(tx: Tx, imageId: string) {
  const owner = (await tx.productImage.findUnique({ where: { id: imageId }, select: { productId: true } })) ?? refuse(GONE);
  if (!owner.productId) refuse(GONE);
  const product = await loadProductLocked(tx, owner.productId!);
  const img = (await tx.productImage.findUnique({ where: { id: imageId } })) ?? refuse(GONE);
  if (img.productId !== product.id) refuse(GONE);
  return { img, product };
}

export function addProductPhotos(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ id, uploadIds: z.array(z.string().min(1)).min(1, "Choose at least one photo.").max(MAX_PHOTOS) }), input);
    return prisma.$transaction(async (tx) => {
      const p = await loadProductLocked(tx, d.id);
      const existing = await tx.productImage.count({ where: { productId: p.id } });
      await attachUploads(tx, actor, { productId: p.id }, d.uploadIds, existing, p.name);
      await audit(tx, actor, "product.photos_added", p.id, undefined, { added: d.uploadIds.length });
      return {};
    }, TX);
  });
}

export function reorderProductPhotos(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ id, imageIds: z.array(z.string().min(1)).min(1).max(MAX_PHOTOS) }), input);
    return prisma.$transaction(async (tx) => {
      const p = await loadProductLocked(tx, d.id);
      const current = (await tx.productImage.findMany({ where: { productId: p.id } })).map((i) => i.id).sort();
      if (JSON.stringify([...d.imageIds].sort()) !== JSON.stringify(current)) refuse(CHANGED);
      for (const [i, imageId] of d.imageIds.entries()) await tx.productImage.update({ where: { id: imageId }, data: { sortOrder: i, isPrimary: i === 0 } });
      await audit(tx, actor, "product.photos_reordered", p.id, undefined, { order: d.imageIds });
      return {};
    });
  });
}

export function setProductPhotoAltText(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ imageId: id, altText: z.string().trim().min(1, "Describe the photo.").max(200) }), input);
    return prisma.$transaction(async (tx) => {
      const { img, product } = await lockedImage(tx, d.imageId);
      if (img.altText === d.altText) return {};
      await tx.productImage.update({ where: { id: img.id }, data: { altText: d.altText } });
      await audit(tx, actor, "product.photo_described", product.id, { altText: img.altText }, { altText: d.altText });
      return {};
    });
  });
}

/** Marks a livestock photo "Representative photo" (the fish in the picture is an example, not the one you'll get). */
export function setRepresentative(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ imageId: id, on: z.boolean() }), input);
    return prisma.$transaction(async (tx) => {
      const { img, product } = await lockedImage(tx, d.imageId);
      if (!product.isLivestock) refuse("Only livestock photos can be marked representative.");
      if (img.isRepresentative === d.on) return {};
      await tx.productImage.update({ where: { id: img.id }, data: { isRepresentative: d.on } });
      await audit(
        tx,
        actor,
        "product.photo_representative",
        product.id,
        { imageId: img.id, representative: img.isRepresentative },
        { imageId: img.id, representative: d.on },
      );
      return {};
    });
  });
}

export function deleteProductPhoto(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ imageId: id }), input);
    const key = await prisma.$transaction(async (tx) => {
      const { img, product } = await lockedImage(tx, d.imageId);
      const remaining = await tx.productImage.findMany({ where: { productId: product.id, id: { not: img.id } }, orderBy: { sortOrder: "asc" } });
      if (product.status === "PUBLISHED" && remaining.length === 0) refuse("A product on sale needs at least one photo.");
      await tx.productImage.delete({ where: { id: img.id } });
      for (const [i, r] of remaining.entries()) await tx.productImage.update({ where: { id: r.id }, data: { sortOrder: i, isPrimary: i === 0 } });
      await audit(tx, actor, "product.photo_deleted", product.id, { imageId: img.id }, undefined);
      return img.r2KeyBase;
    });
    // After the commit: a storage failure is logged and leaves orphan files, never a failed delete.
    await deleteQuietly(key);
    return {};
  });
}
