import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { requirePermission } from "@/modules/auth/session";
import { listProductsBasic } from "@/modules/catalog/products";

export const metadata: Metadata = { title: "Products" };

const STATUS = { DRAFT: "Draft", PUBLISHED: "Published", ARCHIVED: "Archived" } as const;

/** A plain list for now: the sortable, filterable products table comes next (Task 6). */
export default async function ProductsPage() {
  const actor = await requirePermission("catalog.edit");
  const r = await listProductsBasic(actor);
  if (!r.ok) throw new Error(r.error);
  return (
    <div className="mx-auto max-w-[960px]">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-heading text-[30px] leading-tight font-medium">Products</h1>
          <p className="mt-1 text-fg-2">Fish, invertebrates, equipment and additives. Corals are on the Livestock page.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/brands" className="inline-flex h-11 items-center rounded-[6px] border border-field px-4 font-semibold text-fg hover:border-glow">
            Brands
          </Link>
          <Link
            href="/admin/products/new"
            className="inline-flex h-11 items-center gap-2 rounded-[6px] bg-accent px-4 font-semibold text-accent-fg hover:bg-[color-mix(in_oklab,var(--color-accent)_88%,var(--color-fg))]"
          >
            <Plus className="size-4" aria-hidden />
            New product
          </Link>
        </div>
      </div>
      {r.products.length === 0 ? (
        <p className="mt-8 text-fg-2">No products yet.</p>
      ) : (
        <ul className="mt-6 divide-y divide-line rounded-[10px] border border-line bg-surface-2">
          {r.products.map((p) => (
            <li key={p.id}>
              <Link
                href={`/admin/products/${p.id}`}
                className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 hover:bg-surface-3"
              >
                <span className="font-semibold">{p.name}</span>
                <span className="text-[13px] text-fg-2">
                  {p.categoryName} · {p.sizes} size{p.sizes === 1 ? "" : "s"} · {STATUS[p.status]}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
