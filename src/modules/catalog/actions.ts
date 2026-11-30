"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as categories from "./categories";
import * as species from "./species";

/** Thin wrappers for the catalogue screens. The services re-check every rule. */

export async function createCategoryAction(input: unknown) {
  const actor = await requireActor();
  const r = await categories.createCategory(actor, input);
  revalidatePath("/admin/categories");
  return r;
}

export async function renameCategoryAction(input: unknown) {
  const actor = await requireActor();
  const r = await categories.renameCategory(actor, input);
  revalidatePath("/admin/categories");
  return r;
}

export async function setCategoryCodeAction(input: unknown) {
  const actor = await requireActor();
  const r = await categories.setCategoryCode(actor, input);
  revalidatePath("/admin/categories");
  return r;
}

export async function moveCategoryAction(input: unknown) {
  const actor = await requireActor();
  const r = await categories.moveCategory(actor, input);
  revalidatePath("/admin/categories");
  return r;
}

export async function setCategoryHiddenAction(input: unknown) {
  const actor = await requireActor();
  const r = await categories.setCategoryHidden(actor, input);
  revalidatePath("/admin/categories");
  return r;
}

export async function createSpeciesAction(input: unknown) {
  const actor = await requireActor();
  const r = await species.createSpecies(actor, input);
  revalidatePath("/admin/species");
  return r;
}

export async function updateSpeciesAction(input: unknown) {
  const actor = await requireActor();
  const r = await species.updateSpecies(actor, input);
  revalidatePath("/admin/species");
  return r;
}

export async function archiveSpeciesAction(input: unknown) {
  const actor = await requireActor();
  const r = await species.archiveSpecies(actor, input);
  revalidatePath("/admin/species");
  return r;
}
