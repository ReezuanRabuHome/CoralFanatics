"use client";

/**
 * Scroll-linked motion helpers. Progress is written to a CSS variable (--p, 0→1)
 * on the element, with no React re-renders; CSS turns it into transforms,
 * opacity and clip-paths. Updates are throttled to one per animation frame.
 */
import { useEffect, useState, type RefObject } from "react";

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

/**
 * "pinned": 0 when the element's top reaches the viewport top, 1 when its bottom
 *           reaches the viewport bottom (for tall sections with a sticky child).
 * "view":   0 when the element enters at the bottom, 1 when it leaves at the top.
 * Also sets data-late="true" once progress passes 0.7 (for pointer-events).
 */
export function useScrollProgress(ref: RefObject<HTMLElement | null>, mode: "pinned" | "view" = "view", enabled = true) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const r = el.getBoundingClientRect();
      const vh = window.innerHeight;
      let p: number;
      if (mode === "pinned") {
        const total = r.height - vh;
        p = total > 0 ? -r.top / total : 0;
      } else {
        p = (vh - r.top) / (vh + r.height);
      }
      p = Math.min(1, Math.max(0, p));
      el.style.setProperty("--p", p.toFixed(4));
      el.dataset.late = p > 0.7 ? "true" : "false";
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      el.style.removeProperty("--p");
    };
  }, [ref, mode, enabled]);
}

/** True while the element is on screen (used to pause loops that run off screen). */
export function useInView(ref: RefObject<HTMLElement | null>, threshold = 0.1): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !("IntersectionObserver" in window)) {
      setInView(true);
      return;
    }
    const io = new IntersectionObserver(([e]) => setInView(!!e?.isIntersecting), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, threshold]);
  return inView;
}
