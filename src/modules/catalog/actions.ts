"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as brands from "./brands";
import * as categories from "./categories";
import * as imports from "./import";
import * as products from "./products";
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

export async function createBrandAction(input: unknown) {
  const actor = await requireActor();
  const r = await brands.createBrand(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function renameBrandAction(input: unknown) {
  const actor = await requireActor();
  const r = await brands.renameBrand(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function deleteBrandAction(input: unknown) {
  const actor = await requireActor();
  const r = await brands.deleteBrand(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function createProductAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.createProduct(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function updateProductAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.updateProduct(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function setInventoryModelAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.setInventoryModel(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function publishProductAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.publishProduct(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function unpublishProductAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.unpublishProduct(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function archiveProductAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.archiveProduct(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function restoreProductAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.restoreProduct(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function addProductPhotosAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.addProductPhotos(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function reorderProductPhotosAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.reorderProductPhotos(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function setProductPhotoAltTextAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.setProductPhotoAltText(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function setRepresentativeAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.setRepresentative(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function deleteProductPhotoAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.deleteProductPhoto(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function listBrandsAction() {
  const actor = await requireActor();
  return brands.listBrands(actor);
}

export async function getProductAction(id: string) {
  const actor = await requireActor();
  return products.getProduct(actor, id);
}

export async function bulkProductsAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.bulkProducts(actor, input);
  revalidatePath("/admin/products");
  return r;
}

/** The CSV file from the import form, as text: at most 1 MB and UTF-8 (checked here, on the server). */
async function readCsvUpload(form: FormData): Promise<{ ok: true; text: string; name: string } | { ok: false; error: string }> {
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return { ok: false, error: "Choose a CSV file." };
  if (file.size > imports.MAX_BYTES) return { ok: false, error: imports.TOO_BIG };
  const d = imports.decodeCsvFile(new Uint8Array(await file.arrayBuffer()));
  return d.ok ? { ok: true, text: d.text, name: file.name } : d;
}

export async function previewImportAction(form: FormData) {
  const actor = await requireActor();
  if (!(await imports.canImport(actor))) return { ok: false as const, error: imports.NO_IMPORT };
  const file = await readCsvUpload(form);
  if (!file.ok) return file;
  return imports.previewImport(actor, file.text);
}

export async function commitImportAction(form: FormData) {
  const actor = await requireActor();
  if (!(await imports.canImport(actor))) return { ok: false as const, error: imports.NO_IMPORT };
  const file = await readCsvUpload(form);
  if (!file.ok) return file;
  const r = await imports.commitImport(actor, file.text, file.name);
  revalidatePath("/admin/products");
  return r;
}
