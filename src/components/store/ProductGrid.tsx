"use client";

/**
 * Sub-category chips, outlet chips + product grid. Filtering reads ?sub= and ?outlet= in the browser, so
 * the listing works as a static page (preview hosting) as well as on a server. An outlet keeps the products with
 * any size in stock there.
 */
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ProductCard } from "@/components/store/cards";
import { chosenOutlet, OutletChips, type OutletChip } from "@/components/store/OutletChips";
import { EquipmentTile } from "@/components/store/EquipmentTiles";
import type { ProductView } from "@/modules/storefront/types";

const chip = (on: boolean) =>
  `inline-flex h-9 items-center rounded-md px-4 text-[14px] whitespace-nowrap transition-colors ${on ? "bg-fg text-surface" : "bg-surface-3 text-fg hover:bg-line"}`;

export function ProductGrid({
  all,
  base,
  outlets = [],
  typeTiles = false,
}: {
  all: ProductView[];
  base: string;
  outlets?: OutletChip[];
  /** Equipment (livelier look, part G): before a type is chosen, a row of icon tiles for the types above the chips. */
  typeTiles?: boolean;
}) {
  const params = useSearchParams();
  const subs = [...new Set(all.map((p) => p.subCategory))].sort();
  const sub = params.get("sub");
  const active = sub && subs.includes(sub) ? sub : undefined;
  const outlet = chosenOutlet(params.get("outlet"), outlets);
  const items = all.filter((p) => (!active || p.subCategory === active) && (!outlet || p.stockAt.some((o) => o.slug === outlet)));
  /** The listing's address with this type and outlet. */
  const link = (s: string | undefined, o: string | undefined) => {
    const q = new URLSearchParams([...(s ? [["sub", s]] : []), ...(o ? [["outlet", o]] : [])]).toString();
    return q ? `${base}?${q}` : base;
  };

  return (
    <>
      {typeTiles && !active && subs.length > 1 && (
        <nav aria-label="Equipment types" className="no-scrollbar -mx-5 mb-6 overflow-x-auto px-5 py-1 md:mx-0 md:px-0">
          <ul className="flex gap-3 md:grid md:grid-cols-[repeat(auto-fill,minmax(180px,1fr))]">
            {subs.map((s) => (
              <li key={s} className="w-[150px] shrink-0 md:w-auto">
                <EquipmentTile label={s} href={link(s, outlet)} scroll={false} className="h-full" />
              </li>
            ))}
          </ul>
        </nav>
      )}
      {subs.length > 1 && (
        <nav aria-label="Filter by type" className={`no-scrollbar -mx-5 overflow-x-auto px-5 md:mx-0 md:px-0 ${outlets.length > 1 ? "mb-4" : "mb-8"}`}>
          <ul className="flex gap-2">
            <li>
              <Link href={link(undefined, outlet)} scroll={false} aria-current={!active ? "page" : undefined} className={chip(!active)}>
                All
              </Link>
            </li>
            {subs.map((s) => (
              <li key={s}>
                <Link href={link(s, outlet)} scroll={false} aria-current={active === s ? "page" : undefined} className={chip(active === s)}>
                  {s}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <OutletChips outlets={outlets} current={outlet} href={(o) => link(active, o)} className="mb-8" />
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
