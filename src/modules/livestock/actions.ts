"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as corals from "./service";

/** Thin wrappers for the livestock screens. The service re-checks every rule. */
const refresh = (code?: string) => {
  revalidatePath("/admin/livestock");
  if (code) revalidatePath(`/admin/livestock/${code}`);
};
const codeOf = (input: unknown) => (input && typeof input === "object" && "code" in input ? String((input as { code: unknown }).code) : undefined);

export async function createCoralAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.createCoral(actor, input);
  refresh();
  return r;
}

export async function duplicateCoralAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.duplicateCoral(actor, input);
  refresh();
  return r;
}

export async function updateCoralAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.updateCoral(actor, input);
  refresh(codeOf(input));
  return r;
}

export async function changeCoralStatusAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.changeCoralStatus(actor, input);
  refresh(codeOf(input));
  return r;
}

export async function moveCoralAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.moveCoral(actor, input);
  refresh(codeOf(input));
  return r;
}

export async function discardDraftAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.discardDraft(actor, input);
  refresh();
  return r;
}

export async function deleteCoralAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.deleteCoral(actor, input);
  refresh();
  return r;
}

export async function addCoralPhotosAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.addCoralPhotos(actor, input);
  refresh(codeOf(input));
  return r;
}

export async function reorderCoralPhotosAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.reorderCoralPhotos(actor, input);
  refresh(codeOf(input));
  return r;
}

export async function setPhotoAltTextAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.setPhotoAltText(actor, input);
  refresh();
  return r;
}

export async function deleteCoralPhotoAction(input: unknown) {
  const actor = await requireActor();
  const r = await corals.deleteCoralPhoto(actor, input);
  refresh();
  return r;
}
