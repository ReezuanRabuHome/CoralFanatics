"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as settings from "./service";

/** Thin wrappers for the Settings screen. The service re-checks `settings.manage` and writes the audit row. */

export async function updateStaffPermissionsAction(input: unknown) {
  const actor = await requireActor();
  const r = await settings.updateStaffPermissions(actor, input);
  revalidatePath("/admin/settings");
  return r;
}

export async function updateNotificationsAction(input: unknown) {
  const actor = await requireActor();
  const r = await settings.updateNotifications(actor, input);
  revalidatePath("/admin/settings");
  return r;
}
