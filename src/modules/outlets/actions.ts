"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as outlets from "./service";

/** Thin wrappers for Settings → Outlets. The service re-checks `settings.manage`, the rules, and writes the audit row. */
const refresh = () => {
  revalidatePath("/admin/settings/outlets");
  revalidatePath("/", "layout");
};

export async function createOutletAction(input: unknown) {
  const actor = await requireActor();
  const r = await outlets.createOutlet(actor, input);
  refresh();
  return r;
}

export async function updateOutletAction(input: unknown) {
  const actor = await requireActor();
  const r = await outlets.updateOutlet(actor, input);
  refresh();
  return r;
}

export async function closeOutletAction(input: unknown) {
  const actor = await requireActor();
  const r = await outlets.closeOutlet(actor, input);
  refresh();
  return r;
}

export async function reopenOutletAction(input: unknown) {
  const actor = await requireActor();
  const r = await outlets.reopenOutlet(actor, input);
  refresh();
  return r;
}
