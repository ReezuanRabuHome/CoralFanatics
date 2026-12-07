"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as inbox from "./inbox";

/** Thin wrappers for the Photo inbox page. The service re-checks every rule. */

export async function startInboxBatchAction(input: unknown) {
  const actor = await requireActor();
  return inbox.startInboxBatch(actor, input);
}

export async function deleteInboxPhotosAction(input: unknown) {
  const actor = await requireActor();
  const r = await inbox.deleteInboxPhotos(actor, input);
  revalidatePath("/admin/inbox");
  return r;
}
