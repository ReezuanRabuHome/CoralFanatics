"use client";

import { useEffect, useRef, type ElementType, type ReactNode } from "react";

/** The rise's length, as in globals.css ([data-reveal="in"]). */
const RISE_MS = 900;

type RevealProps = {
  /** The element to render (default "div"). */
  as?: ElementType;
  className?: string;
  /** Wait this long, in milliseconds, before rising (default 0). */
  delay?: number;
  /**
   * Rise the direct children one after another, this many milliseconds apart, instead of the block as a whole
   * (for lists and card grids).
   */
  stagger?: number;
  children: ReactNode;
  id?: string;
};

/**
 * The shared rise-in (livelier look, part B): the block, or with `stagger` each direct child in turn, fades and rises
 * once the first time it comes into view, and stays.
 * It only hides anything once its script has run and the block is still below the screen: without JavaScript, under
 * reduced motion, and for a block already on screen when the page loads, the content is simply there. Hidden blocks
 * stay in the page (opacity only), so screen readers and searches still read them. CSS: [data-reveal] in globals.css.
 */
export function Reveal({ as: Tag = "div", className, delay = 0, stagger, children, id }: RevealProps) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !("IntersectionObserver" in window)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Already on screen (or above it): leave it shown rather than blink it out and back.
    if (el.getBoundingClientRect().top < window.innerHeight) return;
    if (stagger) Array.from(el.children).forEach((c, i) => (c as HTMLElement).style.setProperty("--reveal-i", String(i)));
    el.dataset.reveal = "pending";
    let done = 0;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e?.isIntersecting) return;
        el.dataset.reveal = "in";
        io.disconnect();
        // Once risen, drop the rise's transition so the children's own (hover, focus) work as before.
        const last = delay + (stagger ? stagger * Math.max(0, el.children.length - 1) : 0);
        done = window.setTimeout(() => (el.dataset.reveal = "done"), last + RISE_MS);
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      window.clearTimeout(done);
      // Never leave a block hidden with nothing left to show it.
      if (el.dataset.reveal !== "done") delete el.dataset.reveal;
    };
  }, [delay, stagger]);

  return (
    <Tag
      ref={ref}
      id={id}
      className={className}
      data-reveal-stagger={stagger ? "" : undefined}
      style={{ "--reveal-delay": `${delay}ms`, ...(stagger ? { "--reveal-stagger": `${stagger}ms` } : {}) } as React.CSSProperties}
    >
      {children}
    </Tag>
  );
}
