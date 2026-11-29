"use client";

/**
 * Hero: a pinned section. The coral photo starts as a framed card under the
 * headline and expands to full-bleed as the visitor scrolls; the headline drifts
 * away and a caption for that exact piece fades in. Reduced motion: static frame.
 */
import Link from "next/link";
import { useEffect, useRef } from "react";
import { ChevronRight } from "lucide-react";
import { Photo } from "@/components/Photo";
import { WordsIn } from "@/components/motion/Text";
import { useReducedMotion, useScrollProgress } from "@/lib/motion";
import type { Specimen } from "@/data/sample";
import { specimenHref } from "@/data/sample";
import { formatPriceShort } from "@/lib/money";

export function HeroExpand({ piece }: { piece: Specimen }) {
  const ref = useRef<HTMLElement>(null);
  const reduced = useReducedMotion();
  const copy = useRef<HTMLDivElement>(null);
  useScrollProgress(ref, "pinned", !reduced);

  // Frame the photo just below the headline, whatever the screen size.
  useEffect(() => {
    const measure = () => {
      const c = copy.current, sec = ref.current;
      if (!c || !sec) return;
      const vh = window.innerHeight;
      const top = Math.min(c.offsetTop + c.offsetHeight + 28, vh * 0.72);
      sec.style.setProperty("--top", `${top}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  return (
    <section
      ref={ref}
      data-dark-hero
      className="hero-expand on-ocean relative bg-ocean-deep text-white"
      style={{ height: reduced ? "100svh" : "240svh" }}
    >
      <div className="sticky top-0 h-[100svh] min-h-[600px] overflow-clip">
        {/* Photo: clipped from a framed card to full-bleed by scroll progress */}
        <div className="hero-clip absolute inset-0">
          <div className="hero-fade absolute inset-0">
            <div className="hero-zoom absolute inset-0">
              <Photo src={piece.photo} alt={`${piece.species}, specimen ${piece.code}, in the Coral Fanatics shop`} ratio="auto" className="h-full !bg-ocean-deep" sizes="100vw" priority position="50% 40%" />
            </div>
          </div>
          <div className="hero-scrim absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/70 to-transparent" />
        </div>

        {/* Headline */}
        <div ref={copy} className="hero-copy relative z-10 container-content flex flex-col items-center pt-28 text-center lg:pt-32">
          <h1 className="t-hero max-w-[14ch]">
            <WordsIn text="A world beneath the surface." delay={150} />
          </h1>
          <p className="t-sub hero-line mt-5 max-w-[34ch] text-white/75" style={{ "--i": 3 } as React.CSSProperties}>
            Discover exceptional corals, marine life and everything you need to build your own reef.
          </p>
          <div className="hero-line mt-8 flex flex-wrap items-center justify-center gap-x-6 gap-y-4" style={{ "--i": 4 } as React.CSSProperties}>
            <Link href="/corals/sps" className="btn btn-primary">Explore the collection</Link>
            <Link href="/new-arrivals" className="link text-[17px] font-medium !text-white">
              See new arrivals <ChevronRight className="size-4" strokeWidth={2} />
            </Link>
          </div>
        </div>

        {/* Caption for the exact piece, once the photo fills the screen */}
        <div className="hero-caption absolute inset-x-0 bottom-0 z-10 pb-8 lg:pb-12">
          <div className="container-wide flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-[13px] tracking-wide text-white/60">In the shop now · {piece.code}</p>
              <p className="mt-1 text-[28px] font-semibold tracking-[-0.02em] lg:text-[40px]">{piece.species}</p>
            </div>
            <Link href={specimenHref(piece)} className="btn btn-light">
              View this piece · {formatPriceShort(piece.priceCents)}
            </Link>
          </div>
        </div>

        {/* Scroll cue */}
        <div aria-hidden className="hero-cue absolute bottom-6 left-1/2 z-10 h-10 w-px -translate-x-1/2 overflow-hidden bg-white/15">
          <span className="block h-1/2 w-full bg-white/80" />
        </div>
      </div>
    </section>
  );
}
