"use client";

/**
 * Desktop: a pinned, dark gallery whose cards slide sideways as the visitor
 * scrolls down, with a progress line. Mobile / reduced motion: a normal
 * swipeable shelf. Both are rendered; CSS picks one, so there is no flash.
 */
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Photo } from "@/components/Photo";
import { Shelf } from "@/components/store/Shelf";
import { SpecimenCard } from "@/components/store/cards";
import { RevealText } from "@/components/motion/Text";
import { specimenHref, type Specimen } from "@/data/sample";
import { formatPriceShort } from "@/lib/money";
import { useMediaQuery, useReducedMotion, useScrollProgress } from "@/lib/motion";

export function HorizontalGallery({ items, title, tagline }: { items: Specimen[]; title: string; tagline: string }) {
  const section = useRef<HTMLElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const desktop = useMediaQuery("(min-width: 768px)");
  const pinned = desktop && !reduced;
  const [height, setHeight] = useState<string>("100vh");
  useScrollProgress(section, "pinned", pinned);

  useEffect(() => {
    if (!pinned) return;
    const measure = () => {
      const s = section.current, t = track.current;
      if (!s || !t) return;
      const dist = Math.max(0, t.scrollWidth - window.innerWidth);
      s.style.setProperty("--dist", `${dist}px`);
      setHeight(`calc(100vh + ${dist}px)`);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [pinned]);

  const shelf = (
    <div className="bg-mist">
      <Shelf title={title} tagline={tagline} action={<Link href="/new-arrivals" className="link text-[17px]">View all new arrivals <ChevronRight className="size-4" strokeWidth={2} /></Link>}>
        {items.map((s) => <li key={s.code}><SpecimenCard s={s} /></li>)}
      </Shelf>
    </div>
  );

  return (
    <>
      <div className={reduced ? "" : "md:hidden"}>{shelf}</div>
      {!reduced && (
        <section ref={section} data-dark className="gallery on-ocean relative hidden bg-ocean-deep text-white md:block" style={{ height }}>
          <div className="sticky top-0 flex h-screen flex-col justify-center overflow-clip">
            <div className="container-wide mb-10 flex items-end justify-between gap-6">
              <div>
                <RevealText text={title} className="t-section" />
                <p className="t-sub reveal mt-3 text-white/60">{tagline}</p>
              </div>
              <Link href="/new-arrivals" className="link shrink-0 text-[17px]">View all <ChevronRight className="size-4" strokeWidth={2} /></Link>
            </div>
            <div ref={track} className="gallery-track flex w-max gap-6 px-12 will-change-transform">
              {items.map((s) => (
                <Link key={s.code} href={specimenHref(s)} className="group block w-[clamp(280px,28vw,420px)] shrink-0">
                  <div className="overflow-hidden rounded-[24px]">
                    <Photo src={s.photo} alt={`${s.species}, specimen ${s.code}`} ratio="4 / 5" sizes="30vw" imgClassName="group-hover:scale-[1.04]" />
                  </div>
                  <div className="mt-4 flex items-baseline justify-between gap-4">
                    <div>
                      <p className="text-[19px] font-semibold tracking-[-0.02em] group-hover:underline">{s.species}</p>
                      <p className="t-id mt-0.5 text-white/50">{s.code}</p>
                    </div>
                    <p className="tabular text-[19px]">{formatPriceShort(s.priceCents)}</p>
                  </div>
                </Link>
              ))}
              <Link href="/new-arrivals" className="group flex w-[clamp(240px,22vw,340px)] shrink-0 flex-col justify-center rounded-[24px] border border-white/15 p-10 transition-colors hover:bg-white/5" style={{ aspectRatio: "4 / 5" }}>
                <p className="text-[28px] font-semibold tracking-[-0.02em]">See every new arrival</p>
                <span className="mt-4 inline-flex items-center gap-1 text-reef-light">View all <ChevronRight className="size-4 transition-transform group-hover:translate-x-1" strokeWidth={2} /></span>
              </Link>
            </div>
            <div className="container-wide mt-12">
              <div className="h-px w-full bg-white/15">
                <div className="gallery-progress h-px w-full origin-left bg-white" />
              </div>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
