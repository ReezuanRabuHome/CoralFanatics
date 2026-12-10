"use server";
import { revalidatePath } from "next/cache";
import { requireActor } from "@/modules/auth/session";
import * as brands from "./brands";
import * as categories from "./categories";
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

export async function deleteCategoryAction(input: unknown) {
  const actor = await requireActor();
  const r = await categories.deleteCategory(actor, input);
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

export async function deleteSpeciesAction(input: unknown) {
  const actor = await requireActor();
  const r = await species.deleteSpecies(actor, input);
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

export async function deleteProductAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.deleteProduct(actor, input);
  revalidatePath("/admin/products");
  return r;
}

export async function deleteProductSizeAction(input: unknown) {
  const actor = await requireActor();
  const r = await products.deleteProductSize(actor, input);
  revalidatePath("/admin/products");
  const id = (input as { productId?: unknown } | null)?.productId;
  if (typeof id === "string") revalidatePath(`/admin/products/${id}`);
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
