import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { LightsOnHero } from "@/components/home/LightsOnHero";
import { CurrentRail } from "@/components/home/CurrentRail";
import { DepthDive, type DepthStop } from "@/components/home/DepthDive";
import { TodayStrip } from "@/components/home/TodayStrip";
import { WaveEdge } from "@/components/home/WaveEdge";
import { Reveal } from "@/components/motion/Reveal";
import { MediaPhoto } from "@/components/MediaPhoto";
import { EquipmentTile } from "@/components/store/EquipmentTiles";
import { countCoralsListedSince, listCoralTypes, newCorals } from "@/modules/storefront/corals";
import { listedSince, todayFacts } from "@/modules/storefront/today";
import { featuredProduct, listProducts } from "@/modules/storefront/products";
import { loadCategoryTree } from "@/modules/storefront/visibility";
import { fromPrice, listedChildren, productHref } from "@/modules/storefront/map";
import { formatPriceShort } from "@/lib/money";
import { activeOutlets } from "@/modules/outlets/read";
import { storeAddressLines, storeHoursLines } from "@/lib/stores";
import { JsonLd } from "@/components/store/JsonLd";
import { pageMetadata, storesJsonLd } from "@/modules/storefront/seo";
import { groupsIfAvailable } from "@/modules/storefront/groups";
import { groupShown } from "@/lib/shop-groups";
import { getStoreDetails } from "@/modules/store-details/read";

export const dynamic = "force-dynamic";

export const metadata = pageMetadata({
  description: "Discover exceptional corals, marine life and everything you need to build your own reef.",
  path: "/",
});

/** The photo and line for each coral page's stop in the depth dive: decorative, so they stay static files. */
const depthCopy: Record<string, { line: string; photo: string }> = {
  sps: {
    line: "Acropora and Montipora want bright light and strong flow, so they sit near the top of the tank.",
    photo: "/photos/acropora-green-yellow-polyps.jpg",
  },
  lps: { line: "Hammers and chalices do well mid-tank, with moderate light and gentle flow.", photo: "/photos/hammer-green.jpg" },
  "soft-corals": { line: "Mushrooms like Ricordea and Rhodactis are happy low down, in the shade.", photo: "/photos/ricordea-yuma-orange.jpg" },
};

export default async function HomePage() {
  // Homepage only features pieces with real photographs: the newest on sale, newest first.
  const now = new Date();
  const [rail, coralTypes, fish, featured, tree, outlets, newCoralCount, groups, details] = await Promise.all([
    newCorals({ availableOnly: true, withPhoto: true, take: 12 }),
    listCoralTypes(),
    listProducts("fish"),
    featuredProduct(),
    loadCategoryTree(),
    // The page is force-dynamic already, so no connection() wait is needed here.
    activeOutlets(),
    countCoralsListedSince(listedSince(now)),
    groupsIfAvailable(),
    getStoreDetails(),
  ]);
  // The "today" strip: only the shop's own facts (corals listed this week, each outlet's hours today, the delivery rule).
  const facts = todayFacts({ now, newCoralCount, outlets, deliveryFee: details.deliveryFee });
  // Search engines get the phone and email only once the Owner has saved them, never a "to be confirmed" default.
  const saved = (f: "phone" | "email") => (details.saved.includes(f) ? details[f] : undefined);
  const heroPiece = rail[0] ?? null;

  // Ordered by the light each group needs, from the bright top of the tank down.
  const coralStops: DepthStop[] = coralTypes.flatMap((t) => {
    const copy = depthCopy[t.slug];
    if (!copy) return [];
    return [
      {
        title: t.title,
        line: copy.line,
        href: `/corals/${t.slug}`,
        photo: copy.photo,
        count: t.available,
        cta: t.code === "SFT" ? `Shop ${t.available} soft corals` : `Shop ${t.available} ${t.label} pieces`,
      },
    ];
  });
  // A hidden group's links drop from the homepage too (its listings are already empty).
  const stops: DepthStop[] = [
    ...coralStops,
    ...(groupShown(groups, "marine-life")
      ? [
          {
            title: "Marine life",
            line: "Tangs, gobies and clownfish, plus hermit crabs, shrimp and snails for the clean-up crew.",
            href: "/marine-life/fish",
            photo: "/photos/blue-tangs.jpg",
            count: fish.length,
            cta: "Shop marine fish",
            extra: { label: "Shop invertebrates", href: "/marine-life/invertebrates" },
          },
        ]
      : []),
  ];

  // The equipment links follow the shop's own categories, in the admin's order, plus Additives.
  const equipmentRoot = tree.sectionRoot("equipment");
  const equipmentLinks: [string, string][] = [
    ...listedChildren(tree, equipmentRoot).map((c): [string, string] => [c.name, `/equipment?sub=${encodeURIComponent(c.name).replace(/%20/g, "+")}`]),
    ...(groupShown(groups, "additives") ? [["Additives", "/additives"] as [string, string]] : []),
  ];
  const skimmer = featured;

  return (
    <>
      <JsonLd data={storesJsonLd(outlets, { telephone: saved("phone"), email: saved("email") })} />
      <LightsOnHero piece={heroPiece} shopHref={coralTypes[0] ? `/corals/${coralTypes[0].slug}` : "/new-arrivals"} />
      <TodayStrip facts={facts} />

      {rail.length > 0 && <CurrentRail items={rail} />}

      <DepthDive stops={stops} />

      {/* Equipment: the featured product as the large tile (its own photo on its white panel), then a tile with a drawn
          icon for each equipment type and Additives. A shade deeper than the dive's end. */}
      <section className="deep-1 relative py-20 lg:py-28">
        <WaveEdge />
        <div className="container-wide grid items-center gap-10 lg:grid-cols-2 lg:gap-20">
          <div className="lg:order-2">
            <Reveal>
              <p className="eyebrow">Equipment and dry goods</p>
              <h2 className="t-section mt-3">Everything else your reef needs</h2>
              <p className="t-sub mt-4 max-w-[34ch] text-fg-2">Skimmers, lighting, pumps, salt, testing and additives.</p>
            </Reveal>
            <Reveal as="ul" stagger={70} delay={120} className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-3" id="equipment-tiles">
              {equipmentLinks.map(([label, href]) => (
                <li key={label}>
                  <EquipmentTile label={label} href={href} className="h-full" />
                </li>
              ))}
            </Reveal>
          </div>
          {skimmer && (
            <Reveal className="lg:order-1">
              <Link href={productHref(skimmer)} className="group block overflow-hidden rounded-[10px] bg-white p-6">
                <MediaPhoto
                  photo={skimmer.photo}
                  alt={`${skimmer.brand ? skimmer.brand + " " : ""}${skimmer.name}`}
                  tone="white"
                  sizes="(min-width: 1024px) 45vw, 100vw"
                  className="!bg-white"
                  imgClassName="!object-contain transition-transform duration-700 group-hover:scale-[1.03]"
                />
              </Link>
              <p className="mt-4 text-[15px] text-fg-2">
                Featured:{" "}
                <Link href={productHref(skimmer)} className="link">
                  {skimmer.brand ? `${skimmer.brand} ` : ""}
                  {skimmer.name}, {formatPriceShort(fromPrice(skimmer))}
                </Link>
              </p>
            </Reveal>
          )}
        </div>
      </section>

      {/* Story and visit: the deepest shade */}
      <section id="story" className="deep-2 relative scroll-mt-12 py-20 lg:py-28">
        <WaveEdge variant={1} />
        <div className="container-wide grid gap-12 lg:grid-cols-[1.2fr_1fr] lg:gap-20">
          <Reveal>
            <p className="eyebrow">About the shop</p>
            <h2 className="t-section mt-3 max-w-[16ch]">A reef shop in Singapore</h2>
            <p className="t-sub mt-5 max-w-[40ch] text-fg-2">
              For hobbyists who care about every piece in their tank. Every coral is photographed here and sold as that exact piece.
            </p>
            <Link href="/our-story" className="link mt-6 text-[17px]">
              Read our story <ChevronRight className="size-4" strokeWidth={2} aria-hidden />
            </Link>
          </Reveal>
          <Reveal
            as="dl"
            id="visit"
            stagger={90}
            className="grid scroll-mt-20 content-start gap-6 border-t border-line pt-8 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-12"
          >
            {outlets.map((s) => (
              <div key={s.id}>
                <dt className="eyebrow">{s.name}</dt>
                <dd className="mt-1 text-[17px]">
                  <address className="not-italic">
                    {storeAddressLines(s).map((l) => (
                      <span key={l} className="block">
                        {l}
                      </span>
                    ))}
                  </address>
                  {storeHoursLines(s).map((l) => (
                    <span key={l} className="mt-1 block text-fg-2">
                      {l}
                    </span>
                  ))}
                </dd>
              </div>
            ))}
            <div>
              <dt className="eyebrow">Contact</dt>
              <dd className="mt-1 text-[17px]">{details.phone}</dd>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}
