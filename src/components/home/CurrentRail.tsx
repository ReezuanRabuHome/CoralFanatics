"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { SpecimenCard } from "@/components/store/cards";
import type { SpecimenView } from "@/modules/storefront/types";
import { useInView } from "@/lib/motion";

/**
 * "Just landed" row, the Current rail (motion 7). New pieces drift slowly
 * sideways like things carried on a current; pointing at the row stops it, and it
 * also stops while off screen. Keyboard focus inside turns it into a plain
 * scrollable row so the focused card is always visible.
 * Extra copies of the set exist only to make the loop seamless (enough to cover
 * wide screens): hidden from screen readers and not focusable.
 * Under reduced motion it is a plain row you scroll yourself (CSS in globals.css).
 */
export function CurrentRail({ items }: { items: SpecimenView[] }) {
  const ref = useRef<HTMLElement>(null);
  const firstSet = useRef<HTMLDivElement>(null);
  const inView = useInView(ref);
  const [copies, setCopies] = useState(2);

  useEffect(() => {
    const set = firstSet.current;
    if (!set) return;
    const measure = () => {
      const width = set.offsetWidth;
      if (width > 0) setCopies(Math.max(2, Math.ceil(window.innerWidth / width) + 1));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const cards = (hidden: boolean) =>
    items.map((s) => (
      <div key={s.code} className="w-[200px] shrink-0 md:w-[240px]">
        <SpecimenCard s={s} className="h-full" tabIndex={hidden ? -1 : undefined} quickAdd={false} />
      </div>
    ));

  return (
    <section ref={ref} data-rail data-paused={inView ? "false" : "true"} aria-labelledby="rail-title" className="pt-10 pb-16 lg:pt-12 lg:pb-20">
      <div className="container-wide mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 id="rail-title" className="t-section">
            Just landed
          </h2>
          <p className="t-sub mt-3 max-w-[40ch] text-fg-2">The newest pieces in the shop. Each one is the actual coral.</p>
        </div>
        <Link href="/new-arrivals" className="link text-[17px]">
          All new arrivals
        </Link>
      </div>
      <div className="rail-viewport">
        <div data-rail-track className="rail-track flex w-max gap-4" style={{ "--copies": copies } as React.CSSProperties}>
          <div ref={firstSet} className="flex gap-4">
            {cards(false)}
          </div>
          {Array.from({ length: copies - 1 }, (_, i) => (
            <div key={i} aria-hidden="true" className="rail-dup flex gap-4">
              {cards(true)}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
