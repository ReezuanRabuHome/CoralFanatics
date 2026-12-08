"use client";

import { ViewTransition, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/**
 * Livelier look, part H: a card's photo grows into the item page's main photo, using React's <ViewTransition> (the
 * browser's View Transitions API under the App Router's navigation). The card and the item page give their photo the
 * same transition name, made from the item's address; the browser pairs them and moves one photo into the other.
 *
 * A name must be on one element only (a duplicate cancels the transition), and the home page can show the same item
 * twice (the "Just landed" rail repeats its cards). So a card names its photo only once it is clicked to open the item
 * in this tab: a plain left click, no modifier keys, motion allowed, and the browser can do it. Every other click, the
 * quick add button (beside the link, not in it), browsers without the feature and JavaScript off navigate as before.
 * Only the last clicked card keeps its name. The item page always names its photo; with no named card to pair with,
 * nothing animates. CSS in globals.css ("Photo grow").
 */

const SHARE = "photo-grow";

/** The transition name for an item's photo: its address (no query or hash) as a CSS identifier. */
export function photoTransitionName(href: string): string {
  return `photo${href
    .split(/[?#]/)[0]!
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")}`;
}

let disarmLast: (() => void) | null = null;

/** The card's photo frame (a div with `className`), named only when its card link is clicked to open the item. */
export function CardPhotoTransition({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    const link = ref.current?.closest("a");
    if (!link) return;
    const disarm = () => setArmed(false);
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (typeof document.startViewTransition !== "function") return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      if (disarmLast && disarmLast !== disarm) disarmLast();
      disarmLast = disarm;
      // Named now, before the link's own handler starts the navigation, so the old page is captured with the name.
      flushSync(() => setArmed(true));
    };
    // A native listener on the link runs before React's handlers (delegated at the root), so before <Link>'s onClick.
    link.addEventListener("click", onClick);
    return () => {
      link.removeEventListener("click", onClick);
      if (disarmLast === disarm) disarmLast = null;
    };
  }, []);

  return (
    <ViewTransition name={armed ? photoTransitionName(href) : undefined} share={SHARE} default="none">
      <div ref={ref} className={className}>
        {children}
      </div>
    </ViewTransition>
  );
}

/** The item page's main photo frame: always named; it animates only when a clicked card carries the same name. */
export function PagePhotoTransition({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <ViewTransition name={photoTransitionName(href)} share={SHARE} default="none">
      {children}
    </ViewTransition>
  );
}
