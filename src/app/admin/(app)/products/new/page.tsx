import type { Metadata } from "next";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { isActorAllowed, requirePermission } from "@/modules/auth/session";
import { listBrands } from "@/modules/catalog/brands";
import { listCategoryTree } from "@/modules/catalog/categories";
import { productCategoryChoices } from "../category-choices";
import { activeOutlets } from "@/modules/outlets/read";
import { inboxPick } from "@/modules/media/inbox";
import { ProductForm } from "../ProductForm";

export const metadata: Metadata = { title: "New product" };

export default async function NewProductPage({ searchParams }: { searchParams: Promise<{ inbox?: string | string[] }> }) {
  const actor = await requirePermission("catalog.edit");
  const [tree, brands, inbox] = await Promise.all([listCategoryTree(actor), listBrands(actor), searchParams.then((p) => inboxPick(actor, p.inbox))]);
  if (!tree.ok) throw new Error(tree.error);
  if (!brands.ok) throw new Error(brands.error);
  return (
    <div className="mx-auto max-w-[880px]">
      <Link href={inbox ? "/admin/inbox" : "/admin/products"} className="inline-flex min-h-11 items-center gap-1 text-fg-2 hover:text-fg">
        <ChevronLeft className="size-4" aria-hidden />
        {inbox ? "Photo inbox" : "Products"}
      </Link>
      <h1 className="font-heading text-[30px] leading-tight font-medium">New product</h1>
      <p className="mt-1 text-fg-2">Fish, invertebrates, equipment and additives, sold by the piece or pack. Corals are added on the Livestock page.</p>
      <ProductForm
        categories={productCategoryChoices(tree.groups)}
        brands={brands.brands.map((b) => ({ id: b.id, name: b.name }))}
        can={{
          publish: await isActorAllowed(actor, "catalog.publish"),
          archive: await isActorAllowed(actor, "catalog.archive"),
          price: await isActorAllowed(actor, "catalog.price"),
          // Nothing to delete until it is saved.
          delete: false,
        }}
        outlets={(await activeOutlets()).map((o) => ({ id: o.id, name: o.name }))}
        inbox={inbox}
      />
    </div>
  );
}
