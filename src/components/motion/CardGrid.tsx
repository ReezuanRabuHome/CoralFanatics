"use client";

import { useEffect, type ReactNode } from "react";
import { Reveal } from "@/components/motion/Reveal";

/** The shop's card grid: two columns on phones, up to four on wide screens. */
export const CARD_GRID = "grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 xl:grid-cols-4";

/**
 * A grid of shop cards (livelier look, part D): the cards rise in as they come into view (Reveal `each`), and on touch
 * screens the card nearest the middle of the screen gets the hover look (data-centred on its [data-card], CSS in
 * globals.css). Children are the grid's <li>s.
 */
export function CardGrid({ children, className = CARD_GRID }: { children: ReactNode; className?: string }) {
  useCentredCard();
  return (
    <Reveal as="ul" each stagger={70} className={className} data-card-grid="">
      {children}
    </Reveal>
  );
}

/*
 * The centred card. One scroll listener for the whole page, however many grids it has (a grid adds itself while it
 * is mounted), throttled to one look per frame. Only on screens that can't hover: with a mouse, hover does this.
 * The chosen card gets data-centred and a "cardcentre" event (the ID decode and the second photo listen for it).
 */
let grids = 0;
let frame = 0;
let current: HTMLElement | null = null;

function pick() {
  frame = 0;
  let best: HTMLElement | null = null;
  if (window.matchMedia("(hover: none)").matches) {
    const vh = window.innerHeight;
    const mid = vh / 2;
    let bestDistance = Infinity;
    for (const c of document.querySelectorAll<HTMLElement>("[data-card-grid] [data-card]")) {
      const r = c.getBoundingClientRect();
      if (r.height === 0 || r.bottom < 0 || r.top > vh) continue;
      const d = Math.abs(r.top + r.height / 2 - mid);
      // Near enough the middle to count, so the look doesn't flicker off in the gap between two rows.
      if (d > r.height) continue;
      // Two cards side by side are as near as each other: keep the one already chosen, else the first.
      if (d < bestDistance - 1 || (d <= bestDistance + 1 && c === current)) {
        best = c;
        bestDistance = d;
      }
    }
  }
  if (best === current) return;
  current?.removeAttribute("data-centred");
  current = best;
  if (best) {
    best.setAttribute("data-centred", "");
    best.dispatchEvent(new Event("cardcentre"));
  }
}

const schedule = () => {
  if (!frame) frame = requestAnimationFrame(pick);
};

function useCentredCard() {
  useEffect(() => {
    if (grids++ === 0) {
      window.addEventListener("scroll", schedule, { passive: true });
      window.addEventListener("resize", schedule);
    }
    return () => {
      if (--grids > 0) return;
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      frame = 0;
      current?.removeAttribute("data-centred");
      current = null;
    };
  }, []);
  // After every render (a filter may have changed the cards), look again.
  useEffect(schedule);
}
