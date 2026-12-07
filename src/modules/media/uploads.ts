import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { Prisma, type PendingUpload } from "@/generated/prisma/client";
import type { Actor } from "@/modules/auth/session";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { ALREADY_IN_INBOX, INBOX_FULL, INBOX_TAKEN, MAX_INBOX, SLOT_EXPIRED } from "./inbox-rules";
import { PhotoError, processPhoto } from "./process";
import { deleteQuietly } from "./storage";

/**
 * Photo uploads: the browser asks for a one-time address (a "slot"), PUTs the file there, and the app
 * makes the display sizes straight away. Ready photos wait in the user's holding area until a coral is
 * saved; anything left unattached for 24 hours is deleted.
 *
 * Photo inbox (7 Dec): a slot may instead belong to an inbox batch. Those photos are shared by everyone with
 * catalog.edit, stay until used or deleted, don't count toward the per-person 40, and are capped at MAX_INBOX in all.
 * A photo whose bytes are already in the inbox is skipped (inboxHash is unique and set only while it is there).
 */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const SLOT_MINUTES = 10;
export const HOLD_HOURS = 24;
export const MAX_WAITING_UPLOADS = 40;
/** An inbox photo still unprocessed after this long was cut off by a restart (processing takes seconds). */
export const STUCK_MINUTES = 60;
const TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const hash = (t: string | Buffer) => createHash("sha256").update(t).digest("hex");
const isUniqueClash = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";
const TX = { maxWait: 15_000, timeout: 30_000 };

/** The checks an upload must pass before its bytes are read. Returns the waiting slot. */
async function waitingSlot(actor: Actor, token: string, contentType: string) {
  await requireCan(actor, "catalog.edit", "You don't have permission to add photos.");
  const slot = (await prisma.pendingUpload.findUnique({ where: { tokenHash: hash(token) } })) ?? refuse("This upload address isn't valid.");
  if (slot.userId !== actor.id) refuse("This upload address isn't yours.");
  if (slot.status !== "WAITING") refuse("This upload address has already been used.");
  if (slot.expiresAt.getTime() <= Date.now()) refuse(SLOT_EXPIRED);
  if (contentType.split(";")[0]!.trim() !== slot.contentType) refuse("The file type doesn't match.");
  return slot;
}

/** For the upload route: is this address usable, and how many bytes may it receive? Checked before reading the body. */
export function checkUploadSlot(actor: Actor, token: string, contentType: string): Promise<Result<{ maxBytes: number }>> {
  return run(async () => ({ maxBytes: (await waitingSlot(actor, token, contentType)).maxBytes }));
}

const inboxInput = z
  .object({
    batchId: z.string().min(1).max(40),
    fileName: z.string().trim().min(1, "The file has no name.").max(200, "The file name is too long."),
    seq: z.number().int().min(0).max(MAX_INBOX).optional(),
    sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .optional();

export function createUploadSlot(actor: Actor, input: unknown): Promise<Result<{ uploadId: string; uploadUrl: string; expiresAt: Date }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", "You don't have permission to add photos.");
    const d = parse(
      z.object({
        contentType: z.enum(TYPES, "Use a JPEG, PNG or WebP photo."),
        size: z.number().int().positive("The file is empty.").max(MAX_UPLOAD_BYTES, "Photos can be up to 25 MB."),
        inbox: inboxInput,
      }),
      input,
    );
    await purgeStaleUploads();
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SLOT_MINUTES * 60_000);
    const slot = { userId: actor.id, tokenHash: hash(token), contentType: d.contentType, maxBytes: d.size, expiresAt };
    const made = (id: string) => ({ uploadId: id, uploadUrl: `/api/uploads/${token}`, expiresAt });
    const inbox = d.inbox;
    if (inbox) {
      return prisma.$transaction(async (tx) => {
        const batch = await tx.inboxBatch.findUnique({ where: { id: inbox.batchId } });
        if (!batch || batch.userId !== actor.id) refuse("That upload batch isn't yours.");
        // The browser's own hash saves sending a file that is already there; the bytes are checked again on arrival.
        if (inbox.sha256 && (await tx.pendingUpload.findUnique({ where: { inboxHash: inbox.sha256 }, select: { id: true } }))) refuse(ALREADY_IN_INBOX);
        // One count at a time, so two people uploading together can't take the inbox past its limit.
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('photo-inbox'))`;
        const held = await tx.pendingUpload.count({
          where: { inboxBatchId: { not: null }, OR: [{ status: "READY" }, { status: "WAITING", expiresAt: { gt: new Date() } }] },
        });
        if (held >= MAX_INBOX) refuse(INBOX_FULL);
        return made((await tx.pendingUpload.create({ data: { ...slot, inboxBatchId: batch!.id, fileName: inbox.fileName, inboxSeq: inbox.seq ?? null } })).id);
      }, TX);
    }
    // Photos that arrived, plus slots still open. A slot that ran out unused was never a photo, so it doesn't count.
    const waiting = await prisma.pendingUpload.count({
      where: { userId: actor.id, inboxBatchId: null, OR: [{ status: "READY" }, { status: "WAITING", expiresAt: { gt: new Date() } }] },
    });
    if (waiting >= MAX_WAITING_UPLOADS)
      refuse(`You have ${MAX_WAITING_UPLOADS} photos waiting. Add them to a coral or product, or wait a day before uploading more.`);
    return made((await prisma.pendingUpload.create({ data: slot })).id);
  });
}

export function receiveUpload(
  actor: Actor,
  token: string,
  body: Buffer,
  contentType: string,
): Promise<Result<{ uploadId: string; width: number; height: number; warning?: string }>> {
  return run(async () => {
    const slot = await waitingSlot(actor, token, contentType);
    if (body.length > slot.maxBytes) refuse("The file is bigger than expected.");
    // Claim the slot first (one-time): a retried or replayed PUT can't make a second photo.
    const keyBase = `uploads/${slot.id}`;
    // An inbox photo whose bytes are already there is skipped, and its unused address let go.
    const inboxHash = slot.inboxBatchId ? hash(body) : null;
    const skip = async () => {
      await prisma.pendingUpload.deleteMany({ where: { id: slot.id, status: "WAITING" } });
      return refuse(ALREADY_IN_INBOX);
    };
    if (inboxHash && (await prisma.pendingUpload.findUnique({ where: { inboxHash }, select: { id: true } }))) await skip();
    let claimed: { count: number };
    try {
      claimed = await prisma.pendingUpload.updateMany({ where: { id: slot.id, status: "WAITING" }, data: { status: "READY", keyBase, inboxHash } });
    } catch (e) {
      // The same bytes arrived at the same moment in another upload: that one is the inbox's.
      if (isUniqueClash(e)) return skip();
      throw e;
    }
    if (claimed.count !== 1) refuse("This upload address has already been used.");
    try {
      // processPhoto works on one photo at a time in this process (a full-size phone photo can take a few hundred MB).
      const p = await processPhoto(body, keyBase);
      await prisma.pendingUpload.update({
        where: { id: slot.id },
        data: { width: p.width, height: p.height, dominantColour: p.dominantColour, blurDataUrl: p.blurDataUrl, warning: p.warning ?? null },
      });
      return { uploadId: slot.id, width: p.width, height: p.height, ...(p.warning ? { warning: p.warning } : {}) };
    } catch (e) {
      await prisma.pendingUpload.delete({ where: { id: slot.id } });
      if (e instanceof PhotoError) refuse(e.message);
      throw e;
    }
  });
}

/**
 * Moves ready photos onto an item, in the order given: the user's own form uploads, and photos from the shared Photo
 * inbox (anyone's). The take is one conditional update, so when two people save with the same inbox photo at once,
 * the second waits for the first, finds it gone and is refused (its whole save rolls back).
 */
export async function takeReadyUploads(tx: Prisma.TransactionClient, userId: string, uploadIds: string[]): Promise<PendingUpload[]> {
  if (!uploadIds.length) return [];
  if (new Set(uploadIds).size !== uploadIds.length) refuse("Each photo can only be added once.");
  const takeable = { id: { in: uploadIds }, status: "READY" as const, OR: [{ userId, inboxBatchId: null }, { inboxBatchId: { not: null } }] };
  const gone = async () =>
    refuse(
      (await tx.pendingUpload.count({ where: { id: { in: uploadIds }, inboxBatchId: { not: null } } }))
        ? INBOX_TAKEN
        : "Some photos are no longer available. Upload them again.",
    );
  const rows = await tx.pendingUpload.findMany({ where: { ...takeable, width: { not: null } } });
  if (rows.length !== uploadIds.length) await gone();
  const taken = await tx.pendingUpload.updateMany({ where: takeable, data: { status: "ATTACHED", inboxHash: null } });
  if (taken.count !== rows.length) await gone();
  return uploadIds.map((id) => rows.find((r) => r.id === id)!);
}

/**
 * Deletes unattached uploads older than 24 hours (files too), except photos in the Photo inbox, which stay until used
 * or deleted (an inbox address that was never used is still cleared). The rows go first, in one statement that
 * only matches unattached ones, and only those rows' files are removed: a photo being attached at the
 * same moment is either already attached (and untouched) or gone before it could be.
 */
export async function purgeStaleUploads(): Promise<number> {
  const cutoff = new Date(Date.now() - HOLD_HOURS * 3_600_000);
  const stale = await prisma.$queryRaw<{ keyBase: string | null }[]>`
    DELETE FROM "PendingUpload" WHERE "createdAt" < ${cutoff}
      AND ("status" = 'WAITING' OR ("status" = 'READY' AND "inboxBatchId" IS NULL)) RETURNING "keyBase"`;
  // The rows are gone already: a file storage can't delete now is logged and left (nothing serves it), and the rest go on.
  // An inbox photo whose processing never finished (the app stopped part way) is cleared after an hour: it can't be
  // seen or deleted, would count toward the inbox's limit and would block the same file going in again.
  const stuckCutoff = new Date(Date.now() - STUCK_MINUTES * 60_000);
  const stuck = await prisma.$queryRaw<{ keyBase: string | null }[]>`
    DELETE FROM "PendingUpload" WHERE "createdAt" < ${stuckCutoff}
      AND "status" = 'READY' AND "inboxBatchId" IS NOT NULL AND "width" IS NULL RETURNING "keyBase"`;
  stale.push(...stuck);
  for (const s of stale) if (s.keyBase) await deleteQuietly(s.keyBase);
  await prisma.pendingUpload.deleteMany({ where: { createdAt: { lt: cutoff }, status: "ATTACHED" } });
  return stale.length;
}
