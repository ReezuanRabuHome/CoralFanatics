import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listBrands } from "@/modules/catalog/brands";
import { listCategoryTree, type CategoryNode } from "@/modules/catalog/categories";
import { getProduct } from "@/modules/catalog/products";
import { productCategoryChoices } from "../category-choices";
import { activeOutlets } from "@/modules/outlets/read";
import { ProductForm } from "../ProductForm";
import type { EditorProduct } from "../types";
import { ProductStock } from "./ProductStock";

/** True when the category, or one above it, carries an ID code. */
function hasCodedAncestor(groups: CategoryNode[], categoryId: string, coded = false): boolean {
  for (const n of groups) {
    const here = coded || n.specimenCode !== null;
    if (n.id === categoryId) return here;
    if (hasCodedAncestor(n.children, categoryId, here)) return true;
  }
  return false;
}

export const metadata: Metadata = { title: "Product" };

export default async function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePermission("catalog.edit");
  const [r, tree, brands] = await Promise.all([getProduct(actor, (await params).id), listCategoryTree(actor), listBrands(actor)]);
  // A product that is gone, or a coral (those open on the Livestock page), is a plain "not found".
  if (!r.ok) notFound();
  if (!tree.ok) throw new Error(tree.error);
  if (!brands.ok) throw new Error(brands.error);
  const p = r.product;
  const choices = productCategoryChoices(tree.groups);
  const categoryHasCode = hasCodedAncestor(tree.groups, p.categoryId);
  return (
    <div className="mx-auto max-w-[880px]">
      <Link href="/admin/products" className="inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        Products
      </Link>
      <h1 className="font-heading text-[30px] leading-tight font-medium">{p.name}</h1>
      <p className="mt-1 text-fg-2">
        {choices.find((c) => c.id === p.categoryId)?.label ?? p.categoryName}
        {p.brandName ? ` · ${p.brandName}` : ""}
      </p>
      <ProductForm
        product={p as EditorProduct}
        variants={r.variants}
        photos={r.photos}
        history={r.history}
        categories={choices}
        categoryHasCode={categoryHasCode}
        brands={brands.brands.map((b) => ({ id: b.id, name: b.name }))}
        can={{
          publish: await isActorAllowed(actor, "catalog.publish"),
          archive: await isActorAllowed(actor, "catalog.archive"),
          price: await isActorAllowed(actor, "catalog.price"),
          delete: await isActorAllowed(actor, "catalog.delete"),
        }}
        outlets={(await activeOutlets()).map((o) => ({ id: o.id, name: o.name }))}
      />
      {(await isActorAllowed(actor, "inventory.adjust")) && <ProductStock actor={actor} productId={p.id} />}
    </div>
  );
}
