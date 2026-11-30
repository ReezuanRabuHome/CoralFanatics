"use client";

/**
 * Sub-category chips + product grid. Filtering reads ?sub= in the browser, so
 * the listing works as a static page (preview hosting) as well as on a server.
 */
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ProductCard } from "@/components/store/cards";
import type { ProductView } from "@/modules/storefront/types";

const chip = (on: boolean) =>
  `inline-flex h-9 items-center rounded-md px-4 text-[14px] whitespace-nowrap transition-colors ${on ? "bg-fg text-surface" : "bg-surface-3 text-fg hover:bg-line"}`;

export function ProductGrid({ all, base }: { all: ProductView[]; base: string }) {
  const params = useSearchParams();
  const subs = [...new Set(all.map((p) => p.subCategory))].sort();
  const sub = params.get("sub");
  const active = sub && subs.includes(sub) ? sub : undefined;
  const items = active ? all.filter((p) => p.subCategory === active) : all;

  return (
    <>
      {subs.length > 1 && (
        <nav aria-label="Filter by type" className="no-scrollbar -mx-5 mb-8 overflow-x-auto px-5 md:mx-0 md:px-0">
          <ul className="flex gap-2">
            <li>
              <Link href={base} scroll={false} aria-current={!active ? "page" : undefined} className={chip(!active)}>
                All
              </Link>
            </li>
            {subs.map((s) => (
              <li key={s}>
                <Link
                  href={`${base}?sub=${encodeURIComponent(s)}`}
                  scroll={false}
                  aria-current={active === s ? "page" : undefined}
                  className={chip(active === s)}
                >
                  {s}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {items.length === 0 ? (
        <p className="py-20 text-center text-fg-2">
          Nothing here at the moment.{" "}
          <Link href={base} className="link">
            See everything
          </Link>
        </p>
      ) : (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4">
          {items.map((p, i) => (
            <li key={p.slug} className="card-in" style={{ "--i": i } as React.CSSProperties}>
              <ProductCard p={p} className="h-full" />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Shown before the browser has read ?sub= (and to search engines): everything. */
export function ProductGridFallback({ all }: { all: ProductView[] }) {
  return (
    <ul className="mt-[68px] grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4">
      {all.map((p) => (
        <li key={p.slug}>
          <ProductCard p={p} className="h-full" />
        </li>
      ))}
    </ul>
  );
}
