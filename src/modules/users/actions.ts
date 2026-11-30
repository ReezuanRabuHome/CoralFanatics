"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as users from "./service";

/** Thin wrappers for the Users & roles page. The service re-checks every rule; these only resolve who is asking. */

export async function inviteUserAction(input: unknown) {
  const actor = await requireActor();
  const r = await users.inviteUser(actor, input);
  revalidatePath("/admin/users");
  return r;
}

export async function revokeInviteAction(input: unknown) {
  const actor = await requireActor();
  const r = await users.revokeInvite(actor, input);
  revalidatePath("/admin/users");
  return r;
}

export async function changeRoleAction(input: unknown) {
  const actor = await requireActor();
  const r = await users.changeRole(actor, input);
  revalidatePath("/admin/users");
  return r;
}

export async function setUserStatusAction(input: unknown) {
  const actor = await requireActor();
  const r = await users.setUserStatus(actor, input);
  revalidatePath("/admin/users");
  return r;
}

export async function setTwoFactorRequiredAction(input: unknown) {
  const actor = await requireActor();
  const r = await users.setTwoFactorRequired(actor, input);
  revalidatePath("/admin/users");
  return r;
}

export async function generateResetLinkAction(input: unknown) {
  const actor = await requireActor();
  return users.generateResetLink(actor, input);
}

export async function clearTwoFactorAction(input: unknown) {
  const actor = await requireActor();
  const r = await users.clearTwoFactor(actor, input);
  revalidatePath("/admin/users");
  return r;
}

export async function setUsersGrantAction(input: unknown) {
  const actor = await requireActor();
  const r = await users.setUsersGrant(actor, input);
  revalidatePath("/admin/users");
  return r;
}
