import "server-only";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { limitConcurrency } from "@/lib/queue";
import { writeAudit } from "@/modules/audit/audit";
import type { Actor } from "@/modules/auth/session";
import { parse, requireCan, run, type Result } from "@/modules/shared/service";
import { inboxIdsFrom, MAX_DELETE, MAX_INBOX, PHOTOS_PER_ITEM, type InboxPick } from "./inbox-rules";
import { deleteQuietly } from "./storage";

/**
 * The Photo inbox (design 2026-12-07): one shared list of photos waiting to become corals or products. The photos are
 * PendingUpload rows of an InboxBatch; uploads.ts receives them and takeReadyUploads moves them onto an item. This file
 * starts batches, lists the inbox, reads the photos ticked for a form, and deletes. Every call needs catalog.edit.
 */
const NO_PERMISSION = "You don't have permission to manage photos.";
const TX = { maxWait: 15_000, timeout: 30_000 };

export type InboxPhoto = { id: string; keyBase: string; fileName: string; addedBy: string; addedAt: Date; warning: string | null };

/** Photos in the inbox: processed and not yet used. */
const inInbox = { inboxBatchId: { not: null }, status: "READY" as const, width: { not: null } };

/** One drop or pick of files. Its time orders the inbox, and it is the upload's audit row. */
export function startInboxBatch(actor: Actor, input: unknown): Promise<Result<{ batchId: string }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const d = parse(z.object({ files: z.number().int().min(1).max(MAX_INBOX, "Up to 2,000 photos at a time.") }), input);
    return prisma.$transaction(async (tx) => {
      const b = await tx.inboxBatch.create({ data: { userId: actor.id, fileCount: d.files } });
      await writeAudit(
        { actorUserId: actor.id, actorType: "USER", action: "inbox.upload_started", entityType: "photo-inbox", entityId: b.id, after: { files: d.files } },
        tx,
      );
      return { batchId: b.id };
    }, TX);
  });
}

/** Everything in the inbox, oldest upload first, then by file name (photos of one piece taken together sit together). */
export function listInbox(actor: Actor): Promise<Result<{ photos: InboxPhoto[] }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const rows = await prisma.pendingUpload.findMany({
      where: inInbox,
      select: { id: true, keyBase: true, fileName: true, createdAt: true, warning: true, inboxBatch: { select: { userId: true } } },
      orderBy: [{ inboxBatch: { createdAt: "asc" } }, { inboxSeq: { sort: "asc", nulls: "last" } }, { fileName: "asc" }, { id: "asc" }],
    });
    const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.inboxBatch!.userId))] } }, select: { id: true, name: true } });
    const name = new Map(users.map((u) => [u.id, u.name]));
    return {
      photos: rows.map((r) => ({
        id: r.id,
        keyBase: r.keyBase!,
        fileName: r.fileName ?? "",
        addedBy: name.get(r.inboxBatch!.userId) ?? "Someone",
        addedAt: r.createdAt,
        warning: r.warning,
      })),
    };
  });
}

/** The ticked photos still in the inbox, in the order ticked (at most 8), and how many of them are gone. */
export function inboxPhotosFor(actor: Actor, ids: string[]): Promise<Result<{ photos: { id: string; keyBase: string }[]; missing: number }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const wanted = [...new Set(ids.filter((id) => /^[A-Za-z0-9_-]{1,40}$/.test(id)))].slice(0, PHOTOS_PER_ITEM);
    const rows = await prisma.pendingUpload.findMany({ where: { id: { in: wanted }, ...inInbox }, select: { id: true, keyBase: true } });
    const photos = wanted.flatMap((id) => rows.filter((r) => r.id === id).map((r) => ({ id: r.id, keyBase: r.keyBase! })));
    return { photos, missing: wanted.length - photos.length };
  });
}

/**
 * Deletes ticked inbox photos (files too). Only photos still in the inbox go: one that someone has just used is left
 * on its item. The rows go first with the audit row; files are removed after, quietly on a storage error.
 */
export function deleteInboxPhotos(actor: Actor, input: unknown): Promise<Result<{ deleted: number }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", NO_PERMISSION);
    const d = parse(
      z.object({
        ids: z.array(z.string().min(1).max(40)).min(1, "Tick at least one photo.").max(MAX_DELETE, `Delete up to ${MAX_DELETE} photos at a time.`),
      }),
      input,
    );
    const gone = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; keyBase: string | null; fileName: string | null }[]>`
        DELETE FROM "PendingUpload"
        WHERE id = ANY(${d.ids}::text[]) AND "inboxBatchId" IS NOT NULL AND "status" = 'READY' AND "width" IS NOT NULL
        RETURNING id, "keyBase", "fileName"`;
      if (rows.length)
        await writeAudit(
          {
            actorUserId: actor.id,
            actorType: "USER",
            action: "inbox.photos_deleted",
            entityType: "photo-inbox",
            entityId: "inbox",
            after: { deleted: rows.length, ids: rows.map((r) => r.id), fileNames: rows.map((r) => r.fileName) },
          },
          tx,
        );
      return rows;
    }, TX);
    // A few at a time: each photo is several files (and several calls to R2).
    const files = limitConcurrency(4);
    await Promise.all(gone.map((g) => (g.keyBase ? files(() => deleteQuietly(g.keyBase!)) : null)));
    return { deleted: gone.length };
  });
}

/** For the New coral and New product pages: the photos ticked in the inbox (?inbox=…), or undefined when none were. */
export async function inboxPick(actor: Actor, param: string | string[] | undefined): Promise<InboxPick | undefined> {
  const ids = inboxIdsFrom(param);
  if (!ids.length) return undefined;
  const r = await inboxPhotosFor(actor, ids);
  return r.ok ? { photos: r.photos.map((p) => ({ uploadId: p.id, keyBase: p.keyBase })), missing: r.missing } : undefined;
}
