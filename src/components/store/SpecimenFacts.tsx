"use client";

import { useEffect, useRef } from "react";
import { careLevel, sizeScale, type CareBarFact } from "@/modules/storefront/care-bars";

const barFact: Record<string, CareBarFact> = { Lighting: "lighting", Flow: "flow", Care: "care", Growth: "growth" };

/**
 * The coral page's "This specimen" facts (livelier look, part F): the rows of FactsGrid (label left, the shop's words
 * right), with a short bar beside lighting, flow, care and growth, and a size bar under the size. The words are the
 * information; the bars are decoration, hidden from screen readers, and a value careLevel/sizeScale doesn't know gets
 * no bar. The bars fill once, the first time the list comes into view. They are drawn full without JavaScript, under
 * reduced motion, and when the list is already on screen as the page loads (no blink). CSS: .care-bar in globals.css.
 */
export function SpecimenFacts({ facts }: { facts: [string, string][] }) {
  const ref = useRef<HTMLDListElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !("IntersectionObserver" in window)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (el.getBoundingClientRect().top < window.innerHeight) return;
    el.dataset.fill = "pending";
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        el.dataset.fill = "in";
        io.disconnect();
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      // Never leave the bars empty with nothing left to fill them.
      if (el.dataset.fill === "pending") delete el.dataset.fill;
    };
  }, []);

  return (
    <dl ref={ref} className="border-t border-line" data-specimen-facts="">
      {facts.map(([k, v]) => {
        const fact = barFact[k];
        const level = fact ? careLevel(fact, v) : null;
        const size = k === "Size" ? sizeScale(v) : null;
        return (
          <div key={k} className="flex flex-wrap items-baseline justify-between gap-x-4 border-b border-line py-3 text-[15px]">
            <dt className="text-[15px] text-fg-2">{k}</dt>
            <dd className="flex items-center gap-3 text-right font-medium">
              {level && (
                <span aria-hidden className="care-bar" data-care-bar={fact}>
                  {Array.from({ length: level.of }, (_, n) => (
                    <i key={n} data-on={n < level.filled ? "" : undefined} style={{ "--seg": n } as React.CSSProperties} />
                  ))}
                </span>
              )}
              {v}
            </dd>
            {size && (
              <dd aria-hidden className="size-bar" data-size-bar="">
                <span className="size-bar-scale" style={{ "--tick": `${(100 * (size.max > 20 ? 5 : 1)) / size.max}%` } as React.CSSProperties} />
                <span className="size-bar-piece" style={{ width: `${(100 * size.cm) / size.max}%` }} />
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}
