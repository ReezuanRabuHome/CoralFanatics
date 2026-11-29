import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Photo } from "@/components/Photo";
import { Badge } from "@/components/brand/Badge";
import { HeroExpand } from "@/components/home/HeroExpand";
import { Statement } from "@/components/home/Statement";
import { HorizontalGallery } from "@/components/home/HorizontalGallery";
import { Parallax } from "@/components/motion/Parallax";
import { RevealText } from "@/components/motion/Text";
import { coralTypes, getProduct, getSpecimen, productHref, specimens, type CoralType } from "@/data/sample";
import { formatPriceShort } from "@/lib/money";
import { store } from "@/config/placeholders";

function More({ href, children, className = "" }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <Link href={href} className={`link text-[17px] ${className}`}>
      {children}
      <ChevronRight className="size-4" strokeWidth={2} aria-hidden />
    </Link>
  );
}

const coralTiles: Record<CoralType, { photo: string; line: string }> = {
  sps: { photo: "/photos/acropora-green-yellow-polyps.jpg", line: "Acropora, Montipora and more." },
  lps: { photo: "/photos/hammer-green.jpg", line: "Hammers, chalices, acans and more." },
  mushrooms: { photo: "/photos/ricordea-yuma-orange.jpg", line: "Ricordea, Rhodactis and more." },
};

/** Staggers scroll reveals for items that enter the viewport together. */
const stagger = (i: number) => ({ animationRange: `entry ${i * 6}% entry ${32 + i * 6}%` }) as React.CSSProperties;

export default function HomePage() {
  // Homepage only features pieces with real photographs.
  const featured = specimens
    .filter((s) => s.status === "AVAILABLE" && s.photo)
    .sort((a, b) => a.listedDaysAgo - b.listedDaysAgo);
  const heroPiece = getSpecimen("CF-SPS-0146") ?? featured[0]!;
  const skimmer = getProduct("nyos-quantum-protein-skimmer");

  return (
    <>
      <HeroExpand piece={heroPiece} />

      <Statement text="Every coral here is one of a kind. Photographed in our shop and sold as the exact piece you see." />

      {/* Corals */}
      <section className="bg-white pt-8 pb-20 lg:pb-28">
        <div className="container-content mb-12 text-center lg:mb-16">
          <RevealText text="Nature’s finest details." className="t-section" />
          <p className="t-sub reveal mx-auto mt-4 max-w-[36ch] text-ink-2">SPS, LPS and mushroom corals, each photographed in our shop.</p>
        </div>
        <div className="container-wide grid gap-3 md:grid-cols-3 md:gap-4">
          {(Object.keys(coralTypes) as CoralType[]).map((t, i) => {
            const n = specimens.filter((s) => s.type === t && s.status === "AVAILABLE").length;
            return (
              <Link
                key={t}
                href={`/corals/${t}`}
                style={stagger(i)}
                className="on-ocean reveal group relative flex aspect-[4/5] flex-col items-center overflow-hidden rounded-[28px] bg-[#06090b] pt-10 text-center text-white"
              >
                <Parallax className="absolute inset-0" amount={12}>
                  <Photo src={coralTiles[t].photo} alt={`${coralTypes[t].label} coral from the shop`} ratio="auto" className="h-full" sizes="(min-width: 768px) 33vw, 100vw" imgClassName="group-hover:scale-[1.05]" />
                </Parallax>
                <div className="absolute inset-x-0 top-0 h-[62%] bg-gradient-to-b from-black/90 via-black/60 to-transparent" />
                <div className="relative px-6">
                  <h3 className="t-tile">{coralTypes[t].label}</h3>
                  <p className="mt-2 text-[17px] text-white/80">{coralTiles[t].line}</p>
                  <p className="mt-4 inline-flex items-center gap-0.5 text-[17px] font-medium text-white group-hover:underline">
                    Shop {n} pieces <ChevronRight className="size-4 transition-transform duration-300 group-hover:translate-x-1" strokeWidth={2} />
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      <HorizontalGallery items={featured} title="Just in." tagline="The newest pieces in the shop. Each one is the actual coral." />

      {/* Marine life */}
      <section className="bg-white py-20 lg:py-28">
        <div className="container-content mb-12 text-center lg:mb-16">
          <RevealText text="Bring your reef to life." className="t-section" />
          <p className="t-sub reveal mx-auto mt-4 max-w-[36ch] text-ink-2">Marine fish and invertebrates for every kind of reef.</p>
        </div>
        <div className="container-wide grid gap-3 md:grid-cols-2 md:gap-4">
          {[
            { title: "Marine fish", line: "Tangs, gobies, clownfish and more.", href: "/marine-life/fish", photo: "/photos/blue-tangs.jpg", pos: "50% 60%" },
            { title: "Invertebrates", line: "Hermit crabs, shrimp, snails and urchins.", href: "/marine-life/invertebrates", photo: "/photos/electric-blue-hermit-crabs.jpg", pos: "50% 65%" },
          ].map((t, i) => (
            <Link
              key={t.title}
              href={t.href}
              style={stagger(i)}
              className="on-ocean reveal group relative flex aspect-[4/5] flex-col items-center overflow-hidden rounded-[28px] bg-ocean-deep pt-10 text-center text-white md:aspect-[5/6]"
            >
              <Parallax className="absolute inset-0" amount={12}>
                <Photo src={t.photo} alt={`${t.title} at Coral Fanatics`} ratio="auto" className="h-full" sizes="(min-width: 768px) 50vw, 100vw" position={t.pos} imgClassName="group-hover:scale-[1.05]" />
              </Parallax>
              <div className="absolute inset-x-0 top-0 h-[55%] bg-gradient-to-b from-black/85 via-black/50 to-transparent" />
              <div className="relative px-6">
                <h3 className="t-tile">{t.title}</h3>
                <p className="mt-2 text-[17px] text-white/80">{t.line}</p>
                <p className="mt-4 inline-flex items-center gap-0.5 text-[17px] font-medium text-white group-hover:underline">
                  Shop {t.title.toLowerCase()} <ChevronRight className="size-4 transition-transform duration-300 group-hover:translate-x-1" strokeWidth={2} />
                </p>
              </div>
            </Link>
          ))}
        </div>
      </section>

      {/* Equipment: one featured product plus plain category links */}
      <section className="bg-mist py-20 lg:py-28">
        <div className="container-wide grid items-center gap-10 lg:grid-cols-2 lg:gap-20">
          {skimmer && (
            <Link href={productHref(skimmer)} className="reveal group block overflow-hidden rounded-[28px] bg-white">
              <Parallax amount={6}>
                <Photo src={skimmer.photo} alt={`${skimmer.brand} ${skimmer.name}`} tone="white" sizes="(min-width: 1024px) 45vw, 100vw" className="!bg-white" imgClassName="!object-contain p-6 group-hover:scale-[1.03]" />
              </Parallax>
            </Link>
          )}
          <div>
            <RevealText text="Everything your reef needs." className="t-section" />
            <p className="t-sub reveal mt-4 max-w-[34ch] text-ink-2">Skimmers, lighting, pumps, salt, testing and additives.</p>
            <ul className="mt-10 border-t border-hairline">
              {[
                ["Filtration", "/equipment?sub=Filtration"],
                ["Lighting", "/equipment?sub=Lighting"],
                ["Pumps", "/equipment?sub=Pumps"],
                ["Salt & Testing", "/equipment?sub=Salt+%26+Testing"],
                ["Additives", "/additives"],
              ].map(([label, href], i) => (
                <li key={label} className="reveal border-b border-hairline" style={stagger(i)}>
                  <Link href={href!} className="group flex items-center justify-between py-4 text-[19px] font-medium tracking-[-0.015em] transition-[padding] duration-300 hover:pl-2">
                    {label}
                    <ChevronRight className="size-5 text-ink-3 transition-transform duration-300 group-hover:translate-x-1 group-hover:text-ink" strokeWidth={1.75} />
                  </Link>
                </li>
              ))}
            </ul>
            {skimmer && (
              <p className="mt-8 text-[15px] text-ink-2">
                Featured: <Link href={productHref(skimmer)} className="link">{skimmer.brand} {skimmer.name}, {formatPriceShort(skimmer.variants[0]!.priceCents)}</Link>
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Story + visit */}
      <section id="story" data-dark className="on-ocean scroll-mt-12 bg-ocean-deep py-24 text-white lg:py-36">
        <div className="container-content text-center">
          <RevealText text="Driven by a passion for the reef." className="t-section mx-auto max-w-[16ch]" />
          <p className="t-sub reveal mx-auto mt-6 max-w-[40ch] text-white/70">
            A specialist reef shop in Singapore, for hobbyists who care about every piece in their tank.
          </p>
          <More href="/our-story" className="reveal mt-8">Our story</More>
        </div>
        <div id="visit" className="container-content mt-20 grid scroll-mt-20 gap-10 border-t border-white/10 pt-14 text-center md:grid-cols-3">
          {[
            ["Visit", store.address],
            ["Opening hours", store.hours],
            ["Contact", store.phone],
          ].map(([h, v], i) => (
            <div key={h} className="reveal" style={stagger(i)}>
              <p className="text-[17px] font-semibold">{h}</p>
              <p className="mt-1 text-[17px] text-white/60">{v}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Closing */}
      <section className="bg-white py-24 text-center lg:py-32">
        <div className="container-content flex flex-col items-center">
          <div className="reveal">
            <div className="float-slow">
              <Badge size={96} href={null} />
            </div>
          </div>
          <RevealText text="Your next reef begins here." className="t-section mt-8 max-w-[16ch]" />
          <p className="t-sub reveal mt-4 text-ink-2">New corals and marine life arrive regularly.</p>
          <div className="reveal mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-4">
            <Link href="/corals/sps" className="btn btn-primary">Explore the collection</Link>
            <More href="/#visit">Visit the shop</More>
          </div>
        </div>
      </section>
    </>
  );
}
