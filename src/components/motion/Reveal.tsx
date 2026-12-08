"use client";

import { useEffect, useRef, type ElementType, type HTMLAttributes, type ReactNode } from "react";

/** The rise's length, as in globals.css ([data-reveal="in"]). */
const RISE_MS = 900;
/** With `each`: the longest wait of a card that rises with others, so a full screen of cards never waits long. */
const EACH_MAX_WAIT_MS = 400;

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
  /**
   * Rise each direct child on its own, as it comes into view (card grids: livelier look, part D), instead of the block
   * once. Children that come into view together rise one after another, `stagger` apart, at most
   * EACH_MAX_WAIT_MS behind the first. Children added later (a filter changed the list) are watched too.
   */
  each?: boolean;
  children: ReactNode;
  id?: string;
} & Omit<HTMLAttributes<HTMLElement>, "className" | "children" | "id" | "style">;

/**
 * The shared rise-in (livelier look, part B): the block, or with `stagger` each direct child in turn, fades and rises
 * once the first time it comes into view, and stays.
 * It only hides anything once its script has run and the block is still below the screen: without JavaScript, under
 * reduced motion, and for a block already on screen when the page loads, the content is simply there. Hidden blocks
 * stay in the page (opacity only), so screen readers and searches still read them. CSS: [data-reveal] in globals.css.
 */
export function Reveal({ as: Tag = "div", className, delay = 0, stagger, each = false, children, id, ...rest }: RevealProps) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !("IntersectionObserver" in window)) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    if (each) return revealEach(el, delay, stagger ?? 0);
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
  }, [delay, stagger, each]);

  return (
    <Tag
      ref={ref}
      id={id}
      className={className}
      {...rest}
      data-reveal-stagger={stagger && !each ? "" : undefined}
      style={each ? undefined : ({ "--reveal-delay": `${delay}ms`, ...(stagger ? { "--reveal-stagger": `${stagger}ms` } : {}) } as React.CSSProperties)}
    >
      {children}
    </Tag>
  );
}

/**
 * `each`: every direct child below the screen is hidden ("pending") and rises when it comes into view. A child already
 * on screen (or above it) is left shown. Each child carries its own data-reveal, so the CSS is the block's own rule.
 * Returns the clean-up, which shows anything still hidden.
 */
function revealEach(el: HTMLElement, delay: number, stagger: number): () => void {
  const timers: number[] = [];
  const io = new IntersectionObserver(
    (entries) => {
      const risen = entries
        .filter((e) => e.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left);
      risen.forEach((e, i) => {
        const c = e.target as HTMLElement;
        const wait = delay + Math.min(i * stagger, EACH_MAX_WAIT_MS);
        io.unobserve(c);
        c.style.setProperty("--reveal-delay", `${wait}ms`);
        c.dataset.reveal = "in";
        // Once risen, drop the rise's transition so the card's own (hover, focus) work as before.
        timers.push(window.setTimeout(() => (c.dataset.reveal = "done"), wait + RISE_MS));
      });
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  const watch = (n: Node) => {
    if (!(n instanceof HTMLElement) || n.dataset.reveal) return;
    if (n.getBoundingClientRect().top < window.innerHeight) return;
    n.dataset.reveal = "pending";
    io.observe(n);
  };
  Array.from(el.children).forEach(watch);
  const mo = new MutationObserver((records) => records.forEach((r) => r.addedNodes.forEach(watch)));
  mo.observe(el, { childList: true });
  return () => {
    io.disconnect();
    mo.disconnect();
    timers.forEach((t) => window.clearTimeout(t));
    // Never leave a child hidden with nothing left to show it.
    Array.from(el.children).forEach((c) => {
      const h = c as HTMLElement;
      if (h.dataset.reveal !== "done") delete h.dataset.reveal;
    });
  };
}
