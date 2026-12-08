"use client";

import { useEffect, useRef, useState } from "react";
import { useInView, useReducedMotion } from "@/lib/motion";

/** How fast the strip moves, in pixels a second: slow enough to read on the move. */
const SPEED = 28;
/** The space after each fact, as in globals.css (.today-set gap and end padding). */
const GAP = 40;

/**
 * The "today" strip under the hero (livelier look, part A): the shop's real facts for today (src/modules/storefront/
 * today.ts), moving slowly sideways. The first set is the one screen readers read; the copies that make the loop
 * seamless are hidden from them. Pointing at the strip or focusing it stops it and shows a plain row you can scroll;
 * it also stops off screen.
 * Without JavaScript, and under reduced motion, it is a static row that wraps.
 */
export function TodayStrip({ facts }: { facts: string[] }) {
  const ref = useRef<HTMLElement>(null);
  const firstSet = useRef<HTMLUListElement>(null);
  const inView = useInView(ref, 0);
  const reduced = useReducedMotion();
  const [measured, setMeasured] = useState<{ copies: number; seconds: number } | null>(null);
  const loop = reduced ? null : measured;

  useEffect(() => {
    if (reduced || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const set = firstSet.current;
    if (!set) return;
    const measure = () => {
      // One set's width on a single line (it may be wrapped while it stands still): the facts plus a gap after each.
      const width = Array.from(set.children).reduce((w, li) => w + (li as HTMLElement).offsetWidth + GAP, 0);
      if (width > 0) setMeasured({ copies: Math.max(2, Math.ceil(window.innerWidth / width) + 1), seconds: Math.round(width / SPEED) });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [reduced]);

  if (facts.length === 0) return null;
  const items = facts.map((f) => (
    <li key={f} className="today-fact">
      {f}
    </li>
  ));

  return (
    <section ref={ref} data-today data-moving={loop ? "true" : "false"} data-paused={inView ? "false" : "true"} className="today-strip">
      {/* The named region is the element that takes focus while the strip moves, so a keyboard or screen-reader user
          lands on "Today at the shop, region", not on an unnamed stop. */}
      <div
        role="region"
        aria-label="Today at the shop"
        className={loop ? "today-viewport" : "today-viewport container-wide"}
        // Focusable while it moves, so a keyboard can stop it (WCAG 2.2.2) and scroll the row.
        tabIndex={loop ? 0 : undefined}
      >
        <div
          data-today-track
          className="today-track"
          style={loop ? ({ "--copies": loop.copies, "--today-seconds": `${loop.seconds}s` } as React.CSSProperties) : undefined}
        >
          <ul ref={firstSet} className="today-set">
            {items}
          </ul>
          {loop &&
            Array.from({ length: loop.copies - 1 }, (_, i) => (
              <ul key={i} aria-hidden="true" className="today-set today-dup">
                {items}
              </ul>
            ))}
        </div>
      </div>
    </section>
  );
}
