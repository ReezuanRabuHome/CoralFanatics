"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as storeDetails from "@/modules/store-details/service";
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

/** Store details show on every shop page, so the whole shop is revalidated, not only Settings. */
export async function updateStoreDetailsAction(input: unknown) {
  const actor = await requireActor();
  const r = await storeDetails.updateStoreDetails(actor, input);
  revalidatePath("/", "layout");
  revalidatePath("/admin/settings");
  return r;
}
