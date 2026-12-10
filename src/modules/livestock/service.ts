import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { Prisma, type MovementType } from "@/generated/prisma/client";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { deleteQuietly } from "@/modules/media/storage";
import { attachUploads, MAX_PHOTOS } from "@/modules/media/attach";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { lockOpenOutlet } from "@/modules/outlets/service";
import { coralDeleteBlock, NO_DELETE } from "@/modules/catalog/delete-rules";
import { codedCategory, needsCodeMessage } from "@/modules/catalog/species";
import { takeSpecimenCode } from "./codes";
import type { CoralQuery, CoralSortKey } from "./list-query";
import { nextStatus, type CoralAction, type SpecimenStatus, type UnavailableReason } from "./transitions";

/**
 * Unique corals. Every status change is one conditional update (… WHERE status = <expected>), so two
 * people acting at once can't both succeed, and writes one InventoryMovement and one AuditLog row.
 */
type Tx = Prisma.TransactionClient;
export { MAX_PHOTOS };
const TX = { maxWait: 15_000, timeout: 30_000 };
const CHANGED = "This coral changed while you were working. Refresh and try again.";
const NO_EDIT = "You don't have permission to edit the catalogue.";
/**
 * Security review L4, as the owner decided on 2 Dec: publishing needs catalog.publish only, a new coral's first publish
 * included (Staff set its price while it is a draft). Once a coral has been on sale, changing its price needs
 * catalog.price, and so does an in-store sale at another price than the coral's.
 */
const OTHER_PRICE = "Ask the Owner to record a different price: you can't change prices.";
const REASON_LABEL: Record<UnavailableReason, string> = { HOLD: "Hold", QUARANTINE: "Quarantine", LOST: "Lost", NOT_FOR_SALE: "Not for sale" };
const EDITABLE: SpecimenStatus[] = ["DRAFT", "AVAILABLE", "UNAVAILABLE"];

const code = z.string().regex(/^CF-[A-Z]{3}-\d{4,}$/, "That isn't a coral ID.");
const cents = z.number().int("Use a whole number of cents.").min(0, "Prices can't be negative.").max(100_000_000);
const uploadIds = z
  .array(z.string().min(1))
  .max(MAX_PHOTOS, "A coral can have at most 8 photos.")
  .refine((ids) => new Set(ids).size === ids.length, "Each photo can only be added once.")
  .default([]);
const sizeNote = z.string().trim().max(40, "Keep the size short, e.g. 3 cm.").optional();
const notes = z.string().trim().max(500, "Keep notes under 500 characters.").optional();

const fmt = (c: number) => `S$${(c / 100).toFixed(2)}`;

const audit = (tx: Tx, actor: Actor, action: string, coralCode: string, before?: unknown, after?: unknown) =>
  writeAudit({ actorUserId: actor.id, actorType: "USER", action, entityType: "coral", entityId: coralCode, before, after }, tx);

async function movement(
  tx: Tx,
  actor: Actor,
  specimenId: string,
  type: MovementType,
  from: SpecimenStatus | null,
  to: SpecimenStatus,
  extra: { reason?: string; amountCents?: number } = {},
) {
  await tx.inventoryMovement.create({ data: { specimenId, type, quantityDelta: 0, fromStatus: from, toStatus: to, userId: actor.id, ...extra } });
}

/** The ID code of a species' coral category (walking up from a sub-category). */
async function codeForSpecies(tx: Tx, speciesId: string): Promise<{ species: { id: string; name: string }; code: string }> {
  // Hold the species still until this coral is saved, so an archive or a type change waits for us (or goes first and we see it).
  await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ${speciesId} FOR SHARE`;
  const species = (await tx.product.findFirst({ where: { id: speciesId, inventoryModel: "SPECIMEN" } })) ?? refuse("Choose a species.");
  if (species.status === "ARCHIVED") refuse("This species is archived.");
  const coded = await codedCategory(tx, species.categoryId);
  if (coded.code === null) return refuse(needsCodeMessage(coded.topName));
  const cat = coded;
  // Hold the category's code still until this coral is saved: a code change waits for us (and is then
  // refused, as the code has issued an ID), or goes first and we read the new code.
  await tx.$queryRaw`SELECT id FROM "Category" WHERE id = ${cat.id} FOR SHARE`;
  const locked = (await tx.category.findUnique({ where: { id: cat.id } }))?.specimenCode;
  if (!locked) refuse(needsCodeMessage((await tx.category.findUnique({ where: { id: cat.id } }))?.name ?? "this category"));
  return { species, code: locked! };
}

/** Takes the coral's row lock, so changes to one coral (its photos, status, details) happen one at a time. */
const lockCoral = (tx: Tx, c: string) => tx.$queryRaw`SELECT id FROM "Specimen" WHERE code = ${c} FOR UPDATE`;

async function loadCoral(tx: Tx | typeof prisma, c: string) {
  return (
    (await tx.specimen.findUnique({
      where: { code: c },
      include: {
        product: true,
        outlet: { select: { id: true, name: true, active: true } },
        reservedOrder: { select: { number: true } },
        _count: { select: { images: true } },
      },
    })) ?? refuse("That coral no longer exists.")
  );
}

/** loadCoral inside a transaction, after taking the coral's lock. */
async function loadCoralLocked(tx: Tx, c: string) {
  await lockCoral(tx, c);
  return loadCoral(tx, c);
}

const outletId = z.string().min(1).max(40);

const createSchema = z.object({
  speciesId: z.string().min(1, "Choose a species."),
  /** Where the piece is. Left out: the first open outlet. */
  outletId: outletId.optional(),
  priceCents: cents,
  sizeNote,
  notes,
  uploadIds,
  publish: z.boolean().default(false),
});

async function create(actor: Actor, input: unknown, auditAction: string, auditExtra: object = {}): Promise<{ code: string }> {
  await requireCan(actor, "catalog.edit", NO_EDIT);
  const d = parse(createSchema, input);
  if (d.publish) {
    await requireCan(actor, "catalog.publish", "You don't have permission to publish.");
    if (!d.uploadIds.length) refuse("Add at least one photo before publishing.");
  }
  return prisma.$transaction(async (tx) => {
    // The outlet first (ADR 0006, step 0): a close waits for this coral, or goes first and we refuse.
    const outlet = await lockOpenOutlet(tx, d.outletId ?? (await firstOpenOutlet(tx)));
    const { species, code: catCode } = await codeForSpecies(tx, d.speciesId);
    const coralCode = await takeSpecimenCode(tx, catCode);
    const now = new Date();
    const status: SpecimenStatus = d.publish ? "AVAILABLE" : "DRAFT";
    const s = await tx.specimen.create({
      data: {
        code: coralCode,
        productId: species.id,
        outletId: outlet.id,
        priceCents: d.priceCents,
        sizeNote: d.sizeNote || null,
        specimenNotes: d.notes || null,
        status,
        ...(d.publish ? { publishedAt: now, firstPublishedAt: now } : {}),
      },
    });
    await attachUploads(tx, actor, { specimenId: s.id }, d.uploadIds, 0, `${species.name} ${coralCode}`);
    await movement(tx, actor, s.id, "STATUS_CHANGE", null, status, { reason: "Created" });
    await audit(tx, actor, auditAction, coralCode, undefined, {
      species: species.name,
      priceCents: d.priceCents,
      status,
      photos: d.uploadIds.length,
      outlet: outlet.name,
      outletId: outlet.id,
      ...auditExtra,
    });
    return { code: coralCode };
  }, TX);
}

export function createCoral(actor: Actor, input: unknown): Promise<Result<{ code: string }>> {
  return run(() => create(actor, input, "coral.created"));
}

/** The first open outlet in the shop's order: where a new piece goes when none is chosen. */
async function firstOpenOutlet(tx: Tx | typeof prisma): Promise<string> {
  const o = await tx.outlet.findFirst({ where: { active: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true } });
  return o?.id ?? refuse("There is no open outlet. Open one in Settings → Outlets first.");
}

/**
 * Where the new-coral form starts: the open outlet this person last created a piece at (from their newest
 * coral.created audit row), else the first open outlet.
 */
export async function defaultCoralOutlet(actor: Actor): Promise<string> {
  const open = await prisma.outlet.findMany({ where: { active: true }, select: { id: true } });
  const last = await prisma.auditLog.findMany({
    where: { action: "coral.created", actorUserId: actor.id },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { after: true },
  });
  for (const l of last) {
    const id = (l.after as { outletId?: unknown } | null)?.outletId;
    if (typeof id === "string" && open.some((o) => o.id === id)) return id;
  }
  return firstOpenOutlet(prisma);
}

const moveSchema = z.object({ code, outletId, note: z.string().trim().max(300).optional() });
const NO_MOVE = "You don't have permission to move livestock.";

/**
 * "Move to outlet" (outlets design, decision 2): the piece's outlet changes, with one TRANSFER movement (from and to)
 * and an audit row. It needs `livestock.status`, the permission for a piece's physical state (Staff have it), not
 * `catalog.edit`: moving a tank's coral is handling stock, like a sale in store or marking it lost.
 *
 * A piece that has left the shop (sold in store, lost, or sold online and collected or delivered) can't move. A piece
 * in a checkout or sold online and not yet handed over can: staff move it to where the order is collected.
 * Locks: the destination outlet FOR SHARE (it must be open), then the coral FOR UPDATE.
 */
export function moveCoral(actor: Actor, input: unknown): Promise<Result<{ outlet: string }>> {
  return run(async () => {
    await requireCan(actor, "livestock.status", NO_MOVE);
    const d = parse(moveSchema, input);
    return prisma.$transaction(async (tx) => {
      const to = await lockOpenOutlet(tx, d.outletId);
      const s = await loadCoralLocked(tx, d.code);
      const from = await tx.outlet.findUniqueOrThrow({ where: { id: s.outletId }, select: { id: true, name: true } });
      if (from.id === to.id) refuse(`It's already at ${from.name}.`);
      const handedOver =
        s.status === "SOLD" && s.soldOrderItemId
          ? await tx.orderItem.findFirst({
              where: { id: s.soldOrderItemId, order: { fulfilmentStatus: { in: ["COLLECTED", "DELIVERED"] } } },
              select: { id: true },
            })
          : null;
      const gone = (s.status === "SOLD" && s.soldChannel === "IN_STORE") || (s.status === "UNAVAILABLE" && s.unavailableReason === "LOST") || !!handedOver;
      // A piece that has left the shop stays where it was recorded, unless that outlet has closed: then it can be moved,
      // so an undone loss or sale can bring it back on sale at an open outlet (review I1).
      if (gone && s.outlet.active) refuse("This piece has left the shop, so it can't be moved.");
      const r = await tx.specimen.updateMany({ where: { id: s.id, outletId: from.id, status: s.status }, data: { outletId: to.id } });
      if (r.count !== 1) refuse(CHANGED);
      await tx.inventoryMovement.create({
        data: {
          specimenId: s.id,
          type: "TRANSFER",
          quantityDelta: 0,
          fromStatus: s.status,
          toStatus: s.status,
          fromOutletId: from.id,
          toOutletId: to.id,
          reason: d.note || `Moved from ${from.name} to ${to.name}`,
          userId: actor.id,
        },
      });
      await audit(tx, actor, "coral.moved", s.code, { outlet: from.name }, { outlet: to.name, ...(d.note ? { note: d.note } : {}) });
      return { outlet: to.name };
    }, TX);
  });
}

export function duplicateCoral(actor: Actor, input: unknown): Promise<Result<{ code: string }>> {
  return run(async () => {
    const d = parse(z.object({ code, priceCents: cents, uploadIds }), input);
    const src = await loadCoral(prisma, d.code);
    return create(
      actor,
      { speciesId: src.productId, outletId: src.outletId, priceCents: d.priceCents, uploadIds: d.uploadIds, publish: false },
      "coral.created",
      {
        duplicateOf: d.code,
      },
    );
  });
}

export function updateCoral(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ code, priceCents: cents.optional(), sizeNote, notes }), input);
    return prisma.$transaction(async (tx) => {
      const s = await loadCoralLocked(tx, d.code);
      if (!EDITABLE.includes(s.status)) refuse("This coral is sold or in a checkout and can't be edited.");
      const priceChange = d.priceCents !== undefined && d.priceCents !== s.priceCents;
      // Staff may adjust a draft that was never published; after that, price changes need catalog.price.
      if (priceChange && s.firstPublishedAt) await requireCan(actor, "catalog.price", "Ask the Owner to change prices.");
      const sizeChange = d.sizeNote !== undefined && (d.sizeNote || null) !== s.sizeNote;
      const notesChange = d.notes !== undefined && (d.notes || null) !== s.specimenNotes;
      const data = {
        ...(priceChange ? { priceCents: d.priceCents } : {}),
        ...(sizeChange ? { sizeNote: d.sizeNote || null } : {}),
        ...(notesChange ? { specimenNotes: d.notes || null } : {}),
      };
      if (!Object.keys(data).length) return {};
      const r = await tx.specimen.updateMany({ where: { id: s.id, status: s.status }, data });
      if (r.count !== 1) refuse(CHANGED);
      await audit(tx, actor, "coral.updated", s.code, { priceCents: s.priceCents, sizeNote: s.sizeNote, notes: s.specimenNotes }, data);
      return {};
    });
  });
}

const STATUS_AUDIT: Record<Exclude<CoralAction, "discard">, string> = {
  publish: "coral.published",
  unpublish: "coral.unpublished",
  markSoldInStore: "coral.sold_in_store",
  markUnavailable: "coral.marked_unavailable",
  makeAvailable: "coral.made_available",
  undoSale: "coral.sale_undone",
  undoLost: "coral.loss_undone",
};

const statusSchema = z.object({
  code,
  action: z.enum(["publish", "unpublish", "markSoldInStore", "markUnavailable", "makeAvailable", "undoSale", "undoLost"]),
  reason: z.enum(["HOLD", "QUARANTINE", "LOST", "NOT_FOR_SALE"]).optional(),
  salePriceCents: cents.optional(),
  note: z.string().trim().max(300).optional(),
});

export function changeCoralStatus(actor: Actor, input: unknown): Promise<Result<{ status: SpecimenStatus }>> {
  return run(async () => {
    const d = parse(statusSchema, input);
    return prisma.$transaction(async (tx) => {
      const s = await loadCoralLocked(tx, d.code);
      const t = nextStatus(
        {
          status: s.status,
          soldChannel: s.soldChannel,
          unavailableReason: s.unavailableReason,
          firstPublishedAt: s.firstPublishedAt,
          photoCount: s._count.images,
        },
        d.action,
        { reason: d.reason },
      );
      if (!t.ok) refuse(s.status === "RESERVED" && s.reservedOrder ? `This coral is in a customer's checkout (${s.reservedOrder.number}).` : t.reason);
      if (!t.ok || t.to === "DELETED") return refuse("That isn't possible.");
      if (t.to === "AVAILABLE" && s.product.status === "ARCHIVED") refuse("This species is archived.");
      // Never back on sale at a closed outlet (review I1). The outlet is held still (FOR SHARE) until we commit, so a
      // close waits for us and then counts this piece as held.
      if (t.to === "AVAILABLE") {
        const [at] = await tx.$queryRaw<{ name: string; active: boolean }[]>`SELECT name, active FROM "Outlet" WHERE id = ${s.outletId} FOR SHARE`;
        if (!at?.active) refuse(`${at?.name ?? "Its outlet"} is closed. Move it to an open outlet first.`);
      }
      await requireCan(actor, t.permission, t.permission === "livestock.undoSale" ? "Only an Owner can undo this." : "You don't have permission to do that.");
      if (d.action === "markSoldInStore" && d.salePriceCents !== undefined && d.salePriceCents !== s.priceCents)
        await requireCan(actor, "catalog.price", OTHER_PRICE);
      const undo = d.action === "undoSale" || d.action === "undoLost";
      if (undo && !d.note) refuse("Say why you're undoing this.");

      const now = new Date();
      const to = t.to;
      const data: Prisma.SpecimenUpdateManyMutationInput = { status: to };
      let type: MovementType = "STATUS_CHANGE";
      let amountCents: number | undefined;
      switch (d.action) {
        case "publish":
          Object.assign(data, { publishedAt: now, firstPublishedAt: s.firstPublishedAt ?? now });
          break;
        case "markSoldInStore":
          amountCents = d.salePriceCents ?? s.priceCents;
          Object.assign(data, { soldChannel: "IN_STORE", soldAt: now, soldPriceCents: amountCents });
          type = "SALE_IN_STORE";
          break;
        case "markUnavailable":
          Object.assign(data, { unavailableReason: d.reason });
          if (d.reason === "LOST") type = "LIVESTOCK_LOSS";
          break;
        case "makeAvailable":
        case "undoLost":
          Object.assign(data, { unavailableReason: null });
          break;
        case "undoSale":
          Object.assign(data, { soldChannel: null, soldAt: null, soldPriceCents: null });
          break;
      }
      if (undo) type = "REVERSAL";
      const r = await tx.specimen.updateMany({ where: { id: s.id, status: s.status }, data });
      if (r.count !== 1) refuse(CHANGED);
      const reason = undo ? d.note : d.reason ? REASON_LABEL[d.reason] : d.note;
      await movement(tx, actor, s.id, type, s.status, to, { reason, ...(amountCents !== undefined ? { amountCents } : {}) });
      await audit(
        tx,
        actor,
        STATUS_AUDIT[d.action],
        s.code,
        { status: s.status },
        {
          status: to,
          ...(d.reason ? { reason: d.reason } : {}),
          ...(amountCents !== undefined ? { soldPriceCents: amountCents } : {}),
          ...(d.note ? { note: d.note } : {}),
        },
      );
      return { status: to };
    });
  });
}

export function discardDraft(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    const d = parse(z.object({ code }), input);
    const keys = await prisma.$transaction(async (tx) => {
      const s = await loadCoralLocked(tx, d.code);
      const t = nextStatus(
        {
          status: s.status,
          soldChannel: s.soldChannel,
          unavailableReason: s.unavailableReason,
          firstPublishedAt: s.firstPublishedAt,
          photoCount: s._count.images,
        },
        "discard",
      );
      if (!t.ok) refuse(t.reason);
      if (t.ok) await requireCan(actor, t.permission, NO_EDIT);
      const images = await tx.productImage.findMany({ where: { specimenId: s.id } });
      await tx.productImage.deleteMany({ where: { specimenId: s.id } });
      // A never-published draft never existed for shoppers: its own ledger rows go with it. The audit row stays.
      await tx.inventoryMovement.deleteMany({ where: { specimenId: s.id } });
      const r = await tx.specimen.deleteMany({ where: { id: s.id, status: "DRAFT", firstPublishedAt: null } });
      if (r.count !== 1) refuse(CHANGED);
      await audit(tx, actor, "coral.discarded", s.code, { status: "DRAFT", species: s.product.name }, undefined);
      return images.map((i) => i.r2KeyBase);
    });
    // After the commit: a storage failure is logged and leaves orphan files, never a failed discard.
    for (const k of keys) await deleteQuietly(k);
    return {};
  });
}

/**
 * Deletes a coral nothing depends on, with its photos, cart lines and ledger rows. Its ID stays used: SpecimenSequence is
 * never touched. Locks species (share) then coral, as ADR 0006 orders them.
 */
export function deleteCoral(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.delete", NO_DELETE);
    const d = parse(z.object({ code }), input);
    const keys = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT p.id FROM "Product" p JOIN "Specimen" s ON s."productId" = p.id WHERE s.code = ${d.code} FOR SHARE OF p`;
      const s = await loadCoralLocked(tx, d.code);
      const block = coralDeleteBlock({
        orderCount: await tx.orderItem.count({ where: { specimenId: s.id } }),
        status: s.status,
        reservedOrderId: s.reservedOrderId,
        unavailableReason: s.unavailableReason,
      });
      if (block) refuse(block);
      const images = await tx.productImage.findMany({ where: { specimenId: s.id }, select: { r2KeyBase: true } });
      await tx.cartItem.deleteMany({ where: { specimenId: s.id } });
      await tx.productImage.deleteMany({ where: { specimenId: s.id } });
      await tx.inventoryMovement.deleteMany({ where: { specimenId: s.id } });
      const r = await tx.specimen.deleteMany({ where: { id: s.id, status: s.status } });
      if (r.count !== 1) refuse(CHANGED);
      await audit(
        tx,
        actor,
        "coral.deleted",
        s.code,
        { species: s.product.name, status: s.status, priceCents: s.priceCents, outlet: s.outlet.name, photos: images.length },
        undefined,
      );
      return images.map((i) => i.r2KeyBase);
    }, TX);
    for (const k of keys) await deleteQuietly(k);
    return {};
  });
}

export function addCoralPhotos(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ code, uploadIds: z.array(z.string().min(1)).min(1).max(MAX_PHOTOS) }), input);
    return prisma.$transaction(async (tx) => {
      const s = await loadCoralLocked(tx, d.code);
      if (!EDITABLE.includes(s.status)) refuse("This coral is sold or in a checkout and can't be edited.");
      await attachUploads(tx, actor, { specimenId: s.id }, d.uploadIds, s._count.images, `${s.product.name} ${s.code}`);
      await audit(tx, actor, "coral.photos_added", s.code, undefined, { added: d.uploadIds.length });
      return {};
    }, TX);
  });
}

export function reorderCoralPhotos(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ code, imageIds: z.array(z.string().min(1)).min(1).max(MAX_PHOTOS) }), input);
    return prisma.$transaction(async (tx) => {
      const s = await loadCoralLocked(tx, d.code);
      const current = (await tx.productImage.findMany({ where: { specimenId: s.id } })).map((i) => i.id).sort();
      if (JSON.stringify([...d.imageIds].sort()) !== JSON.stringify(current)) refuse(CHANGED);
      for (const [i, id] of d.imageIds.entries()) await tx.productImage.update({ where: { id }, data: { sortOrder: i, isPrimary: i === 0 } });
      await audit(tx, actor, "coral.photos_reordered", s.code, undefined, { order: d.imageIds });
      return {};
    });
  });
}

async function imageWithCoral(tx: Tx, imageId: string) {
  const img = (await tx.productImage.findUnique({ where: { id: imageId }, include: { specimen: true } })) ?? refuse("That photo no longer exists.");
  if (!img.specimen) refuse("That photo no longer exists.");
  return { img, coral: img.specimen! };
}

export function setPhotoAltText(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ imageId: z.string().min(1), altText: z.string().trim().min(1, "Describe the photo.").max(200) }), input);
    return prisma.$transaction(async (tx) => {
      const { img, coral } = await imageWithCoral(tx, d.imageId);
      await tx.productImage.update({ where: { id: img.id }, data: { altText: d.altText } });
      await audit(tx, actor, "coral.photo_described", coral.code, { altText: img.altText }, { altText: d.altText });
      return {};
    });
  });
}

export function deleteCoralPhoto(actor: Actor, input: unknown): Promise<Result> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_EDIT);
    const d = parse(z.object({ imageId: z.string().min(1) }), input);
    const key = await prisma.$transaction(async (tx) => {
      // Lock the coral first, then read the photo again: a delete that ran just before ours is seen.
      const owner = (await tx.productImage.findUnique({ where: { id: d.imageId }, select: { specimenId: true } })) ?? refuse("That photo no longer exists.");
      if (owner.specimenId) await tx.$queryRaw`SELECT id FROM "Specimen" WHERE id = ${owner.specimenId} FOR UPDATE`;
      const { img, coral } = await imageWithCoral(tx, d.imageId);
      if (!EDITABLE.includes(coral.status)) refuse("This coral is sold or in a checkout and can't be edited.");
      const remaining = await tx.productImage.findMany({ where: { specimenId: coral.id, id: { not: img.id } }, orderBy: { sortOrder: "asc" } });
      if (coral.status !== "DRAFT" && remaining.length === 0) refuse("A coral on sale needs at least one photo.");
      await tx.productImage.delete({ where: { id: img.id } });
      for (const [i, r] of remaining.entries()) await tx.productImage.update({ where: { id: r.id }, data: { sortOrder: i, isPrimary: i === 0 } });
      await audit(tx, actor, "coral.photo_deleted", coral.code, { imageId: img.id }, undefined);
      return img.r2KeyBase;
    });
    await deleteQuietly(key);
    return {};
  });
}

// ── Reading ──

export type CoralListItem = {
  code: string;
  species: string;
  scientificName: string | null;
  categoryId: string;
  /** The coral category under Corals, e.g. "SPS". */
  topCategory: string;
  /** The path below the top category, e.g. "Acropora", or null when the species sits in the top category. */
  subCategory: string | null;
  priceCents: number;
  status: SpecimenStatus;
  primaryImageKey: string | null;
  publishedAt: Date | null;
  /** Whole days on sale: up to the sale for a sold coral, up to now otherwise. Null for drafts. */
  daysListed: number | null;
  reservedBy: string | null;
  reservedUntil: Date | null;
  soldAt: Date | null;
  soldPriceCents: number | null;
  soldChannel: "ONLINE" | "IN_STORE" | null;
  /** The outlet the piece is at (its full name). */
  outlet: string;
  outletId: string;
};

/** What the Excel sheet adds to a list item (listCorals with `details`). */
export type CoralListDetails = {
  sizeNote: string | null;
  notes: string | null;
  unavailableReason: UnavailableReason | null;
  /** Who recorded the in-store sale of a sold coral. */
  soldBy: string | null;
  /** The order number of an online sale. */
  orderNumber: string | null;
};

export type CoralCategoryOption = { id: string; name: string; depth: 1 | 2 | 3 | 4; parentId: string | null };
export type CoralFacets = {
  species: { id: string; name: string; count: number }[];
  categories: CoralCategoryOption[];
  /** Every outlet, open ones first (a closed one can still hold history). */
  outlets: { id: string; name: string; active: boolean }[];
};
type ListQuery = Omit<CoralQuery, "view">;
export type CoralList<I = CoralListItem> = { corals: I[]; counts: Record<SpecimenStatus, number>; facets: CoralFacets };

const DAY = 86_400_000;

/** Whole days a coral was on sale: until the sale for a sold one, until now for the rest. Drafts have none. */
function daysOnSale(s: { status: SpecimenStatus; publishedAt: Date | null; soldAt: Date | null }, now: number): number | null {
  if (!s.publishedAt || s.status === "DRAFT") return null;
  const end = s.status === "SOLD" && s.soldAt ? s.soldAt.getTime() : now;
  return Math.floor((end - s.publishedAt.getTime()) / DAY);
}

type CoralTree = {
  options: CoralCategoryOption[];
  path: Map<string, string[]>;
  /** The ids plus every category under them. Unknown ids simply match nothing. */
  withDescendants: (ids: string[]) => string[];
};

/**
 * The category tree for the Livestock filter, in tree order: Corals and Marine life as the two top groups
 * (depth 1), then their categories (depth 2) and sub-categories. `path` leaves the group off, so a coral's
 * top category is still "SPS" and a fish's is "Fish".
 */
async function coralTree(): Promise<CoralTree> {
  const all = await prisma.category.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  const options: CoralCategoryOption[] = [];
  const path = new Map<string, string[]>();
  const walk = (parentId: string, depth: number, trail: string[]) => {
    for (const c of all.filter((k) => k.parentId === parentId)) {
      const here = [...trail, c.name];
      options.push({ id: c.id, name: c.name, depth: depth as 2 | 3 | 4, parentId });
      path.set(c.id, here);
      if (depth < 4) walk(c.id, depth + 1, here);
    }
  };
  for (const slug of ["corals", "marine-life"]) {
    const root = all.find((c) => c.parentId === null && c.slug === slug);
    if (!root) continue;
    options.push({ id: root.id, name: root.name, depth: 1, parentId: null });
    walk(root.id, 2, []);
  }
  const children = new Map<string, string[]>();
  for (const c of all) if (c.parentId) children.set(c.parentId, [...(children.get(c.parentId) ?? []), c.id]);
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

/**
 * The ids of corals whose days on sale are in the range: published, not a draft, and counted to the sale for a
 * sold coral. Done in the database with bound parameters so the filter, the tab counts and the rows all agree.
 */
async function coralIdsByDays(days: NonNullable<ListQuery["days"]>): Promise<string[]> {
  const n = Prisma.sql`floor(extract(epoch from (CASE WHEN "status" = 'SOLD' THEN "soldAt" ELSE (now() AT TIME ZONE 'UTC') END - "publishedAt")) / 86400)`;
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT "id" FROM "Specimen"
    WHERE "status" <> 'DRAFT' AND "publishedAt" IS NOT NULL
      ${days.from !== undefined ? Prisma.sql`AND ${n} >= ${days.from}` : Prisma.empty}
      ${days.to !== undefined ? Prisma.sql`AND ${n} <= ${days.to}` : Prisma.empty}`);
  return rows.map((r) => r.id);
}

const between = <T>(r: { from?: T; to?: T } | undefined) =>
  r ? { ...(r.from !== undefined ? { gte: r.from } : {}), ...(r.to !== undefined ? { lte: r.to } : {}) } : undefined;

/** What coralWhere needs besides the query: the category tree and, with a days filter, the matching ids. */
export type CoralWhereContext = { withDescendants: (ids: string[]) => string[]; dayIds?: string[] };

/** One Prisma filter for the list's query. `except` leaves one filter out (for tab counts and the species list). */
export function coralWhere(q: ListQuery, ctx: CoralWhereContext, except?: "status" | "species"): Prisma.SpecimenWhereInput {
  const and: Prisma.SpecimenWhereInput[] = [];
  const text = q.q?.trim();
  if (text) and.push({ OR: [{ code: { contains: text, mode: "insensitive" } }, { product: { name: { contains: text, mode: "insensitive" } } }] });
  if (q.status?.length && except !== "status") and.push({ status: { in: q.status } });
  if (q.id) and.push({ code: { contains: q.id, mode: "insensitive" } });
  if (q.categoryIds?.length) and.push({ product: { categoryId: { in: ctx.withDescendants(q.categoryIds) } } });
  if (q.speciesIds?.length && except !== "species") and.push({ productId: { in: q.speciesIds } });
  if (q.outletIds?.length) and.push({ outletId: { in: q.outletIds } });
  if (q.price) and.push({ priceCents: between(q.price) });
  if (q.paid) and.push({ soldPriceCents: between(q.paid) });
  if (q.listed) and.push({ publishedAt: between(q.listed) });
  if (q.sold) and.push({ soldAt: between(q.sold) });
  if (q.days) and.push({ id: { in: ctx.dayIds ?? [] } });
  if (q.photos) and.push({ images: { none: {} } });
  return and.length ? { AND: and } : {};
}

/** The list's order: one sorted column (nulls last), ties broken by ID. Default: newest listed first. */
export function coralOrderBy(sort: ListQuery["sort"]): Prisma.SpecimenOrderByWithRelationInput[] {
  if (!sort) return [{ publishedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }, { code: "asc" }];
  const d = sort.dir;
  const by: Record<CoralSortKey, Prisma.SpecimenOrderByWithRelationInput> = {
    id: { code: d },
    category: { code: "asc" }, // re-sorted by the category's place in the tree in listCorals
    species: { product: { name: d } },
    price: { priceCents: d },
    status: { status: d },
    listed: { publishedAt: { sort: d, nulls: "last" } },
    days: { code: "asc" }, // re-sorted by days on sale (which stop at the sale) in listCorals
    sold: { soldAt: { sort: d, nulls: "last" } },
    paid: { soldPriceCents: { sort: d, nulls: "last" } },
  };
  return sort.key === "id" ? [by.id] : [by[sort.key], { code: "asc" }];
}

/**
 * The coral list for the Livestock page and the Excel export (one query, so they always agree).
 * With `details`, each item also carries what the sheet needs, read in the same query.
 */
export function listCorals(actor: Actor, query?: ListQuery): Promise<Result<CoralList>>;
export function listCorals(actor: Actor, query: ListQuery, opts: { details: true }): Promise<Result<CoralList<CoralListItem & CoralListDetails>>>;
export function listCorals(
  actor: Actor,
  query: ListQuery = {},
  opts: { details?: boolean } = {},
): Promise<Result<CoralList<CoralListItem & Partial<CoralListDetails>>>> {
  return run(async () => {
    await requireCan(actor, "livestock.status", "You don't have permission to see livestock.");
    const details = opts.details === true;
    const [tree, dayIds] = await Promise.all([coralTree(), query.days ? coralIdsByDays(query.days) : undefined]);
    const ctx: CoralWhereContext = { withDescendants: tree.withDescendants, dayIds };
    const where = coralWhere(query, ctx);
    const countWhere = coralWhere(query, ctx, "status");
    const speciesWhere = coralWhere(query, ctx, "species");
    const include = {
      product: true,
      outlet: { select: { name: true } },
      reservedOrder: { select: { number: true } },
      images: { where: { isPrimary: true }, take: 1 },
      ...(details
        ? {
            movements: { where: { type: "SALE_IN_STORE" as const }, orderBy: { createdAt: "desc" as const }, take: 1, select: { userId: true } },
            orderItems: { select: { id: true, order: { select: { number: true } } } },
          }
        : {}),
    };
    const [found, grouped, bySpecies, outlets] = await Promise.all([
      prisma.specimen.findMany({ where, orderBy: coralOrderBy(query.sort), include }),
      prisma.specimen.groupBy({ by: ["status"], where: countWhere, _count: true }),
      prisma.specimen.groupBy({ by: ["productId"], where: speciesWhere, _count: true }),
      prisma.outlet.findMany({ orderBy: [{ active: "desc" }, { sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true, active: true } }),
    ]);
    // movements and orderItems are only read with `details`, and then are the narrower selections above.
    type Row = Omit<(typeof found)[number], "movements" | "orderItems"> & {
      movements?: { userId: string | null }[];
      orderItems?: { id: string; order: { number: string } }[];
    };
    const rows = found as unknown as Row[];
    const now = Date.now();
    const counts = { DRAFT: 0, AVAILABLE: 0, RESERVED: 0, SOLD: 0, UNAVAILABLE: 0 } as Record<SpecimenStatus, number>;
    for (const g of grouped) counts[g.status] = g._count;
    // Ticked species stay in the list (count 0) even when the other filters leave none of their corals,
    // so they keep their names in the chips and the export, and can still be unticked.
    const speciesIds = [...new Set([...bySpecies.map((g) => g.productId), ...(query.speciesIds ?? [])])];
    const species = await prisma.product.findMany({ where: { id: { in: speciesIds }, inventoryModel: "SPECIMEN" }, select: { id: true, name: true } });
    const speciesCount = new Map(bySpecies.map((g) => [g.productId, g._count]));
    // Sorting by category follows the category shown (its place in the tree), then the ID; the database
    // orders by ID, so this is a stable re-sort of the rows already in ID order.
    if (query.sort?.key === "category") {
      const place = new Map(tree.options.map((c, i) => [c.id, i]));
      const sign = query.sort.dir === "asc" ? 1 : -1;
      rows.sort((a, b) => sign * ((place.get(a.product.categoryId) ?? 1e9) - (place.get(b.product.categoryId) ?? 1e9)) || (a.code < b.code ? -1 : 1));
    }
    // Sorting by days follows the days shown (which stop at the sale); drafts have none and come last.
    if (query.sort?.key === "days") {
      const sign = query.sort.dir === "asc" ? 1 : -1;
      const days = new Map(rows.map((r) => [r.code, daysOnSale(r, now)]));
      rows.sort((a, b) => {
        const [x, y] = [days.get(a.code)!, days.get(b.code)!];
        if (x === null || y === null) return x === y ? (a.code < b.code ? -1 : 1) : x === null ? 1 : -1;
        return sign * (x - y) || (a.code < b.code ? -1 : 1);
      });
    }
    // Who recorded each in-store sale (names aren't reachable through a relation, so one lookup).
    const saleUserIds = details ? [...new Set(rows.flatMap((r) => (r.movements?.[0]?.userId ? [r.movements[0].userId] : [])))] : [];
    const userNames = new Map(
      saleUserIds.length
        ? (await prisma.user.findMany({ where: { id: { in: saleUserIds } }, select: { id: true, name: true } })).map((u) => [u.id, u.name])
        : [],
    );
    return {
      counts,
      facets: {
        species: species.map((p) => ({ ...p, count: speciesCount.get(p.id) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name)),
        categories: tree.options,
        outlets,
      },
      corals: rows.map((s) => {
        const path = tree.path.get(s.product.categoryId) ?? [];
        const sold = s.status === "SOLD";
        const item: CoralListItem = {
          code: s.code,
          species: s.product.name,
          scientificName: s.product.scientificName,
          categoryId: s.product.categoryId,
          topCategory: path[0] ?? "",
          subCategory: path.length > 1 ? path.slice(1).join(" › ") : null,
          priceCents: s.priceCents,
          status: s.status,
          primaryImageKey: s.images[0]?.r2KeyBase ?? null,
          publishedAt: s.publishedAt,
          daysListed: daysOnSale(s, now),
          reservedBy: s.reservedOrder?.number ?? null,
          reservedUntil: s.reservedUntil,
          soldAt: s.soldAt,
          soldPriceCents: s.soldPriceCents,
          soldChannel: s.soldChannel,
          outlet: s.outlet.name,
          outletId: s.outletId,
        };
        if (!details) return item;
        const by = s.movements?.[0]?.userId;
        return {
          ...item,
          sizeNote: s.sizeNote,
          notes: s.specimenNotes,
          unavailableReason: s.unavailableReason,
          soldBy: sold && s.soldChannel === "IN_STORE" && by ? (userNames.get(by) ?? null) : null,
          orderNumber: sold && s.soldOrderItemId ? (s.orderItems?.find((o) => o.id === s.soldOrderItemId)?.order.number ?? null) : null,
        };
      }),
    };
  });
}

function historyLabel(action: string, after: Record<string, unknown> | null, before: unknown = null): string {
  const a = after ?? {};
  switch (action) {
    case "coral.created":
      return a.duplicateOf ? `Created as a copy of ${a.duplicateOf}` : a.status === "AVAILABLE" ? "Created and published" : "Created as a draft";
    case "coral.updated":
      return "Details edited";
    case "coral.published":
      return "Published";
    case "coral.unpublished":
      return "Unpublished";
    case "coral.sold_in_store":
      return `Sold in store for ${fmt(Number(a.soldPriceCents ?? 0))}`;
    case "coral.marked_unavailable":
      return `Marked unavailable: ${REASON_LABEL[a.reason as UnavailableReason] ?? ""}`;
    case "coral.made_available":
      return "Made available";
    case "coral.sale_undone":
      return `In-store sale undone: ${a.note ?? ""}`;
    case "coral.loss_undone":
      return `Restored after loss: ${a.note ?? ""}`;
    case "coral.order_cancelled":
      return `Order ${a.order ?? ""} cancelled: back on sale`;
    case "coral.lost_on_cancel":
      return `Not returnable after order ${a.order ?? ""} was cancelled: lost`;
    case "coral.photos_added":
      return `${a.added} photo${a.added === 1 ? "" : "s"} added`;
    case "coral.photos_reordered":
      return "Photos reordered";
    case "coral.photo_deleted":
      return "Photo deleted";
    case "coral.photo_described":
      return "Photo description changed";
    case "coral.moved":
      return `Moved from ${(before as { outlet?: string } | null)?.outlet ?? "another outlet"} to ${a.outlet ?? ""}`;
    default:
      return action;
  }
}

export function getCoral(actor: Actor, coralCode: string) {
  return run(async () => {
    await requireCan(actor, "livestock.status", "You don't have permission to see livestock.");
    const s = await loadCoral(prisma, coralCode);
    const [images, logs, soldLine] = await Promise.all([
      prisma.productImage.findMany({ where: { specimenId: s.id }, orderBy: { sortOrder: "asc" } }),
      prisma.auditLog.findMany({ where: { entityType: "coral", entityId: s.code }, orderBy: { createdAt: "desc" }, take: 100 }),
      // An online sale points at its order line: staff see the order number.
      s.status === "SOLD" && s.soldOrderItemId
        ? prisma.orderItem.findUnique({ where: { id: s.soldOrderItemId }, select: { order: { select: { number: true } } } })
        : null,
    ]);
    const deleteBlock = coralDeleteBlock({
      orderCount: await prisma.orderItem.count({ where: { specimenId: s.id } }),
      status: s.status,
      reservedOrderId: s.reservedOrderId,
      unavailableReason: s.unavailableReason,
    });
    const users = new Map(
      (
        await prisma.user.findMany({ where: { id: { in: logs.map((l) => l.actorUserId).filter((x): x is string => !!x) } }, select: { id: true, name: true } })
      ).map((u) => [u.id, u.name]),
    );
    return {
      coral: {
        id: s.id,
        code: s.code,
        deleteBlock,
        status: s.status,
        priceCents: s.priceCents,
        sizeNote: s.sizeNote,
        notes: s.specimenNotes,
        unavailableReason: s.unavailableReason,
        soldChannel: s.soldChannel,
        soldPriceCents: s.soldPriceCents,
        firstPublishedAt: s.firstPublishedAt,
        publishedAt: s.publishedAt,
        reservedBy: s.reservedOrder?.number ?? null,
        reservedUntil: s.reservedUntil,
        soldOrder: soldLine?.order.number ?? null,
        outlet: { id: s.outlet.id, name: s.outlet.name },
        species: { id: s.product.id, name: s.product.name, scientificName: s.product.scientificName },
        images: images.map((i) => ({ id: i.id, keyBase: i.r2KeyBase, altText: i.altText, isPrimary: i.isPrimary, width: i.width, height: i.height })),
        history: logs.map((l) => ({
          at: l.createdAt,
          label: historyLabel(l.action, l.after as Record<string, unknown> | null, l.before),
          by: (l.actorUserId && users.get(l.actorUserId)) || "System",
        })),
      },
    };
  });
}
