import Link from "next/link";
import { MediaPhoto } from "@/components/MediaPhoto";
import { Photo } from "@/components/Photo";
import { AddToBagButton } from "@/components/store/bag";
import type { SpecimenView } from "@/modules/storefront/types";
import { formatPriceShort } from "@/lib/money";
import { HeroStage } from "./HeroStage";

/**
 * Homepage opening, "Lights on" (motion 1). The featured specimen as the tank
 * lights come up: the blue LED bar fades on, a glow blooms behind the coral, the
 * photo rises out of the dark, then the name rises line by line (~2.3 s).
 * Pure CSS (.lights-on in globals.css) with fill-mode "backwards", so the resting
 * frame is the finished one: works without JavaScript and is static under
 * reduced motion.
 * With no coral on sale that has a photo, the same opening shows the shop's own line and a static photo.
 * Behind the photo, the water moves (HeroStage: drifting light, rays, rising specks) and the photo frame floats gently.
 */
export function LightsOnHero({ piece, shopHref }: { piece: SpecimenView | null; shopHref: string }) {
  if (!piece) return <QuietHero shopHref={shopHref} />;
  const words = piece.species.split(" ");
  const all = /corals$/i.test(piece.typeLabel) ? `All ${piece.typeLabel}` : `All ${piece.typeLabel} corals`;
  return (
    <HeroStage>
      <div aria-hidden className="led" />
      <div className="container-wide grid items-center gap-6 pt-10 pb-6 md:grid-cols-[1fr_1.1fr] md:pt-6 md:pb-8">
        <div className="relative z-10 flex flex-col gap-4 max-md:order-2">
          <p className="eyebrow !text-link">
            <span className="t-id">{piece.code}</span> · {piece.listedDaysAgo <= 1 ? "Listed today" : "Just in"}
          </p>
          <h1 className="t-hero">
            {words.map((w, i) => (
              <span key={i}>
                <span className="line" style={{ "--i": i } as React.CSSProperties}>
                  <span>{w}</span>
                </span>
                {i < words.length - 1 ? " " : ""}
              </span>
            ))}
          </h1>
          <p className="meta latin text-[20px] text-fg-2">{piece.scientificName}</p>
          <p className="meta t-sub max-w-[34ch] text-fg-2">
            One colony{piece.sizeNote ? `, about ${piece.sizeNote}` : ""}. This exact piece, photographed in our shop.
          </p>
          <div className="btns mt-2 flex flex-wrap items-center gap-3">
            <AddToBagButton line={{ kind: "specimen", code: piece.code }} className="btn btn-primary btn-lg" />
            <Link href={`/corals/${piece.type}`} className="btn btn-outline btn-lg">
              {all}
            </Link>
            <span className="tabular ml-1 text-[19px] font-semibold">{formatPriceShort(piece.priceCents)}</span>
          </div>
        </div>
        <div className="hero-photo-wrap relative max-md:order-1">
          <div aria-hidden className="glowball" />
          <div className="hero-float">
            <div className="hero-mask relative">
              <MediaPhoto
                photo={piece.photo}
                alt={`${piece.species}, specimen ${piece.code}`}
                ratio="1 / 0.86"
                priority
                sizes="(min-width: 768px) 55vw, 100vw"
                className="!bg-transparent"
              />
            </div>
          </div>
        </div>
      </div>
    </HeroStage>
  );
}

/** The opening when no coral on sale has a photo yet: same layout and motion, no specimen. */
function QuietHero({ shopHref }: { shopHref: string }) {
  return (
    <HeroStage>
      <div aria-hidden className="led" />
      <div className="container-wide grid items-center gap-6 pt-10 pb-6 md:grid-cols-[1fr_1.1fr] md:pt-6 md:pb-8">
        <div className="relative z-10 flex flex-col gap-4 max-md:order-2">
          <h1 className="t-hero">
            {["A", "reef", "shop", "in", "Singapore"].map((w, i) => (
              <span key={i}>
                <span className="line" style={{ "--i": i } as React.CSSProperties}>
                  <span>{w}</span>
                </span>{" "}
              </span>
            ))}
          </h1>
          <p className="meta t-sub max-w-[34ch] text-fg-2">Every coral is photographed here and sold as that exact piece.</p>
          <div className="btns mt-2 flex flex-wrap items-center gap-3">
            <Link href={shopHref} className="btn btn-primary btn-lg">
              Shop corals
            </Link>
          </div>
        </div>
        <div className="hero-photo-wrap relative max-md:order-1">
          <div aria-hidden className="glowball" />
          <div className="hero-float">
            <div className="hero-mask relative">
              <Photo
                src="/photos/acropora-green-yellow-polyps.jpg"
                alt="Acropora coral with green and yellow polyps"
                ratio="1 / 0.86"
                priority
                sizes="(min-width: 768px) 55vw, 100vw"
                className="!bg-transparent"
              />
            </div>
          </div>
        </div>
      </div>
    </HeroStage>
  );
}
