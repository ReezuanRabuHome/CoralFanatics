import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/lib/db";
import type { PendingUpload, Prisma } from "@/generated/prisma/client";
import type { Actor } from "@/modules/auth/session";
import { parse, refuse, requireCan, run, type Result } from "@/modules/shared/service";
import { limitConcurrency } from "@/lib/queue";
import { PhotoError, processPhoto } from "./process";
import { mediaStorage } from "./storage";

/**
 * Photo uploads: the browser asks for a one-time address (a "slot"), PUTs the file there, and the app
 * makes the display sizes straight away. Ready photos wait in the user's holding area until a coral is
 * saved; anything left unattached for 24 hours is deleted.
 */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const SLOT_MINUTES = 10;
export const HOLD_HOURS = 24;
const TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const hash = (t: string) => createHash("sha256").update(t).digest("hex");
// A full-size phone photo can take a few hundred MB to decode: at most two are processed at once.
const processing = limitConcurrency(2);

/** The checks an upload must pass before its bytes are read. Returns the waiting slot. */
async function waitingSlot(actor: Actor, token: string, contentType: string) {
  await requireCan(actor, "catalog.edit", "You don't have permission to add photos.");
  const slot = (await prisma.pendingUpload.findUnique({ where: { tokenHash: hash(token) } })) ?? refuse("This upload address isn't valid.");
  if (slot.userId !== actor.id) refuse("This upload address isn't yours.");
  if (slot.status !== "WAITING") refuse("This upload address has already been used.");
  if (slot.expiresAt.getTime() <= Date.now()) refuse("This upload address has expired.");
  if (contentType.split(";")[0]!.trim() !== slot.contentType) refuse("The file type doesn't match.");
  return slot;
}

/** For the upload route: is this address usable, and how many bytes may it receive? Checked before reading the body. */
export function checkUploadSlot(actor: Actor, token: string, contentType: string): Promise<Result<{ maxBytes: number }>> {
  return run(async () => ({ maxBytes: (await waitingSlot(actor, token, contentType)).maxBytes }));
}

export function createUploadSlot(actor: Actor, input: unknown): Promise<Result<{ uploadId: string; uploadUrl: string; expiresAt: Date }>> {
  return run(async () => {
    await requireCan(actor, "catalog.edit", "You don't have permission to add photos.");
    const d = parse(
      z.object({
        contentType: z.enum(TYPES, "Use a JPEG, PNG or WebP photo."),
        size: z.number().int().positive("The file is empty.").max(MAX_UPLOAD_BYTES, "Photos can be up to 25 MB."),
      }),
      input,
    );
    await purgeStaleUploads();
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SLOT_MINUTES * 60_000);
    const row = await prisma.pendingUpload.create({
      data: { userId: actor.id, tokenHash: hash(token), contentType: d.contentType, maxBytes: d.size, expiresAt },
    });
    return { uploadId: row.id, uploadUrl: `/api/uploads/${token}`, expiresAt };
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
    const claimed = await prisma.pendingUpload.updateMany({ where: { id: slot.id, status: "WAITING" }, data: { status: "READY", keyBase } });
    if (claimed.count !== 1) refuse("This upload address has already been used.");
    try {
      const p = await processing(() => processPhoto(body, keyBase));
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

/** Moves the user's ready photos out of the holding area, in the order given. */
export async function takeReadyUploads(tx: Prisma.TransactionClient, userId: string, uploadIds: string[]): Promise<PendingUpload[]> {
  if (!uploadIds.length) return [];
  if (new Set(uploadIds).size !== uploadIds.length) refuse("Each photo can only be added once.");
  const rows = await tx.pendingUpload.findMany({ where: { id: { in: uploadIds }, userId, status: "READY", width: { not: null } } });
  if (rows.length !== new Set(uploadIds).size) refuse("Some photos are no longer available. Upload them again.");
  const taken = await tx.pendingUpload.updateMany({ where: { id: { in: uploadIds }, userId, status: "READY" }, data: { status: "ATTACHED" } });
  if (taken.count !== rows.length) refuse("Some photos are no longer available. Upload them again.");
  return uploadIds.map((id) => rows.find((r) => r.id === id)!);
}

/** Deletes unattached uploads older than 24 hours (files too). Attached photos are never touched. */
export async function purgeStaleUploads(): Promise<number> {
  const cutoff = new Date(Date.now() - HOLD_HOURS * 3_600_000);
  const stale = await prisma.pendingUpload.findMany({ where: { createdAt: { lt: cutoff }, status: { in: ["WAITING", "READY"] } } });
  for (const s of stale) if (s.keyBase) await mediaStorage().delete(s.keyBase);
  await prisma.pendingUpload.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
  await prisma.pendingUpload.deleteMany({ where: { createdAt: { lt: cutoff }, status: "ATTACHED" } });
  return stale.length;
}
