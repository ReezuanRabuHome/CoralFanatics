"use client";

import Link from "next/link";
import { useRef } from "react";
import { SpecimenCard } from "@/components/store/cards";
import type { Specimen } from "@/data/sample";
import { useInView } from "@/lib/motion";

/**
 * "Just landed" row, the Current rail (motion 7). New pieces drift slowly
 * sideways like things carried on a current; pointing at or tabbing into the row
 * stops it, and it also stops while off screen. The second set of cards only
 * exists to make the loop seamless: hidden from screen readers and not focusable.
 * Under reduced motion it is a plain row you scroll yourself (CSS in globals.css).
 */
export function CurrentRail({ items }: { items: Specimen[] }) {
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref);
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
        <div data-rail-track className="rail-track flex w-max gap-4">
          {items.map((s) => (
            <div key={s.code} className="w-[200px] shrink-0 md:w-[240px]">
              <SpecimenCard s={s} className="h-full" />
            </div>
          ))}
          <div aria-hidden="true" className="rail-dup flex gap-4">
            {items.map((s) => (
              <div key={s.code} className="w-[200px] shrink-0 md:w-[240px]">
                <SpecimenCard s={s} className="h-full" tabIndex={-1} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
