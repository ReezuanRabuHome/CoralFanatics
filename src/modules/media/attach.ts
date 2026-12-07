import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { Actor } from "@/modules/auth/session";
import { writeAudit } from "@/modules/audit/audit";
import { refuse } from "@/modules/shared/service";
import { takeReadyUploads } from "./uploads";

export const MAX_PHOTOS = 8;

/** Who the photos belong to: a unique coral, or a counted product. */
export type PhotoOwner = { specimenId: string } | { productId: string };

/**
 * Moves the actor's ready uploads (and any Photo inbox photos) onto a coral or product, after the ones it
 * already has. The first photo of an owner with none is the primary one. Callers take the owner's row lock first.
 * `representativeIds` are upload ids to flag as "Representative photo" (livestock products only; the caller checks).
 */
export async function attachUploads(
  tx: Prisma.TransactionClient,
  actor: Actor,
  owner: PhotoOwner,
  ids: string[],
  existing: number,
  altBase: string,
  representativeIds: ReadonlySet<string> = new Set(),
): Promise<void> {
  if (existing + ids.length > MAX_PHOTOS) refuse(`${"specimenId" in owner ? "A coral" : "A product"} can have at most 8 photos.`);
  const uploads = await takeReadyUploads(tx, actor.id, ids);
  for (const [i, u] of uploads.entries()) {
    await tx.productImage.create({
      data: {
        ...owner,
        r2KeyBase: u.keyBase!,
        width: u.width!,
        height: u.height!,
        dominantColour: u.dominantColour,
        blurDataUrl: u.blurDataUrl,
        altText: altBase,
        sortOrder: existing + i,
        isPrimary: existing === 0 && i === 0,
        isRepresentative: representativeIds.has(u.id),
      },
    });
  }
  const fromInbox = uploads.filter((u) => u.inboxBatchId);
  if (fromInbox.length)
    await writeAudit(
      {
        actorUserId: actor.id,
        actorType: "USER",
        action: "inbox.photos_used",
        entityType: "photo-inbox",
        entityId: "inbox",
        after: { photos: fromInbox.length, ...owner, ids: fromInbox.map((u) => u.id), fileNames: fromInbox.map((u) => u.fileName) },
      },
      tx,
    );
}
