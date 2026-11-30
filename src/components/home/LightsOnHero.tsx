import Link from "next/link";
import { Photo } from "@/components/Photo";
import { AddToBagButton } from "@/components/store/bag";
import { coralTypes, type Specimen } from "@/data/sample";
import { formatPriceShort } from "@/lib/money";

/**
 * Homepage opening, "Lights on" (motion 1). The featured specimen as the tank
 * lights come up: the blue LED bar fades on, a glow blooms behind the coral, the
 * photo rises out of the dark, then the name rises line by line (~2.3 s).
 * Pure CSS (.lights-on in globals.css) with fill-mode "backwards", so the resting
 * frame is the finished one: works without JavaScript and is static under
 * reduced motion.
 */
export function LightsOnHero({ piece }: { piece: Specimen }) {
  const words = piece.species.split(" ");
  const type = coralTypes[piece.type];
  return (
    <section data-surface="actinic" className="lights-on relative overflow-hidden pt-12">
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
          <p className="meta t-sub max-w-[34ch] text-fg-2">One colony, about {piece.sizeCm} cm. This exact piece, photographed in our shop.</p>
          <div className="btns mt-2 flex flex-wrap items-center gap-3">
            <AddToBagButton line={{ kind: "specimen", code: piece.code }} className="btn btn-primary btn-lg" />
            <Link href={`/corals/${piece.type}`} className="btn btn-outline btn-lg">
              All {type.label} corals
            </Link>
            <span className="tabular ml-1 text-[19px] font-semibold">{formatPriceShort(piece.priceCents)}</span>
          </div>
        </div>
        <div className="hero-photo-wrap relative max-md:order-1">
          <div aria-hidden className="glowball" />
          <div className="hero-mask relative">
            <Photo
              src={piece.photo}
              alt={`${piece.species}, specimen ${piece.code}`}
              ratio="1 / 0.86"
              priority
              sizes="(min-width: 768px) 55vw, 100vw"
              className="!bg-transparent"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
