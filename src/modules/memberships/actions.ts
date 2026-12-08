"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as members from "./service";

/** Thin wrappers for the Members screens. The service re-checks every permission and rule, and writes the audit row. */
const refresh = (id?: unknown) => {
  revalidatePath("/admin/customers/members");
  if (typeof id === "string" && /^[a-z0-9]{1,100}$/i.test(id)) revalidatePath(`/admin/customers/members/${id}`);
};
const idOf = (input: unknown) => (input && typeof input === "object" && "id" in input ? (input as { id: unknown }).id : undefined);

export async function addMemberAction(input: unknown) {
  const actor = await requireActor();
  const r = await members.addMember(actor, input);
  refresh(r.ok ? r.id : undefined);
  return r;
}

export async function updateMemberAction(input: unknown) {
  const actor = await requireActor();
  const r = await members.updateMember(actor, input);
  refresh(idOf(input));
  return r;
}

export async function changeMemberCodeAction(input: unknown) {
  const actor = await requireActor();
  const r = await members.changeMemberCode(actor, input);
  refresh(idOf(input));
  return r;
}

export async function renewMemberAction(input: unknown) {
  const actor = await requireActor();
  const r = await members.renewMember(actor, input);
  refresh(idOf(input));
  return r;
}

export async function endMemberAction(input: unknown) {
  const actor = await requireActor();
  const r = await members.endMember(actor, input);
  refresh(idOf(input));
  return r;
}

export async function setMemberCoverageAction(input: unknown) {
  const actor = await requireActor();
  const r = await members.setMemberCoverage(actor, input);
  refresh(idOf(input));
  return r;
}

export async function removeMemberDetailsAction(input: unknown) {
  const actor = await requireActor();
  const r = await members.removeMemberDetails(actor, input);
  refresh(idOf(input));
  return r;
}
