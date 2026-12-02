import Link from "next/link";
import type { Metadata } from "next";
import { SpecimenCard, ProductCard } from "@/components/store/cards";
import { listCoralTypes, newCorals } from "@/modules/storefront/corals";
import { coralNavLabel } from "@/modules/storefront/map";
import { newLivestock } from "@/modules/storefront/products";
import { pageMetadata } from "@/modules/storefront/seo";
import { WordsIn } from "@/components/motion/Text";
import { chosenOutlet, OutletChips } from "@/components/store/OutletChips";
import { activeOutlets } from "@/modules/outlets/read";

export const metadata: Metadata = pageMetadata({
  title: "New arrivals",
  description: "The newest corals and marine life in the shop. Every coral is the exact piece you'll receive.",
  path: "/new-arrivals",
});

export const dynamic = "force-dynamic";

export default async function NewArrivalsPage({ searchParams }: { searchParams: Promise<{ outlet?: string | string[] }> }) {
  // Corals on sale or held in a checkout, newest first; sold ones are left out.
  const [allCorals, allLivestock, types, open, sp] = await Promise.all([newCorals(), newLivestock(4), listCoralTypes(), activeOutlets(), searchParams]);
  const outlets = open.map((o) => ({ slug: o.slug, name: o.shortName }));
  // The outlet filter (outlets design): corals at that outlet, fish and invertebrates with stock there.
  const outlet = chosenOutlet(sp.outlet, outlets);
  const available = outlet ? allCorals.filter((s) => s.outletSlug === outlet) : allCorals;
  const livestock = outlet ? allLivestock.filter((p) => p.stockAt.some((o) => o.slug === outlet)) : allLivestock;
  const groups = [
    { title: "Today", items: available.filter((s) => s.listedDaysAgo === 0) },
    { title: "This week", items: available.filter((s) => s.listedDaysAgo > 0 && s.listedDaysAgo <= 6) },
    { title: "Earlier", items: available.filter((s) => s.listedDaysAgo > 6) },
  ].filter((g) => g.items.length);

  return (
    <div className="bg-surface">
      <div className="container-wide pt-24 pb-24 lg:pt-28">
        <header className="mb-14">
          <h1 className="t-section">
            <WordsIn text="New arrivals" />
          </h1>
          <p className="t-sub mt-3 max-w-[46ch] text-fg-2">
            The newest corals and marine life in the shop. Every coral is the exact piece you&rsquo;ll receive.
          </p>
        </header>
        <OutletChips outlets={outlets} current={outlet} href={(o) => (o ? `/new-arrivals?outlet=${o}` : "/new-arrivals")} className="-mt-6 mb-12" />
        {groups.length === 0 && livestock.length === 0 && (
          <div className="py-16">
            <p className="t-h3">Nothing new this week.</p>
            <p className="mt-2 text-fg-2">
              Check back soon, or browse the corals:{" "}
              {types.map((t, i) => (
                <span key={t.slug}>
                  {i > 0 && ", "}
                  <Link href={`/corals/${t.slug}`} className="link">
                    {coralNavLabel(t.label)}
                  </Link>
                </span>
              ))}
              .
            </p>
          </div>
        )}
        {groups.map((g) => (
          <section key={g.title} className="mb-16">
            <h2 className="t-h3 mb-6 md:text-[24px]">
              {g.title} <span className="tabular font-normal text-fg-2">{g.items.length} pieces</span>
            </h2>
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4">
              {g.items.map((s, i) => (
                <li key={s.code} className="card-in" style={{ "--i": i } as React.CSSProperties}>
                  <SpecimenCard s={s} className="h-full" />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {livestock.length > 0 && (
          <section>
            <h2 className="t-h3 mb-6 md:text-[24px]">Fish and invertebrates</h2>
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4">
              {livestock.map((p) => (
                <li key={p.slug}>
                  <ProductCard p={p} className="h-full" />
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
