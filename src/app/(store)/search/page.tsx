/**
 * Search. Rendered on the server from `?q=` (Phase 4 spec, decision 13): every word must match a coral's
 * species, scientific name, ID (typing "0146" finds CF-SPS-0146), type or colour, or a product's name,
 * scientific name, brand or category. The box (SearchBox) keeps the address up to date as you type.
 */
import type { Metadata } from "next";
import { absoluteUrl } from "@/modules/storefront/seo";
import { ProductCard, SpecimenCard } from "@/components/store/cards";
import { search } from "@/modules/storefront/search";
import { SearchBox } from "./SearchBox";

export const dynamic = "force-dynamic";

/** Result pages change with every word typed, so they stay out of search engines even once the shop is indexable. */
export const metadata: Metadata = {
  title: "Search",
  description: "Search corals, marine life and equipment, or a specimen ID.",
  alternates: { canonical: absoluteUrl("/search") },
  robots: { index: false, follow: true },
};

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const raw = (await searchParams).q;
  const q = (Array.isArray(raw) ? raw[0] : raw) ?? "";
  const typed = q.trim().length >= 2;
  const results = await search(q);
  const total = results.corals.length + results.products.length;

  return (
    <div className="bg-surface">
      <div className="container-wide min-h-[80vh] pt-24 pb-24 lg:pt-28">
        <SearchBox initial={q} />

        {typed &&
          (total === 0 ? (
            <div className="py-24 text-center">
              <p className="t-h3">No results for &ldquo;{q}&rdquo;.</p>
              <p className="mt-2 text-fg-2">Try a common name like &ldquo;hammer&rdquo; or a specimen ID like &ldquo;0146&rdquo;.</p>
            </div>
          ) : (
            <div className="mt-12" aria-live="polite">
              <p className="t-small mb-6 text-fg-2">
                {total} result{total === 1 ? "" : "s"}
              </p>
              {results.corals.length > 0 && (
                <section className="mb-14">
                  <h2 className="t-h3 mb-5">Corals</h2>
                  <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4">
                    {results.corals.map((s) => (
                      <li key={s.code}>
                        <SpecimenCard s={s} className="h-full" />
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {results.products.length > 0 && (
                <section>
                  <h2 className="t-h3 mb-5">Marine life and equipment</h2>
                  <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4">
                    {results.products.map((p) => (
                      <li key={p.slug}>
                        <ProductCard p={p} className="h-full" />
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
