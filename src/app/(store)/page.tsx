import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Photo } from "@/components/Photo";
import { LightsOnHero } from "@/components/home/LightsOnHero";
import { CurrentRail } from "@/components/home/CurrentRail";
import { DepthDive, type DepthStop } from "@/components/home/DepthDive";
import { getProduct, getSpecimen, productHref, products, specimens, type CoralType } from "@/data/sample";
import { formatPriceShort } from "@/lib/money";
import { store } from "@/config/placeholders";

const available = (t: CoralType) => specimens.filter((s) => s.type === t && s.status === "AVAILABLE").length;

export default function HomePage() {
  // Homepage only features pieces with real photographs.
  const featured = specimens.filter((s) => s.status === "AVAILABLE" && s.photo).sort((a, b) => a.listedDaysAgo - b.listedDaysAgo);
  const heroPiece = getSpecimen("CF-SPS-0146") ?? featured[0]!;
  const skimmer = getProduct("nyos-quantum-protein-skimmer");
  const fish = products.filter((p) => p.section === "fish").length;

  // Ordered by the light each group needs, from the bright top of the tank down.
  const stops: DepthStop[] = [
    {
      title: "SPS corals",
      line: "Acropora and Montipora want bright light and strong flow, so they sit near the top of the tank.",
      href: "/corals/sps",
      photo: "/photos/acropora-green-yellow-polyps.jpg",
      count: available("sps"),
      cta: `Shop ${available("sps")} SPS pieces`,
    },
    {
      title: "LPS corals",
      line: "Hammers and chalices do well mid-tank, with moderate light and gentle flow.",
      href: "/corals/lps",
      photo: "/photos/hammer-green.jpg",
      count: available("lps"),
      cta: `Shop ${available("lps")} LPS pieces`,
    },
    {
      title: "Mushrooms",
      line: "Ricordea and Rhodactis are happy low down, in the shade.",
      href: "/corals/mushrooms",
      photo: "/photos/ricordea-yuma-orange.jpg",
      count: available("mushrooms"),
      cta: `Shop ${available("mushrooms")} mushrooms`,
    },
    {
      title: "Marine life",
      line: "Tangs, gobies and clownfish, plus hermit crabs, shrimp and snails for the clean-up crew.",
      href: "/marine-life/fish",
      photo: "/photos/blue-tangs.jpg",
      count: fish,
      cta: "Shop marine fish",
      extra: { label: "Shop invertebrates", href: "/marine-life/invertebrates" },
    },
  ];

  return (
    <>
      <LightsOnHero piece={heroPiece} />

      <CurrentRail items={featured} />

      <DepthDive stops={stops} />

      {/* Equipment: one featured product on a white panel, plus plain category links */}
      <section className="border-t border-line py-20 lg:py-28">
        <div className="container-wide grid items-center gap-10 lg:grid-cols-2 lg:gap-20">
          <div className="lg:order-2">
            <p className="eyebrow">Equipment and dry goods</p>
            <h2 className="t-section mt-3">Everything else your reef needs</h2>
            <p className="t-sub mt-4 max-w-[34ch] text-fg-2">Skimmers, lighting, pumps, salt, testing and additives.</p>
            <ul className="mt-10 border-t border-line">
              {[
                ["Filtration", "/equipment?sub=Filtration"],
                ["Lighting", "/equipment?sub=Lighting"],
                ["Pumps", "/equipment?sub=Pumps"],
                ["Salt & Testing", "/equipment?sub=Salt+%26+Testing"],
                ["Additives", "/additives"],
              ].map(([label, href]) => (
                <li key={label} className="border-b border-line">
                  <Link
                    href={href!}
                    className="group flex items-center justify-between py-4 text-[19px] font-medium transition-[padding] duration-300 hover:pl-2"
                  >
                    {label}
                    <ChevronRight
                      className="size-5 text-fg-3 transition-transform duration-300 group-hover:translate-x-1 group-hover:text-fg"
                      strokeWidth={1.75}
                    />
                  </Link>
                </li>
              ))}
            </ul>
            {skimmer && (
              <p className="mt-8 text-[15px] text-fg-2">
                Featured:{" "}
                <Link href={productHref(skimmer)} className="link">
                  {skimmer.brand} {skimmer.name}, {formatPriceShort(skimmer.variants[0]!.priceCents)}
                </Link>
              </p>
            )}
          </div>
          {skimmer && (
            <Link href={productHref(skimmer)} className="group block overflow-hidden rounded-[10px] bg-white p-6 lg:order-1">
              <Photo
                src={skimmer.photo}
                alt={`${skimmer.brand} ${skimmer.name}`}
                tone="white"
                sizes="(min-width: 1024px) 45vw, 100vw"
                className="!bg-white"
                imgClassName="!object-contain transition-transform duration-700 group-hover:scale-[1.03]"
              />
            </Link>
          )}
        </div>
      </section>

      {/* Story and visit */}
      <section id="story" className="scroll-mt-12 border-t border-line py-20 lg:py-28">
        <div className="container-wide grid gap-12 lg:grid-cols-[1.2fr_1fr] lg:gap-20">
          <div>
            <p className="eyebrow">About the shop</p>
            <h2 className="t-section mt-3 max-w-[16ch]">A reef shop in Singapore</h2>
            <p className="t-sub mt-5 max-w-[40ch] text-fg-2">
              For hobbyists who care about every piece in their tank. Every coral is photographed here and sold as that exact piece.
            </p>
            <Link href="/our-story" className="link mt-6 text-[17px]">
              Read our story <ChevronRight className="size-4" strokeWidth={2} aria-hidden />
            </Link>
          </div>
          <dl id="visit" className="grid scroll-mt-20 content-start gap-6 border-t border-line pt-8 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-12">
            {[
              ["Visit", store.address],
              ["Opening hours", store.hours],
              ["Contact", store.phone],
            ].map(([h, v]) => (
              <div key={h}>
                <dt className="eyebrow">{h}</dt>
                <dd className="mt-1 text-[17px]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </>
  );
}
